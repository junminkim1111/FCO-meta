// Eye tracker — Bencho (bencho.dev), MIT licence: bencho.dev/licence.
// 원본은 React 컴포넌트(EyeTracker.tsx, export Watcher)다. 이 사이트는 React·빌드 없이 ES 모듈만 쓰므로
// 같은 계산을 DOM으로 옮겼다. 주석은 원본 그대로(왜 그 숫자인지가 거기 있다). 옮기면서 바뀐 곳은 "FCLM:"으로 표시.
// 쓰는 곳: 챗봇 칸 제목의 봇 아바타 (web-ui.js)

/* ══ Eye tracker ═══════════════════════════════════════════
   A ball with two eyes that watches your cursor, wherever it is
   on the page.

   ── THE EYES ARE ON THE BALL, NOT IN FRONT OF IT ───────────
   The easy version slides two shapes toward the pointer, and it
   reads as stickers on a disc. Here each eye is a point on the
   sphere's surface: looking left turns the ball, so an eye
   travels along the curve, and the one heading for the rim
   moves less and narrows as it turns away from you while the
   other swings wide. That foreshortening is the whole trick —
   it is what makes a flat circle read as something round.

   One turn (yaw and pitch) is the state, sprung toward where
   the pointer is; both eyes are read off it, so they can never
   disagree. It relaxes back to facing you when the pointer
   leaves the window, and it blinks on its own now and then.

   Written straight to the DOM every frame, never through state:
   a pointer move is not a render. */

/* ── inlined from lab/spring ──────────────────────── */
/* ── one spring, for everything that settles ───────────────
   The maths was already on this bench twice, copied by hand:
   Humidity's wheel and Brightness's column both accumulate
   velocity toward a target, damp it, and snap when both the
   delta and the velocity fall under 0.02. Two copies is a
   coincidence; five would be a policy, so it comes out here
   before the elastic blocks are written against it.

   The two shipped copies are deliberately NOT refactored onto
   this. They work, they are tuned, and rewriting the innards
   of two live components to prove a point about duplication
   is how a good afternoon becomes a bad one. This is the one
   new code uses.

   Frames, not milliseconds. `dt` is expressed in sixtieths of
   a second and the damping is RAISED to it rather than
   multiplied by it, so a dropped frame decays the same amount
   of energy as the two frames it replaced. Multiplying is the
   version that makes a spring behave differently on a busy
   page, which is the hardest kind of bug to see.

   The loop parks itself the moment the value has settled.
   CLAUDE.md is not complimentary about the one permanent
   requestAnimationFrame already on this bench and there is no
   case for five more. */

/* Read once, the way the wheel and the pill nav do. A
   preference, not a live input. */
const stillness = () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

const R = 50; /* the ball's radius, in the 100-unit viewBox */

/* ── the eyes: a style, and where they rest ─────────────────
   Every style is two rounded rectangles, the same size as each
   other — the difference between styles is only their width,
   height and corner — so they all ride the same sphere and
   blink the same way. Any difference in SIZE between the two is
   depth, worked out from the turn, never drawn in.

   The face goes where you are: straight on, centred and level
   when you are on top of it, and it comes back to centre when
   the pointer leaves the window. */
const STYLES = {
  Slant: { w: 9, h: 15, r: 4.5 },
  Dots: { w: 11, h: 11, r: 5.5 },
  Squares: { w: 12, h: 12, r: 3.5 },
};
/* half the gap between the eyes, as a fraction of the radius */
const GAP = 0.19;
/* how far a look to a corner tilts the pair, in degrees at the
   rim — a glance up and right leans them back, like the logo */
const TILT = 64;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/* ── it talks back when you poke it ─────────────────────────
   A press on the toy (never on the mark) opens a little chat
   bubble off its lower right — the pet's bubble, same shape and
   tints — types one short line into it a letter at a time,
   holds it to be read, and folds it away. Never the same line
   twice running. */
