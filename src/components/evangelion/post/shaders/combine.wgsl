// Sums the bloom pyramid back into one half-res glow: a tight core around
// each mark and a short, quickly falling halo, the way a panel's light bleeds
// into the dark glass around it. Uses hardware-bilinear 4-tap tent filtering
// (reproducing the 9-tap tent kernel at 2.25x fewer fetches) and single
// bilinear taps on the already-soft wide mips (14 taps total vs 45).
struct Combine {
  weights: vec4f,
  wide: f32,
  pad0: f32,
  pad1: f32,
  pad2: f32,
}
@group(0) @binding(0) var<uniform> comb: Combine;
@group(0) @binding(1) var b0: texture_2d<f32>;
@group(0) @binding(2) var b1: texture_2d<f32>;
@group(0) @binding(3) var b2: texture_2d<f32>;
@group(0) @binding(4) var b3: texture_2d<f32>;
@group(0) @binding(5) var b4: texture_2d<f32>;
@group(0) @binding(6) var samp: sampler;

fn tent4(t: texture_2d<f32>, uv: vec2f) -> vec3f {
  let h = 0.5 / vec2f(textureDimensions(t));
  return (
    textureSampleLevel(t, samp, uv + vec2f(-h.x, -h.y), 0.0).rgb +
    textureSampleLevel(t, samp, uv + vec2f( h.x, -h.y), 0.0).rgb +
    textureSampleLevel(t, samp, uv + vec2f(-h.x,  h.y), 0.0).rgb +
    textureSampleLevel(t, samp, uv + vec2f( h.x,  h.y), 0.0).rgb
  ) * 0.25;
}

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let w = comb.weights;
  let c =
    tent4(b0, uv) * w.x +
    tent4(b1, uv) * w.y +
    tent4(b2, uv) * w.z +
    textureSampleLevel(b3, samp, uv, 0.0).rgb * w.w +
    textureSampleLevel(b4, samp, uv, 0.0).rgb * comb.wide;
  return vec4f(c, 1.0);
}
