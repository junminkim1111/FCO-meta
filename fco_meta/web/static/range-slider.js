// Squad-value range filter popover with dual-thumb spring slider + direct 억 inputs.
// Range slider motion adapted to plain DOM / ES module from DesignBookmark:
// - https://designbookmark.com/motion/range-slider
// - https://designbookmark.com/motion-src/range-slider/range.js
// - https://designbookmark.com/motion-src/shared/tokens.css (260/24 thumbs, 300/26 bubble merge)

const STOPS = [0, 10, 30, 60, 100, 200, 400, 700, 1000];
const MAX_VAL = 800; // 8 visual segments of 100
const MAX_EOK = 100_000;

const THUMB_K = 260;
const THUMB_C = 24;
const MERGE_K = 300;
const MERGE_C = 26;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const stopLabel = (idx) => (idx === STOPS.length - 1 ? "1,000억+" : `${STOPS[idx]}억`);

const eokLabel = (eok, isUpper = false) => {
  if (eok == null) return isUpper ? "1,000억+" : "0억";
  return `${eok.toLocaleString()}억`;
};

const eokToPos = (eok, isMax) => {
  if (eok == null) return isMax ? MAX_VAL : 0;
  if (eok <= 0) return 0;
  const top = STOPS[STOPS.length - 1];
  if (eok >= top) return MAX_VAL;
  for (let i = 0; i < STOPS.length - 1; i++) {
    const a = STOPS[i], b = STOPS[i + 1];
    if (eok <= b) return (i + (eok - a) / (b - a)) * 100;
  }
  return MAX_VAL;
};

export function formatSvRange(min, max) {
  if (min == null && max == null) return "";
  if (min == null) return `${max.toLocaleString()}억 미만`;
  if (max == null) return `${min.toLocaleString()}억 이상`;
  return `${min.toLocaleString()}억 ~ ${max.toLocaleString()}억`;
}

