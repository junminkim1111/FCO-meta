// 봇 아바타 — bot-avatars (libraries.dev/bots, MIT). 원본은 React 컴포넌트(BotAvatar.tsx)라 엔진만 vendor/bot-avatars/core.js로 묶고
// 그 컴포넌트가 하는 일(캔버스 크기·그리기 루프·포인터)을 DOM으로 옮겼다.
// eye-tracker.js와 같은 함수 모양(setWorking·lookAt·peek·smile·sad·celebrate)이라 쓰는 곳은 import만 바꾼다.
import { Sim, restPose, draw, LIGHT_DEFAULTS, OVERSCAN, RISE, hurry, takeMissed, bakesPending, warmPlastic, stockLights, subscribe, pointer, autoInk, richer, shade, SHAPE_PATHS, botAvatarPresets } from "/static/vendor/bot-avatars/core.js";

const SLEEP_MS = 60000; // 1분 동안 아무 입력이 없으면 존다
const still = () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const lite = () => { try { return localStorage.getItem("fclm-lite") === "1"; } catch { return false; } };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const warmed = new Set();

/* 옵션은 원본 BotAvatar의 props와 같은 이름·기본값이다 (vendor/bot-avatars/README.txt). FCLM 기본은 초록 육각형 털.
   type: 18가지 몸 / path: 직접 그린 몸 윤곽(100×100 SVG path) / shading: fabric·plastic·crisp·smooth·flat
   face: eyes·mouth / hat: none·beret·beanie·party·crown·santa(FCLM이 추가, 빨강. 12월에는 주지 않아도 산타 모자) / glasses: none·round·square·shades
   fur: { length, density, fuzz, clumps, curl, gravity } / jump: { height, time, spin, every, ... } / state: 고정할 상태(미리보기용) */
