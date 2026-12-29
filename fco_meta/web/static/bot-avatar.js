// 봇 아바타 — bot-avatars (libraries.dev/bots, MIT). 원본은 React 컴포넌트(BotAvatar.tsx)라 엔진만 vendor/bot-avatars/core.js로 묶고
// 그 컴포넌트가 하는 일(캔버스 크기·그리기 루프·포인터)을 DOM으로 옮겼다.
// eye-tracker.js와 같은 함수 모양(setWorking·lookAt·peek·smile·sad·celebrate)이라 쓰는 곳은 import만 바꾼다.
import { Sim, restPose, draw, LIGHT_DEFAULTS, OVERSCAN, RISE, hurry, takeMissed, bakesPending, warmPlastic, stockLights, subscribe, pointer, autoInk, richer, shade, SHAPE_PATHS, botAvatarPresets } from "/static/vendor/bot-avatars/core.js";

const SLEEP_MS = 60000; // 1분 동안 아무 입력이 없으면 존다
const still = () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const lite = () => { try { return localStorage.getItem("fclm-lite") === "1"; } catch { return false; } };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const warmed = new Set();

/* 답변 중 소품 (FCLM이 추가): setWorking(true, 종류)면 뛰는 대신 이 동작을 한다. think 생각 풍선 · search 돋보기 · laptop 노트북
   pointer: 눈·고개가 갈 곳, pose: 몸 자세, draw: 몸 위에 그리는 소품. 좌표는 몸 한가운데가 (0, 0)이고 몸이 100×100 */
