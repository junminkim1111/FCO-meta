// 개봉 창 공용 틀 (카드깡 card-pack.js · 캡슐뽑기 capsule.js · BP 슬롯 bp-slot.js · 처음부터 까보기 unbox.js): 화면을 덮는 창, 위쪽 버튼, 무대, 안내와 결과, 꽃가루
import { electricBorder } from "/static/electric-border.js"; // 스쿼드봇 버튼과 같은 번개

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
export const clamp = (v) => Math.min(1, Math.max(0, v));
export const canvasOf = (w, h) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; };
// 창 크기에 맞춘 배율. 작은 화면은 1, 큰 모니터일수록 조금씩 커진다 (창이 커지는 폭의 40%). CSS는 var(--u)(= 1px × 배율)로 같은 값을 쓴다
export const unit = () => Math.max(1, .6 + .4 * Math.min(innerWidth / 1050, innerHeight / 820));
export const GOLD_BITS = ["#ffe9a8", "#ffd34d", "#d9a21b", "#fff"], BOLT_BITS = ["#fff", "#c7d2fe", "#a5b4fc", "#818cf8"];

function confetti(canvas) {
  const g = canvas.getContext("2d");
  let bits = [], raf = 0;
  const tick = () => {
    g.clearRect(0, 0, canvas.width, canvas.height);
    bits = bits.filter((b) => b.life > 0);
    for (const b of bits) {
      b.vx *= .985; b.vy = b.vy * .985 + .28 * b.u; b.x += b.vx; b.y += b.vy; b.a += b.va; b.life -= .013;
      g.save(); g.globalAlpha = Math.min(1, b.life * 2.5); g.translate(b.x, b.y); g.rotate(b.a); g.scale(1, Math.cos(b.a * 1.7));
      g.fillStyle = b.color; g.fillRect(-b.w / 2, -b.h / 2, b.w, b.h); g.restore();
    }
    raf = bits.length ? requestAnimationFrame(tick) : 0;
  };
  return (node, palette, count, at = .5) => {
    const r = node.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height * at, u = unit();
    canvas.width = canvas.clientWidth; canvas.height = canvas.clientHeight;
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2, v = (3 + Math.random() * 11) * u;
      bits.push({ x, y, u, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 5 * u, a, va: (Math.random() - .5) * .3, w: (4 + Math.random() * 6) * u, h: (3 + Math.random() * 4) * u, life: .8 + Math.random() * .5, color: palette[i % palette.length] });
    }
    if (!raf) raf = requestAnimationFrame(tick);
  };
}

// 0~1 → "4.2%", 딱 떨어지면 "1%" (너무 작으면 "0.01% 이내")
export const topText = (share) => { const top = share * 100; return top < .01 ? "0.01% 이내" : `${Number(top.toFixed(top < 1 ? 2 : 1))}%`; };