export function botAvatar({
  size = 64, within, label = "봇 아바타", type = "hexagon", path: customPath, shading = "fabric",
  color = "#2FCB7A", brightness, saturation, ink, face,
  hat = new Date().getMonth() === 11 ? "santa" : "none", glasses = "none", headphones = false, bowTie = false, accessoryColor,
  depth = 0.65, roundness = 1, light, rim, spread, shadow, highlight, fur: furOpt, turn = 1, speed = 1, jump, state,
} = {}) {
  const preset = botAvatarPresets[type] ?? botAvatarPresets.hexagon;
  const fabric = shading === "fabric", material = fabric || shading === "plastic";
  const lit = LIGHT_DEFAULTS[fabric ? "fabric" : "other"];
  const b = brightness ?? preset.brightness ?? 1, sat = saturation ?? preset.saturation ?? 1.5;
  const vivid = clamp(sat, 1.5, 2.5) - 1.5; // 원본과 같은 색 계산
  const body = richer(b === 1 && sat === 1 ? color : shade(color, (clamp(b, 0, 2) - 1) * 0.35, (clamp(sat, 0, 1.5) - 1) * 0.5), vivid);
  const path = new Path2D(customPath || SHAPE_PATHS[type]);
  const typeKey = customPath ? `path:${customPath.length}:${customPath.slice(0, 40)}` : type;
  const FUR = { length: 1, density: 1.6, fuzz: 0.9, clumps: 0.4, curl: 0.7, gravity: 0.9, ...furOpt };
  const lightAt = light ?? lit.light;
  const root = document.createElement("button");
  root.type = "button";
  root.className = "eyt"; // 자리·크기 CSS(.eyt, --eyt-render-size)는 예전 아바타 것을 그대로 쓴다
  root.style.setProperty("--eyt-size", `${size}px`);
  root.setAttribute("aria-label", label);
  const canvas = document.createElement("canvas");
  // 원본처럼 캔버스를 크게 깔고(뛰고 도는 자리) 음수 여백으로 제 크기에 맞춘다
  const box = "var(--eyt-render-size, var(--eyt-size))", side = (OVERSCAN - 1) / 2;
  Object.assign(canvas.style, {
    display: "block", width: `calc(${box} * ${OVERSCAN})`, height: `calc(${box} * ${OVERSCAN})`, pointerEvents: "none",
    margin: `calc(${box} * ${-(side + RISE)}) calc(${box} * ${-side}) calc(${box} * ${-(side - RISE)})`,
    opacity: "0", transition: "opacity .3s ease-out",
  });
  root.append(canvas);

  const cfg = {
    path, face: face ?? preset.face, faceX: preset.faceX, faceY: preset.faceY, faceScale: preset.faceScale,
    color: body, ink: ink ?? autoInk(body), shading, shadow: shadow ?? lit.shadow, highlight: highlight ?? lit.highlight, depth, roundness,
    fur: FUR, vivid, light: lightAt, rim: rim ?? lit.rim, spread: spread ?? lit.spread, typeKey, still: still(), furOnIdle: true,
    whirl: { strength: 0, size: 1, width: 1, length: 1, tilt: 1 },
    wear: { hat, glasses, headphones, bowTie, color: accessoryColor ?? (hat === "santa" ? "#D7263D" : "#27272b"), fabric },
  };
  const sim = new Sim(Math.random(), state || "default");
  sim.setTurn(turn);
  if (jump) sim.setJump(jump);
  let shown = false, lastSize = size;
  const show = () => { if (!shown) { shown = true; canvas.style.opacity = "1"; if (material) hurry(false); } };
  if (material) hurry(true); // 털·광택을 먼저 굽고 다 되면 보인다 (원본처럼 4초가 넘으면 그냥 보인다)
  setTimeout(show, material ? 4000 : 0);
  const warmKey = [shading, typeKey, size, depth, lightAt, Object.values(FUR)].join("|");
  if (material && !warmed.has(warmKey)) { warmed.add(warmKey); warmPlastic(typeKey, path, size * Math.min(2, devicePixelRatio || 1), depth, fabric, FUR, lightAt, stockLights(Math.sin(lightAt * Math.PI / 180), -Math.cos(lightAt * Math.PI / 180))); }

  const paint = (pose) => {
    const px = canvas.clientWidth / OVERSCAN || lastSize;
    if (!px) return;
    lastSize = px;
    const dpr = Math.min(2, devicePixelRatio || 1), want = Math.round(px * OVERSCAN * dpr);
    if (canvas.width !== want) canvas.width = canvas.height = want;
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cfg.dpr = dpr;
    const host = root.closest("[data-theme]")?.dataset.theme;
    cfg.theme = host === "light" || host === "dark" ? host : matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
    takeMissed();
    draw(ctx, px, pose, cfg);
    if (!shown && !takeMissed() && !bakesPending()) show();
  };

  // 기본은 포인터를 본다. 그보다 먼저: 답변 중 칸(focus) > 시무룩(아래) > 입력창(peek)
  let working = false, focus = null, sadUntil = 0, peekEl = null, peekUntil = 0, smileUntil = 0;
  let lastActive = performance.now();
  const toward = (el) => {
    const a = el.getBoundingClientRect(), b = canvas.getBoundingClientRect();
    const dx = a.left + a.width / 2 - (b.left + b.width / 2), dy = a.top + a.height / 2 - (b.top + b.height / 2), d = Math.hypot(dx, dy) || 1;
    sim.setPointer(dx / d, dy / d, 1);
  };
  const tick = (dt) => {
    const now = performance.now();
    sim.setState(state || (working ? "working" : now - lastActive > SLEEP_MS ? "sleeping" : "default"));
    cfg.face = now < smileUntil ? "mouth" : face ?? preset.face; // 웃을 때는 입이 생긴다 (기본 상태의 입은 웃는 입)
    if (working && focus) toward(focus);
    else if (now < sadUntil) sim.setPointer(0, 1, 1);
    else if (now < peekUntil && peekEl) toward(peekEl);
    else if (!working && !Number.isNaN(pointer.x)) {
      const f = ((within && root.closest(within)) || root).getBoundingClientRect();
      const inside = pointer.x >= f.left && pointer.x <= f.right && pointer.y >= f.top && pointer.y <= f.bottom;
      const r = canvas.getBoundingClientRect(), w = r.width / OVERSCAN || 1;
      const dx = (pointer.x - (r.left + r.width / 2)) / w, dy = (pointer.y - (r.top + r.height / 2 + RISE * w)) / w, d = Math.hypot(dx, dy);
      sim.setPointer(dx / Math.max(1, d), dy / Math.max(1, d), inside ? 1 : 0);
    } else sim.setPointer(0, 0, 0);
    sim.update(dt * speed);
    paint(sim.pose);
  };
  if (cfg.still) {
    // 움직임 줄이기: 멈춘 자세를 털·광택이 다 구워질 때까지만 다시 그리고 멈춘다
    const unsub = subscribe(() => { paint(restPose(state || "default")); if (shown) unsub(); });
  }
  else {
    // 경량 모드(사이드바 버튼, "fclm-lite" 이벤트)면 보일 때도 루프를 돌리지 않고 멈춘 자세만 그린다
    let unsub = null, visible = false, rest = null;
    const sync = () => {
      if (visible && !lite() && !unsub) unsub = subscribe(tick);
      else if ((!visible || lite()) && unsub) { unsub(); unsub = null; }
      if (lite() && !rest) { const u = subscribe(() => { paint(restPose(state || "default")); if (shown) { u(); rest = null; } }); rest = u; }
      else if (!lite() && rest) { rest(); rest = null; }
    };
    new IntersectionObserver(([e]) => { visible = e.isIntersecting; sync(); }).observe(root);
    addEventListener("fclm-lite", sync);
  }

  const wake = () => { lastActive = performance.now(); };
  for (const type of ["pointermove", "keydown", "pointerdown", "wheel"]) addEventListener(type, wake, { passive: true });
  root.addEventListener("click", () => { if (!lite()) sim.poke(); }); // 누르면 뛰어올라 한 바퀴 (원본 동작)

  root.setWorking = (on) => { working = on; if (!on) focus = null; wake(); };
  root.lookAt = (el) => { focus = el; };
  root.peek = (el) => { peekEl = el; peekUntil = performance.now() + 1500; wake(); };
  root.sad = () => { sadUntil = performance.now() + 2200; };
  root.smile = () => { smileUntil = performance.now() + 1600; };
  root.celebrate = () => { root.smile(); wake(); if (!cfg.still && !lite()) sim.poke(); };
  return root; // 페이지와 수명이 같아 정리 코드는 두지 않는다 (eye-tracker.js와 같음)
}
