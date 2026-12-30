// 카드깡: 화면을 덮는 창에서 포일 팩을 찢으면 카드가 나와 펼쳐지고, 한 번 더 누르면 뒤집힌다.
// 흐름은 21st.dev "Card Pack"(reacthive) 설명을 보고 새로 만들었고, 홀로그램은 holo-card.js가 그린다.
import { asset, seasonKey, CARD_W, CARD_H, drawCardArt, drawCardPhoto, drawCardInk } from "/static/card-face.js";
import { holoStage } from "/static/holo-card.js";
import { openStage, sleep, clamp, canvasOf, unit, BOLT_BITS } from "/static/open-stage.js";

const SSL = "https://ssl.nexon.com/s2/game/fc/online/obt/externalAssets/new/", CDN = "https://fco.dn.nexoncdn.co.kr/live/externalAssets/common/";
// 일반 카드 그림은 넥슨에서 바로 받는다. 홀로 카드만 WebGL이 읽을 수 있게 우리 서버를 거친다
const direct = (kind, key) => (kind === "card" || kind === "season" ? `${SSL}${kind}/${key}.png` : `${CDN}${kind}/p${key}.png`);
const images = new Map();
const load = (url) => {
  if (!images.has(url)) images.set(url, new Promise((done) => {
    const img = new Image(); img.onload = () => done(img); img.onerror = () => { images.delete(url); done(null); }; img.src = url;
  }));
  return images.get(url);
};
let colors;
const cardColors = () => (colors ||= fetch("/static/poster/card-colors.json").then((r) => r.json()).catch(() => ({})));
const CONFETTI = { pack: ["#fff", "#cfd3dc", "#8d93a3", "#e9c46a"], rainbow: ["#ff6b8b", "#ffd166", "#6ee7a8", "#5cc8ff", "#b48cff", "#fff"], bolt: BOLT_BITS };

const CUT = .15; // 뜯는 선의 높이 (팩 높이 대비)

// 검정 포일 팩 앞면. 위아래는 톱니로 눌린 봉합부, 가운데는 로고
function foil(w, h, logo) {
  const c = canvasOf(w, h), g = c.getContext("2d"), tooth = w / 34, seam = h * .075;
  g.beginPath(); g.moveTo(0, tooth);
  for (let i = 0; i < 34; i++) { g.lineTo((i + .5) * tooth, 0); g.lineTo((i + 1) * tooth, tooth); }
  g.lineTo(w, h - tooth);
  for (let i = 33; i >= 0; i--) { g.lineTo((i + .5) * tooth, h); g.lineTo(i * tooth, h - tooth); }
  g.closePath(); g.clip();
  const base = g.createLinearGradient(0, 0, w, 0);
  for (const [at, col] of [[0, "#030304"], [.07, "#34363d"], [.16, "#121317"], [.42, "#1b1c21"], [.6, "#0b0b0e"], [.84, "#26282e"], [.94, "#3c3e46"], [1, "#050506"]]) base.addColorStop(at, col);
  g.fillStyle = base; g.fillRect(0, 0, w, h);
  // 포일 구김: 길쭉한 빛·그늘을 비스듬히 겹친다
  for (let i = 0; i < 46; i++) {
    const r = w * (.03 + Math.random() * .1), a = .02 + Math.random() * .07, ink = Math.random() < .55 ? "255,255,255" : "0,0,0";
    g.save(); g.translate(Math.random() * w, Math.random() * h); g.rotate((Math.random() - .5) * 1.5); g.scale(1, 3 + Math.random() * 6);
    const s = g.createRadialGradient(0, 0, 0, 0, 0, r); s.addColorStop(0, `rgba(${ink},${ink[0] === "0" ? a * 3 : a})`); s.addColorStop(1, `rgba(${ink},0)`);
    g.fillStyle = s; g.fillRect(-r, -r, r * 2, r * 2); g.restore();
  }
  for (const y of [0, h - seam]) {
    g.fillStyle = "rgba(255,255,255,.05)"; g.fillRect(0, y, w, seam);
    for (let x = 0; x < w; x += w / 68) { g.fillStyle = "rgba(0,0,0,.45)"; g.fillRect(x, y, w / 160, seam); g.fillStyle = "rgba(255,255,255,.1)"; g.fillRect(x + w / 160, y, w / 260, seam); }
  }
  g.fillStyle = "rgba(255,255,255,.16)"; g.fillRect(0, seam, w, 1.5); g.fillRect(0, h - seam - 1.5, w, 1.5);
  g.setLineDash([w * .022, w * .016]); g.strokeStyle = "rgba(255,255,255,.26)"; g.lineWidth = w / 260; g.beginPath(); g.moveTo(w * .03, h * CUT); g.lineTo(w * .97, h * CUT); g.stroke(); // 뜯는 선
  if (logo) { const lw = w * .62, lh = lw * logo.height / logo.width; g.drawImage(logo, (w - lw) / 2, h * .53 - lh / 2, lw, lh); }
  return c;
}

