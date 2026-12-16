// Direct GPU-to-GPU bright pass for `<canvas data-bloom>` elements (WebGL2 & 2D).
// Draws a positioned textured quad straight into bloom level 0, eliminating the
// Canvas2D drawImage() readback hop while applying the exact same knee/chroma
// prefilter as prefilter.wgsl.
struct CanvasPre {
  // Normalized [0..1] top-left x0, y0 and bottom-right x1, y1 in bloom space
  rect: vec4f,
  knee: vec2f,
  chroma: f32,
  mono: f32,
}
@group(0) @binding(0) var<uniform> cp: CanvasPre;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

struct VsOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
}

@vertex fn vs_main(@builtin(vertex_index) vi: u32) -> VsOut {
  var corners = array<vec2f, 6>(
    vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0),
    vec2f(1.0, 0.0), vec2f(1.0, 1.0), vec2f(0.0, 1.0),
  );
  let u = corners[vi];
  let p = mix(cp.rect.xy, cp.rect.zw, u);
  var out: VsOut;
  out.pos = vec4f(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.0, 1.0);
  out.uv = u;
  return out;
}

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let c = pow(textureSampleLevel(src, samp, uv, 0.0).rgb, vec3f(2.2));
  let luma = dot(c, vec3f(0.2126, 0.7152, 0.0722));
  if (cp.mono > 0.5) {
    return vec4f(vec3f(luma * smoothstep(cp.knee.x, cp.knee.y, luma)), 1.0);
  }
  let hi = max(c.r, max(c.g, c.b));
  let lo = min(c.r, min(c.g, c.b));
  let w = smoothstep(cp.knee.x, cp.knee.y, hi) * mix(cp.chroma, 1.0, smoothstep(0.04, 0.22, hi - lo));
  return vec4f(c * w, 1.0);
}
