import { init, surface } from "vgpu";
import type { Gpu } from "vgpu";
import {
  consumeDirtyBloomCanvas,
  hasDirtyBloomCanvas,
  isRegisteredBloomCanvas,
  requestAllBloomCanvasRepaints,
  requestBloomCanvasRepaint,
  subscribeBloomCanvasEvents,
} from "../post-sync";
import canvasPreShader from "./shaders/canvas-prefilter.wgsl";
import combineShader from "./shaders/combine.wgsl";
import downShader from "./shaders/down.wgsl";
import lightShader from "./shaders/light.wgsl";
import prefilterShader from "./shaders/prefilter.wgsl";

/**
 * Opt-in bloom sources. Anything marked `data-bloom` glows: a `<canvas>` is
 * uploaded GPU-to-GPU directly to WebGPU, an `<svg>` has its visible shapes
 * rasterized, and any other element contributes its background and border box.
 * On a box, `data-bloom="::before"` or `"::after"` uses that pseudo-element.
 * The value `text` adds the element's text; `box text` asks for both.
 */
const BLOOM_SOURCES = '[data-bloom], .eu-life-seg[data-lit="true"], .eu-prog-fill';
const SVG_SHAPES = "path, rect, circle, ellipse, line, polyline, polygon";
const SVG_HIDDEN = "defs, clipPath, mask, pattern, marker, symbol, [data-bloom-skip]";
const SVG_SKIP = `${SVG_HIDDEN}, text`;
const OCCLUDERS = ".eu-topbar, [data-bloom-occlude]";
const COVER = "[data-bloom-cover]";

export type PostMode = "modern" | "mono";
export type PostHandle = { setMode: (mode: PostMode) => void; stop: () => void };

const LOOK: Record<PostMode, { knee: [number, number]; chroma: number; gain: number; fringe: number }> = {
  modern: { knee: [0.12, 0.6], chroma: 0.15, gain: 1.35, fringe: 0.012 },
  mono: { knee: [0.38, 0.9], chroma: 1, gain: 1.1, fringe: 0 },
};

const GRAIN = 0.04;
const LEVELS = 5;
const GRAIN_FPS = 24;
const MAX_CANVAS_QUADS = 16;
// Standard WebGPU bitflags (avoids requiring @webgpu/types in downstream TS apps)
const TEX_SRC = 0x04 | 0x02 | 0x10; // TEXTURE_BINDING | COPY_DST | RENDER_ATTACHMENT
const TEX_TARGET = 0x04 | 0x10; // TEXTURE_BINDING | RENDER_ATTACHMENT
const BUF_UNI = 0x40 | 0x08; // UNIFORM | COPY_DST

type NativeTex = ReturnType<Gpu["gpu"]["createTexture"]>;
type NativeView = ReturnType<NativeTex["createView"]>;
type NativeBG = ReturnType<Gpu["gpu"]["createBindGroup"]>;

const FULLSCREEN_VS = /* wgsl */ `
struct VsOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
}
@vertex fn vs_main(@builtin(vertex_index) vi: u32) -> VsOut {
  var pos = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var uv  = array<vec2f, 3>(vec2f(0.0, 1.0),   vec2f(2.0, 1.0),  vec2f(0.0, -1.0));
  var out: VsOut;
  out.pos = vec4f(pos[vi], 0.0, 1.0);
  out.uv = uv[vi];
  return out;
}
`;

// ---- Pre-baked tileable film grain PNG (computed once per page load) ------
let cachedGrainUrl: string | null = null;

function pcg32(v: number): number {
  const s = (Math.imul(v >>> 0, 747796405) + 2891336453) >>> 0;
  const w = Math.imul(((s >>> ((s >>> 28) + 4)) ^ s) >>> 0, 277803737) >>> 0;
  return ((w >>> 22) ^ w) >>> 0;
}

function hashTile(ix: number, iy: number, period: number, seed: number): number {
  const wx = ((ix % period) + period) % period;
  const wy = ((iy % period) + period) % period;
  return pcg32((wx + pcg32((wy + pcg32(seed)) >>> 0)) >>> 0) / 4294967295;
}