// 창 하나를 띄운다. play(round)로 한 판씩 돌리고, stop()은 하던 판을 그만두고 무대를 비운다.
// round(r): 한 판을 진행하고 뽑은 것들 [{ entry }]을 돌려준다. 중간에 r.live()가 거짓이면 창이 닫힌 것이니 그만둔다.
// r: { stage, dialog, reduce, live, wait(ms), skipping, skipped, skip, say(글), tap(글): 화면을 누를 때까지 멈춤, burst(node, 색, 개수, 높이), bolt(node, 모서리, 위아래로 솟은 높이) → 끄는 함수, onResize }
export function openShell({ el, label, className = "", onClose }) {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const stage = el("div", { class: "cpk-stage" }), bits = el("canvas", { class: "cpk-confetti", ariaHidden: "true" });
  const hint = el("p", { class: "cpk-hint" }), result = el("div", { class: "cpk-result", ariaLive: "polite" });
  const skipBtn = el("button", { type: "button", class: "cpk-btn", text: "건너뛰기" });
  const closeBtn = el("button", { type: "button", class: "cpk-btn", text: "닫기" }), top = el("div", { class: "cpk-top" }, skipBtn, closeBtn);
  const dialog = el("dialog", { class: `cpk ${className}`, ariaLabel: label }, top, stage, el("div", { class: "cpk-foot" }, hint, result), bits);
  const burst = confetti(bits);
  // 번개 테두리. 새 판이 시작되거나 창이 닫히면 모두 걷는다. 경량 모드에서는 만들지 않는다
  const bolts = [], calm = () => { while (bolts.length) bolts.pop()(); };
  const bolt = (node, borderRadius, peaks) => {
    if (document.documentElement.hasAttribute("data-lite")) return () => {};
    const box = el("div", { class: "cpk-bolt" }); node.append(box);
    const k = Math.min(1, Math.max(.45, box.offsetWidth / 170)); // 작은 카드는 번개도 가늘게 (글씨가 묻히지 않게)
    const off = electricBorder(box, { color: "#4f6fff", thickness: 2.4 * k, spread: .8 * k, strands: 5, chaos: 1.3 * k, glow: 2, intensity: 1.5, arcs: 4, borderRadius, peaks });
    bolts.push(off);
    return off;
  };
  let alive = true, turn = 0, now = null;
  const fit = () => dialog.style.setProperty("--u", `${unit()}px`), onResize = () => { fit(); now?.onResize?.(); };
  fit();
  document.body.append(dialog); if (document.documentElement.classList.contains("touring")) dialog.open = true; else dialog.showModal(); // 둘러보기(tour.js) 중에는 아바타와 말풍선 아래에, 초점은 그대로 두고 띄운다
  addEventListener("resize", onResize);
  closeBtn.onclick = () => dialog.close();
  dialog.onclose = () => { alive = false; calm(); removeEventListener("resize", onResize); dialog.remove(); onClose?.(); };

  // 화면을 누를 때까지 기다린다. 위쪽 버튼과 왼쪽 개봉 순서만 빼고 어디든 된다 (글도 버튼이라 엔터로도 넘어간다)
  const tap = (text, host = hint, ...more) => new Promise((done) => {
    const next = el("button", { type: "button", class: "cpk-next", text }), since = performance.now();
    host.replaceChildren(...more, next); next.focus({ preventScroll: true });
    dialog.onclick = (e) => {
      if (e.timeStamp - since < 300 || e.target.closest(".cpk-btn, .ub-side")) return; // 잇따라 누른 것이 다음 것까지 넘기지 않게
      const unfolded = dialog.querySelector(".ub-side.is-open > .ub-bar"); // 휴대폰에서 펼쳐 둔 개봉 순서부터 접는다
      if (unfolded) return unfolded.click();
      dialog.onclick = null; done();
    };
  });

  const stop = () => { turn++; dialog.onclick = null; calm(); stage.replaceChildren(); result.replaceChildren(); hint.textContent = ""; skipBtn.hidden = true; dialog.classList.remove("is-done"); };
  async function play(round) {
    stop();
    const id = turn;
    let skip;
    const r = now = { stage, dialog, reduce, burst, bolt, skipped: false, onResize: null, live: () => alive && id === turn, say: (text) => { hint.textContent = text; } };
    r.skipping = new Promise((done) => { skip = done; });
    r.skip = skipBtn.onclick = () => { r.skipped = true; skip(); };
    r.wait = (ms) => Promise.race([sleep(ms), r.skipping]);
    r.tap = async (text) => { if (r.skipped || reduce) return; await Promise.race([tap(text), r.skipping]); dialog.onclick = null; r.say(""); };
    skipBtn.hidden = false;
    const picks = await round(r);
    if (!r.live()) return;
    skipBtn.hidden = true; r.say(""); dialog.classList.add("is-done");
    return picks;
  }
  return { dialog, stage, result, top, play, stop, tap };
}

// 얻은 BP 위에 적는 '상위 4.2%'
export const rankText = (el, share) => el("span", { class: `cpk-diff cpk-rank ${share <= .5 ? "pos" : ""}`, text: `상위 ${topText(share)}` });

// 상자에서 나온 것들의 등수: "1등팩", 여러 개면 "2등팩 · 4등팩 ×9"
export function placeText(picks) {
  const count = new Map();
  for (const { entry, rank } of [...picks].sort((a, b) => a.rank - b.rank)) { const name = `${rank}등${/pack|table|bundle/.test(entry.kind) ? "팩" : ""}`; count.set(name, (count.get(name) || 0) + 1); }
  return [...count].map(([name, n]) => (n > 1 ? `${name}\u00a0×${n}` : name)).join(" · ");
}

// 같은 것 n개를 여는 창. 다 열면 결과와 '한 번 더 열기'
// topShare(entries) → 이만큼 이상 나올 확률. 있으면(상자) 얻은 BP 대신 나온 것들의 등수, 기댓값 합계, 상위 몇 %인지를 보여 준다
// rank(entries) → 같은 확률. 있으면(선수팩) 얻은 BP 위에 상위 몇 %인지 적는다
export function openStage({ el, n, label, className = "", topShare, rank, expected, formatBp, bpCoin, onClose, round }) {
  const { result, play } = openShell({ el, label, className: `${n === 1 ? "is-one" : ""} ${className}`, onClose });
  (async function open() {
    const picks = await play(round);
    if (!picks) return;
    const total = picks.reduce((t, p) => t + (Number(p.entry.bp) || 0), 0), diff = expected > 0 ? (total / (expected * n) - 1) * 100 : null;
    const again = el("button", { type: "button", class: "cpk-again", text: "한 번 더 열기", onclick: open });
    const top = topShare?.(picks.map((p) => p.entry));
    result.replaceChildren(rank ? rankText(el, rank(picks.map((p) => p.entry))) : topShare ? el("span", { class: "cpk-rank", text: placeText(picks) }) : "", topShare ? el("span", { class: "cpk-k", text: "기댓값 합계" }) : "", el("strong", { class: "cpk-total" }, topShare ? formatBp(total) : `총 ${formatBp(total)}`, bpCoin()),
      topShare ? el("span", { class: `cpk-diff ${top <= .5 ? "pos" : ""}`, text: `상위 ${topText(top)}` })
        : diff == null ? "" : el("span", { class: `cpk-diff ${diff >= 0 ? "pos" : "neg"}`, text: `평균보다 ${diff >= 0 ? "+" : ""}${diff.toFixed(1)}%` }), again);
    again.focus({ preventScroll: true });
  })();
}
