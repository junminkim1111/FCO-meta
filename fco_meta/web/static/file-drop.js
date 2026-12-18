// File Drop — DesignBookmark Motion("File drop") 스타일을 의존성 없는 DOM + 감쇠 스프링으로 구현.
// 점선 없는 매트 다크 드롭존, 드래그 중 포인터 추적 파일 필, 중앙 흡수 모션, 원형 진행률 링, 완료 체크 원을 제공한다.

const RING_R = 24;
const RING_C = 2 * Math.PI * RING_R;

const shortFileName = (name, max = 22) => {
  const s = String(name || "").trim();
  if (!s || s.length <= max) return s;
  const dot = s.lastIndexOf(".");
  if (dot > 0 && s.length - dot <= 6) {
    const ext = s.slice(dot);
    return `${s.slice(0, Math.max(4, max - ext.length - 1))}…${ext}`;
  }
  return `${s.slice(0, max - 1)}…`;
};

const formatFileSize = (bytes) => {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
};

export function mountFileDrop(container, opts = {}) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const idleTitle = opts.idleTitle || "여기에 스크린샷을 놓아주세요";
  const idleSub = opts.idleSub || "클릭 · 드래그 · Ctrl+V · JPG, PNG, WEBP";
  const accept = opts.accept || "image/*";

  const S = (x, k = 320, c = 26) => ({ x, v: 0, t: x, k, c });
  const tune = (s, k, c) => {
    s.k = k;
    s.c = reduced.matches ? 2 * Math.sqrt(k) : c;
  };
  const step = (s, dt) => {
    s.v += (-s.k * (s.x - s.t) - s.c * s.v) * dt;
    s.x += s.v * dt;
  };

  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = accept;
  fileInput.hidden = true;

  const zone = document.createElement("div");
  zone.className = "fd-zone";
  zone.setAttribute("role", "button");
  zone.tabIndex = 0;
  zone.setAttribute("aria-label", opts.ariaLabel || idleTitle);
  zone.dataset.state = "idle";

  const stage = document.createElement("div");
  stage.className = "fd-stage";

  const well = document.createElement("div");
  well.className = "fd-well";
  well.innerHTML = `
    <svg class="fd-arrow" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 17V7M7.5 11.5 12 7l4.5 4.5"/>
    </svg>
    <svg class="fd-ring" viewBox="0 0 56 56" aria-hidden="true">
      <circle class="fd-ring-track" cx="28" cy="28" r="${RING_R}"/>
      <circle class="fd-ring-bar" cx="28" cy="28" r="${RING_R}"/>
    </svg>
    <span class="fd-pct" aria-hidden="true">0</span>
    <span class="fd-ok-fill" aria-hidden="true">
      <svg class="fd-check" viewBox="0 0 24 24"><path d="M6.5 12.5 10.2 16.2 17.8 8.4"/></svg>
    </span>
  `;

  const pill = document.createElement("div");
  pill.className = "fd-pill";
  pill.setAttribute("aria-hidden", "true");
  pill.innerHTML = `
    <svg class="fd-pill-ic" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
      <path d="M14 2v6h6"/>
    </svg>
    <span class="fd-pill-name">스크린샷 이미지</span>
  `;

  stage.append(well, pill);

  const copy = document.createElement("div");
  copy.className = "fd-copy";
  copy.setAttribute("aria-live", "polite");
  const titleEl = document.createElement("strong");
  titleEl.className = "fd-title";
  titleEl.textContent = idleTitle;
  const subEl = document.createElement("span");
  subEl.className = "fd-sub";
  subEl.textContent = idleSub;
  copy.append(titleEl, subEl);

  zone.append(stage, copy);
  container.replaceChildren(fileInput, zone);

  const ringBar = well.querySelector(".fd-ring-bar");
  const pctEl = well.querySelector(".fd-pct");
  const okFill = well.querySelector(".fd-ok-fill");
  const pillName = pill.querySelector(".fd-pill-name");
  ringBar.style.strokeDasharray = `${RING_C.toFixed(2)}`;
  ringBar.style.strokeDashoffset = `${RING_C.toFixed(2)}`;

  const cardSc = S(1, 340, 26);
  const wellSc = S(1, 320, 24);
  const px = S(0, 360, 28);
  const py = S(0, 360, 28);
  const prot = S(-8, 280, 22);
  const psc = S(0.85, 360, 26);
  const pop = S(0, 340, 32);
  const prog = S(0, 240, 28);
  const okSc = S(0, 340, 20);
  const allSprings = [cardSc, wellSc, px, py, prot, psc, pop, prog, okSc];

  let state = "idle";
  let dragDepth = 0;
  let lastDragX = 0;
  let targetProg = 0;
  let raf = 0;
  let last = 0;
  let gen = 0;
  let timers = [];

  const clearTimers = () => {
    timers.forEach((id) => clearTimeout(id));
    timers = [];
  };

  const snapSpring = (s, val) => {
    s.x = s.t = val;
    s.v = 0;
  };

  const render = () => {
    zone.style.transform = Math.abs(cardSc.x - 1) > 0.001 ? `scale(${cardSc.x.toFixed(4)})` : "";
    well.style.transform = Math.abs(wellSc.x - 1) > 0.001 ? `scale(${wellSc.x.toFixed(4)})` : "";

    const pOp = Math.max(0, Math.min(1, pop.x));
    if (pOp <= 0.005) {
      pill.style.opacity = "0";
    } else {
      pill.style.opacity = pOp.toFixed(3);
      pill.style.transform = `translate(calc(-50% + ${px.x.toFixed(2)}px), calc(-50% + ${py.x.toFixed(2)}px)) rotate(${prot.x.toFixed(2)}deg) scale(${Math.max(0.1, psc.x).toFixed(3)})`;
    }

    const p = Math.max(0, Math.min(100, prog.x));
    ringBar.style.strokeDashoffset = `${(RING_C * (1 - p / 100)).toFixed(2)}`;
    pctEl.textContent = String(Math.round(p));

    const o = Math.max(0, okSc.x);
    okFill.style.opacity = o <= 0.01 ? "0" : "1";
    okFill.style.transform = `scale(${o.toFixed(4)})`;
  };

  const kick = () => {
    if (reduced.matches) {
      allSprings.forEach((s) => snapSpring(s, s.t));
      render();
      return;
    }
    if (!raf) {
      last = performance.now();
      raf = requestAnimationFrame(loop);
    }
  };

  function loop(now) {
    const dt = Math.min((now - last) / 1000, 1 / 30);
    last = now;
    for (let k = 0; k < 4; k++) {
      for (const s of allSprings) step(s, dt / 4);
    }
    render();
    const moving = allSprings.some((s) => Math.abs(s.x - s.t) > 0.004 || Math.abs(s.v) > 0.02);
    raf = moving ? requestAnimationFrame(loop) : 0;
  }

  const updateDragPointer = (ev) => {
    const r = well.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const rawDx = ev.clientX - cx;
    const rawDy = ev.clientY - cy;
    const vx = lastDragX ? ev.clientX - lastDragX : 0;
    lastDragX = ev.clientX;
    px.t = Math.max(-72, Math.min(72, rawDx * 0.45 + 14));
    py.t = Math.max(-42, Math.min(42, rawDy * 0.45 + 10));
    prot.t = Math.max(-14, Math.min(14, -8 + vx * 0.45));
    kick();
  };

  const extractDragLabel = (dt) => {
    const f = dt?.files?.[0];
    if (f?.name) return shortFileName(f.name, 20);
    return "스크린샷 이미지";
  };

  const isBusyState = () => state === "uploading" || state === "complete";

  const onDragEnter = (ev) => {
    if (isBusyState()) return;
    ev.preventDefault();
    dragDepth += 1;
    if (dragDepth === 1) {
      lastDragX = ev.clientX || 0;
      zone.dataset.drag = "true";
      pillName.textContent = extractDragLabel(ev.dataTransfer);
      cardSc.t = 1.018;
      wellSc.t = 1.08;
      pop.t = 1;
      psc.t = 1;
    }
    updateDragPointer(ev);
  };

  const onDragOver = (ev) => {
    if (isBusyState()) return;
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
    if (!zone.dataset.drag) {
      zone.dataset.drag = "true";
      cardSc.t = 1.018;
      wellSc.t = 1.08;
      pop.t = 1;
      psc.t = 1;
    }
    updateDragPointer(ev);
  };

  const onDragLeave = (ev) => {
    if (isBusyState()) return;
    ev.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      delete zone.dataset.drag;
      lastDragX = 0;
      cardSc.t = 1;
      wellSc.t = 1;
      pop.t = 0;
      px.t = 0;
      py.t = 0;
      prot.t = -8;
      psc.t = 0.85;
      kick();
    }
  };

  const onDrop = (ev) => {
    if (isBusyState()) return;
    ev.preventDefault();
    dragDepth = 0;
    lastDragX = 0;
    delete zone.dataset.drag;
    const file = ev.dataTransfer?.files?.[0];
    if (file) absorbFile(file, opts.onFile);
    else {
      cardSc.t = 1;
      wellSc.t = 1;
      pop.t = 0;
      kick();
    }
  };

  const onClick = () => {
    if (isBusyState() || state === "absorbing") return;
    fileInput.click();
  };

  const onKeyDown = (ev) => {
    if (ev.key === "Escape") {
      opts.onEscape?.(ev);
      return;
    }
    if (isBusyState() || state === "absorbing") return;
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      fileInput.click();
    }
  };

  const onInputChange = () => {
    const file = fileInput.files?.[0];
    if (file) absorbFile(file, opts.onFile);
  };

  zone.addEventListener("dragenter", onDragEnter);
  zone.addEventListener("dragover", onDragOver);
  zone.addEventListener("dragleave", onDragLeave);
  zone.addEventListener("drop", onDrop);
  zone.addEventListener("click", onClick);
  zone.addEventListener("keydown", onKeyDown);
  fileInput.addEventListener("change", onInputChange);

  function absorbFile(file, onDone) {
    if (!file || !file.type?.startsWith("image/")) {
      cardSc.t = 1;
      wellSc.t = 1;
      pop.t = 0;
      kick();
      opts.onError?.("이미지 파일(JPEG·PNG·WEBP)만 올릴 수 있어요.");
      return;
    }
    const myGen = ++gen;
    clearTimers();
    const hadPill = pop.x > 0.25;
    state = "absorbing";
    zone.dataset.state = "absorbing";
    dragDepth = 0;
    lastDragX = 0;
    delete zone.dataset.drag;
    pillName.textContent = shortFileName(file.name || "클립보드 이미지.png", 20);

    if (reduced.matches) {
      snapSpring(cardSc, 1);
      snapSpring(wellSc, 1);
      snapSpring(pop, 0);
      render();
      onDone?.(file);
      return;
    }

    if (!hadPill) {
      snapSpring(px, 26);
      snapSpring(py, 18);
      snapSpring(prot, -10);
      snapSpring(psc, 0.96);
      snapSpring(pop, 1);
      render();
    }

    tune(px, 380, 30);
    tune(py, 380, 30);
    tune(prot, 320, 26);
    tune(psc, 380, 28);
    px.t = 0;
    py.t = 0;
    prot.t = 0;
    psc.t = 0.2;
    pop.t = 0;
    cardSc.t = 1;
    wellSc.t = 1;
    wellSc.v += 2.2;
    kick();

    timers.push(setTimeout(() => {
      if (gen !== myGen) return;
      onDone?.(file);
    }, 230));
  }

  function startProgress(fileName = "", fileBytes = 0) {
    const myGen = ++gen;
    clearTimers();
    state = "uploading";
    dragDepth = 0;
    delete zone.dataset.drag;
    zone.dataset.state = "uploading";
    zone.setAttribute("aria-busy", "true");
    snapSpring(cardSc, 1);
    snapSpring(wellSc, 1);
    snapSpring(pop, 0);
    snapSpring(okSc, 0);
    snapSpring(prog, 0);
    targetProg = 0;

    const shortName = shortFileName(fileName, 22);
    const sizeStr = formatFileSize(fileBytes);
    const prefix = sizeStr ? `${sizeStr} · ` : "";
    titleEl.textContent = shortName ? `분석 중 · ${shortName}` : "스쿼드 분석 중";
    subEl.textContent = `${prefix}이미지 업로드 중`;

    if (reduced.matches) {
      targetProg = 65;
      snapSpring(prog, 65);
      render();
      return;
    }

    const stepTick = (val, delay, nextSub) => {
      timers.push(setTimeout(() => {
        if (gen !== myGen || state !== "uploading") return;
        targetProg = val;
        prog.t = val;
        if (nextSub) subEl.textContent = nextSub;
        kick();
      }, delay));
    };

    prog.t = 16;
    kick();
    stepTick(32, 260, `${prefix}이미지 업로드 중`);
    stepTick(54, 750, `${prefix}카드 정보 인식 중`);
    stepTick(72, 1650, `${prefix}카드 정보 인식 중`);
    stepTick(85, 2950, `${prefix}DB 선수 매칭 중`);
    stepTick(92, 4600, `${prefix}DB 선수 매칭 중`);
  }

  function complete({ title = "업로드 완료", sub = "" } = {}) {
    const myGen = ++gen;
    clearTimers();
    zone.removeAttribute("aria-busy");

    return new Promise((resolve) => {
      const finish = () => {
        if (gen !== myGen) {
          resolve();
          return;
        }
        state = "complete";
        zone.dataset.state = "complete";
        titleEl.textContent = title;
        if (sub) subEl.textContent = sub;
        tune(okSc, 340, 20);
        okSc.t = 1;
        kick();
        timers.push(setTimeout(resolve, reduced.matches ? 450 : 950));
      };

      if (reduced.matches) {
        snapSpring(prog, 100);
        render();
        finish();
        return;
      }

      tune(prog, 360, 32);
      targetProg = 100;
      prog.t = 100;
      kick();
      timers.push(setTimeout(finish, 180));
    });
  }

  function reset() {
    ++gen;
    clearTimers();
    state = "idle";
    dragDepth = 0;
    lastDragX = 0;
    targetProg = 0;
    delete zone.dataset.drag;
    zone.dataset.state = "idle";
    zone.removeAttribute("aria-busy");
    fileInput.value = "";
    titleEl.textContent = idleTitle;
    subEl.textContent = idleSub;
    allSprings.forEach((s) => snapSpring(s, s === cardSc || s === wellSc ? 1 : s === psc ? 0.85 : s === prot ? -8 : 0));
    render();
  }

  function destroy() {
    ++gen;
    clearTimers();
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
    zone.removeEventListener("dragenter", onDragEnter);
    zone.removeEventListener("dragover", onDragOver);
    zone.removeEventListener("dragleave", onDragLeave);
    zone.removeEventListener("drop", onDrop);
    zone.removeEventListener("click", onClick);
    zone.removeEventListener("keydown", onKeyDown);
    fileInput.removeEventListener("change", onInputChange);
    container.replaceChildren();
  }

  render();

  return {
    absorbFile,
    startProgress,
    complete,
    reset,
    focus: () => zone.focus(),
    destroy,
  };
}