function makePack(el, w, h, logo) {
  const dpr = Math.min(devicePixelRatio || 1, 2), art = foil(w * dpr, h * dpr, logo), cut = h * CUT, pad = 90;
  const jag = Array.from({ length: 41 }, () => (Math.random() - .5) * 3 * dpr); // 찢긴 자리의 삐뚤빼뚤한 선
  const edge = (g, x0, y0) => { for (let i = 0; i <= 40; i++) g.lineTo(x0 + i / 40 * w * dpr, y0 + jag[i]); };
  const body = canvasOf(w * dpr, h * dpr), b = body.getContext("2d");
  b.beginPath(); b.moveTo(0, h * dpr); edge(b, 0, cut * dpr); b.lineTo(w * dpr, h * dpr); b.clip(); b.drawImage(art, 0, 0);
  const top = canvasOf(w * dpr, (cut + 3) * dpr), t = top.getContext("2d");
  t.beginPath(); t.moveTo(0, 0); edge(t, 0, cut * dpr); t.lineTo(w * dpr, 0); t.clip(); t.drawImage(art, 0, 0);

  const strip = canvasOf((w + pad * 2) * dpr, (cut + 3 + pad * 1.6) * dpr), g = strip.getContext("2d");
  strip.className = "cpk-strip"; body.className = "cpk-body";
  Object.assign(strip.style, { left: `${-pad}px`, top: `${-pad * 1.6}px`, width: `${w + pad * 2}px`, height: `${cut + 3 + pad * 1.6}px` });
  // p: 찢긴 정도 0~1, dir: 1이면 왼쪽부터. 찢긴 부분은 둥글게 말려 올라간다
  const tear = (p, dir) => {
    node.classList.toggle("is-tearing", p > 0);
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, strip.width, strip.height);
    if (dir < 0) g.transform(-1, 0, 0, 1, strip.width, 0);
    const W = w * dpr, H = top.height, x0 = pad * dpr, y0 = (pad * 1.6 + cut) * dpr, tip = p * W, step = 2;
    if (p > 0 && p < 1) { g.fillStyle = "rgba(255,255,255,.75)"; g.shadowColor = "#fff"; g.shadowBlur = 14 * dpr; g.fillRect(x0, y0, tip, dpr); g.shadowBlur = 0; }
    if (tip < W) g.drawImage(top, tip, 0, W - tip, H, x0 + tip, y0 - cut * dpr, W - tip, H);
    let x = x0 + tip, y = y0, bend = 0;
    for (let s = 0; s < tip; s += step) {
      bend = Math.min(s / (78 * dpr), 2.5);
      x -= Math.cos(bend) * step; y -= Math.sin(bend) * step;
      g.save(); g.translate(x, y); g.rotate(bend);
      g.drawImage(top, Math.max(0, tip - s - step), 0, step, H, 0, -cut * dpr, step + 1.5, H);
      g.fillStyle = bend > 1.57 ? `rgba(190,196,208,${(bend - 1.57) * .5})` : `rgba(0,0,0,${bend * .22})`; // 말린 안쪽은 은박
      g.fillRect(0, -cut * dpr, step + 1.5, cut * dpr);
      g.restore();
    }
  };
  const node = el("button", { type: "button", class: "cpk-pack", ariaLabel: "카드팩 뜯기" }, body, strip, el("i", { class: "cpk-sheen" }));
  Object.assign(node.style, { width: `${w}px`, height: `${h}px` });
  tear(0, 1);
  return { node, strip, body, tear };
}

