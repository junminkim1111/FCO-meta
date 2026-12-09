// Underline Tab mode switcher + interruptible 3D card-flip controller.
// Adapted to plain DOM / ES module from:
// - UILora Sliding Underline Tabs (https://www.uilora.com/)
// - Bencho icon-bar two-phase elastic indicator (https://bencho.dev/blocks)
// - React Bits Flip Card spring physics & sweep glare (https://reactbits.dev/)

const CARD_STIFFNESS = 340;
const CARD_DAMPING = 36;
const STAGGER_MS = 55;
const DIP_SCALE = 0.025;
const DIP_Z = 14;

const BAR_FAST_K = 440;
const BAR_SLOW_K = 260;
const BAR_DAMPING = 30;
const BAR_INSET = 10;

const stepSpring = (s, dt, k, c) => {
  s.v += (-k * (s.x - s.t) - c * s.v) * dt;
  s.x += s.v * dt;
};

const settledSpring = (s) => Math.abs(s.x - s.t) < 0.08 && Math.abs(s.v) < 0.25;

export function mountModeFlip({
  control,
  cards = [],
  items = [
    { value: "official", label: "공식경기" },
    { value: "manager", label: "감독모드" },
  ],
  value = items[0].value,
  ariaLabel = "랭킹 모드 전환",
  onChange,
} = {}) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let current = value;

  const group = document.createElement("div");
  group.className = "mode-underline";
  group.setAttribute("role", "radiogroup");
  group.setAttribute("aria-label", ariaLabel);

  const buttons = items.map((item, idx) => {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "radio");
    b.dataset.mode = item.value;
    b.textContent = item.label;
    b.addEventListener("click", () => set(item.value));
    b.addEventListener("keydown", (ev) => {
      const delta = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[ev.key];
      if (!delta && ev.key !== "Home" && ev.key !== "End") return;
      ev.preventDefault();
      const nextIdx = ev.key === "Home"
        ? 0
        : ev.key === "End"
          ? buttons.length - 1
          : (idx + delta + buttons.length) % buttons.length;
      buttons[nextIdx].focus();
      set(items[nextIdx].value);
    });
    return b;
  });

  const bar = document.createElement("span");
  bar.className = "underline-bar";
  bar.setAttribute("aria-hidden", "true");
  group.append(...buttons, bar);
  control.replaceChildren(group);

  const trail = { x: 0, v: 0, t: 0 };
  const lead = { x: 0, v: 0, t: 0 };

  const initialAngle = current === items[1].value ? 180 : 0;
  const cardStates = cards.filter(Boolean).map((el) => ({
    el,
    front: el.querySelector(".face-front"),
    back: el.querySelector(".face-back"),
    sheens: [...el.querySelectorAll(".flip-sheen")],
    angle: initialAngle,
    vel: 0,
    target: initialAngle,
  }));

  let staggerTimer = 0;
  let raf = 0;
  let last = 0;

  function syncButtons() {
    buttons.forEach((b, i) => {
      const on = items[i].value === current;
      b.setAttribute("aria-checked", String(on));
      b.tabIndex = on ? 0 : -1;
    });
  }

  function renderBar() {
    if (lead.t === 0 && trail.t === 0 && lead.x === 0 && trail.x === 0) return;
    const x = Math.min(lead.x, trail.x);
    const w = Math.max(8, Math.abs(lead.x - trail.x));
    bar.style.transform = `translateX(${x.toFixed(2)}px) scaleX(${(w / 100).toFixed(4)})`;
  }

  function renderCard(c) {
    const a = c.angle;
    const rad = (a * Math.PI) / 180;
    const mid = Math.abs(Math.sin(rad));
    const settled = Math.abs(a - c.target) < 0.08 && Math.abs(c.vel) < 0.25;

    if (reduced.matches) {
      c.el.style.transform = "none";
    } else if (settled) {
      c.el.style.transform = `rotateY(${c.target}deg)`;
    } else {
      const scale = 1 - DIP_SCALE * mid;
      const z = -DIP_Z * mid;
      c.el.style.transform = `translateZ(${z.toFixed(2)}px) rotateY(${a.toFixed(2)}deg) scale(${scale.toFixed(4)})`;
    }

    const sheenOpacity = reduced.matches || settled ? 0 : Math.min(0.65, mid * 0.65);
    const sheenPos = `${(50 + Math.cos(rad) * 45).toFixed(1)}% 0%`;
    for (const sh of c.sheens) {
      sh.style.opacity = sheenOpacity.toFixed(3);
      sh.style.backgroundPosition = sheenPos;
    }

    const showBack = reduced.matches ? current === items[1].value : a >= 90;
    c.el.classList.toggle("is-back-active", showBack);
    if (c.front) {
      c.front.inert = showBack;
      c.front.setAttribute("aria-hidden", String(showBack));
    }
    if (c.back) {
      c.back.inert = !showBack;
      c.back.setAttribute("aria-hidden", String(!showBack));
    }
  }

  function measure(immediate = false) {
    const idx = items.findIndex((item) => item.value === current);
    const btn = buttons[Math.max(0, idx)];
    if (!btn || !btn.offsetWidth) return;
    const l = btn.offsetLeft + BAR_INSET;
    const r = btn.offsetLeft + btn.offsetWidth - BAR_INSET;
    trail.t = l;
    lead.t = r;
    if (immediate || reduced.matches) {
      trail.x = l;
      trail.v = 0;
      lead.x = r;
      lead.v = 0;
      renderBar();
    }
  }

  function tick(now) {
    const dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60;
    last = now;

    if (reduced.matches) {
      lead.x = lead.t; lead.v = 0;
      trail.x = trail.t; trail.v = 0;
      for (const c of cardStates) { c.angle = c.target; c.vel = 0; }
    } else {
      const movingRight = lead.t > trail.x;
      const leftK = movingRight ? BAR_SLOW_K : BAR_FAST_K;
      const rightK = movingRight ? BAR_FAST_K : BAR_SLOW_K;
      for (let i = 0; i < 4; i++) {
        const sub = dt / 4;
        stepSpring(trail, sub, leftK, BAR_DAMPING);
        stepSpring(lead, sub, rightK, BAR_DAMPING);
        for (const c of cardStates) {
          c.vel += (-CARD_STIFFNESS * (c.angle - c.target) - CARD_DAMPING * c.vel) * sub;
          c.angle += c.vel * sub;
        }
      }
    }

    renderBar();
    for (const c of cardStates) renderCard(c);

    const barDone = settledSpring(lead) && settledSpring(trail);
    const cardsDone = cardStates.every((c) => Math.abs(c.angle - c.target) < 0.08 && Math.abs(c.vel) < 0.25);
    if (barDone && cardsDone) {
      lead.x = lead.t; lead.v = 0;
      trail.x = trail.t; trail.v = 0;
      for (const c of cardStates) { c.angle = c.target; c.vel = 0; renderCard(c); }
      renderBar();
      raf = 0;
      last = 0;
      return;
    }

    raf = requestAnimationFrame(tick);
  }

  function kick() {
    if (!raf) {
      last = 0;
      raf = requestAnimationFrame(tick);
    }
  }

  function snapAll() {
    clearTimeout(staggerTimer);
    const targetAngle = current === items[1].value ? 180 : 0;
    for (const c of cardStates) {
      c.angle = c.target = targetAngle;
      c.vel = 0;
      renderCard(c);
    }
    measure(true);
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
      last = 0;
    }
  }

  function set(nextValue, { silent = false } = {}) {
    if (nextValue === current || !items.some((i) => i.value === nextValue)) return;
    current = nextValue;
    syncButtons();
    measure(false);

    const targetAngle = nextValue === items[1].value ? 180 : 0;
    clearTimeout(staggerTimer);

    if (reduced.matches) {
      snapAll();
    } else {
      if (cardStates[0]) cardStates[0].target = targetAngle;
      if (cardStates.length > 1) {
        staggerTimer = setTimeout(() => {
          for (let i = 1; i < cardStates.length; i++) cardStates[i].target = targetAngle;
          kick();
        }, STAGGER_MS);
      }
      kick();
    }

    if (!silent) onChange?.(nextValue);
  }

  syncButtons();
  snapAll();

  addEventListener("resize", () => measure(true));
  document.fonts?.ready?.then(() => measure(true));
  reduced.addEventListener("change", snapAll);

  return { set, remeasure: () => measure(true) };
}
