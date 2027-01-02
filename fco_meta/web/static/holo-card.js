// 홀로그램 카드 (React Bits "HoloCard"를 의존성 없는 ES 모듈로 옮김, MIT + Commons Clause).
// 무늬는 쓰는 무지개만 가져왔고, 카드가 여러 장이어도 WebGL 화면 하나로 그려 각 카드 캔버스에 복사한다.
const VERTEX = `#version 300 es
in vec2 position;
void main() {
  gl_Position = vec4(position, 0.0, 1.0);
}
`;

const FRAGMENT = `#version 300 es
precision highp float;

uniform sampler2D uArt;
uniform vec2 uSize;
uniform float uAspect;
uniform vec2 uTilt;
uniform vec2 uLight;
uniform float uDistance;
uniform float uIntensity;
uniform float uGlare;

out vec4 outColor;

const float TAU = 6.28318530718;

float hash(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

vec3 hue(float t) {
  t = abs(fract(t * 0.5) * 2.0 - 1.0);
  vec3 c = mix(vec3(0.1, 0.25, 1.0), vec3(0.0, 0.85, 1.0), smoothstep(0.0, 0.25, t));
  c = mix(c, vec3(0.25, 1.0, 0.2), smoothstep(0.25, 0.45, t));
  c = mix(c, vec3(1.0, 0.92, 0.05), smoothstep(0.45, 0.65, t));
  c = mix(c, vec3(1.0, 0.45, 0.05), smoothstep(0.65, 0.85, t));
  return mix(c, vec3(0.95, 0.12, 0.3), smoothstep(0.85, 1.0, t));
}

void main() {
  vec2 uv = vec2(gl_FragCoord.x / uSize.x, 1.0 - gl_FragCoord.y / uSize.y);
  vec2 p = vec2(uv.x, uv.y * uAspect);
  vec2 center = vec2(0.5, 0.5 * uAspect);
  vec4 sampled = texture(uArt, uv);
  float alpha = sampled.a;
  if (alpha <= 0.0) {
    outColor = vec4(0.0);
    return;
  }
  vec3 art = pow(sampled.rgb, vec3(2.2));

  mat3 rx = mat3(1.0, 0.0, 0.0, 0.0, cos(uTilt.x), sin(uTilt.x), 0.0, -sin(uTilt.x), cos(uTilt.x));
  mat3 ry = mat3(cos(uTilt.y), 0.0, -sin(uTilt.y), 0.0, 1.0, 0.0, sin(uTilt.y), 0.0, cos(uTilt.y));
  mat3 turn = rx * ry;
  vec3 world = turn * vec3(p - center, 0.0);
  vec3 view = normalize(transpose(turn) * (vec3(0.0, 0.0, uDistance) - world));
  vec3 lamp = vec3((uLight - 0.5) * vec2(1.1, 1.1 * uAspect), 0.9);
  vec3 light = normalize(transpose(turn) * (lamp - world));
  vec3 halfway = normalize(light + view);
  vec2 sweep = light.xy + view.xy;
  float sheen = pow(max(halfway.z, 0.0), 10.0);
  float shine = pow(max(halfway.z, 0.0), 80.0);

  float mask = 0.86 + 0.14 * hash(floor(p * 700.0));
  float phase = dot(sweep, vec2(0.8, 0.6)) * 2.2;
  vec3 foil = hue(phase) * (1.15 + 0.3 * sheen);
  float tilted = smoothstep(0.02, 0.21, length(sin(uTilt)));
  float awake = mix(0.2, 1.0, tilted);
  float strength = uIntensity * mask * awake * smoothstep(0.6, 1.0, alpha); // 틀 바깥의 반투명 그림자는 빛나지 않게
  float band = 0.25 + 0.75 * smoothstep(0.3, 0.95, 0.5 + 0.5 * cos(phase * TAU * 0.5 + 1.3));
  vec3 color = 1.0 - (1.0 - art) * (1.0 - clamp(foil * 0.45 * band * strength, 0.0, 1.0));
  color += vec3(sheen * 0.07 + shine * 0.3) * uGlare;
  color = pow(clamp(color, 0.0, 1.0), vec3(1.0 / 2.2));
  outColor = vec4(color * alpha, alpha);
}
`;

const PERSPECTIVE = 1100, TILT = 14, HOVER = 1.04, INTENSITY = .85, GLARE = .5;
const clamp = (v) => Math.min(1, Math.max(0, v));

function program(gl) {
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s);
  }
  gl.bindAttribLocation(p, 0, "position");
  gl.linkProgram(p);
  return gl.getProgramParameter(p, gl.LINK_STATUS) ? p : null;
}

