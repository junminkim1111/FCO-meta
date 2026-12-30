// 캡슐뽑기 (상점 상자): 누르면 손잡이가 돌고, 캡슐이 굴러 나와 반으로 갈라지며 쪽지가 나온다.
import { openStage, canvasOf, unit, BOLT_BITS } from "/static/open-stage.js";

const COLORS = { green: ["#8ff5c0", "#25b877", "#0a5a3a"], blue: ["#a9dcff", "#4aa3ef", "#173f86"], pink: ["#ffc4e0", "#f075ae", "#8a2a5c"], white: ["#ffffff", "#d9dce5", "#7f8596"] };
const PLAIN = ["green", "blue", "pink", "white"];
const any = (list) => list[Math.floor(Math.random() * list.length)];

// 캡슐 반쪽 그림 (한 변 size인 정사각형 한가운데에 공). 뚜껑은 속이 비치고 그릇은 색이 있다
function shell(part, color, size) {
  const c = canvasOf(size, size), g = c.getContext("2d"), r = size * .46, [hi, mid, lo] = COLORS[color];
  g.translate(size / 2, size / 2);
  if (part === "top") {
    g.save(); g.beginPath(); g.arc(0, 0, r, Math.PI, 0); g.closePath(); g.clip();
    g.fillStyle = "rgba(16, 18, 26, .5)"; g.fillRect(-r, -r, r * 2, r);
    g.fillStyle = "rgba(247, 245, 239, .8)"; g.beginPath(); g.roundRect(-r * .42, -r * .34, r * .84, r * .6, r * .08); g.fill(); // 안에 든 쪽지
    const film = g.createRadialGradient(-r * .25, -r * .45, r * .05, 0, 0, r);
    film.addColorStop(0, "rgba(255, 255, 255, .42)"); film.addColorStop(.55, "rgba(255, 255, 255, .13)"); film.addColorStop(.9, "rgba(255, 255, 255, .24)"); film.addColorStop(1, "rgba(255, 255, 255, .55)");
    g.fillStyle = film; g.fillRect(-r, -r, r * 2, r);
    g.restore();
    g.save(); g.rotate(-.62); g.fillStyle = "rgba(255, 255, 255, .85)"; g.filter = `blur(${size / 90}px)`; g.beginPath(); g.ellipse(0, -r * .74, r * .27, r * .075, 0, 0, 7); g.fill(); g.restore();
  } else {
    g.save(); g.beginPath(); g.arc(0, 0, r, 0, Math.PI); g.closePath(); g.clip();
    const body = g.createRadialGradient(-r * .4, r * .05, r * .05, -r * .1, r * .1, r * 1.12);
    body.addColorStop(0, hi); body.addColorStop(.42, mid); body.addColorStop(1, lo);
    g.fillStyle = body; g.fillRect(-r, 0, r * 2, r); g.restore();
    const band = g.createLinearGradient(-r, 0, r, 0); // 두 쪽이 맞물리는 테
    band.addColorStop(0, mid); band.addColorStop(.28, hi); band.addColorStop(.7, mid); band.addColorStop(1, lo);
    g.fillStyle = band; g.beginPath(); g.roundRect(-r * 1.04, -r * .07, r * 2.08, r * .17, r * .08); g.fill();
    g.fillStyle = "rgba(0, 0, 0, .22)"; g.fillRect(-r * .98, r * .1, r * 1.96, r * .035);
  }
  return c;
}

const GW = 320, GH = 230, R = 23; // 유리통과 캡슐 크기 (기계 도안 단위)