const HOLD_MS = 900; // 도구가 순식간에 끝나도 소품이 깜빡이지 않게 한 동작을 이만큼은 보여 준다
const lensAt = (t) => [Math.sin(t * 1.9) * 21, 1 + Math.sin(t * 3.8) * 5];
const rounded = (c, x, y, w, h, r) => { c.beginPath(); c.roundRect(x, y, w, h, r); };
// 노트북 뚜껑의 사과 로고 (simple-icons의 24×24 path)
const APPLE = new Path2D("M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701");
const ACTS = {
  think: {
    pointer: (t) => [0.75 + Math.sin(t * 0.9) * 0.15, -0.9],
    pose: (p, t) => { p.roll += 0.13 + Math.sin(t * 1.6) * 0.03; },
    origin: [44, -34],
    draw(c, t) {
      c.fillStyle = "#fff"; c.strokeStyle = "rgba(20, 24, 40, .22)"; c.lineWidth = 2;
      for (const [x, y, r] of [[42, -30, 4], [50, -40, 6]]) { c.beginPath(); c.arc(x, y, r, 0, 7); c.fill(); c.stroke(); }
      rounded(c, 40, -76, 52, 29, 14.5); c.fill(); c.stroke();
      for (let i = 0; i < 3; i++) {
        const up = Math.max(0, Math.sin(t * 5 - i * 0.9));
        c.fillStyle = `rgba(38, 44, 66, ${0.4 + 0.6 * up})`;
        c.beginPath(); c.arc(54 + i * 12, -61.5 - up * 4, 4, 0, 7); c.fill();
      }
    },
  },
  search: {
    pointer: (t) => { const [x, y] = lensAt(t); return [x / 24, y / 24]; },
    origin: [0, 0],
    draw(c, t, canvas, px, dpr) {
      const [x, y] = lensAt(t), R = 23, zoom = 1.5, u = px / 100;
      c.lineCap = "round";
      for (const [w, color] of [[12, "#8a5a1c"], [8, "#f0a93a"]]) {
        c.strokeStyle = color; c.lineWidth = w;
        c.beginPath(); c.moveTo(x + R * 0.8, y + R * 0.8); c.lineTo(x + R * 1.55, y + R * 1.55); c.stroke();
      }
      // 렌즈 안: 방금 그린 몸을 그대로 키워 눈이 커 보인다
      const r = R / zoom, sx = (px * OVERSCAN / 2 + (x - r) * u) * dpr, sy = (px * (OVERSCAN / 2 + RISE) + (y - r) * u) * dpr;
      c.save(); c.beginPath(); c.arc(x, y, R, 0, 7); c.clip();
      c.drawImage(canvas, sx, sy, 2 * r * u * dpr, 2 * r * u * dpr, x - R, y - R, 2 * R, 2 * R);
      c.fillStyle = "rgba(214, 240, 255, .2)"; c.fillRect(x - R, y - R, 2 * R, 2 * R);
      c.restore();
      for (const [w, color] of [[8, "#3a4258"], [4.5, "#eef2f8"]]) { c.strokeStyle = color; c.lineWidth = w; c.beginPath(); c.arc(x, y, R, 0, 7); c.stroke(); }
      c.strokeStyle = "rgba(255, 255, 255, .85)"; c.lineWidth = 3;
      c.beginPath(); c.arc(x, y, R * 0.68, Math.PI * 1.08, Math.PI * 1.42); c.stroke();
    },
  },
  laptop: {
    pointer: (t) => [((t * 0.55) % 1) * 1.1 - 0.55, 0.55], // 화면을 왼쪽에서 오른쪽으로 읽고 다음 줄로
    pose: (p, t) => { p.y -= 9 + Math.abs(Math.sin(t * 9)) * 1.6; },
    origin: [0, 38],
    draw(c, t) {
      const glow = c.createRadialGradient(0, 10, 2, 0, 10, 36);
      glow.addColorStop(0, `rgba(205, 235, 255, ${0.5 + Math.sin(t * 3) * 0.08})`); glow.addColorStop(1, "rgba(205, 235, 255, 0)");
      c.fillStyle = glow; c.fillRect(-36, -26, 72, 36);
      // 맥북: 은색 알루미늄 뚜껑 + 사과. 이름표가 아래를 가려 사과는 보이는 부분의 가운데에 둔다
      const lid = c.createLinearGradient(-36, 6, 36, 42);
      lid.addColorStop(0, "#f4f5f7"); lid.addColorStop(0.5, "#d9dce1"); lid.addColorStop(1, "#b9bdc5");
      c.strokeStyle = "#7d828c"; c.lineWidth = 1.5;
      c.fillStyle = lid; rounded(c, -36, 6, 72, 36, 5); c.fill(); c.stroke();
      c.fillStyle = "#c4c8cf"; rounded(c, -43, 40, 86, 5, 2.5); c.fill(); c.stroke();
      c.translate(-8.4, 11.5); c.scale(0.7, 0.7);
      c.fillStyle = "#4a4e57"; c.fill(APPLE);
    },
  },
};
const popped = (k) => 1 + 2.7 * (k - 1) ** 3 + 1.7 * (k - 1) ** 2; // 살짝 넘쳤다 제자리로 (easeOutBack)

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

  let act = null, held = null, heldAt = 0, grown = 0, clock = 0; // act: 시킨 동작, held: 지금 들고 있는 소품, grown: 소품이 나온 정도 0~1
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
    if (held && grown > 0) {
      const { origin: [x, y], draw: prop } = ACTS[held], k = popped(grown);
      ctx.save();
      ctx.translate(px * OVERSCAN / 2, px * (OVERSCAN / 2 + RISE));
      ctx.scale(px / 100, px / 100);
      ctx.translate(x, y); ctx.scale(k, k); ctx.translate(-x, -y);
      prop(ctx, clock, canvas, px, dpr);
      ctx.restore();
    }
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
    const want = working ? act : null;
    clock += dt;
    if (want !== held && (!held || !want || now - heldAt > HOLD_MS)) { // 들고 있던 것을 넣고 나서 다음 것을 꺼낸다
      grown = held ? Math.max(0, grown - dt / 0.12) : 0;
      if (!grown) { held = want; heldAt = now; }
    } else if (held) grown = Math.min(1, grown + dt / 0.28);
    sim.setState(state || (want ? "default" : working ? "working" : now - lastActive > SLEEP_MS ? "sleeping" : "default"));
    cfg.face = now < smileUntil ? "mouth" : face ?? preset.face; // 웃을 때는 입이 생긴다 (기본 상태의 입은 웃는 입)
    if (working && held) sim.setPointer(...ACTS[held].pointer(clock), 1);
    else if (working && focus) toward(focus);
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
    if (working && held) ACTS[held].pose?.(sim.pose, clock);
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
      if (lite()) held = null; // 답변 중에 경량 모드를 켜면 소품이 굳은 채 남지 않게
      if (lite() && !rest) { const u = subscribe(() => { paint(restPose(state || "default")); if (shown) { u(); rest = null; } }); rest = u; }
      else if (!lite() && rest) { rest(); rest = null; }
    };
    new IntersectionObserver(([e]) => { visible = e.isIntersecting; sync(); }).observe(root);
    addEventListener("fclm-lite", sync);
  }

  const wake = () => { lastActive = performance.now(); };
  for (const type of ["pointermove", "keydown", "pointerdown", "wheel"]) addEventListener(type, wake, { passive: true });
  root.addEventListener("click", () => { if (!lite()) sim.poke(); }); // 누르면 뛰어올라 한 바퀴 (원본 동작)

  root.setWorking = (on, kind = null) => { // kind(ACTS의 이름)를 주면 뛰는 대신 그 동작을 한다
    working = on; act = kind;
    sim.setJump({ every: on && kind ? 0 : jump?.every ?? 8 }); // 소품을 든 동안은 가끔 도는 공중제비도 쉰다 (8은 엔진 기본값)
    if (!on) focus = null;
    wake();
  };
  root.lookAt = (el) => { focus = el; };
  root.peek = (el) => { peekEl = el; peekUntil = performance.now() + 1500; wake(); };
  root.sad = () => { sadUntil = performance.now() + 2200; };
  root.smile = () => { smileUntil = performance.now() + 1600; };
  root.celebrate = () => { root.smile(); wake(); if (!cfg.still && !lite()) sim.poke(); };
  return root; // 페이지와 수명이 같아 정리 코드는 두지 않는다 (eye-tracker.js와 같음)
}
