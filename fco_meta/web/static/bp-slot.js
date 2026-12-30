// BP 카드 슬롯: 누르면 돌기 시작해 왼쪽 칸부터 하나씩 멈추고, 멈출 때마다 합계가 올라간다.
import { openStage, GOLD_BITS } from "/static/open-stage.js";

export function bpSlotRound({ el, n, pick, commit, formatBp }) {
  const many = n > 10; // 수십 장이면 칸을 작게, 빠르게
  async function round(r) {
    const { stage, live } = r, picks = pick(n), spins = [];
    const sum = el("strong", { class: "slot-sum" }, "0"), reels = el("div", { class: "slot-reels", style: `--cols:${many ? 11 : Math.min(n, 5)};--cols-sm:${many ? 5 : n < 4 ? 1 : 2}` });
    const frame = el("div", { class: "slot-frame" }, el("div", { class: "slot-head" }, el("img", { src: "/static/fclm-logo.png", alt: "FCLM" }), el("span", {}, "합계 ", sum)), reels);
    stage.append(el("div", { class: "slot-wrap" }, frame));
    let total = 0;
    const stops = picks.map((p, i) => {
      // 위에서 두 번째 칸이 당첨. 지나가는 칸도 확률표대로 뽑아 채운다
      const strip = el("div", { class: "slot-strip" }, ...[...pick(1), p, ...pick(20 + Math.min(i, 9) * 3)].map((x) => el("span", { class: x.tier ? "is-gold" : "", text: formatBp(x.entry.bp) })));
      const reel = el("div", { class: "slot-reel", role: "img", ariaLabel: "돌아가는 칸" }, strip);
      reels.append(reel);
      const cell = strip.firstChild.offsetHeight, run = strip.childElementCount - 3; // 창에는 가운데 한 칸과 위아래 반 칸씩 보인다
      const spin = r.reduce ? null : strip.animate([
        { transform: `translateY(${-run * cell}px)`, easing: "cubic-bezier(.2, .55, .25, 1)" },
        { transform: `translateY(${cell * .16}px)`, offset: .93, easing: "ease-in-out" },
        { transform: "none" },
      ], { duration: (n === 1 ? 2300 : 1250) + i * (many ? 40 : 190) });
      spin?.pause(); spins.push(spin); // 누르기 전에는 물음표에 서 있다
      if (spin && !r.skipped) for (const start of [...strip.children].slice(-3)) { start.textContent = "?"; start.className = ""; }
      r.skipping.then(() => spin?.finish());
      return Promise.resolve(spin?.finished).catch(() => {}).then(() => {
        if (!live()) return;
        reel.classList.add("is-set"); reel.ariaLabel = `${formatBp(p.entry.bp)} BP`; if (p.tier) reel.classList.add("is-gold");
        total += p.entry.bp; sum.textContent = formatBp(total);
        if (p.tier && !r.skipped && !r.reduce) r.burst(reel, GOLD_BITS, n === 1 ? 120 : 36);
      });
    });
    await r.tap("화면을 누르면 슬롯이 돌아가요");
    if (!live()) return;
    commit(picks);
    if (!r.skipped) for (const spin of spins) spin?.play();
    await Promise.all(stops);
    await r.wait(n === 1 ? 500 : 350);
    return picks;
  }
  return { round, className: many ? "is-slot is-many" : "is-slot" };
}

export const openBpSlot = (opts) => openStage({ ...opts, label: `BP 카드 ${opts.n}개 열기`, ...bpSlotRound(opts) });