// FCLM: 사이트가 한국어라 말풍선 문구도 한국어로
const LINES = [
  "안녕하세요!",
  "콕.",
  "간지러워요.",
  "보고 있어요.",
  "그만 찌르세요.",
  "또요? 좋아요.",
  "찾았다!",
  "무엇이든 물어보세요.",
];
const TINTS = ["#3b5bff", "#179c52", "#e0307f"];
const KEY_MS = 38;
const HOLD_MS = 1500;

/* ── the body, in three shapes ──────────────────────────────
   The eyes are worked out on a sphere whatever the body is, so
   the turn reads the same on all three; the body is only the
   outline they are clipped to. The cube is a soft square, the
   pill lies on its side — both keep the eyes' resting spot
   inside them. */
// FCLM: 모양이 바뀔 때의 morph(반지름 측정·보간)는 뺐다 — 아바타는 모양이 바뀌지 않는다
const SHAPES = {
  Ball: "M50 0 A50 50 0 1 1 49.99 0 Z",
  /* a smaller circle, the same area as the hexagon, for the mark
     that changes between the two */
  Circle: "M50 7 A43 43 0 1 1 49.99 7 Z",
  Cube: "M30 6 H70 A24 24 0 0 1 94 30 V70 A24 24 0 0 1 70 94 H30 A24 24 0 0 1 6 70 V30 A24 24 0 0 1 30 6 Z",
  Pill: "M34 17 H66 A33 33 0 0 1 66 83 H34 A33 33 0 0 1 34 17 Z",
  /* six sides with softened corners: stood on a point, and lying
     on a flat side */
  Hexagon: "M59.53 8.50 L81.18 21.00 Q90.70 26.50 90.70 37.50 L90.70 62.50 Q90.70 73.50 81.18 79.00 L59.53 91.50 Q50.00 97.00 40.47 91.50 L18.82 79.00 Q9.30 73.50 9.30 62.50 L9.30 37.50 Q9.30 26.50 18.82 21.00 L40.47 8.50 Q50.00 3.00 59.53 8.50 Z",
  "Hex flat": "M91.50 59.53 L79.00 81.18 Q73.50 90.70 62.50 90.70 L37.50 90.70 Q26.50 90.70 21.00 81.18 L8.50 59.53 Q3.00 50.00 8.50 40.47 L21.00 18.82 Q26.50 9.30 37.50 9.30 L62.50 9.30 Q73.50 9.30 79.00 18.82 L91.50 40.47 Q97.00 50.00 91.50 59.53 Z",
};

const NS = "http://www.w3.org/2000/svg";
let clips = 0; // FCLM: React useId 대신 (clipPath id가 겹치지 않게)