// 다 찢으면 resolve. area(화면 전체) 아무 데나 끌어서 찢거나, 그냥 누르면 저절로 찢긴다. 키보드는 팩 버튼으로
function tearing({ node, tear }, area) {
  return new Promise((done) => {
    let from = null, p = 0, dir = 1, dragged = false, raf = 0;
    const run = (to, ms, end) => {
      const p0 = p, t0 = performance.now();
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(function step(now) {
        const t = Math.min(1, Math.max(0, now - t0) / ms); p = p0 + (to - p0) * t * (2 - t); tear(p, dir);
        if (t < 1) raf = requestAnimationFrame(step); else end?.();
      });
    };
    const finish = () => { from = null; area.remove(); node.disabled = true; node.classList.add("is-torn"); run(1, 160 + 420 * (1 - p), () => done(dir)); };
    area.addEventListener("pointerdown", (e) => { cancelAnimationFrame(raf); from = e.clientX; dragged = false; area.setPointerCapture(e.pointerId); });
    area.addEventListener("pointermove", (e) => {
      const r = node.getBoundingClientRect();
      node.style.setProperty("--mx", clamp((e.clientX - r.left) / r.width)); node.style.setProperty("--my", clamp((e.clientY - r.top) / r.height));
      if (from == null) return;
      const dx = e.clientX - from;
      if (!dragged && Math.abs(dx) < 6) return;
      if (!dragged) { dragged = true; dir = Math.sign(dx); }
      p = clamp(dx * dir / (r.width * .85)); tear(p, dir);
      if (p === 1) finish();
    });
    const up = () => { if (from == null || !dragged) { from = null; return; } from = null; if (p > .4) finish(); else run(0, 220); };
    area.addEventListener("pointerup", up); area.addEventListener("pointercancel", up);
    node.onclick = () => { p = 0; dir = 1; finish(); };
    area.onclick = () => { if (!dragged) node.onclick(); };
    area.onmousedown = (e) => e.preventDefault(); // 빈 곳을 눌러도 팩의 포커스를 빼앗지 않게 (엔터로도 열린다)
  });
}

// 카드 앞면을 그린다. art에 카드 틀, ink에 선수와 글씨 (홀로 카드는 둘 사이에 홀로그램이 들어간다). px: 카드 좌표 1칸의 화소 수
const faceSize = (px) => [387.5 * px, 455 * px].map(Math.round);
async function paint({ entry, tier }, seasonImg, px, art, ink) {
  const url = tier ? asset : direct, key = seasonKey(seasonImg);
  const [frame, portrait, icon, grades, map] = await Promise.all([
    key && load(url("card", key)),
    load(url("playersAction", entry.spid)).then((img) => img || load(url("players", entry.pid))),
    key && load(url("season", key)), load("/static/poster/grades.png"), cardColors(), document.fonts.load("700 40px Pretendard Variable").catch(() => {}),
  ]);
  const c = map[key?.toLowerCase()] || {}, a = art.getContext("2d"), g = ink.getContext("2d");
  for (const x of new Set([a, g])) { x.scale(px, px); x.translate(74.75, 36); }
  drawCardArt(a, { frame }, c); // 홀로그램은 카드 틀에만. 선수와 글씨는 그 위에 또렷하게
  drawCardPhoto(g, { portrait }, c, 256);
  if (tier) Object.assign(g, { shadowColor: "rgba(0,0,0,.6)", shadowBlur: 5 * px }); // 밝은 홀로 위에서도 글씨가 읽히게
  if (grades) drawCardInk(g, { ovr: entry.fovr ?? entry.ovr, pos: entry.pos, salary: entry.sal, grade: entry.g, name: entry.name }, icon, grades, c);
}
const cardLabel = ({ entry, tier }, formatBp) => `${entry.name} ${entry.g}강 ${formatBp(entry.bp)} BP${tier ? `, 상위 ${tier === "bolt" ? 1 : 10}%` : ""}`;

