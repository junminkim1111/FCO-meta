// Warm Tooltip — reactbits.dev/micro/warm-tooltip 를 바닐라 JS로 옮긴 것.
// 처음 올리면 0.4초 뒤에 톡 뜨고, 그 직후(0.3초 안) 옆 버튼으로 옮겨 가면 기다림 없이 말풍선이 그 자리로 미끄러져 간다.
// 원본의 motion 스프링은 CSS transition(같은 이징)으로, 기울기(lean)·길게 누르기·퓨즈 막대는 뺐다.
const DELAY = 400, WARM = 300, GRACE = 80, GAP = 8, MARGIN = 8, POP = 160, TRAVEL = 320;
const EASE = "cubic-bezier(.23, 1, .32, 1)";
const reduce = matchMedia("(prefers-reduced-motion: reduce)");

let tip = null, box = null, text = null, arrow = null, meas = null;
let current = null, openTimer = 0, leaveTimer = 0, closeTimer = 0, warmUntil = -Infinity, shown = false;

function build() {
  tip = document.createElement("span");
  tip.className = "warm-tooltip";
  tip.setAttribute("role", "tooltip");
  box = document.createElement("span"); box.className = "warm-tooltip__box";
  text = document.createElement("span"); text.className = "warm-tooltip__text";
  arrow = document.createElement("span"); arrow.className = "warm-tooltip__arrow";
  meas = document.createElement("span"); meas.className = "warm-tooltip__text warm-tooltip__meas";
  box.append(text, arrow, meas);
  tip.append(box);
  document.body.append(tip);
}

function place(t, animate) {
  const r = t.el.getBoundingClientRect();
  meas.textContent = t.label;
  const w = meas.offsetWidth + 20, h = meas.offsetHeight + 12;
  const cx = r.left + r.width / 2;
  const X = Math.min(Math.max(cx - w / 2, MARGIN), Math.max(MARGIN, innerWidth - MARGIN - w));
  const Y = t.side === "bottom" ? r.bottom + GAP : r.top - GAP - h;
  tip.style.transition = animate && !reduce.matches ? `transform ${TRAVEL}ms ${EASE}, width ${TRAVEL}ms ${EASE}, height ${TRAVEL}ms ${EASE}` : "none";
  tip.style.transform = `translate(${X}px, ${Y}px)`;
  tip.style.width = `${w}px`; tip.style.height = `${h}px`;
  arrow.dataset.side = t.side;
  arrow.style.left = `${Math.min(Math.max(cx - X, 10), w - 10)}px`;
  box.style.transformOrigin = t.side === "bottom" ? "center top" : "center bottom";
}

function show(t, mode) { // mode: cold(처음) · warm(옆으로 이동) · instant(키보드)
  clearTimeout(leaveTimer); clearTimeout(closeTimer);
  if (!tip) build();
  const wasShown = shown, swap = wasShown && current && current !== t;
  tip.hidden = false;
  if (swap || !wasShown) text.textContent = t.label;
  current = t; shown = true;
  place(t, wasShown); // 이미 떠 있으면 미끄러져 간다
  if (swap && !reduce.matches) text.animate([{ opacity: 0, transform: "translateY(4px)", filter: "blur(3px)" }, { opacity: 1, transform: "none", filter: "blur(0)" }], { duration: 140, easing: EASE });
  if (!wasShown) {
    if (mode === "cold" && !reduce.matches) box.animate([{ opacity: 0, transform: `scale(.94) translateY(${t.side === "bottom" ? -4 : 4}px)`, filter: "blur(4px)" }, { opacity: 1, transform: "none", filter: "blur(0)" }], { duration: POP, easing: EASE });
    box.style.opacity = "1";
  }
}

function hide(t, instant) {
  clearTimeout(openTimer);
  if (current !== t || !shown) return;
  clearTimeout(leaveTimer);
  const close = () => {
    warmUntil = performance.now() + WARM;
    if (instant || reduce.matches) { finish(); return; }
    const a = box.animate([{ opacity: 1 }, { opacity: 0 }], { duration: Math.round(POP * 0.8), easing: EASE, fill: "forwards" });
    closeTimer = setTimeout(() => { a.cancel(); finish(); }, Math.round(POP * 0.8));
  };
  if (instant) close(); else leaveTimer = setTimeout(close, GRACE);
}
function finish() { shown = false; current = null; if (tip) tip.hidden = true; }

// el: 말풍선을 달 칸, label: 글자, side: top|bottom
export function warmTooltip(el, label, { side = "top" } = {}) {
  const t = { el, label, side };
  const warm = () => shown || performance.now() < warmUntil;
  el.addEventListener("pointerenter", (e) => {
    if (e.pointerType === "touch" || e.buttons) return;
    clearTimeout(openTimer);
    if (warm()) show(t, "warm");
    else openTimer = setTimeout(() => show(t, "cold"), DELAY);
  });
  el.addEventListener("pointerleave", (e) => { if (e.pointerType !== "touch") { clearTimeout(openTimer); hide(t, false); } });
  el.addEventListener("pointerdown", () => { clearTimeout(openTimer); hide(t, true); });
  el.addEventListener("focusin", (e) => { if (e.target.matches?.(":focus-visible")) show(t, "instant"); });
  el.addEventListener("focusout", () => hide(t, true));
  el.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(t, true); });
  return t;
}