function valueNoiseTile(x: number, y: number, period: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hashTile(ix, iy, period, seed);
  const b = hashTile(ix + 1, iy, period, seed);
  const c = hashTile(ix, iy + 1, period, seed);
  const d = hashTile(ix + 1, iy + 1, period, seed);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/**
 * Generates a 256×256 seamless clumpy film grain tile matching the original
 * two-octave value-noise spectrum. Using standard source-over blending:
 *   g > 0 -> rgba(255,255,255,  g * GRAIN)  === screen(B, g*GRAIN)
 *   g < 0 -> rgba(0,  0,  0,   -g * GRAIN)  === darken(B, -g*GRAIN)
 */
function getGrainTileUrl(): string {
  if (cachedGrainUrl) return cachedGrainUrl;
  const size = 256;
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d");
  if (!ctx) return "";
  const img = ctx.createImageData(size, size);
  const data = img.data;
  // Periods close to 256/1.35 (~190) and 256/0.9 (~284) so clumps match pixel-for-pixel
  const p1 = 190;
  const p2 = 284;
  for (let y = 0; y < size; y++) {
    const y1 = (y * p1) / size;
    const y2 = (y * p2) / size;
    for (let x = 0; x < size; x++) {
      const v1 = valueNoiseTile((x * p1) / size, y1, p1, 1);
      const v2 = valueNoiseTile((x * p2) / size + 37, y2 + 11, p2, 8);
      const g = (v1 + v2 - 1.0) * 1.6;
      const idx = (y * size + x) * 4;
      if (g >= 0) {
        data[idx] = 255;
        data[idx + 1] = 255;
        data[idx + 2] = 255;
        data[idx + 3] = Math.min(255, Math.round(g * GRAIN * 255));
      } else {
        data[idx] = 0;
        data[idx + 1] = 0;
        data[idx + 2] = 0;
        data[idx + 3] = Math.min(255, Math.round(-g * GRAIN * 255));
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  cachedGrainUrl = c.toDataURL("image/png");
  return cachedGrainUrl;
}

function entryName(
  shader: { reflection?: { entryPoints?: readonly { stage: string; mangledName?: string; name?: string }[] } },
  stage: "vertex" | "fragment",
  fallback: string,
): string {
  const hit = shader.reflection?.entryPoints?.find((e) => e.stage === stage);
  return hit?.mangledName ?? hit?.name ?? fallback;
}

/**
 * Starts the 60fps post layer:
 * - One half-res WebGPU bloom canvas (`lightCanvas`, screen-blended), fed directly
 *   GPU-to-GPU from `<canvas data-bloom>` elements plus a MutationObserver-cached
 *   DOM/SVG raster. Skips GPU work completely when idle or scrolling within margin.
 * - Zero-GPU fixed CSS vignette (`vignetteEl`) and pre-baked tileable film grain
 *   (`grainEl`) shifted via compositor-only `translate3d`.
 */
export async function startPost(
  layer: HTMLElement,
  lightCanvas: HTMLCanvasElement,
  vignetteEl: HTMLDivElement,
  grainEl: HTMLDivElement,
  initialMode: PostMode,
  onLost: (reason: string) => void,
): Promise<PostHandle> {
  const gpu = await init();
  try {
    return await build(gpu, layer, lightCanvas, vignetteEl, grainEl, initialMode, onLost);
  } catch (err) {
    gpu.dispose();
    throw err;
  }
}

async function build(
  gpu: Gpu,
  layer: HTMLElement,
  lightCanvas: HTMLCanvasElement,
  vignetteEl: HTMLDivElement,
  grainEl: HTMLDivElement,
  initialMode: PostMode,
  onLost: (reason: string) => void,
): Promise<PostHandle> {
  const device = gpu.gpu;
  const shell = layer.parentElement ?? document.body;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");

  // Populate pre-baked tileable grain background once
  const grainUrl = getGrainTileUrl();
  if (grainUrl) {
    grainEl.style.backgroundImage = `url("${grainUrl}")`;
  }

  let mode = initialMode;

  // ---- geometry (1.24× viewport height, half-res bloom & output) ----------
  const S = 0.5;
  let vw = 1;
  let vh = 1;
  let margin = 96;
  let ch = 1;
  let rw = 1;
  let rh = 1;

  const measure = () => {
    vw = Math.max(1, document.documentElement.clientWidth);
    vh = Math.max(1, window.innerHeight);
    margin = Math.max(96, Math.min(160, Math.round(vh * 0.12)));
    ch = vh + margin * 2;
    rw = Math.max(1, Math.ceil(vw * S));
    rh = Math.max(1, Math.ceil(ch * S));
  };
  measure();

  const sizeLightCanvas = () => {
    lightCanvas.style.width = `${vw}px`;
    lightCanvas.style.height = `${ch}px`;
  };
  sizeLightCanvas();
  const lightSurface = surface(gpu, lightCanvas, {
    size: [rw, rh],
    alphaMode: "opaque",
    label: "post-light",
  });
  const ctx = lightSurface.context;
  const canvasFormat = lightSurface.format;

  // ---- static samplers, uniform buffers & pipelines (compiled once) -------
  const linearSampler = device.createSampler({
    minFilter: "linear",
    magFilter: "linear",
    addressModeU: "clamp-to-edge",
    addressModeV: "clamp-to-edge",
  });

  const preUniBuf = device.createBuffer({
    size: 16,
    usage: BUF_UNI,
    label: "post-pre-uni",
  });
  const combUniBuf = device.createBuffer({
    size: 32,
    usage: BUF_UNI,
    label: "post-comb-uni",
  });
  const lightUniBuf = device.createBuffer({
    size: 32,
    usage: BUF_UNI,
    label: "post-light-uni",
  });
  // Pool of uniform buffers for up to MAX_CANVAS_QUADS simultaneous visible bloom canvases
  const canvasQuadUniBufs = Array.from({ length: MAX_CANVAS_QUADS }, (_, i) =>
    device.createBuffer({
      size: 32,
      usage: BUF_UNI,
      label: `post-canvas-uni-${i}`,
    }),
  );

  // Constant combine weights (uploaded once)
  device.queue.writeBuffer(combUniBuf, 0, new Float32Array([0.55, 0.7, 0.4, 0.16, 0.05, 0, 0, 0]));

  const preMod = device.createShaderModule({ code: `${FULLSCREEN_VS}\n${prefilterShader.wgsl}` });
  const canvasPreMod = device.createShaderModule({ code: canvasPreShader.wgsl });
  const downMod = device.createShaderModule({ code: `${FULLSCREEN_VS}\n${downShader.wgsl}` });
  const combMod = device.createShaderModule({ code: `${FULLSCREEN_VS}\n${combineShader.wgsl}` });
  const lightMod = device.createShaderModule({ code: `${FULLSCREEN_VS}\n${lightShader.wgsl}` });

  const bloomFormat = "rgba16float" as const;

  const [prePipeline, canvasPrePipeline, downPipeline, combinePipeline, lightPipeline] = await Promise.all([
    device.createRenderPipelineAsync({
      label: "post-pre",
      layout: "auto",
      vertex: { module: preMod, entryPoint: "vs_main" },
      fragment: {
        module: preMod,
        entryPoint: entryName(prefilterShader, "fragment", "fs_main"),
        targets: [{ format: bloomFormat }],
      },
      primitive: { topology: "triangle-list" },
    }),
    device.createRenderPipelineAsync({
      label: "post-canvas-pre",
      layout: "auto",
      vertex: { module: canvasPreMod, entryPoint: entryName(canvasPreShader, "vertex", "vs_main") },
      fragment: {
        module: canvasPreMod,
        entryPoint: entryName(canvasPreShader, "fragment", "fs_main"),
        targets: [
          {
            format: bloomFormat,
            blend: {
              color: { srcFactor: "one", dstFactor: "one", operation: "max" },
              alpha: { srcFactor: "one", dstFactor: "one", operation: "max" },
            },
          },
        ],
      },
      primitive: { topology: "triangle-list" },
    }),
    device.createRenderPipelineAsync({
      label: "post-down",
      layout: "auto",
      vertex: { module: downMod, entryPoint: "vs_main" },
      fragment: {
        module: downMod,
        entryPoint: entryName(downShader, "fragment", "fs_main"),
        targets: [{ format: bloomFormat }],
      },
      primitive: { topology: "triangle-list" },
    }),
    device.createRenderPipelineAsync({
      label: "post-combine",
      layout: "auto",
      vertex: { module: combMod, entryPoint: "vs_main" },
      fragment: {
        module: combMod,
        entryPoint: entryName(combineShader, "fragment", "fs_main"),
        targets: [{ format: bloomFormat }],
      },
      primitive: { topology: "triangle-list" },
    }),
    device.createRenderPipelineAsync({
      label: "post-light",
      layout: "auto",
      vertex: { module: lightMod, entryPoint: "vs_main" },
      fragment: {
        module: lightMod,
        entryPoint: entryName(lightShader, "fragment", "fs_main"),
        targets: [{ format: canvasFormat }],
      },
      primitive: { topology: "triangle-list" },
    }),
  ]);

  const preUniData = new Float32Array(4);
  const lightUniData = new Float32Array(8);
  const canvasUniData = new Float32Array(8);

  const writeLookUniforms = () => {
    const l = LOOK[mode];
    const mono = mode === "mono" ? 1 : 0;
    preUniData[0] = l.knee[0];
    preUniData[1] = l.knee[1];
    preUniData[2] = l.chroma;
    preUniData[3] = mono;
    device.queue.writeBuffer(preUniBuf, 0, preUniData);

    lightUniData[0] = vw;
    lightUniData[1] = ch;
    lightUniData[2] = margin;
    lightUniData[3] = vh;
    lightUniData[4] = l.gain;
    lightUniData[5] = l.fringe;
    lightUniData[6] = mono;
    lightUniData[7] = 0;
    device.queue.writeBuffer(lightUniBuf, 0, lightUniData);
  };
  writeLookUniforms();

  // ---- Resolution-dependent GPU targets, cached views & cached bind groups -
  let domTex!: NativeTex;
  let domView!: NativeView;
  let levelTexs: NativeTex[] = [];
  let levelViews: NativeView[] = [];
  let glowTex!: NativeTex;
  let glowView!: NativeView;

  let preBG!: NativeBG;
  let downBGs: NativeBG[] = [];
  let combineBG!: NativeBG;
  let lightBG!: NativeBG;

  const destroyTargets = () => {
    domTex?.destroy();
    for (const t of levelTexs) t.destroy();
    glowTex?.destroy();
  };

  const createTargets = () => {
    domTex = device.createTexture({
      label: "post-dom-source",
      size: [rw, rh],
      format: "rgba8unorm",
      usage: TEX_SRC,
    });
    domView = domTex.createView();

    levelTexs = Array.from({ length: LEVELS }, (_, i) =>
      device.createTexture({
        label: `post-bloom-${i}`,
        size: [Math.max(1, Math.ceil(rw / 2 ** i)), Math.max(1, Math.ceil(rh / 2 ** i))],
        format: bloomFormat,
        usage: TEX_TARGET,
      }),
    );
    levelViews = levelTexs.map((t) => t.createView());

    glowTex = device.createTexture({
      label: "post-glow",
      size: [rw, rh],
      format: bloomFormat,
      usage: TEX_TARGET,
    });
    glowView = glowTex.createView();

    preBG = device.createBindGroup({
      layout: prePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: preUniBuf } },
        { binding: 1, resource: domView },
        { binding: 2, resource: linearSampler },
      ],
    });

    downBGs = levelViews.slice(0, LEVELS - 1).map((view) =>
      device.createBindGroup({
        layout: downPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: view },
          { binding: 1, resource: linearSampler },
        ],
      }),
    );

    combineBG = device.createBindGroup({
      layout: combinePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: combUniBuf } },
        { binding: 1, resource: levelViews[0] },
        { binding: 2, resource: levelViews[1] },
        { binding: 3, resource: levelViews[2] },
        { binding: 4, resource: levelViews[3] },
        { binding: 5, resource: levelViews[4] },
        { binding: 6, resource: linearSampler },
      ],
    });

    lightBG = device.createBindGroup({
      layout: lightPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: lightUniBuf } },
        { binding: 1, resource: glowView },
        { binding: 2, resource: linearSampler },
      ],
    });
  };
  createTargets();

  // ---- Per-canvas GPU textures (zero Canvas2D drawImage readback!) --------
  interface CanvasGpuEntry {
    tex: NativeTex;
    view: NativeView;
    w: number;
    h: number;
    uploaded: boolean;
    bgs: (NativeBG | null)[];
  }
  const canvasEntries = new WeakMap<HTMLCanvasElement, CanvasGpuEntry>();
  const allCanvasTextures = new Set<NativeTex>();
  const canvasPreLayout = canvasPrePipeline.getBindGroupLayout(0);

  const getCanvasEntry = (el: HTMLCanvasElement, slot: number): { entry: CanvasGpuEntry; bg: NativeBG } => {
    const cw = Math.max(1, el.width);
    const chPx = Math.max(1, el.height);
    let entry = canvasEntries.get(el);
    if (!entry || entry.w !== cw || entry.h !== chPx) {
      if (entry) {
        allCanvasTextures.delete(entry.tex);
        entry.tex.destroy();
      }
      const tex = device.createTexture({
        label: "post-canvas-src",
        size: [cw, chPx],
        format: "rgba8unorm",
        usage: TEX_SRC,
      });
      allCanvasTextures.add(tex);
      entry = {
        tex,
        view: tex.createView(),
        w: cw,
        h: chPx,
        uploaded: false,
        bgs: new Array(MAX_CANVAS_QUADS).fill(null),
      };
      canvasEntries.set(el, entry);
    }
    let bg = entry.bgs[slot];
    if (!bg) {
      bg = device.createBindGroup({
        layout: canvasPreLayout,
        entries: [
          { binding: 0, resource: { buffer: canvasQuadUniBufs[slot] } },
          { binding: 1, resource: entry.view },
          { binding: 2, resource: linearSampler },
        ],
      });
      entry.bgs[slot] = bg;
    }
    return { entry, bg };
  };

  // ---- Half-res Canvas2D raster (non-canvas DOM/SVG sources only) ---------
  const raster = document.createElement("canvas");
  raster.width = rw;
  raster.height = rh;
  const rctx = raster.getContext("2d", { alpha: false })!;

  const resize = () => {
    measure();
    sizeLightCanvas();
    lightSurface.resize([rw, rh]);
    raster.width = rw;
    raster.height = rh;
    destroyTargets();
    createTargets();
    writeLookUniforms();
    domDirty = true;
    needBloom = true;
  };

  // ---- Cached DOM, SVG, Token, Path & Matrix helpers ----------------------
  const paths = new WeakMap<Element, { key: string; path: Path2D }>();
  const tokenCache = new WeakMap<Element, Set<string>>();
  const matrixCache = new Map<string, DOMMatrix>();
  const svgShapeCache = new WeakMap<SVGSVGElement, { shapes: SVGGraphicsElement[]; hasTransforms: boolean }>();

  const tokensOf = (el: Element): Set<string> => {
    let hit = tokenCache.get(el);
    if (!hit) {
      hit = new Set((el.getAttribute("data-bloom") ?? "").split(/\s+/).filter(Boolean));
      tokenCache.set(el, hit);
    }
    return hit;
  };

  const parseMatrix = (t: string): DOMMatrix => {
    let m = matrixCache.get(t);
    if (!m) {
      m = new DOMMatrix(t);
      if (matrixCache.size > 64) matrixCache.clear();
      matrixCache.set(t, m);
    }
    return m;
  };

  const paintable = (c: string) =>
    c !== "none" && c !== "" && !c.startsWith("url(") && c !== "transparent" && c !== "rgba(0, 0, 0, 0)";

  const shapeKey = (el: Element, cs: CSSStyleDeclaration) => {
    const a = (n: string) => el.getAttribute(n) ?? "";
    switch (el.tagName) {
      case "path":
        return a("d");
      case "rect":
        return `${cs.x},${cs.y},${cs.width},${cs.height}`;
      case "circle":
        return `${a("cx")},${a("cy")},${a("r")}`;
      case "ellipse":
        return `${a("cx")},${a("cy")},${a("rx")},${a("ry")}`;
      case "line":
        return `${a("x1")},${a("y1")},${a("x2")},${a("y2")}`;
      default:
        return a("points");
    }
  };

  let framePathDedupe = new Map<string, Path2D>();

  const shapePath = (el: SVGGraphicsElement, cs: CSSStyleDeclaration) => {
    const key = shapeKey(el, cs);
    if (el.tagName === "path") {
      const dedupe = framePathDedupe.get(key);
      if (dedupe) return dedupe;
    }
    const hit = paths.get(el);
    if (hit && hit.key === key) {
      if (el.tagName === "path") framePathDedupe.set(key, hit.path);
      return hit.path;
    }
    let path: Path2D;
    const n = (k: string) => parseFloat(el.getAttribute(k) ?? "0") || 0;
    switch (el.tagName) {
      case "path":
        path = new Path2D(key);
        framePathDedupe.set(key, path);
        break;
      case "rect": {
        const parts = key.split(",");
        path = new Path2D();
        path.rect(
          parseFloat(parts[0]) || 0,
          parseFloat(parts[1]) || 0,
          parseFloat(parts[2]) || 0,
          parseFloat(parts[3]) || 0,
        );
        break;
      }
      case "circle":
        path = new Path2D();
        path.arc(n("cx"), n("cy"), n("r"), 0, Math.PI * 2);
        break;
      case "ellipse":
        path = new Path2D();
        path.ellipse(n("cx"), n("cy"), n("rx"), n("ry"), 0, 0, Math.PI * 2);
        break;
      case "line":
        path = new Path2D();
        path.moveTo(n("x1"), n("y1"));
        path.lineTo(n("x2"), n("y2"));
        break;
      default: {
        path = new Path2D();
        const pts = key.trim().split(/[\s,]+/).map(Number);
        for (let i = 0; i + 1 < pts.length; i += 2) {
          if (i === 0) path.moveTo(pts[i], pts[i + 1]);
          else path.lineTo(pts[i], pts[i + 1]);
        }
        if (el.tagName === "polygon") path.closePath();
      }
    }
    paths.set(el, { key, path });
    return path;
  };

  const getSvgEntry = (svg: SVGSVGElement) => {
    let entry = svgShapeCache.get(svg);
    if (entry) return entry;
    const withText = tokensOf(svg).has("text");
    const raw = svg.querySelectorAll<SVGGraphicsElement>(withText ? `${SVG_SHAPES}, text` : SVG_SHAPES);
    const shapes: SVGGraphicsElement[] = [];
    let hasTransforms = false;
    for (let i = 0; i < raw.length; i++) {
      const el = raw[i];
      if (el instanceof SVGTextElement) {
        if (el.closest(SVG_HIDDEN)) continue;
      } else if (el.closest(SVG_SKIP)) {
        continue;
      }
      // Check if this element or any ancestor inside the SVG has a transform attribute
      let p: Element | null = el;
      let localTransform = false;
      while (p && p !== svg) {
        if (p.hasAttribute("transform")) {
          localTransform = true;
          break;
        }
        p = p.parentElement;
      }
      if (localTransform) hasTransforms = true;
      shapes.push(el);
    }
    entry = { shapes, hasTransforms };
    svgShapeCache.set(svg, entry);
    return entry;
  };

  const fitText = (
    raw: string,
    cs: CSSStyleDeclaration,
    color: string,
    alpha: number,
    x: number,
    y: number,
    w: number,
    h: number,
    scaleY: boolean,
  ) => {
    const tt = cs.textTransform;
    const str = (tt === "uppercase" ? raw.toUpperCase() : tt === "lowercase" ? raw.toLowerCase() : raw).trim();
    if (!str || w <= 0 || h <= 0) return;
    rctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    rctx.letterSpacing = cs.letterSpacing === "normal" ? "0px" : cs.letterSpacing;
    rctx.textAlign = "left";
    rctx.textBaseline = "alphabetic";
    const m = rctx.measureText(str);
    if (m.width <= 0) return;
    const sx = w / m.width;
    const sy = scaleY && Math.abs(sx - 1) > 0.15 ? sx : 1;
    const asc = m.fontBoundingBoxAscent;
    const content = asc + m.fontBoundingBoxDescent;
    rctx.save();
    rctx.translate(x, y + h / 2);
    rctx.scale(sx, sy);
    const px = (parseFloat(cs.fontSize) || 16) * Math.abs(sx);
    rctx.globalAlpha = alpha * Math.max(0.4, Math.min(1, Math.sqrt(48 / px)));
    rctx.fillStyle = color;
    rctx.fillText(str, 0, asc - content / 2);
    rctx.restore();
  };

  const drawSvg = (svg: SVGSVGElement) => {
    const svgCtm = svg.getScreenCTM();
    if (!svgCtm) return;
    const { shapes, hasTransforms } = getSvgEntry(svg);
    if (shapes.length === 0) return;

    const styleCache = new Map<Element, CSSStyleDeclaration>();
    const styleOf = (el: Element): CSSStyleDeclaration => {
      let cs = styleCache.get(el);
      if (!cs) {
        cs = getComputedStyle(el);
        styleCache.set(el, cs);
      }
      return cs;
    };
    const opacityOf = new Map<Element, number>();
    const inherited = (el: Element | null): number => {
      if (!el || el === svg.parentElement) return 1;
      const hit = opacityOf.get(el);
      if (hit !== undefined) return hit;
      const o = parseFloat(styleOf(el).opacity) * inherited(el.parentElement);
      opacityOf.set(el, o);
      return o;
    };
    const shownOf = new Map<Element, boolean>();
    const shown = (el: Element | null): boolean => {
      if (!el || el === svg) return true;
      const hit = shownOf.get(el);
      if (hit !== undefined) return hit;
      const v = styleOf(el).display !== "none" && shown(el.parentElement);
      shownOf.set(el, v);
      return v;
    };

    if (!hasTransforms) {
      rctx.setTransform(svgCtm.a * S, svgCtm.b * S, svgCtm.c * S, svgCtm.d * S, svgCtm.e * S, (svgCtm.f + margin) * S);
    }

    for (let i = 0; i < shapes.length; i++) {
      const el = shapes[i];
      if (!shown(el)) continue;
      const cs = styleOf(el);
      if (cs.visibility === "hidden") continue;
      const alpha = inherited(el);
      if (alpha <= 0.01) continue;

      if (el instanceof SVGTextElement) {
        if (!paintable(cs.fill)) continue;
        const m = hasTransforms ? el.getScreenCTM() : svgCtm;
        if (!m) continue;
        const b = el.getBBox();
        rctx.setTransform(m.a * S, m.b * S, m.c * S, m.d * S, m.e * S, (m.f + margin) * S);
        fitText(el.textContent ?? "", cs, cs.fill, alpha * parseFloat(cs.fillOpacity), b.x, b.y, b.width, b.height, false);
        continue;
      }

      const m = hasTransforms ? el.getScreenCTM() : svgCtm;
      if (!m) continue;
      if (hasTransforms) {
        rctx.setTransform(m.a * S, m.b * S, m.c * S, m.d * S, m.e * S, (m.f + margin) * S);
      }

      const fillOk = paintable(cs.fill);
      const sw = parseFloat(cs.strokeWidth);
      const strokeOk = paintable(cs.stroke) && sw > 0;
      if (!fillOk && !strokeOk) continue;

      const path = shapePath(el, cs);
      if (fillOk) {
        rctx.globalAlpha = alpha * parseFloat(cs.fillOpacity);
        rctx.fillStyle = cs.fill;
        rctx.fill(path, cs.fillRule === "evenodd" ? "evenodd" : "nonzero");
      }
      if (strokeOk) {
        rctx.globalAlpha = alpha * parseFloat(cs.strokeOpacity);
        rctx.strokeStyle = cs.stroke;
        rctx.lineWidth = sw;
        rctx.lineCap = cs.strokeLinecap as CanvasLineCap;
        rctx.lineJoin = cs.strokeLinejoin as CanvasLineJoin;
        rctx.stroke(path);
      }
    }
  };

  const drawText = (el: HTMLElement) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const alphaOf = new Map<Element, number>();
    const alpha = (e: Element | null): number => {
      if (!e) return 1;
      const hit = alphaOf.get(e);
      if (hit !== undefined) return hit;
      const o = (parseFloat(getComputedStyle(e).opacity) || 0) * (e === el ? 1 : alpha(e.parentElement));
      alphaOf.set(e, o);
      return o;
    };
    rctx.setTransform(S, 0, 0, S, 0, margin * S);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.nodeValue ?? "";
      const host = n.parentElement;
      if (!host || !text.trim()) continue;
      if (!host.checkVisibility({ visibilityProperty: true })) continue;
      const cs = getComputedStyle(host);
      const fill = cs.webkitTextFillColor && paintable(cs.webkitTextFillColor) ? cs.webkitTextFillColor : cs.color;
      if (!paintable(fill)) continue;
      const a = alpha(host);
      if (a <= 0.01) continue;
      range.selectNodeContents(n);
      const rects = range.getClientRects();
      if (rects.length === 1) {
        const r = rects[0];
        fitText(text, cs, fill, a, r.left, r.top, r.width, r.height, true);
        continue;
      }
      for (const m of text.matchAll(/\S+/g)) {
        range.setStart(n, m.index);
        range.setEnd(n, m.index + m[0].length);
        const r = range.getBoundingClientRect();
        fitText(m[0], cs, fill, a, r.left, r.top, r.width, r.height, true);
      }
    }
  };

  const drawBox = (el: HTMLElement, r: DOMRect, pseudo: string) => {
    const host = getComputedStyle(el);
    const cs = pseudo ? getComputedStyle(el, pseudo) : host;
    if (pseudo && (cs.content === "none" || cs.display === "none")) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    if (!w || !h) return;
    const cx = (r.left + r.right) / 2;
    const cy = (r.top + r.bottom) / 2;
    if (host.transform && host.transform !== "none") {
      const t = parseMatrix(host.transform);
      rctx.setTransform(t.a * S, t.b * S, t.c * S, t.d * S, cx * S, (cy + margin) * S);
    } else {
      rctx.setTransform(S, 0, 0, S, cx * S, (cy + margin) * S);
    }
    let x = -w / 2;
    let y = -h / 2;
    let bw = w;
    let bh = h;
    if (pseudo) {
      const px = (v: string) => parseFloat(v) || 0;
      x += px(cs.left);
      y += px(cs.top);
      bw = cs.width.endsWith("px") ? px(cs.width) : w - px(cs.left) - px(cs.right);
      bh = cs.height.endsWith("px") ? px(cs.height) : h - px(cs.top) - px(cs.bottom);
    }
    const opacity = parseFloat(host.opacity) || 0;
    if (opacity <= 0.01) return;
    rctx.globalAlpha = opacity;
    if (paintable(cs.backgroundColor)) {
      rctx.fillStyle = cs.backgroundColor;
      rctx.fillRect(x, y, bw, bh);
    }
    // Fast-path skip when all borders are none
    if (cs.borderStyle !== "none") {
      const bTop = parseFloat(cs.borderTopWidth);
      if (bTop > 0 && cs.borderTopStyle !== "none" && paintable(cs.borderTopColor)) {
        rctx.fillStyle = cs.borderTopColor;
        rctx.fillRect(x, y, bw, bTop);
      }
      const bBot = parseFloat(cs.borderBottomWidth);
      if (bBot > 0 && cs.borderBottomStyle !== "none" && paintable(cs.borderBottomColor)) {
        rctx.fillStyle = cs.borderBottomColor;
        rctx.fillRect(x, y + bh - bBot, bw, bBot);
      }
      const bLeft = parseFloat(cs.borderLeftWidth);
      if (bLeft > 0 && cs.borderLeftStyle !== "none" && paintable(cs.borderLeftColor)) {
        rctx.fillStyle = cs.borderLeftColor;
        rctx.fillRect(x, y, bLeft, bh);
      }
      const bRight = parseFloat(cs.borderRightWidth);
      if (bRight > 0 && cs.borderRightStyle !== "none" && paintable(cs.borderRightColor)) {
        rctx.fillStyle = cs.borderRightColor;
        rctx.fillRect(x + bw - bRight, y, bRight, bh);
      }
    }
  };

  // ---- Cached bloom element lists & MutationObserver ----------------------
  let cover: HTMLElement | null = null;
  let cachedCanvases: HTMLCanvasElement[] = [];
  let cachedDomSources: Element[] = [];
  let cachedOccluders: Element[] = [];
  let treeDirty = true;
  let domDirty = true;
  let needBloom = true;
  let hasDomPixels = false;

  const findCover = (): HTMLElement | null => {
    const c = shell.querySelector<HTMLElement>(COVER) ?? document.querySelector<HTMLElement>(COVER);
    return c && c.isConnected && c.getClientRects().length ? c : null;
  };

  const refreshTree = () => {
    treeDirty = false;
    const prevCover = cover;
    cover = findCover();
    const root: Element = cover ?? shell;
    const all = root.querySelectorAll(BLOOM_SOURCES);
    const canvases: HTMLCanvasElement[] = [];
    const doms: Element[] = [];
    if (cover && cover.matches(BLOOM_SOURCES)) {
      if (cover instanceof HTMLCanvasElement) canvases.push(cover);
      else doms.push(cover);
    }
    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      if (el instanceof HTMLCanvasElement) canvases.push(el);
      else doms.push(el);
    }
    cachedCanvases = canvases;
    cachedDomSources = doms;
    cachedOccluders = cover ? [] : Array.from(shell.querySelectorAll(OCCLUDERS));
    if (cover !== prevCover) {
      domDirty = true;
      requestAllBloomCanvasRepaints();
    }
  };

  const isPostOwned = (el: Element): boolean =>
    el === layer || el === lightCanvas || el === vignetteEl || el === grainEl || layer.contains(el);

  const isIgnoredHud = (el: Element): boolean => {
    const cl = el.classList;
    return (
      cl.contains("eu-tm-hotspot") ||
      cl.contains("eu-tm-callout") ||
      cl.contains("eu-tm-leader-path") ||
      cl.contains("eu-tm-route-tag") ||
      cl.contains("eu-tm-telemetry")
    );
  };

  const mo = new MutationObserver((records) => {
    let sawTree = false;
    let sawDom = false;
    for (let i = 0; i < records.length; i++) {
      const rec = records[i];
      const t = rec.target;
      const el = t.nodeType === 1 ? (t as Element) : t.parentElement;
      if (!el || isPostOwned(el) || isIgnoredHud(el)) continue;
      if (rec.type === "childList") {
        sawTree = true;
        sawDom = true;
        const svg = el.closest("svg[data-bloom]") as SVGSVGElement | null;
        if (svg) svgShapeCache.delete(svg);
      } else if (rec.type === "characterData") {
        if (el.closest(BLOOM_SOURCES)) sawDom = true;
      } else if (rec.type === "attributes") {
        const attr = rec.attributeName;
        if (attr === "data-bloom" || attr === "data-bloom-cover" || attr === "data-bloom-occlude" || attr === "data-bloom-skip") {
          tokenCache.delete(el);
          sawTree = true;
          sawDom = true;
        } else if (attr === "data-lit" || attr === "hidden" || attr === "inert" || attr === "data-theme" || attr === "data-fui") {
          sawTree = true;
          sawDom = true;
        } else if (el.closest(BLOOM_SOURCES)) {
          sawDom = true;
          if (attr === "class" || attr === "transform") {
            const svg = el.closest("svg[data-bloom]") as SVGSVGElement | null;
            if (svg) svgShapeCache.delete(svg);
          }
        }
      }
    }
    if (sawTree) {
      treeDirty = true;
      domDirty = true;
      needBloom = true;
    } else if (sawDom) {
      domDirty = true;
      needBloom = true;
    }
  });
  mo.observe(shell, {
    childList: true,
    subtree: true,
    attributes: true,
    characterData: true,
    attributeFilter: [
      "class",
      "style",
      "d",
      "points",
      "x",
      "y",
      "width",
      "height",
      "transform",
      "data-bloom",
      "data-bloom-cover",
      "data-bloom-occlude",
      "data-bloom-skip",
      "data-lit",
      "data-theme",
      "data-fui",
      "hidden",
      "inert",
    ],
  });

  // Watch document.body direct children for portaled fullscreen dialogs ([data-bloom-cover])
  const bodyMo = new MutationObserver((records) => {
    for (let i = 0; i < records.length; i++) {
      const rec = records[i];
      if (rec.target === document.body && rec.type === "childList") {
        treeDirty = true;
        domDirty = true;
        needBloom = true;
        break;
      }
    }
  });
  bodyMo.observe(document.body, { childList: true });

  // ---- Overflow clip cache (per capture pass) -----------------------------
  type Clip = [number, number, number, number] | null;
  let clipCache = new Map<Element, Clip>();
  let clipRoot: Element = shell;

  const clipOf = (el: Element | null): Clip => {
    if (!el || el === clipRoot) return [-Infinity, -Infinity, Infinity, Infinity];
    const hit = clipCache.get(el);
    if (hit !== undefined) return hit;
    let clip = clipOf(el.parentElement);
    const cs = getComputedStyle(el);
    if (clip && (cs.overflowX !== "visible" || cs.overflowY !== "visible")) {
      const r = el.getBoundingClientRect();
      const c: [number, number, number, number] = [
        cs.overflowX !== "visible" ? Math.max(clip[0], r.left) : clip[0],
        cs.overflowY !== "visible" ? Math.max(clip[1], r.top) : clip[1],
        cs.overflowX !== "visible" ? Math.min(clip[2], r.right) : clip[2],
        cs.overflowY !== "visible" ? Math.min(clip[3], r.bottom) : clip[3],
      ];
      clip = c[0] < c[2] && c[1] < c[3] ? c : null;
    }
    clipCache.set(el, clip);
    return clip;
  };

  interface VisibleCanvasQuad {
    el: HTMLCanvasElement;
    rect: DOMRect;
    clip: [number, number, number, number];
  }

  // ---- Scroll anchor + placement ------------------------------------------
  let anchorScrollX = window.scrollX;
  let anchorScrollY = window.scrollY;
  let lastPlaceTransform = "";
  let lastLightVisible = false;
  let scrollSettleTimer = 0;

  const setLightVisible = (v: boolean) => {
    if (v === lastLightVisible) return;
    lastLightVisible = v;
    lightCanvas.style.opacity = v ? "" : "0";
  };

  const place = () => {
    const home = cover ?? layer;
    if (lightCanvas.parentElement !== home) {
      home.append(lightCanvas, vignetteEl, grainEl);
    }
    const target = cover ?? shell;
    const box = target.getBoundingClientRect();
    const ox = box.left + (cover ? cover.clientLeft : 0);
    const oy = box.top + (cover ? cover.clientTop : 0);
    const t = `translate3d(${Math.round(-ox)}px, ${Math.round(-oy - margin)}px, 0)`;
    if (t !== lastPlaceTransform) {
      lastPlaceTransform = t;
      lightCanvas.style.transform = t;
    }
    anchorScrollX = window.scrollX;
    anchorScrollY = window.scrollY;
  };

  const onScroll = (ev: Event) => {
    // Inner container scroll (e.g. horizontal connector strip): always recapture DOM
    if (ev.target && ev.target !== document && ev.target !== window && ev.target !== document.documentElement) {
      domDirty = true;
      needBloom = true;
      return;
    }
    const dy = Math.abs(window.scrollY - anchorScrollY);
    const dx = Math.abs(window.scrollX - anchorScrollX);
    if (dy >= margin * 0.65 || dx >= 4) {
      domDirty = true;
      needBloom = true;
    } else if (cachedCanvases.length > 0 || hasDomPixels) {
      // Let browser compositor scroll the anchored lightCanvas natively at 120Hz;
      // re-anchor once scroll settles so margin stays symmetric.
      if (scrollSettleTimer) window.clearTimeout(scrollSettleTimer);
      scrollSettleTimer = window.setTimeout(() => {
        scrollSettleTimer = 0;
        if (Math.abs(window.scrollY - anchorScrollY) > 2 || Math.abs(window.scrollX - anchorScrollX) > 2) {
          domDirty = true;
          needBloom = true;
        }
      }, 140);
    }
  };
  window.addEventListener("scroll", onScroll, { passive: true, capture: true });

  // ---- Main GPU bloom render step -----------------------------------------
  const runBloomFrame = () => {
    if (treeDirty) refreshTree();

    clipCache = new Map();
    clipRoot = cover ?? shell;

    // 1. Collect sticky topbar / occluder rects (once per frame)
    let stickyTopCut = -margin;
    const occluderRects: { left: number; top: number; right: number; bottom: number }[] = [];
    if (!cover && cachedOccluders.length > 0) {
      for (let i = 0; i < cachedOccluders.length; i++) {
        const el = cachedOccluders[i];
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        const pos = getComputedStyle(el).position;
        const isStickyTop = (pos === "sticky" || pos === "fixed") && r.top <= 1;
        const top = isStickyTop ? -margin : r.top;
        if (isStickyTop && r.left <= 2 && r.right >= vw - 2) {
          stickyTopCut = Math.max(stickyTopCut, r.bottom);
        }
        occluderRects.push({ left: r.left, top, right: r.right, bottom: r.bottom });
      }
    }

    // 2. Collect visible <canvas data-bloom> quads (GPU-to-GPU direct upload!)
    const visibleCanvases: VisibleCanvasQuad[] = [];
    for (let i = 0; i < cachedCanvases.length && visibleCanvases.length < MAX_CANVAS_QUADS; i++) {
      const el = cachedCanvases[i];
      if (!el.width || !el.height) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom < -margin || r.top > vh + margin || r.right < 0 || r.left > vw) continue;
      if (r.width === 0 || r.height === 0) continue;
      if (el.closest("[inert], [hidden]")) continue;
      const clip = clipOf(el.parentElement);
      if (!clip) continue;
      const c0 = Math.max(clip[0], 0);
      const c1 = Math.max(clip[1], stickyTopCut, -margin);
      const c2 = Math.min(clip[2], vw);
      const c3 = Math.min(clip[3], vh + margin);
      if (r.right <= c0 || r.left >= c2 || r.bottom <= c1 || r.top >= c3) continue;
      visibleCanvases.push({ el, rect: r, clip: [c0, c1, c2, c3] });
    }

    // Keep static DOM bloom aligned with scroll whenever a bloom frame runs
    if (
      hasDomPixels &&
      (Math.abs(window.scrollY - anchorScrollY) > 0.5 || Math.abs(window.scrollX - anchorScrollX) > 0.5)
    ) {
      domDirty = true;
    }

    // 3. Re-rasterize non-canvas DOM/SVG sources ONLY when domDirty
    if (domDirty) {
      domDirty = false;
      framePathDedupe = new Map();
      // Group visible DOM/SVG items by clip rect so all 95 connector bars share 1 rctx.clip()!
      type DomItem = { el: Element; r: DOMRect; clipKey: string; clip: [number, number, number, number] | null };
      const items: DomItem[] = [];
      for (let i = 0; i < cachedDomSources.length; i++) {
        const el = cachedDomSources[i];
        const r = el.getBoundingClientRect();
        if (r.bottom < -margin || r.top > vh + margin || r.right < 0 || r.left > vw) continue;
        if (r.width === 0 && r.height === 0) continue;
        if (el.closest("[inert], [hidden]")) continue;
        const clip = clipOf(el.parentElement);
        if (!clip) continue;
        if (r.right <= clip[0] || r.left >= clip[2] || r.bottom <= clip[1] || r.top >= clip[3]) continue;
        const hasFinite =
          Number.isFinite(clip[0]) || Number.isFinite(clip[1]) || Number.isFinite(clip[2]) || Number.isFinite(clip[3]);
        const clipKey = hasFinite
          ? `${Math.round(Math.max(clip[0], -1))},${Math.round(Math.max(clip[1], -margin - 1))},${Math.round(Math.min(clip[2], vw + 1))},${Math.round(Math.min(clip[3], vh + margin + 1))}`
          : "";
        items.push({ el, r, clipKey, clip: hasFinite ? clip : null });
      }

      if (items.length > 0) {
        hasDomPixels = true;
        rctx.setTransform(1, 0, 0, 1, 0, 0);
        rctx.globalAlpha = 1;
        rctx.fillStyle = "#000";
        rctx.fillRect(0, 0, rw, rh);

        let activeClipKey = "";
        let clipped = false;
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          if (item.clipKey !== activeClipKey) {
            if (clipped) {
              rctx.restore();
              clipped = false;
            }
            activeClipKey = item.clipKey;
            if (item.clip) {
              rctx.save();
              const x0 = Math.max(item.clip[0], -1);
              const y0 = Math.max(item.clip[1], -margin - 1);
              const x1 = Math.min(item.clip[2], vw + 1);
              const y1 = Math.min(item.clip[3], vh + margin + 1);
              rctx.setTransform(1, 0, 0, 1, 0, 0);
              rctx.beginPath();
              rctx.rect(x0 * S, (y0 + margin) * S, (x1 - x0) * S, (y1 - y0) * S);
              rctx.clip();
              clipped = true;
            }
          }
          const el = item.el;
          if (el instanceof SVGSVGElement) {
            drawSvg(el);
          } else if (el instanceof HTMLElement) {
            const t = tokensOf(el);
            const pseudo = t.has("::before") ? "::before" : t.has("::after") ? "::after" : "";
            const text = t.has("text");
            if (pseudo) drawBox(el, item.r, pseudo);
            else if (!text || t.has("box")) drawBox(el, item.r, "");
            if (text) drawText(el);
          }
        }
        if (clipped) rctx.restore();

        if (occluderRects.length > 0) {
          rctx.setTransform(1, 0, 0, 1, 0, 0);
          rctx.globalAlpha = 1;
          rctx.fillStyle = "#000";
          for (let i = 0; i < occluderRects.length; i++) {
            const o = occluderRects[i];
            rctx.fillRect(o.left * S, (o.top + margin) * S, (o.right - o.left) * S, (o.bottom - o.top) * S);
          }
        }
        device.queue.copyExternalImageToTexture({ source: raster }, { texture: domTex }, [rw, rh]);
      } else {
        hasDomPixels = false;
      }
    }

    // 4. If nothing glows on screen, hide lightCanvas & skip all WebGPU passes!
    if (!hasDomPixels && visibleCanvases.length === 0) {
      setLightVisible(false);
      place();
      return;
    }

    // 5. Upload dirty visible canvases directly GPU-to-GPU (zero Canvas2D hop!)
    const look = LOOK[mode];
    const mono = mode === "mono" ? 1 : 0;
    const preparedQuads: { bg: NativeBG; sx: number; sy: number; sw: number; sh: number }[] = [];

    for (let i = 0; i < visibleCanvases.length; i++) {
      const vc = visibleCanvases[i];
      const { entry, bg } = getCanvasEntry(vc.el, i);
      const isReg = isRegisteredBloomCanvas(vc.el);
      let dirtyNow = isReg ? consumeDirtyBloomCanvas(vc.el) : true;
      if (isReg && !dirtyNow && !entry.uploaded) {
        // Settled WebGL canvas with preserveDrawingBuffer:false scrolled into view:
        // synchronously paint one fresh frame before GPU-to-GPU upload.
        requestBloomCanvasRepaint(vc.el);
        dirtyNow = consumeDirtyBloomCanvas(vc.el);
      }
      if (dirtyNow || !entry.uploaded) {
        try {
          device.queue.copyExternalImageToTexture(
            { source: vc.el },
            { texture: entry.tex },
            [entry.w, entry.h],
          );
          entry.uploaded = true;
        } catch {
          // Canvas may not have a backing frame yet; reuse last texture if available
          if (!entry.uploaded) continue;
        }
      }
      // Normalized [0..1] quad bounds inside [0..vw] × [-margin..vh+margin]
      canvasUniData[0] = vc.rect.left / vw;
      canvasUniData[1] = (vc.rect.top + margin) / ch;
      canvasUniData[2] = vc.rect.right / vw;
      canvasUniData[3] = (vc.rect.bottom + margin) / ch;
      canvasUniData[4] = look.knee[0];
      canvasUniData[5] = look.knee[1];
      canvasUniData[6] = look.chroma;
      canvasUniData[7] = mono;
      device.queue.writeBuffer(canvasQuadUniBufs[i], 0, canvasUniData);

      // Hardware scissor rect (clamped to levels[0] bounds [rw, rh])
      const sx = Math.max(0, Math.min(rw, Math.floor(vc.clip[0] * S)));
      const sy = Math.max(0, Math.min(rh, Math.floor((vc.clip[1] + margin) * S)));
      const sx1 = Math.max(sx, Math.min(rw, Math.ceil(vc.clip[2] * S)));
      const sy1 = Math.max(sy, Math.min(rh, Math.ceil((vc.clip[3] + margin) * S)));
      if (sx1 > sx && sy1 > sy) {
        preparedQuads.push({ bg, sx, sy, sw: sx1 - sx, sh: sy1 - sy });
      }
    }

    // 6. Encode entire bloom pyramid + half-res light pass in ONE command buffer (zero allocations!)
    const encoder = device.createCommandEncoder({ label: "post-frame" });

    // Pass 1: levels[0] — DOM prefilter (if any) + direct GPU canvas quads
    {
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: levelViews[0],
            loadOp: "clear",
            storeOp: "store",
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
          },
        ],
      });
      if (hasDomPixels) {
        pass.setPipeline(prePipeline);
        pass.setBindGroup(0, preBG);
        pass.draw(3);
      }
      if (preparedQuads.length > 0) {
        pass.setPipeline(canvasPrePipeline);
        for (let i = 0; i < preparedQuads.length; i++) {
          const q = preparedQuads[i];
          pass.setScissorRect(q.sx, q.sy, q.sw, q.sh);
          pass.setBindGroup(0, q.bg);
          pass.draw(6);
        }
      }
      pass.end();
    }

    // Passes 2..5: 13-tap CoD downsample pyramid
    for (let i = 0; i < LEVELS - 1; i++) {
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: levelViews[i + 1],
            loadOp: "clear",
            storeOp: "store",
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
          },
        ],
      });
      pass.setPipeline(downPipeline);
      pass.setBindGroup(0, downBGs[i]);
      pass.draw(3);
      pass.end();
    }

    // Pass 6: 14-tap bilinear tent combine -> glow
    {
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: glowView,
            loadOp: "clear",
            storeOp: "store",
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
          },
        ],
      });
      pass.setPipeline(combinePipeline);
      pass.setBindGroup(0, combineBG);
      pass.draw(3);
      pass.end();
    }

    // Pass 7: half-res light pass -> lightCanvas swapchain
    {
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: ctx.getCurrentTexture().createView(),
            loadOp: "clear",
            storeOp: "store",
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
          },
        ],
      });
      pass.setPipeline(lightPipeline);
      pass.setBindGroup(0, lightBG);
      pass.draw(3);
      pass.end();
    }

    device.queue.submit([encoder.finish()]);
    setLightVisible(true);
    place();
  };

  // ---- 60 FPS tail-scheduled loop + 24fps compositor-only grain jitter ----
  let raf = 0;
  let stopped = false;
  let resizeDirty = false;
  let first = true;
  let inLoop = false;
  let lastGrainMs = 0;
  let grainSeed = 1;

  const scheduleNext = () => {
    if (stopped || raf) return;
    raf = requestAnimationFrame(loop);
  };

  // Keep post-engine at the tail of the browser's rAF queue so it always runs
  // AFTER WebGL/2D canvases render in the same vsync frame (0-frame lag).
  const bumpToTail = () => {
    if (stopped || inLoop) return;
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
    raf = requestAnimationFrame(loop);
  };

  const unsubSync = subscribeBloomCanvasEvents({
    onRegister: () => {
      treeDirty = true;
      needBloom = true;
      bumpToTail();
    },
    onDirty: () => {
      needBloom = true;
    },
  });

  const onResize = () => {
    resizeDirty = true;
    needBloom = true;
  };
  window.addEventListener("resize", onResize);

  const loop = (now: number) => {
    raf = 0;
    if (stopped) return;
    inLoop = true;

    if (!document.hidden) {
      // 1. Compositor-only film grain jitter (0 WebGPU, 0 paint, 24fps film cadence)
      if (!reduced.matches && now - lastGrainMs >= 1000 / GRAIN_FPS) {
        lastGrainMs = now;
        grainSeed = pcg32(grainSeed + 1);
        const gx = grainSeed & 127;
        const gy = (grainSeed >>> 8) & 127;
        grainEl.style.transform = `translate3d(-${gx}px, -${gy}px, 0)`;
      }

      // 2. Resize handling
      if (resizeDirty) {
        resizeDirty = false;
        const before = `${vw}x${vh}`;
        measure();
        if (`${vw}x${vh}` !== before) resize();
      }

      // 3. Check if any unregistered canvas exists (always needs refresh when visible)
      const hasUnregisteredCanvas =
        !treeDirty && cachedCanvases.some((c) => !isRegisteredBloomCanvas(c));

      if (needBloom || domDirty || treeDirty || hasDirtyBloomCanvas() || hasUnregisteredCanvas) {
        needBloom = false;
        try {
          runBloomFrame();
        } catch (err) {
          inLoop = false;
          teardown();
          onLost(err instanceof Error ? err.message : String(err));
          return;
        }
        if (first) {
          first = false;
          layer.setAttribute("data-ready", "");
        }
      }
    }

    inLoop = false;
    scheduleNext();
  };

  // Request one initial frame from any already-settled registered canvases
  requestAllBloomCanvasRepaints();
  scheduleNext();

  const teardown = () => {
    stopped = true;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    if (scrollSettleTimer) window.clearTimeout(scrollSettleTimer);
    unsubSync();
    mo.disconnect();
    bodyMo.disconnect();
    window.removeEventListener("resize", onResize);
    window.removeEventListener("scroll", onScroll, { capture: true });
    layer.removeAttribute("data-ready");
  };

  void gpu.lost.then((info) => {
    if (stopped) return;
    teardown();
    onLost(info.message || "device lost");
  });

  return {
    setMode(next) {
      if (next === mode) return;
      mode = next;
      writeLookUniforms();
      treeDirty = true;
      domDirty = true;
      needBloom = true;
      requestAllBloomCanvasRepaints();
    },
    stop() {
      teardown();
      destroyTargets();
      for (const t of allCanvasTextures) t.destroy();
      allCanvasTextures.clear();
      preUniBuf.destroy();
      combUniBuf.destroy();
      lightUniBuf.destroy();
      for (const b of canvasQuadUniBufs) b.destroy();
      gpu.dispose();
    },
  };
}