// 뽑은 카드를 host에 5장씩 두 줄로 세운다 (멈춘 그림). cards는 오래된 순, fresh: 끝에서부터 새로 나온 장수 — 그만큼만 솟아오른다
export function standCards({ el, host, cards, fresh, seasonImgs, formatBp }) {
  const holo = cards.some((c) => c.tier) ? holoStage(true) : null, px = 110 * Math.min(devicePixelRatio || 1, 2) / CARD_W;
  const painted = cards.map((card, i) => {
    const { entry, tier } = card, size = faceSize(px), face = canvasOf(...size), ink = tier ? canvasOf(...size) : face, art = tier ? canvasOf(...size) : face;
    const box = el("div", { class: "cpk-front", role: "img", ariaLabel: cardLabel(card, formatBp) }, face, tier ? ink : null);
    const node = el("li", { class: `${tier ? `is-${tier}` : ""}${i >= cards.length - fresh ? " is-new" : ""}` }, el("div", { class: "shop-sim-stand" }, tier ? el("div", { class: "cpk-glow" }, el("i")) : null, box), el("span", { ariaHidden: "true", text: formatBp(entry.bp) }));
    node.style.setProperty("--i", Math.max(0, i - cards.length + fresh));
    return { node, ready: paint(card, seasonImgs[entry.sc], px, art, ink).then(() => { if (tier) holo.add({ host: node, canvas: face, art }); node.classList.add("is-painted"); }) };
  });
  host.replaceChildren(...painted.map((c) => c.node));
  Promise.allSettled(painted.map((c) => c.ready)).then(() => holo?.stop());
}

