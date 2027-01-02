// 디더링 물결 배경 (React Bits "Dither" 참고, three.js 없이 WebGL 한 장).
// 캔버스를 pixel 배 작게 그리고 CSS로 키워(pixelated) 한 조각 = 한 픽셀. 멈추는 함수를 돌려준다.
const FRAG = `
precision mediump float;
uniform vec2 res; uniform float time; uniform vec2 mouse; uniform vec3 color;
vec2 fade(vec2 t) { return t * t * t * (t * (t * 6.0 - 15.0) + 10.0); }
vec4 perm(vec4 x) { return mod(((x * 34.0) + 1.0) * x, 289.0); }
float cnoise(vec2 P) {
  vec4 Pi = floor(P.xyxy) + vec4(0.0, 0.0, 1.0, 1.0), Pf = fract(P.xyxy) - vec4(0.0, 0.0, 1.0, 1.0);
  Pi = mod(Pi, 289.0);
  vec4 i = perm(perm(Pi.xzxz) + Pi.yyww);
  vec4 gx = 2.0 * fract(i * 0.0243902439) - 1.0, gy = abs(gx) - 0.5;
  gx -= floor(gx + 0.5);
  vec2 g00 = vec2(gx.x, gy.x), g10 = vec2(gx.y, gy.y), g01 = vec2(gx.z, gy.z), g11 = vec2(gx.w, gy.w);
  vec4 n = 1.79284291400159 - 0.85373472095314 * vec4(dot(g00, g00), dot(g01, g01), dot(g10, g10), dot(g11, g11));
  g00 *= n.x; g01 *= n.y; g10 *= n.z; g11 *= n.w;
  vec2 f = fade(Pf.xy);
  vec2 x = mix(vec2(dot(g00, Pf.xy), dot(g01, Pf.xw)), vec2(dot(g10, Pf.zy), dot(g11, Pf.zw)), f.x);
  return 2.3 * mix(x.x, x.y, f.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 1.0;
  for (int i = 0; i < 4; i++) { v += a * abs(cnoise(p)); p *= 3.0; a *= 0.3; }
  return v;
}
float bayer2(vec2 a) { a = floor(a); return fract(a.x / 2.0 + a.y * a.y * 0.75); }
float bayer4(vec2 a) { return bayer2(0.5 * a) * 0.25 + bayer2(a); }
float bayer8(vec2 a) { return bayer4(0.5 * a) * 0.25 + bayer2(a); }
float box(vec2 p, vec2 b) { vec2 d = abs(p) - b; return abs(length(max(d, 0.0)) + min(max(d.x, d.y), 0.0)); }   // 네모 테두리까지 거리
float pitch(vec2 p, float a) {   // 경기장 선 (터치라인·하프라인·센터서클·페널티/골 박스). 가로로 넓은 칸이면 눕힌다
  if (a > 1.0) { p = p.yx / a; a = 1.0 / a; }
  float hw = 0.5 * a - 0.07, hh = 0.44, end = sign(p.y) * hh;
  float d = box(p, vec2(hw, hh));
  d = min(d, max(abs(p.y), abs(p.x) - hw));
  d = min(d, abs(length(p) - 0.12));
  d = min(d, box(p - vec2(0.0, end - sign(p.y) * 0.085), vec2(0.21, 0.085)));
  d = min(d, box(p - vec2(0.0, end - sign(p.y) * 0.03), vec2(0.09, 0.03)));
  return d;
}
void main() {
  float a = res.x / res.y;
  vec2 uv = gl_FragCoord.xy / res - 0.5;
  uv.x *= a;
  vec2 p = uv * 2.0;
  float f = fbm(p + fbm(p - time * 0.05));
  vec2 m = mouse - 0.5; m.x *= a;
  f -= 0.4 * (1.0 - smoothstep(0.0, 0.15, length(uv - m)));   // 커서 바로 주변만 물결이 비어 보인다
  float stripe = step(0.5, fract(uv.y * 5.5));                 // 잔디 깎은 줄무늬
  vec2 wob = 0.008 * vec2(cnoise(uv * 3.0), cnoise(uv * 3.0 + 7.0));   // 손으로 그린 듯 살짝 삐뚤게
  float line = exp(-0.45 * pitch(uv + wob, a) * max(res.x, res.y));           // 선이 옆으로 번지게 (멀수록 옅어짐)
  vec3 c = color * (0.25 + 0.08 * stripe + 0.55 * f) + 0.2 * line;
  c *= 1.0 - 0.6 * smoothstep(0.2, 0.5, abs(uv.y));             // 글자가 놓이는 위아래는 어둡게
  c = clamp(c + (bayer8(gl_FragCoord.xy) - 0.25) * 0.25 - 0.2, 0.0, 1.0);
  gl_FragColor = vec4(floor(c * 3.0 + 0.5) / 3.0, 1.0);   // 4단계로 끊어 디더 무늬
}`;

export function mountDither(canvas, { color = [0.3, 0.55, 0.38], pixel = 3 } = {}) {
  const gl = canvas.getContext("webgl", { antialias: false });
  if (!gl) return () => {};
  const shader = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const prog = gl.createProgram();
  gl.attachShader(prog, shader(gl.VERTEX_SHADER, "attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }"));
  gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return () => {};
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const u = (name) => gl.getUniformLocation(prog, name);
  gl.uniform3fv(u("color"), color);

  const mouse = [-9, -9];
  const onMove = (e) => {
    const r = canvas.getBoundingClientRect();
    mouse[0] = (e.clientX - r.left) / r.width;
    mouse[1] = 1 - (e.clientY - r.top) / r.height;
  };
  const onLeave = () => { mouse[0] = mouse[1] = -9; };
  const isLite = () => document.documentElement.hasAttribute("data-lite");
  const lite = isLite();

  const t0 = performance.now();
  const draw = () => {
    const w = Math.max(1, Math.round(canvas.clientWidth / pixel)), h = Math.max(1, Math.round(canvas.clientHeight / pixel));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; gl.viewport(0, 0, w, h); }
    gl.uniform2f(u("res"), w, h);
    gl.uniform1f(u("time"), (performance.now() - t0) / 1000);
    gl.uniform2f(u("mouse"), mouse[0], mouse[1]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  let raf = 0;
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches || lite;
  const loop = () => { draw(); if (!still && !isLite()) raf = requestAnimationFrame(loop); };
  const onLite = () => {
    if (!isLite()) return;
    cancelAnimationFrame(raf);
    raf = 0;
    canvas.parentElement.removeEventListener("pointermove", onMove);
    canvas.parentElement.removeEventListener("pointerleave", onLeave);
    canvas.parentElement.removeEventListener("pointermove", draw);
  };
  if (!lite) {
    canvas.parentElement.addEventListener("pointermove", onMove);
    canvas.parentElement.addEventListener("pointerleave", onLeave);
    if (still) canvas.parentElement.addEventListener("pointermove", draw);
  }
  window.addEventListener("fclm-lite", onLite);
  loop();
  return () => {
    cancelAnimationFrame(raf);
    window.removeEventListener("fclm-lite", onLite);
    canvas.parentElement.removeEventListener("pointermove", onMove);
    canvas.parentElement.removeEventListener("pointerleave", onLeave);
    canvas.parentElement.removeEventListener("pointermove", draw);
  };
}
