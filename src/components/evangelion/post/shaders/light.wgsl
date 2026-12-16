// The light layer, drawn over the page with mix-blend-mode: screen, so black
// is "no change" and nothing here can darken a label. Runs at half resolution
// and carries only bloom + faint radial colour fringe (Modern). Film grain and
// vignette run on zero-GPU fixed compositor layers so the screen blend only
// updates when bloom actually changes.
struct Light {
  res: vec2f,
  // top of the viewport inside this canvas, and the viewport's height (px)
  view: vec2f,
  gain: f32,
  fringe: f32,
  mono: f32,
  pad: f32,
}
@group(0) @binding(0) var<uniform> light: Light;
@group(0) @binding(1) var bloom: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  var c: vec3f;
  if (light.fringe > 0.0 && light.mono < 0.5) {
    let centre = vec2f(0.5, (light.view.x + light.view.y * 0.5) / light.res.y);
    let d = (uv - centre) * vec2f(1.0, light.res.y / light.res.x);
    let off = d * length(d) * light.fringe * vec2f(1.0, light.res.x / light.res.y);
    c = vec3f(
      textureSampleLevel(bloom, samp, uv + off, 0.0).r,
      textureSampleLevel(bloom, samp, uv, 0.0).g,
      textureSampleLevel(bloom, samp, uv - off, 0.0).b,
    );
  } else {
    c = textureSampleLevel(bloom, samp, uv, 0.0).rgb;
  }
  c = c * light.gain;
  if (light.mono > 0.5) {
    c = vec3f(dot(c, vec3f(0.2126, 0.7152, 0.0722)));
  }
  // soft shoulder, then to the sRGB the page is blended in
  c = pow(vec3f(1.0) - exp(-c), vec3f(1.0 / 2.2));
  return vec4f(c, 1.0);
}
