// Squish Switch (reactbits.dev/micro/squish-switch) 바닐라판: 누르면 손잡이가 스프링으로 건너가며
// 속도만큼 가로로 늘어나고 세로로 눌린다. 값은 원본 기본값 (폭 76·높이 38 비율, 스프링 170/21.5/0.9, 늘어남 0.36).
// ponytail: 끌어서 넘기기는 뺐다 — 누르기만. 필요해지면 pointermove로 x를 직접 옮기면 된다.
const reduce = matchMedia("(prefers-reduced-motion: reduce)");

export function squishSwitch({ checked = false, onChange, ariaLabel, width = 40, height = 22 }) {
  const inset = Math.max(3, Math.round(height * 0.11));
  const thumb = height - 2 * inset;
  const min = inset, max = width - inset - thumb;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "squish-switch";
  btn.role = "switch";
  if (ariaLabel) btn.ariaLabel = ariaLabel;
  btn.style.cssText = `--ss-w:${width}px;--ss-h:${height}px;--ss-inset:${inset}px;--ss-thumb:${thumb}px`;
  const knob = document.createElement("span");
  knob.className = "squish-switch__thumb";
  btn.append(knob);

  let on = checked, x = on ? max : min, v = 0, raf = 0, last = 0;
  const K = 170, C = 21.5, M = 0.9, GAIN = 0.36;
  function render() {
    const s = 1 + Math.min(0.4, Math.abs(v) / 600) * GAIN; // 원본 stretchOf (px/s 기준)
    knob.style.transform = `translateX(${x.toFixed(2)}px) scale(${s.toFixed(3)}, ${(1 / s).toFixed(3)})`;
  }
  function frame(now) {
    const dt = Math.min((now - last) / 1000, 1 / 30) / 4;
    last = now;
    const t = on ? max : min;
    for (let k = 0; k < 4; k++) { v += ((-K * (x - t) - C * v) / M) * dt; x += v * dt; }
    if (Math.abs(x - t) < 0.01 && Math.abs(v) < 0.5) { x = t; v = 0; raf = 0; render(); return; }
    render();
    raf = requestAnimationFrame(frame);
  }
  function set(next, emit) {
    on = next;
    btn.ariaChecked = String(on);
    btn.toggleAttribute("data-on", on);
    if (reduce.matches) { x = on ? max : min; v = 0; render(); }
    else if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); }
    if (emit) onChange?.(on);
  }
  btn.addEventListener("click", () => set(!on, true));
  set(on, false);
  render();
  return Object.assign(btn, { set: (b) => set(b, false) });
}