// holoStage() → { add({ host, tilt, canvas, art }), clear(), stop() }
// host: 포인터를 받는 요소, tilt: 기울일 요소, canvas: 보이는 2D 캔버스, art: 카드 그림 캔버스(다른 도메인 그림이 섞이면 안 됨).
// WebGL2가 없으면 host에 .no-gl을 붙인다 (CSS 빛으로 대신).
// still: 움직이지 않는 홀로그램 한 장만 그린다
export function holoStage(still = false) {
  const lite = document.documentElement.hasAttribute("data-lite");
  const reduce = still || lite || matchMedia("(prefers-reduced-motion: reduce)").matches;
  const view = document.createElement("canvas");
  const gl = lite ? null : view.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false });
  const prog = gl && program(gl), u = {};
  if (prog) {
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    for (const k of ["uSize", "uAspect", "uTilt", "uLight", "uDistance", "uIntensity", "uGlare"]) u[k] = gl.getUniformLocation(prog, k);
    gl.uniform1f(u.uIntensity, INTENSITY); gl.uniform1f(u.uGlare, GLARE);
  }
  let items = [], raf = 0, last = 0;

  function texture(art) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, art);
    return t;
  }

  function draw(it) {
    const { width: w, height: h } = it.canvas, s = it.s;
    if (view.width !== w || view.height !== h) { view.width = w; view.height = h; }
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindTexture(gl.TEXTURE_2D, it.tex);
    gl.uniform2f(u.uSize, w, h); gl.uniform1f(u.uAspect, h / w);
    gl.uniform2f(u.uTilt, s.x[0] * Math.PI / 180, s.y[0] * Math.PI / 180);
    gl.uniform2f(u.uLight, s.lx[0], s.ly[0]);
    gl.uniform1f(u.uDistance, PERSPECTIVE / Math.max(1, it.canvas.clientWidth));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const g = it.canvas.getContext("2d");
    g.clearRect(0, 0, w, h); g.drawImage(view, 0, 0);
  }

  // 값마다 [지금 값, 속도]를 들고 목표로 튕기며 따라간다
  const spring = (v, to, k, d, dt) => { v[1] += ((to - v[0]) * k - v[1] * d) * dt; v[0] += v[1] * dt; };

  function tick(now) {
    raf = requestAnimationFrame(tick);
    const dt = Math.min(1 / 30, (now - last) / 1000), steps = Math.max(1, Math.ceil(dt * 240)); last = now;
    for (const it of items) {
      const { s, ptr } = it, t = (it.clock += dt);
      // 손대지 않으면 천천히 살랑이고, 포인터가 올라오면 따라 기운다
      const to = ptr
        ? [(.5 - ptr.y) * 2 * TILT, (ptr.x - .5) * 2 * TILT, ptr.x, ptr.y, HOVER]
        : [Math.sin(t * .7) * TILT * .28, Math.sin(t * .53 + 1.2) * TILT * .4, .5 + Math.sin(t * .41) * .42, .38 + Math.sin(t * .33 + .6) * .3, 1];
      for (let i = 0; i < steps; i++) {
        const h = dt / steps;
        spring(s.x, to[0], 150, 16, h); spring(s.y, to[1], 150, 16, h);
        spring(s.lx, to[2], 220, 30, h); spring(s.ly, to[3], 220, 30, h);
        spring(s.lift, to[4], 320, 30, h);
      }
      it.tilt.style.transform = `perspective(${PERSPECTIVE}px) scale(${s.lift[0]}) rotateX(${s.x[0]}deg) rotateY(${s.y[0]}deg)`;
      if (prog) draw(it);
    }
  }

  return {
    add({ host, tilt, canvas, art }) {
      const it = { tilt, canvas, ptr: null, clock: Math.random() * 40,
        s: { x: [4, 0], y: [-7, 0], lx: [.36, 0], ly: [.26, 0], lift: [1, 0] } };
      if (prog) it.tex = texture(art);
      else { host.classList.add("no-gl"); canvas.getContext("2d").drawImage(art, 0, 0); }
      if (reduce) { if (prog) draw(it); return; } // 멈춘 홀로그램 한 장
      const track = (e) => { const r = host.getBoundingClientRect(); it.ptr = { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) }; };
      for (const type of ["pointerenter", "pointermove", "pointerdown"]) host.addEventListener(type, track);
      for (const type of ["pointerleave", "pointercancel"]) host.addEventListener(type, () => { it.ptr = null; });
      items.push(it);
      if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick); }
    },
    clear() { for (const it of items) if (it.tex) gl.deleteTexture(it.tex); items = []; cancelAnimationFrame(raf); raf = 0; },
    stop() { this.clear(); gl?.getExtension("WEBGL_lose_context")?.loseContext(); },
  };
}