// 유리통 안 캡슐 더미: 원끼리 밀어내는 간단한 물리. 다 가라앉으면 그리기도 멈춘다
function pile(canvas, colors, scale) {
  const g = canvas.getContext("2d"), px = scale * Math.min(devicePixelRatio || 1, 2), sprites = {};
  canvas.width = GW * px; canvas.height = GH * px;
  for (const c of new Set(colors)) { const s = sprites[c] = canvasOf(R * 2.2 * px, R * 2.2 * px), k = s.getContext("2d"); for (const part of ["bottom", "top"]) k.drawImage(shell(part, c, s.width), 0, 0); }
  let balls = colors.map((color, i) => { const x = R + 12 + (i % 6) * 49 + Math.random() * 6, y = GH - R - 8 - Math.floor(i / 6) * 44; return { color, x, y, ox: x, oy: y, a: Math.random() * 6.3 }; });
  let raf = 0, stir = 0, calm = 0;
  const step = () => {
    let moved = 0;
    for (const b of balls) {
      const vx = (b.x - b.ox) * .975, vy = (b.y - b.oy) * .975;
      b.ox = b.x; b.oy = b.y; b.x += vx; b.y += vy + .32; b.a += vx / R;
      if (stir) { b.x += (Math.random() - .5) * 4.4; b.y -= Math.random() * 2.3 * (b.y / GH); }
    }
    for (let k = 0; k < 5; k++) {
      for (let i = 0; i < balls.length; i++) for (let j = i + 1; j < balls.length; j++) {
        const p = balls[i], q = balls[j], dx = q.x - p.x, dy = q.y - p.y, d = Math.hypot(dx, dy) || .01, push = (R * 2 - d) / d / 2;
        if (push > 0) { p.x -= dx * push; p.y -= dy * push; q.x += dx * push; q.y += dy * push; }
      }
      for (const b of balls) { // 벽: 위는 크게, 아래는 작게 둥근 네모
        const round = b.y < 120 ? 118 : 30, cx = Math.min(GW - 4 - round, Math.max(4 + round, b.x)), cy = b.y < 120 ? Math.max(4 + round, b.y) : Math.min(GH - 4 - round, b.y);
        const dx = b.x - cx, dy = b.y - cy, d = Math.hypot(dx, dy), far = round - R;
        if (d > far) { b.x = cx + dx / d * far; b.y = cy + dy / d * far; }
      }
    }
    for (const b of balls) moved = Math.max(moved, Math.abs(b.x - b.ox) + Math.abs(b.y - b.oy));
    if (stir) stir--;
    return moved;
  };
  const draw = () => {
    g.setTransform(px, 0, 0, px, 0, 0); g.clearRect(0, 0, GW, GH);
    for (const b of balls) { g.save(); g.translate(b.x, b.y); g.rotate(b.a); g.drawImage(sprites[b.color], -R * 1.1, -R * 1.1, R * 2.2, R * 2.2); g.restore(); }
  };
  const tick = () => { const moved = step(); draw(); calm = moved < .12 ? calm + 1 : 0; raf = calm < 20 && canvas.isConnected ? requestAnimationFrame(tick) : 0; };
  for (let i = 0; i < 260; i++) step(); // 처음부터 쌓여 있게
  draw();
  return {
    stir() { stir = 46; calm = 0; raf ||= requestAnimationFrame(tick); },
    take(color) { const b = balls.filter((x) => x.color === color).sort((p, q) => q.y - p.y)[0]; balls = balls.filter((x) => x !== b); calm = 0; raf ||= requestAnimationFrame(tick); },
  };
}

// 뽑기 기계. 크기는 글자 크기(1em = 도안 10칸)로 정한다
function makeMachine(el, stage, n, colors) {
  const scale = Math.min(1.15 * unit(), stage.clientHeight * .97 / 540, stage.clientWidth * .9 / 360), glass = el("canvas");
  const knob = el("button", { type: "button", class: "cap-knob", ariaLabel: "손잡이 돌리기" }, el("i")), chute = el("span", { class: "cap-chute" }, el("i"));
  const node = el("div", { class: "cap-machine" }, el("i", { class: "cap-lid" }), el("span", { class: "cap-glass" }, glass), el("i", { class: "cap-collar" }),
    el("div", { class: "cap-body" }, el("img", { src: "/static/fclm-logo.png", alt: "FCLM" }), el("span", { class: "cap-count", text: `×${n}` }), knob, el("i", { class: "cap-slit" }), chute));
  node.style.fontSize = `${scale * 10}px`;
  return { node, knob, chute, scale, pile: pile(glass, colors, scale) };
}