export function mountSquadValueFilter(container, { onChange } = {}) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "sv-btn";
  btn.setAttribute("aria-expanded", "false");
  btn.setAttribute("aria-haspopup", "dialog");
  btn.setAttribute("aria-label", "구단가치 범위 설정");
  btn.title = "구단가치 범위 설정";
  btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><g transform="translate(0 -0.32)"><path d="M6.08 7.68C4.28 5.45 4.73 4.5 7.6 4.5L16.4 4.5C19.27 4.5 19.73 5.45 17.92 7.68L14.26 12.18C14.08 12.4 14 12.63 14 12.91L14 18.02C14 18.36 13.87 18.57 13.57 18.72L11.13 19.94C10.34 20.33 10 20.12 10 19.24L10 12.91C10 12.63 9.92 12.4 9.74 12.18L6.08 7.68Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" stroke-miterlimit="10"/></g></svg>`;

  const pop = document.createElement("div");
  pop.className = "sv-popover";
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "구단가치 범위 설정");
  pop.hidden = true;
  pop.innerHTML = `
    <div class="sv-pop-head">
      <div class="rng-meta"><span class="rng-title">구단가치</span><span class="rng-val">전체</span></div>
      <button type="button" class="rng-reset" hidden>초기화</button>
    </div>
    <div class="rng-area">
      <span class="rng-tip" data-tip="a"></span>
      <span class="rng-tip" data-tip="b"></span>
      <span class="rng-tip" data-tip="m"></span>
      <div class="rng-track"><span class="rng-fill"></span></div>
      <button type="button" class="rng-th" data-th="a" role="slider" aria-label="최소 구단가치" aria-valuemin="0" aria-valuemax="8" aria-valuenow="0"></button>
      <button type="button" class="rng-th" data-th="b" role="slider" aria-label="최대 구단가치" aria-valuemin="0" aria-valuemax="8" aria-valuenow="8"></button>
    </div>
    <div class="rng-ticks" aria-hidden="true">
      <span>0억</span><span>30억</span><span>100억</span><span>400억</span><span>1,000억+</span>
    </div>
    <form class="sv-inputs" novalidate>
      <label class="sv-field">
        <input type="text" inputmode="numeric" maxlength="5" data-input="min" placeholder="최소" aria-label="최소 구단가치(억)">
        <span>억</span>
      </label>
      <span class="sv-sep" aria-hidden="true">~</span>
      <label class="sv-field">
        <input type="text" inputmode="numeric" maxlength="5" data-input="max" placeholder="최대" aria-label="최대 구단가치(억)">
        <span>억</span>
      </label>
      <button type="submit" class="sv-apply">적용</button>
    </form>
    <p class="sv-err" role="alert" hidden></p>
  `;

  container.replaceChildren(btn, pop);

  const valEl = pop.querySelector(".rng-val");
  const resetBtn = pop.querySelector(".rng-reset");
  const area = pop.querySelector(".rng-area");
  const track = pop.querySelector(".rng-track");
  const fill = pop.querySelector(".rng-fill");
  const thA = pop.querySelector('[data-th="a"]');
  const thB = pop.querySelector('[data-th="b"]');
  const tipA = pop.querySelector('[data-tip="a"]');
  const tipB = pop.querySelector('[data-tip="b"]');
  const tipM = pop.querySelector('[data-tip="m"]');
  const form = pop.querySelector(".sv-inputs");
  const minInput = pop.querySelector('[data-input="min"]');
  const maxInput = pop.querySelector('[data-input="max"]');
  const errEl = pop.querySelector(".sv-err");

  const va = { x: 0, v: 0, t: 0, k: THUMB_K, c: THUMB_C };
  const vb = { x: MAX_VAL, v: 0, t: MAX_VAL, k: THUMB_K, c: THUMB_C };
  const M = { x: 0, v: 0, t: 0, k: MERGE_K, c: MERGE_C };

  let curMin = null;
  let curMax = null;
  let customLabels = false;
  let displayMin = null;
  let displayMax = null;

  let drag = null;
  let raf = 0;
  let last = 0;

  const gapV = () => {
    const w = area.clientWidth;
    return w > 0 ? Math.max(100, (34 / w) * MAX_VAL) : 100;
  };

  const stepSpring = (s, dt) => {
    const damp = reduced.matches ? 2 * Math.sqrt(s.k) : s.c;
    s.v += (-s.k * (s.x - s.t) - damp * s.v) * dt;
    s.x += s.v * dt;
  };

  function setError(msg) {
    errEl.textContent = msg || "";
    errEl.hidden = !msg;
  }

  function syncHeaderAndButton(min, max) {
    const text = formatSvRange(min, max);
    valEl.textContent = text || "전체";
    resetBtn.hidden = min == null && max == null;
  }

  function syncButtonState(min, max) {
    const active = min != null || max != null;
    const text = formatSvRange(min, max);
    btn.classList.toggle("active", active);
    const label = active ? `구단가치 필터: ${text}` : "구단가치 범위 설정";
    btn.title = label;
    btn.setAttribute("aria-label", label);
  }

  function syncInputs(min, max) {
    minInput.value = min == null ? "" : String(min);
    maxInput.value = max == null ? "" : String(max);
  }

  function snapIndicesFromTargets() {
    let ia = clamp(Math.round(va.t / 100), 0, STOPS.length - 2);
    let ib = clamp(Math.round(vb.t / 100), 1, STOPS.length - 1);
    if (ia >= ib) {
      if (drag?.isA) ia = ib - 1;
      else ib = ia + 1;
    }
    return [ia, ib];
  }

  function render() {
    const w = area.clientWidth;
    if (w <= 0) return;

    const xa = (va.x / MAX_VAL) * w;
    const xb = (vb.x / MAX_VAL) * w;
    thA.style.transform = `translateX(${xa.toFixed(2)}px)`;
    thB.style.transform = `translateX(${xb.toFixed(2)}px)`;
    fill.style.left = `${xa.toFixed(2)}px`;
    fill.style.width = `${Math.max(0, xb - xa).toFixed(2)}px`;

    let aText, bText, mText, aNow, bNow;
    if (customLabels) {
      aText = eokLabel(displayMin, false);
      bText = eokLabel(displayMax, true);
      mText = formatSvRange(displayMin, displayMax) || "전체";
      aNow = clamp(Math.round(va.x / 100), 0, STOPS.length - 1);
      bNow = clamp(Math.round(vb.x / 100), 0, STOPS.length - 1);
    } else {
      const ia = clamp(Math.round(va.x / 100), 0, STOPS.length - 2);
      const ib = clamp(Math.round(vb.x / 100), ia + 1, STOPS.length - 1);
      const minV = ia === 0 ? null : STOPS[ia];
      const maxV = ib === STOPS.length - 1 ? null : STOPS[ib];
      aText = stopLabel(ia);
      bText = stopLabel(ib);
      mText = formatSvRange(minV, maxV) || "전체";
      aNow = ia;
      bNow = ib;
    }

    thA.setAttribute("aria-valuenow", String(aNow));
    thA.setAttribute("aria-valuetext", aText);
    thB.setAttribute("aria-valuenow", String(bNow));
    thB.setAttribute("aria-valuetext", bText);

    tipA.textContent = aText;
    tipB.textContent = bText;
    tipM.textContent = mText;

    const bwA = tipA.offsetWidth || 36;
    const bwB = tipB.offsetWidth || 44;
    const bwM = tipM.offsetWidth || 72;
    const cxA = clamp(xa, bwA / 2, Math.max(bwA / 2, w - bwA / 2));
    const cxB = clamp(xb, bwB / 2, Math.max(bwB / 2, w - bwB / 2));
    const wantM = (cxB - cxA) < (bwA + bwB) / 2 + 12 ? 1 : 0;
    if (M.t !== wantM) {
      M.t = wantM;
      kick();
    }
    const m = reduced.matches ? wantM : clamp(M.x, 0, 1);

    const tipAt = (el, cx, bw, vel, o, sc) => {
      const tilt = reduced.matches ? 0 : clamp((vel / MAX_VAL) * w * -0.02, -12, 12);
      const left = clamp(cx - bw / 2, 0, Math.max(0, w - bw));
      el.style.opacity = o.toFixed(3);
      el.style.transform = `translateX(${left.toFixed(2)}px) rotate(${tilt.toFixed(2)}deg) scale(${sc.toFixed(3)})`;
    };

    const midCx = clamp((cxA + cxB) / 2, bwM / 2, Math.max(bwM / 2, w - bwM / 2));
    tipAt(tipA, cxA + (midCx - cxA) * m, bwA, va.v, 1 - m, 1 - 0.2 * m);
    tipAt(tipB, cxB + (midCx - cxB) * m, bwB, vb.v, 1 - m, 1 - 0.2 * m);
    tipAt(tipM, midCx, bwM, (va.v + vb.v) / 2, m, 0.8 + 0.2 * m);
  }

  function tick(now) {
    if (pop.hidden) {
      raf = 0;
      last = 0;
      return;
    }
    const dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60;
    last = now;

    if (reduced.matches) {
      va.x = va.t; va.v = 0;
      vb.x = vb.t; vb.v = 0;
      M.x = M.t; M.v = 0;
    } else {
      for (let i = 0; i < 4; i++) {
        const sub = dt / 4;
        stepSpring(va, sub);
        stepSpring(vb, sub);
        stepSpring(M, sub);
      }
    }

    render();

    const settled =
      Math.abs(va.x - va.t) < 0.08 && Math.abs(va.v) < 0.25 &&
      Math.abs(vb.x - vb.t) < 0.08 && Math.abs(vb.v) < 0.25 &&
      Math.abs(M.x - M.t) < 0.01 && Math.abs(M.v) < 0.05;

    if (settled) {
      va.x = va.t; va.v = 0;
      vb.x = vb.t; vb.v = 0;
      M.x = M.t; M.v = 0;
      render();
      raf = 0;
      last = 0;
      return;
    }

    raf = requestAnimationFrame(tick);
  }

  function kick() {
    if (pop.hidden) return;
    if (!raf) {
      last = 0;
      raf = requestAnimationFrame(tick);
    }
  }

  function remeasure() {
    if (pop.hidden) return;
    const w = area.clientWidth;
    if (w <= 0) return;
    const bwA = tipA.offsetWidth || 36;
    const bwB = tipB.offsetWidth || 44;
    const cxA = clamp((va.x / MAX_VAL) * w, bwA / 2, Math.max(bwA / 2, w - bwA / 2));
    const cxB = clamp((vb.x / MAX_VAL) * w, bwB / 2, Math.max(bwB / 2, w - bwB / 2));
    M.x = M.t = (cxB - cxA) < (bwA + bwB) / 2 + 12 ? 1 : 0;
    M.v = 0;
    render();
  }

  function commitRange(min, max, { updateInputs = true } = {}) {
    curMin = min;
    curMax = max;
    syncHeaderAndButton(min, max);
    syncButtonState(min, max);
    if (updateInputs) syncInputs(min, max);
    onChange?.({ min, max });
  }

  function commitSnapFromSlider() {
    const [ia, ib] = snapIndicesFromTargets();
    va.t = ia * 100;
    vb.t = ib * 100;
    if (reduced.matches) {
      va.x = va.t; va.v = 0;
      vb.x = vb.t; vb.v = 0;
    }
    customLabels = false;
    const nextMin = ia === 0 ? null : STOPS[ia];
    const nextMax = ib === STOPS.length - 1 ? null : STOPS[ib];
    displayMin = nextMin;
    displayMax = nextMax;
    setError("");
    kick();
    if (nextMin !== curMin || nextMax !== curMax) {
      commitRange(nextMin, nextMax, { updateInputs: true });
    } else {
      syncHeaderAndButton(nextMin, nextMax);
      syncInputs(nextMin, nextMax);
    }
  }

  function bindThumb(el, s, isA) {
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      customLabels = false;
      setError("");
      drag = { s, isA, id: e.pointerId };
      try { el.setPointerCapture(e.pointerId); } catch {}
    });

    el.addEventListener("pointermove", (e) => {
      if (!drag || drag.s !== s || drag.id !== e.pointerId) return;
      const r = area.getBoundingClientRect();
      if (!r.width) return;
      let v = clamp(((e.clientX - r.left) / r.width) * MAX_VAL, 0, MAX_VAL);
      v = isA ? Math.min(v, vb.t - gapV()) : Math.max(v, va.t + gapV());
      s.t = v;
      if (reduced.matches) s.x = v;
      const [ia, ib] = snapIndicesFromTargets();
      const liveMin = ia === 0 ? null : STOPS[ia];
      const liveMax = ib === STOPS.length - 1 ? null : STOPS[ib];
      syncHeaderAndButton(liveMin, liveMax);
      syncInputs(liveMin, liveMax);
      kick();
    });

    const end = (e) => {
      if (!drag || drag.s !== s || (e && drag.id !== e.pointerId)) return;
      commitSnapFromSlider();
      drag = null;
    };
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);

    el.addEventListener("keydown", (e) => {
      const d = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
      if (!d) return;
      e.preventDefault();
      customLabels = false;
      setError("");
      let [ia, ib] = snapIndicesFromTargets();
      if (isA) ia = clamp(ia + d, 0, ib - 1);
      else ib = clamp(ib + d, ia + 1, STOPS.length - 1);
      va.t = ia * 100;
      vb.t = ib * 100;
      if (reduced.matches) {
        va.x = va.t; va.v = 0;
        vb.x = vb.t; vb.v = 0;
      }
      const nextMin = ia === 0 ? null : STOPS[ia];
      const nextMax = ib === STOPS.length - 1 ? null : STOPS[ib];
      displayMin = nextMin;
      displayMax = nextMax;
      kick();
      if (nextMin !== curMin || nextMax !== curMax) commitRange(nextMin, nextMax, { updateInputs: true });
    });
  }

  track.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const r = area.getBoundingClientRect();
    if (!r.width) return;
    customLabels = false;
    setError("");
    const v = clamp(((e.clientX - r.left) / r.width) * MAX_VAL, 0, MAX_VAL);
    const isA = Math.abs(v - va.t) <= Math.abs(v - vb.t);
    if (isA) va.t = Math.min(v, vb.t - gapV());
    else vb.t = Math.max(v, va.t + gapV());
    commitSnapFromSlider();
  });

  bindThumb(thA, va, true);
  bindThumb(thB, vb, false);

  function parseField(input) {
    const raw = input.value.replace(/\D+/g, "");
    if (input.value !== raw) input.value = raw;
    if (!raw) return null;
    return Math.min(MAX_EOK, parseInt(raw, 10));
  }

  function previewInputs() {
    setError("");
    let minV = parseField(minInput);
    const maxV = parseField(maxInput);
    if (minV === 0) minV = null;
    customLabels = true;
    displayMin = minV;
    displayMax = maxV;
    const lo = minV != null && maxV != null && minV > maxV ? maxV : minV;
    const hi = minV != null && maxV != null && minV > maxV ? minV : maxV;
    let ta = eokToPos(lo, false);
    let tb = eokToPos(hi, true);
    const g = gapV();
    if (tb - ta < g) {
      if (ta > MAX_VAL - g) ta = MAX_VAL - g;
      else tb = Math.min(MAX_VAL, ta + g);
    }
    va.t = ta;
    vb.t = tb;
    if (reduced.matches) {
      va.x = va.t; va.v = 0;
      vb.x = vb.t; vb.v = 0;
    }
    syncHeaderAndButton(lo, hi);
    kick();
  }

  minInput.addEventListener("input", previewInputs);
  maxInput.addEventListener("input", previewInputs);

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    let minV = parseField(minInput);
    let maxV = parseField(maxInput);
    if (maxV === 0) {
      setError("최대 금액은 1억 이상으로 입력해 주세요.");
      maxInput.focus();
      return;
    }
    if (minV === 0) minV = null;
    if (minV != null && maxV != null && minV === maxV) {
      setError("최대 금액은 최소보다 크게 입력해 주세요.");
      maxInput.focus();
      return;
    }
    if (minV != null && maxV != null && minV > maxV) {
      [minV, maxV] = [maxV, minV];
    }
    setError("");
    customLabels = true;
    displayMin = minV;
    displayMax = maxV;
    let ta = eokToPos(minV, false);
    let tb = eokToPos(maxV, true);
    const g = gapV();
    if (tb - ta < g) {
      if (ta > MAX_VAL - g) ta = MAX_VAL - g;
      else tb = Math.min(MAX_VAL, ta + g);
    }
    va.t = ta;
    vb.t = tb;
    if (reduced.matches) {
      va.x = va.t; va.v = 0;
      vb.x = vb.t; vb.v = 0;
      render();
    } else {
      kick();
    }
    commitRange(minV, maxV, { updateInputs: true });
    close({ restoreFocus: true });
  });

  function reset() {
    setError("");
    customLabels = false;
    displayMin = null;
    displayMax = null;
    va.t = 0;
    vb.t = MAX_VAL;
    if (reduced.matches || pop.hidden) {
      va.x = 0; va.v = 0;
      vb.x = MAX_VAL; vb.v = 0;
      render();
    } else {
      kick();
    }
    if (curMin !== null || curMax !== null) {
      commitRange(null, null, { updateInputs: true });
    } else {
      syncHeaderAndButton(null, null);
      syncInputs(null, null);
    }
  }

  resetBtn.addEventListener("click", reset);

  function open() {
    if (!pop.hidden) return;
    pop.hidden = false;
    btn.setAttribute("aria-expanded", "true");
    displayMin = curMin;
    displayMax = curMax;
    customLabels = curMin != null || curMax != null;
    syncInputs(curMin, curMax);
    syncHeaderAndButton(curMin, curMax);
    va.x = va.t = eokToPos(curMin, false);
    vb.x = vb.t = eokToPos(curMax, true);
    if (vb.t - va.t < gapV()) {
      if (va.t > MAX_VAL - gapV()) va.x = va.t = MAX_VAL - gapV();
      else vb.x = vb.t = Math.min(MAX_VAL, va.t + gapV());
    }
    va.v = vb.v = 0;
    requestAnimationFrame(remeasure);
  }

  function close({ restoreFocus = false } = {}) {
    if (pop.hidden) return;
    pop.hidden = true;
    btn.setAttribute("aria-expanded", "false");
    setError("");
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
      last = 0;
    }
    if (restoreFocus) btn.focus();
  }

  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (pop.hidden) open();
    else close();
  });

  document.addEventListener("pointerdown", (e) => {
    if (!pop.hidden && !container.contains(e.target)) close();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !pop.hidden) {
      e.preventDefault();
      close({ restoreFocus: true });
    }
  });

  addEventListener("resize", remeasure);
  reduced.addEventListener("change", () => {
    if (reduced.matches) {
      va.x = va.t; va.v = 0;
      vb.x = vb.t; vb.v = 0;
      M.x = M.t; M.v = 0;
    }
    remeasure();
  });

  function setRange(minVal, maxVal, { silent = false } = {}) {
    let lo = minVal != null && Number.isFinite(Number(minVal)) && Number(minVal) > 0
      ? Math.min(MAX_EOK, Math.round(Number(minVal)))
      : null;
    let hi = maxVal != null && Number.isFinite(Number(maxVal)) && Number(maxVal) > 0
      ? Math.min(MAX_EOK, Math.round(Number(maxVal)))
      : null;
    if (lo != null && hi != null && lo > hi) [lo, hi] = [hi, lo];
    setError("");
    curMin = lo;
    curMax = hi;
    displayMin = lo;
    displayMax = hi;
    customLabels = lo != null || hi != null;
    syncInputs(lo, hi);
    syncHeaderAndButton(lo, hi);
    syncButtonState(lo, hi);
    va.x = va.t = eokToPos(lo, false);
    vb.x = vb.t = eokToPos(hi, true);
    if (vb.t - va.t < gapV()) {
      if (va.t > MAX_VAL - gapV()) va.x = va.t = MAX_VAL - gapV();
      else vb.x = vb.t = Math.min(MAX_VAL, va.t + gapV());
    }
    va.v = vb.v = 0;
    if (!pop.hidden) remeasure();
    if (!silent) onChange?.({ min: curMin, max: curMax });
  }

  return {
    close: () => close(),
    reset,
    setRange,
    getRange: () => ({ min: curMin, max: curMax }),
  };
}