export function eyeTracker({
  /* how far the ball turns toward the pointer, 0..100 */
  follow = 60,
  /* how much the turn overshoots and settles, 0..100 */
  bounce = 30,
  size = 100,
  shape = "Cube",
  eyes: look = "Slant",
  /* the eyes' size against the body; a small mark wants them
     bigger than a big one does to read at all */
  eyeScale = 1,
  /* the eyes' width on its own, for a thinner or fuller stroke */
  eyeWidth = 1,
  /* how round the eyes' corners are, 1 fully round; below 1 they
     start to square off */
  eyeRound = 1,
  /* the eyes' height on its own */
  eyeHeight = 1,
  /* a mark rather than a toy: it ignores the pointer, looks
     straight ahead, glances somewhere every five seconds and
     blinks every two */
  idle = false,
  /* the box it watches inside, as a selector; left unset it is the
     card, stage or board it sits in */
  within,
  label = "A ball with two eyes that follows the cursor",
} = {}) {
  const still = stillness();
  const base = STYLES[look] ?? STYLES.Slant;
  const eye = {
    w: base.w * eyeScale * eyeWidth,
    h: base.h * eyeScale * eyeHeight,
    r: base.r * eyeScale * eyeWidth * eyeRound,
  };
  const s = clamp(size, 16, 180);
  const clip = `eyt-clip-${++clips}`;

  const root = document.createElement("div");
  root.className = "eyt";
  root.style.setProperty("--eyt-size", `${s}px`);
  root.setAttribute("role", "img");
  root.setAttribute("aria-label", label);
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("class", "eyt-ball");
  svg.setAttribute("viewBox", "0 0 100 100");
  const d = SHAPES[shape] ?? SHAPES.Ball;
  svg.innerHTML = `<defs><clipPath id="${clip}"><path d="${d}"/></clipPath></defs><path class="eyt-body" d="${d}"/><g clip-path="url(#${clip})"></g>`;
  const eyes = [0, 1].map(() => {
    const g = document.createElementNS(NS, "g");
    const rect = document.createElementNS(NS, "rect");
    rect.setAttribute("class", "eyt-eye");
    Object.entries({ x: -eye.w / 2, y: -eye.h / 2, width: eye.w, height: eye.h, rx: eye.r }).forEach(([k, v]) => rect.setAttribute(k, v));
    // FCLM: 웃는 눈(^ ^) — 답을 마치면 잠깐 rect 대신 이 아치를 보인다 (smile)
    const arc = document.createElementNS(NS, "path");
    arc.setAttribute("class", "eyt-smile");
    arc.style.display = "none";
    g.append(rect, arc);
    svg.lastElementChild.append(g);
    return g;
  });
  root.append(svg);
  // FCLM: 졸 때 머리 위로 떠오르는 z (CSS가 data-mode="sleep"일 때만 보인다)
  const zz = document.createElement("span");
  zz.className = "eyt-zz";
  zz.textContent = "z";
  zz.setAttribute("aria-hidden", "true");
  root.append(zz);
  const pokes = []; // FCLM: 최근 찌른 시각 — 1.2초 안에 세 번이면 어지러워한다

  if (!idle) {
    svg.dataset.poke = "";
    const say = document.createElement("span");
    say.className = "eyt-say";
    say.setAttribute("aria-live", "polite");
    const typed = document.createElement("span");
    const caret = document.createElement("span");
    caret.className = "eyt-caret";
    say.append(typed, caret);
    root.append(say);
    let turn = 0, lastLine = -1;
    svg.addEventListener("click", async () => {
      const mine = ++turn;
      const pool = LINES.map((_, i) => i).filter((i) => i !== lastLine);
      const i = pool[Math.floor(Math.random() * pool.length)];
      lastLine = i;
      let line = LINES[i];
      const at = performance.now();
      pokes.push(at);
      while (pokes.length && at - pokes[0] > 1200) pokes.shift();
      if (pokes.length >= 3) { pokes.length = 0; dizzyUntil = at + 1800; line = "어지러워요…"; resume(); }
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      say.style.setProperty("--tint", TINTS[Math.floor(Math.random() * TINTS.length)]);
      typed.textContent = "";
      say.dataset.on = "";
      for (let k = 1; k <= line.length; k++) {
        await wait(KEY_MS + Math.random() * 30);
        if (mine !== turn) return;
        typed.textContent = line.slice(0, k);
      }
      await wait(HOLD_MS);
      if (mine !== turn) return;
      delete say.dataset.on;
    });
  }

  /* where the face is on the ball (fractions of the radius),
     its speed, and where it is heading — one spring on a point,
     read as a turn when the eyes are drawn */
  const t = { x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0 };
  // FCLM: 답을 만드는 동안(working) 눈은 좌우로 훑고 몸은 살짝 통통 뛴다. 포인터는 그동안 따라가지 않는다
  let working = false;
  let focus = null; // FCLM: 답변 중 바라볼 칸 (스쿼드·선수 비교가 그려지는 왼쪽 칸). 없으면 좌우로 훑는다
  let happyUntil = 0; // FCLM: 이 시각까지 웃는 눈
  /* FCLM: 귀여운 짓들. 겹치면 tick의 순서(답변 중 > 기뻐함 > 어지러움 > 시무룩 > 수줍음 > 졸기 > 입력창 보기)로 하나만 */
  let dizzyUntil = 0; // 연달아 찌르면: 눈이 > < 로 찡그려지고 몸이 좌우로 흔들린다
  let sadUntil = 0; // 답변 중 오류: 눈꼬리가 처지고 아래를 본다
  let peekUntil = 0, peekEl = null; // 질문을 입력하는 동안 입력창을 내려다본다
  let shy = false; // 포인터를 올리면: 눈을 피하고 살짝 작아진다
  let lastActive = performance.now(); // 30초 동안 아무 입력이 없으면 존다
  const SLEEP_MS = 30000;
  let wink = -1; // 이번 깜빡임에서 감는 눈 (-1 = 둘 다). 가끔 한쪽만 감아 윙크
  let mode = "";
  let raf = 0;
  let prev = 0;
  let blink = 0;
  let nextBlink = performance.now() + 2200;

  const draw = (now) => {
    /* a blink is 160ms down and up, as a squash on each eye */
    let lid = 1;
    const happy = mode === "happy";
    // FCLM: 웃을 때·어지러울 때·잘 때는 깜빡이지 않는다
    if (happy || mode === "dizzy" || mode === "sleep") nextBlink = Math.max(nextBlink, now + 400);
    if (now > nextBlink) {
      blink = now;
      nextBlink = now + (idle ? 2000 : 2600 + Math.random() * 3200);
      wink = Math.random() < 0.15 ? Math.floor(Math.random() * 2) : -1;
    }
    const since = now - blink;
    if (since < 160) lid = 1 - 0.9 * Math.sin((since / 160) * Math.PI);
    // FCLM: 졸 때는 거의 감고, 시무룩할 때는 반쯤, 수줍을 때는 살짝
    const rest_lid = mode === "sleep" ? 0.15 : mode === "sad" ? 0.6 : mode === "shy" ? 0.8 : 1;

    /* the turn that brings the front of the ball to the face's
       spot: yaw about the vertical, pitch about the horizontal */
    const as = (v) => Math.asin(clamp(v, -0.92, 0.92));
    const yaw = as(t.x);
    const pitch = -as(t.y);
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    /* the pair leans with a diagonal look and stands level on
       the axes: up-right and down-left lean one way, the other
       two the other, nothing straight on */
    const tilt = TILT * t.x * t.y;
    /* bigger eyes stand a little further apart */
    const g0 = GAP * Math.max(1, eyeScale * 0.8);

    [-g0, g0].forEach((x0, i) => {
      const g = eyes[i];
      /* the eye as a point on the unit sphere, either side of
         the front, turned with the ball */
      const z0 = Math.sqrt(1 - x0 * x0);
      const x1 = x0 * cy + z0 * sy;
      const z1 = -x0 * sy + z0 * cy;
      const y2 = -z1 * sp;
      const z2 = z1 * cp;
      /* depth: the eye nearer the rim is further from you, so it
         is smaller all over and narrower still across the turn */
      const near = clamp(z2, 0, 1);
      const k = 0.45 + 0.55 * near;
      const sx = k * (0.7 + 0.3 * near);
      /* ── the size is written as a size, never as a scale ──
         A scale stretches the corner with the shape: an eye
         narrowed for depth or squashed by a blink had elliptical
         corners, rounder on one side than the other. Writing the
         width and height directly keeps every corner the same
         radius, clamped so it never exceeds half a side. */
      const w = eye.w * sx;
      const h = Math.max(0.6, eye.h * k * (wink === -1 || wink === i ? lid : 1) * rest_lid);
      const rect = g.firstElementChild;
      const arc = rect.nextElementSibling;
      const drawn = happy || mode === "dizzy" || mode === "sad"; // 이때는 rect 대신 선으로 그린 눈
      rect.style.display = drawn ? "none" : "";
      arc.style.display = drawn ? "" : "none";
      if (happy) {
        /* FCLM: 웃는 눈은 눈 높이만큼 넓은 아치. 두께는 눈 폭에서, 원근(sx·k)은 같은 식으로 */
        const aw = eye.h * 0.7 * sx, ah = eye.h * 0.5 * k;
        arc.setAttribute("d", `M${(-aw / 2).toFixed(2)} ${(ah / 2).toFixed(2)}Q0 ${(-ah * 1.2).toFixed(2)} ${(aw / 2).toFixed(2)} ${(ah / 2).toFixed(2)}`);
        arc.style.strokeWidth = (eye.w * 0.42 * k).toFixed(2);
      } else if (mode === "dizzy") {
        /* FCLM: 어지러운 눈 > < — 왼쪽은 오른쪽을, 오른쪽은 왼쪽을 향한 꺾쇠 */
        const aw = eye.h * 0.5 * sx, ah = eye.h * 0.6 * k, dir = i === 0 ? 1 : -1;
        arc.setAttribute("d", `M${(-dir * aw / 2).toFixed(2)} ${(-ah / 2).toFixed(2)}L${(dir * aw / 2).toFixed(2)} 0L${(-dir * aw / 2).toFixed(2)} ${(ah / 2).toFixed(2)}`);
        arc.style.strokeWidth = (eye.w * 0.38 * k).toFixed(2);
      } else if (mode === "sad") {
        /* FCLM: 시무룩한 눈은 짧은 선 — 아래 rotate가 / \ 로 기울인다 (´・ω・` 의 ´ `) */
        const aw = eye.h * 0.6 * sx;
        arc.setAttribute("d", `M${(-aw / 2).toFixed(2)} 0L${(aw / 2).toFixed(2)} 0`);
        arc.style.strokeWidth = (eye.w * 0.4 * k).toFixed(2);
      }
      rect.setAttribute("x", (-w / 2).toFixed(2));
      rect.setAttribute("y", (-h / 2).toFixed(2));
      rect.setAttribute("width", w.toFixed(2));
      rect.setAttribute("height", h.toFixed(2));
      rect.setAttribute("rx", Math.min(eye.r, w / 2, h / 2).toFixed(2));
      g.setAttribute(
        "transform",
        // FCLM: 시무룩하면 두 눈이 안쪽 위로 기운다 (/ \): 왼쪽은 반시계, 오른쪽은 시계 방향
        `translate(${(50 + x1 * R).toFixed(2)} ${(50 + y2 * R).toFixed(2)}) rotate(${(tilt + (mode === "sad" ? (i === 0 ? -22 : 22) : 0)).toFixed(2)})`,
      );
      g.style.opacity = z2 < 0.05 ? "0" : "1";
    });
  };

  /* ── it only runs while it can be seen ───────────────────
     Off screen or in a background tab the loop stops; it starts
     again the moment the ball comes back into view */
  let seen = true;
  // FCLM: el 가운데 쪽을 본다 (방향만, 거리는 far)
  const toward = (el, far) => {
    const a = el.getBoundingClientRect(), b = root.getBoundingClientRect();
    const dx = a.left + a.width / 2 - (b.left + b.width / 2), dy = a.top + a.height / 2 - (b.top + b.height / 2);
    const dist = Math.hypot(dx, dy) || 1;
    t.tx = (dx / dist) * far;
    t.ty = (dy / dist) * far;
  };
  const tick = (now) => {
    if (!seen || document.hidden) { raf = 0; prev = 0; return; }
    const dt = prev ? Math.min(2.5, (now - prev) / 16.67) : 1;
    prev = now;
    const next = working ? "work" : now < happyUntil ? "happy" : now < dizzyUntil ? "dizzy" : now < sadUntil ? "sad"
      : shy ? "shy" : now - lastActive > SLEEP_MS ? "sleep" : now < peekUntil ? "peek" : "";
    if (next !== mode) {
      if (mode === "dizzy") svg.style.rotate = "";
      if (!next) rest(); // 하던 짓이 끝나면 정면으로 (포인터를 움직이면 다시 따라본다)
      mode = next;
      root.dataset.mode = mode;
    }
    if (mode === "work" && focus) {
      /* FCLM: 칸 가운데 쪽으로 — 방향만 쓰고, 거리는 늘 가장자리 가까이(0.7) 보게 */
      toward(focus, 0.7);
    } else if (mode === "work") {
      t.tx = still ? 0 : 0.5 * Math.sin(now / 420);
      t.ty = -0.25;
    } else if (mode === "happy") {
      t.tx = 0; t.ty = -0.08;
    } else if (mode === "dizzy") {
      t.tx = still ? 0 : 0.4 * Math.sin(now / 80);
      t.ty = still ? 0 : 0.25 * Math.cos(now / 95);
      svg.style.rotate = still ? "" : `${(9 * Math.sin(now / 70)).toFixed(1)}deg`;
    } else if (mode === "sad") {
      t.tx = 0; t.ty = 0.38;
    } else if (mode === "shy") {
      t.tx = -0.55; t.ty = 0.4;
    } else if (mode === "sleep") {
      t.tx = 0; t.ty = still ? 0.3 : 0.28 + 0.1 * Math.sin(now / 700); // 꾸벅꾸벅
    } else if (mode === "peek" && peekEl) {
      // 입력창은 바로 아래라 그대로 보면 땅만 본다 — 덜 돌리고, 아래로는 0.3까지만
      toward(peekEl, 0.5);
      t.ty = Math.min(t.ty, 0.3);
    }
    if (working) {
      svg.style.translate = still ? "" : `0 ${(-Math.abs(Math.sin(now / 190)) * s * 0.1).toFixed(2)}px`;
    }
    if (still) {
      t.x = t.tx;
      t.y = t.ty;
    } else {
      /* one spring for both axes; Bounce loosens the damping */
      const k = 0.06;
      const d = 0.34 - (clamp(bounce, 0, 100) / 100) * 0.22;
      t.vx += ((t.tx - t.x) * k - t.vx * d) * dt;
      t.vy += ((t.ty - t.y) * k - t.vy * d) * dt;
      t.x += t.vx * dt;
      t.y += t.vy * dt;
    }
    draw(now);
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  const resume = () => { if (!raf && seen && !document.hidden) raf = requestAnimationFrame(tick); };
  new IntersectionObserver(([e]) => { seen = e.isIntersecting; resume(); }).observe(root);
  document.addEventListener("visibilitychange", resume);

  /* ── the face goes where you are ──────────────────────────
     A spot out along the pointer's direction, further the
     further away you are — so on top of it the face is dead
     centre, and off in a corner it is out by that corner's
     rim, turned, one eye smaller and the pair leaning. */
  /* ── only while you are in its card ─────────────────────
     It watches the pointer while the pointer is inside the
     card, stage or board it sits in, and faces front again the
     moment you leave — a wall of these all turning after a
     cursor crossing the page read as noise. The reach is
     measured against that card, so the eyes arrive at the rim
     as you arrive at its edge. */
  // FCLM: 원본의 기본 범위(.bench-card 등)는 이 사이트에 없다 — within을 주지 않으면 자기 자신만 본다.
  // 붙인 뒤에 찾아야 해서 첫 포인터 이동 때 잡는다
  let frame = null;
  let away = true; // FCLM: 포인터가 칸 밖(또는 아직 안 움직임) — 그동안은 가끔 혼자 둘러본다 (아래 wander)
  // FCLM: 무엇이든 입력이 있으면 깬다. 자다 깨면 화들짝(위로 한 번 튐)
  const wake = () => {
    const now = performance.now();
    if (now - lastActive > SLEEP_MS && !still) t.vy -= 0.3;
    lastActive = now;
  };
  const aim = (e) => {
    wake();
    if (working || mode) return;
    frame ||= (within && root.closest(within)) || root;
    const f = frame.getBoundingClientRect();
    if (e.clientX < f.left || e.clientX > f.right || e.clientY < f.top || e.clientY > f.bottom) {
      if (!away) { t.tx = 0; t.ty = 0; }
      away = true;
      return;
    }
    away = false;
    const r = root.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2);
    const dy = e.clientY - (r.top + r.height / 2);
    const dist = Math.hypot(dx, dy) || 1;
    const reach = Math.max(60, Math.min(f.width, f.height) * 0.28);
    const far = Math.min(0.85, Math.tanh(dist / reach) * (clamp(follow, 0, 100) / 100) * 1.5);
    t.tx = (dx / dist) * far;
    t.ty = (dy / dist) * far;
  };
  const rest = () => { if (!working) { t.tx = 0; t.ty = 0; } };

  /* ── idle: straight ahead, and now and then a glance ──────
     Every 5 seconds it looks off in a random direction,
     holds it for a moment, and comes back to centre. */
  if (idle) {
    const glance = () => {
      const a = Math.random() * Math.PI * 2;
      const far = 0.45 + Math.random() * 0.25;
      t.tx = Math.cos(a) * far;
      t.ty = Math.sin(a) * far;
      setTimeout(() => {
        rest();
        setTimeout(glance, 5000 - 900);
      }, 900);
    };
    setTimeout(glance, 5000);
  } else {
    addEventListener("pointermove", aim, { passive: true });
    for (const type of ["keydown", "pointerdown", "wheel"]) addEventListener(type, wake, { passive: true });
    svg.addEventListener("pointerenter", () => { shy = true; resume(); });
    svg.addEventListener("pointerleave", () => { shy = false; });
    document.documentElement.addEventListener("pointerleave", () => { away = true; rest(); });
    // FCLM: 포인터가 칸 밖이면 3.5~6초마다 한 번 혼자 둘러보고(0.9초) 정면으로 돌아온다 — 멍하니 굳어 보이지 않게
    const wander = () => {
      if (away && !mode && !still) {
        const a = Math.random() * Math.PI * 2;
        const far = 0.3 + Math.random() * 0.25;
        t.tx = Math.cos(a) * far;
        t.ty = Math.sin(a) * far;
        setTimeout(() => { if (away) rest(); }, 900);
      }
      setTimeout(wander, 3500 + Math.random() * 2500);
    };
    setTimeout(wander, 3000);
  }
  root.setWorking = (on) => {
    working = on;
    if (!on) { focus = null; svg.style.translate = ""; rest(); }
  };
  // FCLM: 답변 중에 이 칸을 본다 (null이면 다시 좌우로 훑기). 답이 끝나면 setWorking(false)가 푼다
  root.lookAt = (el) => { focus = el; };
  // FCLM: 질문을 입력하는 동안 입력창을 본다 (마지막 입력 뒤 1.5초까지)
  root.peek = (el) => { peekEl = el; peekUntil = performance.now() + 1500; wake(); resume(); };
  // FCLM: 답변 중 오류 — 2.2초 동안 시무룩
  root.sad = () => { sadUntil = performance.now() + 2200; resume(); };
  // FCLM: 좋아요를 받으면 한 바퀴 돌며 뛰고 웃는다 (움직임 줄이기 설정이면 웃기만)
  root.celebrate = () => {
    happyUntil = performance.now() + 1600;
    wake();
    if (!still) {
      svg.classList.remove("eyt-spin");
      void svg.getBoundingClientRect(); // 연달아 눌러도 처음부터 다시 돈다
      svg.classList.add("eyt-spin");
    }
    resume();
  };
  svg.addEventListener("animationend", () => svg.classList.remove("eyt-spin"));
  // FCLM: 답을 다 쓰면 1.6초 동안 정면을 보며 웃는다
  root.smile = () => {
    happyUntil = performance.now() + 1600;
    resume();
  };
  // FCLM: 원본은 언마운트 때 루프·리스너를 정리한다. 이 아바타는 페이지와 수명이 같아 정리 코드를 두지 않았다
  return root;
}