// cardPackRound({ el, n, pick, commit, seasonImgs, formatBp, bpCoin }) → { round, end } (한 판과, 다 쓰고 치우기)
// pick(n) → [{ entry, tier }] (tier: "bolt" 상위 1%, "rainbow" 상위 10%, 없으면 일반), commit(picks): 팩을 뜯는 순간 기록 (상자에서 이어 깔 때는 없다)
export function cardPackRound({ el, n, pick, commit, seasonImgs, formatBp, bpCoin }) {
  const holo = holoStage();
  let closed = false;

  // 한 줄에 놓을 장수: 3장까지 한 줄 / 가로로 넓으면 5장씩 / 세로로 길면 3장씩 (10장은 3+4+3)
  function layout(stage) {
    const W = stage.clientWidth, H = stage.clientHeight, per = n <= 3 ? n : W < H ? 3 : 5, lines = Math.ceil(n / per);
    const rows = n === 10 && W < H ? [3, 4, 3] : Array.from({ length: lines }, (_, i) => Math.floor((n + i) / lines)), cols = Math.max(...rows);
    const u = unit(), gap = .2, foot = (n === 1 ? 42 : 30) * u, ratio = CARD_H / CARD_W;
    const w = Math.min((n === 1 ? 270 : 170) * u, (W - 24) / (cols + gap * (cols - 1)), (H / rows.length - foot - 8) / ratio), h = w * ratio;
    const spots = rows.flatMap((k, r) => Array.from({ length: k }, (_, i) => [(i - (k - 1) / 2) * w * (1 + gap), (r - (rows.length - 1) / 2) * (h + foot + 8) - foot / 2]));
    return { w, spots, packH: Math.min(H * .8, 430, W * .66 / .68) };
  }

  function makeCard(pick, w) {
    const { entry, tier } = pick;
    const px = w * Math.min(devicePixelRatio || 1, 2) / CARD_W, size = faceSize(px);
    const face = canvasOf(...size), ink = canvasOf(...size);
    const tilt = el("div", { class: "cpk-tilt" }), front = el("div", { class: "cpk-front" }, face, ink, el("span", { class: "cpk-price" }, formatBp(entry.bp), bpCoin()));
    const back = el("div", { class: "cpk-back" }, el("i"), el("img", { src: "/static/fclm-logo.png", alt: "" }));
    tilt.append(el("div", { class: "cpk-rotor" }, front, back));
    const node = el("div", { class: `cpk-card${tier ? ` is-${tier}` : ""}` }, tier ? el("div", { class: "cpk-glow" }, el("i")) : null, tilt);
    node.style.width = `${w}px`;

    const art = tier ? canvasOf(...size) : face;
    const ready = paint(pick, seasonImgs[entry.sc], px, art, ink).then(() => {
      if (closed) return;
      if (tier) holo.add({ host: node, tilt, canvas: face, art });
      node.classList.add("is-painted");
    });
    const card = { node, tilt, tier, ready };
    card.flip = () => {
      node.classList.add("is-open");
      node.role = "img"; node.ariaLabel = cardLabel(pick, formatBp);
    };
    return card;
  }

  async function round(r) {
    const { stage, dialog, live, wait } = r;
    holo.clear();
    r.say("화면을 누르거나 옆으로 끌어서 찢어 주세요");
    const picks = pick(n), { w, spots, packH } = layout(stage), cards = picks.map((p) => makeCard(p, w));
    const place = (c, x, y, scale = 1, turn = 0) => { c.node.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px) scale(${scale}) rotate(${turn}deg)`; };

    if (!r.reduce) {
      const packW = packH * .68, pack = makePack(el, packW, packH, await load("/static/fclm-logo.png")), area = el("div", { class: "cpk-hit" });
      if (!live()) return;
      cards.forEach((c, i) => { place(c, 0, packH * .04, Math.min(1, packW * .8 / w), (i - (n - 1) / 2) * .5); stage.append(c.node); });
      stage.append(pack.node, area); pack.node.focus({ preventScroll: true });
      const dir = await Promise.race([tearing(pack, area), r.skipping]);
      area.remove();
      if (!live()) return;
      commit?.(picks);
      if (!r.skipped) {
        // 조각은 날아가고, 카드가 솟은 뒤 팩은 아래로 떨어진다
        r.say("");
        r.burst(pack.node, CONFETTI.pack, 70, .12);
        pack.strip.animate([{ transform: "none", opacity: 1 }, { transform: `translate(${dir * 190}px, -240px) rotate(${dir * 75}deg)`, opacity: 0 }], { duration: 720, easing: "cubic-bezier(.2, .7, .4, 1)", fill: "forwards" });
        cards.forEach((c, i) => place(c, 0, -packH * .4, Math.min(1, packW * .8 / w), (i - (n - 1) / 2) * 1.4));
        await wait(430);
        pack.node.classList.add("is-gone");
        await wait(220);
      } else pack.node.remove();
      if (!live()) return;
    } else { commit?.(picks); r.skip(); cards.forEach((c) => stage.append(c.node)); }

    if (r.skipped) dialog.classList.add("is-still");
    cards.forEach((c, i) => { c.node.style.transitionDelay = `${r.skipped ? 0 : i * 45}ms`; place(c, ...spots[i]); });
    r.onResize = () => { const now = layout(stage); cards.forEach((c, i) => { c.node.style.transitionDelay = ""; c.node.style.width = `${now.w}px`; place(c, ...now.spots[i]); }); };
    await wait(480 + n * 45);
    if (!live()) return;
    for (const c of cards) if (c.tier === "bolt") { r.bolt(c.tilt, c.node.offsetWidth * .02, [.055, .067]); c.tilt.append(c.tilt.querySelector(".cpk-price")); } // 가장 좋은 카드는 뒤집히기 전부터 카드 윤곽(--shield)을 따라 번개가 친다. 가격은 번개 위로
    await Promise.race([Promise.all(cards.map((c) => c.ready)), r.skipping, sleep(3500)]); // 그림이 늦으면 뒷면으로 조금 기다린다
    if (!live()) return;
    stage.querySelector(".cpk-pack")?.remove();
    const common = cards.filter((c) => !c.tier);
    if (common.length) await r.tap("화면을 누르면 카드가 뒤집혀요");
    if (!live()) return;
    for (const c of common) { c.flip(); await wait(n === 1 ? 0 : 120); if (!live()) return; }
    // 빛나는 카드는 맨 끝에 한 장씩 눌러서, 번개 카드는 무지개보다도 나중에
    for (const c of [...cards.filter((x) => x.tier === "rainbow"), ...cards.filter((x) => x.tier === "bolt")]) {
      await wait(300);
      if (live()) await r.tap(`화면을 누르면 ${n > 1 ? "빛나는 " : ""}카드가 뒤집혀요`);
      if (!live()) return;
      c.flip();
      await wait(330);
      if (!live()) return;
      if (!r.skipped) r.burst(c.node, CONFETTI[c.tier], c.tier === "bolt" ? 150 : 80);
    }
    await wait(550);
    dialog.classList.remove("is-still");
    return picks;
  }
  return { round, end() { closed = true; holo.stop(); } };
}

export function openCardPack(opts) {
  const { round, end } = cardPackRound(opts);
  openStage({ ...opts, label: `카드팩 ${opts.n}개 열기`, className: "is-cards", round, onClose: () => { end(); opts.onClose?.(); } });
}
