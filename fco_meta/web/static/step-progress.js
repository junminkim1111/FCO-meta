// 단계 표시 (designbookmark "Step progress"를 옮김). 선이 현재 단계까지 스프링으로 차오르고,
// 끝난 단계는 체크가 그려지고, 현재 단계는 톡 튀어 오른다. 스프링 값(stiffness, damping)은 원본 그대로.
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
const S = (x, k, c) => ({ x, v: 0, t: x, k, c: reduce ? 2 * Math.sqrt(k) : c });
const step = (s, dt) => { s.v += (-s.k * (s.x - s.t) - s.c * s.v) * dt; s.x += s.v * dt; };
const clamp = (v) => Math.max(0, Math.min(1, v));

export function stepProgress(names, onPick) { // onPick(i)를 주면 점과 이름을 눌러 그 단계로 갈 수 있다
  const N = names.length, pos = (i) => `${(i / (N - 1)) * 100}%`;
  const bar = document.createElement("span"); bar.className = "stp-bar";
  const track = document.createElement("div"); track.className = "stp-track"; track.append(bar);
  const label = document.createElement("div"); label.className = "stp-names";
  const el = document.createElement("div"); el.className = "stp"; el.setAttribute("role", "list"); el.append(track, label);
  const steps = names.map((name, i) => {
    const d = document.createElement(onPick ? "button" : "span"); d.className = "stp-dot"; d.style.left = pos(i);
    d.innerHTML = `<b>${i + 1}</b><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;
    const nm = document.createElement("span"); nm.textContent = name; nm.style.left = pos(i); nm.setAttribute("role", "listitem");
    if (onPick) { d.type = "button"; d.ariaLabel = name; d.onclick = nm.onclick = () => onPick(i); }
    track.append(d); label.append(nm);
    return { d, num: d.firstChild, path: d.querySelector("path"), nm, f: S(0, 260, 24), c: S(0, 140, 20), p: S(1, 500, 14), on: S(0, 300, 26) };
  });
  const L = S(0, 160, 22);
  let cur = -1, raf = 0, last = 0;

  function render() {
    bar.style.width = `${clamp(L.x) * 100}%`;
    for (const s of steps) {
      const f = clamp(s.f.x), o = clamp(s.on.x);
      s.d.style.background = f > .01 ? `color-mix(in srgb, var(--sm-point) ${f * 100}%, var(--panel-strong))`
        : o > .01 ? `color-mix(in srgb, var(--text) ${o * 100}%, var(--panel-strong))` : "";
      s.d.style.color = o > .5 ? "var(--on-text)" : "";
      s.num.style.opacity = 1 - f;
      s.path.style.strokeDashoffset = 22 * (1 - clamp(s.c.x));
      s.d.style.transform = `scale(${s.p.x})`;
    }
  }
  function frame(now) {
    const dt = Math.min((now - last) / 1000, 1 / 30); last = now;
    let moving = false;
    for (let k = 0; k < 4; k++) for (const s of [L, ...steps.flatMap((s) => [s.f, s.c, s.p, s.on])]) {
      step(s, dt / 4);
      if (k === 3 && (Math.abs(s.x - s.t) > 1e-3 || Math.abs(s.v) > 1e-3)) moving = true;
    }
    render();
    raf = moving ? requestAnimationFrame(frame) : 0;
  }
  const kick = () => { if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); } };

  function go(i) {
    if (i === cur) return; cur = i;
    L.t = i / (N - 1);
    steps.forEach((s, k) => {
      const done = k < i;
      s.f.t = done ? 1 : 0; s.on.t = k === i ? 1 : 0;
      s.nm.classList.toggle("on", k <= i);
      s.nm.ariaCurrent = k === i ? "step" : null;
      if (done) setTimeout(() => { s.c.t = 1; kick(); }, 120); else s.c.t = 0;
    });
    steps[i].p.x = .7; steps[i].p.v = 6;
    kick();
  }
  return { el, go };
}