// capsuleRound({ el, n, pick, commit, packOf, bpCoin }) → { round, className }
// pick(n) → [{ entry, tier, rank }] (tier "bolt"면 1등 상품: 번개가 친다, rank: 기댓값순 등수), packOf(entry): 이어서 깔 수 있는 팩이면 여는 함수
export function capsuleRound({ el, n, pick, commit, packOf, bpCoin }) {
  function makeCell({ entry, tier }) {
    const color = any(PLAIN), open = packOf(entry), size = (n === 1 ? 220 : 96) * unit() * Math.min(devicePixelRatio || 1, 2);
    const halves = ["bottom", "top"].map((part) => { const c = shell(part, color, size); c.className = `cap-${part}`; return c; });
    const ball = el("div", { class: "cap-ball", ariaHidden: "true" }, ...halves);
    const go = open ? el("span", { class: "cap-go", text: entry.qty > 1 ? `이 팩 ${entry.qty}개 까기` : "이 팩 까기" }) : null;
    const art = entry.image ? el("img", { class: "cap-art", src: entry.image, alt: "", onerror() { this.remove(); } })
      : ["bp", "bp_range", "fixed_dist"].includes(entry.kind) ? el("span", { class: "cap-coin" }, bpCoin()) : null; // BP가 나오면 사진 자리에 동전
    const slip = el(open ? "button" : "div", { class: "cap-slip" }, art, el("span", { class: "cap-text" },
      el("b", { text: `${entry.name}${entry.qty && entry.qty !== 1 ? ` ×${entry.qty}` : ""}`.replace(/\([^)]*\)/g, (s) => s.replaceAll(" ", "\u00a0")) }), go)); // 괄호 안에서는 줄을 바꾸지 않는다
    if (open) {
      slip.type = "button";
      slip.onclick = async () => { const text = go.textContent; slip.disabled = true; go.textContent = "여는 중"; try { await open(); go.textContent = text; } catch { go.textContent = "다시 시도"; } slip.disabled = false; };
    }
    const node = el("div", { class: `cap-cell${tier ? " is-bolt" : ""}` }, ball, slip);
    node.style.setProperty("--c", COLORS[color][1]);
    return { color, tier, ball, node };
  }

  async function round(r) {
    const { stage, live, wait } = r, picks = pick(n), cells = picks.map(makeCell);
    const grid = el("div", { class: "cap-wrap" }, el("div", { class: "cap-grid", style: `--cols:${Math.min(n, 5)}` }, ...cells.map((c) => c.node)));
    const pop = (c) => { c.node.classList.add("is-open"); c.calm?.(); if (c.tier) r.bolt(c.node, (n === 1 ? 12 : 10) * unit()); };
    if (r.reduce) { commit(picks); r.skip(); stage.append(grid); cells.forEach(pop); return picks; }

    r.say("화면을 누르면 손잡이가 돌아가요");
    const rest = Array.from({ length: 24 - n }, () => any(PLAIN)), colors = [...rest, ...cells.map((c) => c.color)];
    const m = makeMachine(el, stage, n, colors.sort(() => Math.random() - .5)), area = el("div", { class: "cpk-hit" });
    stage.append(m.node, area); m.knob.focus({ preventScroll: true });
    area.onmousedown = (e) => e.preventDefault(); // 빈 곳을 눌러도 손잡이의 포커스를 빼앗지 않게 (엔터로도 돌아간다)
    await Promise.race([new Promise((done) => { area.onclick = m.knob.onclick = done; }), r.skipping]);
    area.remove(); m.knob.disabled = true;
    if (!live()) return;
    commit(picks); r.say("");
    if (!r.skipped) {
      m.node.classList.add("is-turning"); m.pile.stir();
      await wait(620);
      if (!live()) return;
      stage.append(grid);
      if (cells.some((c) => c.tier)) m.node.classList.add("is-lucky"); // 1등이 섞여 있으면 손잡이 불이 번개색으로
      const from = m.chute.getBoundingClientRect(), small = R * 2.2 * m.scale;
      cells.forEach((c, i) => {
        const to = c.ball.getBoundingClientRect(), x = from.left + from.width / 2 - to.left - to.width / 2, y = from.top + from.height / 2 - to.top - to.height / 2, k = small / to.width, turn = (Math.random() < .5 ? -1 : 1) * 360;
        setTimeout(() => { if (live() && !r.skipped) m.pile.take(c.color); }, i * 95);
        c.fly = c.ball.animate([
          { transform: `translate(${x}px, ${y - small * .7}px) scale(${k}) rotate(${turn * -1.2}deg)`, opacity: 0, easing: "ease-in" },
          { transform: `translate(${x}px, ${y + small * .16}px) scale(${k}) rotate(${turn * -.9}deg)`, opacity: 1, offset: .24, easing: "cubic-bezier(.3, 0, .2, 1)" },
          { transform: `translate(${x * .5}px, ${Math.min(y * .25, y * .5 - 40)}px) scale(${(1 + k) / 2}) rotate(${turn * -.35}deg)`, opacity: 1, offset: .66, easing: "cubic-bezier(.4, .2, .3, 1)" },
          { transform: "none", opacity: 1 },
        ], { duration: 950, delay: i * 95, fill: "backwards" });
      });
      await wait(330 + (n - 1) * 70);
      if (!live()) return;
      m.node.classList.add("is-away");
      await wait(660 + (n - 1) * 30);
      if (!live()) return;
    }
    if (r.skipped) { m.node.remove(); stage.append(grid); cells.forEach((c) => { c.fly?.finish(); pop(c); }); await new Promise((done) => setTimeout(done, 350)); return picks; }
    // 누르면 캡슐이 차례로 열리고, 1등은 맨 끝에 한 번 더 눌러야 번개를 치며 열린다
    const order = [...cells.filter((x) => !x.tier), ...cells.filter((x) => x.tier)];
    for (const c of order) {
      if (c.tier || c === order[0]) await r.tap(`화면을 누르면 ${c === order[0] ? "" : "다음 "}캡슐이 열려요`);
      if (!live()) return;
      if (c.tier || n === 1) { if (c.tier) c.calm = r.bolt(c.ball, c.ball.offsetWidth / 2); c.node.classList.add("is-shaking"); await wait(c.tier ? 1000 : 420); if (!live()) return; }
      pop(c);
      if (!r.skipped && (c.tier || n === 1)) r.burst(c.node, c.tier ? BOLT_BITS : COLORS[c.color], c.tier ? 130 : 46);
      await wait(n === 1 ? 0 : 130);
      if (!live()) return;
    }
    await wait(480);
    m.node.remove();
    return picks;
  }
  return { round, className: "is-capsule" };
}

export const openCapsules = (opts) => openStage({ ...opts, label: `상자 ${opts.n}개 열기`, ...capsuleRound(opts) });
