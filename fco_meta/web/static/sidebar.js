// Always-visible floating spring sidebar rail with fast hover expand + optional auto-hide toggle, plus synced mobile bar.
// Inspired by DesignBookmark "Sidebar Collapse" (W: 260/24, X: 260/24, Y: 380/28, H: 320/26, staggered labels 300/26).
import { isLite, liteSource, setLiteMode } from "/static/lite-mode.js";

const step = (s, dt) => {
  const a = -s.k * (s.x - s.t) - s.c * s.v;
  s.v += a * dt;
  s.x += s.v * dt;
};
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const settled = (s) => Math.abs(s.x - s.t) < 0.05 && Math.abs(s.v) < 0.15;

const ICONS = {
  home: '<path d="M4 10.5 12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1z"/>',
  record: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.2-4.2"/><path d="M11 8.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4z"/>',
  tools: '<rect x="5" y="3.5" width="14" height="17" rx="2.5"/><path d="M8.5 8h7M8.5 12.5h2M13.5 12.5h2M8.5 16.5h2M13.5 16.5h2"/>',
  efficiency: '<path d="M4 17 9.5 11.5l4 4L20 9"/><path d="M15 9h5v5"/>',
  "squad-maker": '<rect x="4" y="3.5" width="16" height="17" rx="2"/><path d="M4 12h16M8.5 3.5v3h7v-3M8.5 20.5v-3h7v3"/><circle cx="12" cy="12" r="2.2"/>',
  hide: '<rect x="3.5" y="4" width="17" height="16" rx="2.5"/><path d="M9.5 4v16"/><path d="m16 9.5-2.5 2.5 2.5 2.5"/>',
  show: '<rect x="3.5" y="4" width="17" height="16" rx="2.5"/><path d="M9.5 4v16"/><path d="m13.5 9.5 2.5 2.5-2.5 2.5"/>',
  lite: '<path d="M13 3 5 13.5h6L10 21l8-10.5h-6z"/>',
  user: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 20c.8-3.5 3.6-5.5 7-5.5s6.2 2 7 5.5"/>',
  full: '<path d="M12 3.5 13.9 9l5.6 1.9-5.6 1.9L12 18.5l-1.9-5.7L4.5 10.9 10.1 9z"/>',
  // 스쿼드메이커 설정 톱니(squad-maker-view.js GEAR_SVG)와 같은 모양
  gear: '<path d="M9.65 5.55C10.03 5.33 10.22 5.05 10.28 4.62L10.38 3.97C10.5 3.19 10.89 2.86 11.67 2.86L12.33 2.86C13.11 2.86 13.5 3.19 13.62 3.97L13.72 4.62C13.78 5.05 13.97 5.33 14.35 5.55L16.41 6.74C16.79 6.96 17.12 6.98 17.53 6.82L18.15 6.58C18.88 6.3 19.36 6.47 19.75 7.14L20.08 7.72C20.47 8.39 20.38 8.89 19.77 9.38L19.25 9.8C18.91 10.07 18.76 10.38 18.76 10.81L18.76 13.19C18.76 13.63 18.91 13.93 19.25 14.2L19.77 14.62C20.38 15.11 20.47 15.61 20.08 16.28L19.75 16.86C19.36 17.53 18.88 17.7 18.15 17.42L17.53 17.18C17.12 17.02 16.79 17.04 16.41 17.26L14.35 18.45C13.97 18.67 13.78 18.95 13.72 19.38L13.62 20.03C13.5 20.8 13.11 21.14 12.33 21.14L11.67 21.14C10.89 21.14 10.5 20.8 10.38 20.03L10.28 19.38C10.22 18.95 10.03 18.67 9.65 18.45L7.59 17.26C7.21 17.04 6.88 17.02 6.47 17.18L5.85 17.42C5.12 17.7 4.64 17.53 4.25 16.86L3.92 16.28C3.53 15.61 3.63 15.11 4.24 14.62L4.75 14.2C5.09 13.93 5.24 13.63 5.24 13.19L5.24 10.81C5.24 10.38 5.09 10.07 4.75 9.8L4.24 9.38C3.63 8.89 3.53 8.39 3.92 7.72L4.25 7.14C4.64 6.47 5.12 6.3 5.85 6.58L6.47 6.82C6.88 6.98 7.21 6.96 7.59 6.74L9.65 5.55Z"/><circle cx="12" cy="12" r="3"/>',
};

const HIDE_KEY = "fclm-sb-autohide";

const svgIcon = (pathMarkup) => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.9");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = pathMarkup;
  return svg;
};

export function mountSidebar({
  root,
  mobileRoot,
  items = [
    { id: "home", label: "홈", icon: "home" },
    { id: "record", label: "전적검색", icon: "record" },
    { id: "tools", label: "편의 기능", icon: "tools" },
    { id: "efficiency", label: "효율", icon: "efficiency" },
    { id: "squad-maker", label: "스쿼드메이커", icon: "squad-maker" },
  ],
  value = items[0].id,
  onChange,
  liteToggle, // 꼬리말의 경량 모드 스위치 (좁은 화면은 사이드바 설정이 없다)
  onAccount, // 계정 버튼 (로그인이 켜졌을 때 setAccount(이름)으로 보인다)
} = {}) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let autoHide = false;
  try { autoHide = localStorage.getItem(HIDE_KEY) === "1"; } catch {}

  const restState = () => (autoHide ? "peek" : "rail");

  let activeId = value;
  let state = restState(); // "peek" | "rail" | "expanded"
  let leaveTimer = 0;
  let dwellTimer = 0;
  let hideCooldownUntil = 0;
  const labelTimers = [];

  // Build floating edge hotzone + edge handle + panel
  const wrap = document.createElement("div");
  wrap.className = "sb-wrap";

  const hotzone = document.createElement("div");
  hotzone.className = "sb-hotzone";
  hotzone.setAttribute("aria-hidden", "true");

  const handle = document.createElement("button");
  handle.type = "button";
  handle.className = "sb-handle";
  handle.setAttribute("aria-label", "메뉴 열기");
  handle.setAttribute("aria-expanded", "false");
  handle.append(svgIcon('<path d="M9.5 6.5 15 12l-5.5 5.5"/>'));

  const aside = document.createElement("aside");
  aside.className = "sb-rail";
  aside.setAttribute("aria-label", "주 메뉴");

  const top = document.createElement("div");
  top.className = "sb-top";

  const logo = document.createElement("img");
  logo.className = "sb-logo";
  logo.src = "/static/favicon.png";
  logo.alt = "";

  const brand = document.createElement("img");
  brand.className = "sb-lb sb-brand";
  brand.src = "/static/fclm-logo.png";
  brand.alt = "FCLM";

  top.append(logo, brand);

  const list = document.createElement("nav");
  list.className = "sb-list";

  const hl = document.createElement("span");
  hl.className = "sb-hl";
  hl.setAttribute("aria-hidden", "true");

  const navBtns = items.map((item) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "sb-it";
    btn.dataset.id = item.id;
    btn.setAttribute("aria-label", item.label);
    const lb = document.createElement("span");
    lb.className = "sb-lb";
    lb.textContent = item.label;
    btn.append(svgIcon(ICONS[item.icon] || ICONS.home), lb);
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      pick(item.id, { user: true });
    });
    list.append(btn);
    return btn;
  });
  list.prepend(hl);

  const foot = document.createElement("div");
  foot.className = "sb-foot";

  const hideBtn = document.createElement("button");
  hideBtn.type = "button";
  hideBtn.className = "sb-hide sb-sw"; // 경량 모드와 같은 ON/OFF 스위치 줄
  hideBtn.role = "switch";
  hideBtn.setAttribute("aria-label", "사이드바 숨기기");

  const hideIconSvg = svgIcon(ICONS.hide);
  const hideLabel = document.createElement("span");
  hideLabel.className = "sb-lb";

  const hideTrack = document.createElement("span");
  hideTrack.className = "sb-sw__track";
  hideTrack.append(Object.assign(document.createElement("span"), { className: "sb-sw__knob" }));
  hideBtn.append(hideIconSvg, hideLabel, hideTrack);

  // 경량 모드: [아이콘] 경량 모드(ON) [스위치]. 스위치는 Origin UI comp-172 (coss.com/origin) 모양, 글자 뒤에 ON/OFF가 붙고 아이콘이 바뀐다
  const liteBtn = document.createElement("button");
  liteBtn.type = "button";
  liteBtn.className = "sb-hide sb-sw";
  liteBtn.role = "switch";
  liteBtn.setAttribute("aria-label", "경량 모드");
  const liteIcon = svgIcon(ICONS.full);
  const liteLabel = document.createElement("span");
  liteLabel.className = "sb-lb";
  const knob = document.createElement("span");
  knob.className = "sb-sw__knob";
  const track = document.createElement("span");
  track.className = "sb-sw__track";
  track.append(knob);
  liteBtn.append(liteIcon, liteLabel, track);
  const syncLite = () => {
    const on = isLite();
    const isAuto = on && liteSource() === "auto";
    const text = on ? (isAuto ? "경량 모드 자동" : "경량 모드 ON") : "경량 모드 OFF";
    const tip = isAuto ? "저사양 환경이 감지되어 자동으로 켜졌어요. 끄면 기본 화면으로 돌아가요." : "";
    for (const b of [liteBtn, liteToggle]) {
      if (!b) continue;
      b.setAttribute("aria-checked", String(on));
      if (tip) b.title = tip; else b.removeAttribute("title");
    }
    for (const t of [liteLabel, liteToggle]) if (t) t.textContent = text;
    liteIcon.innerHTML = on ? ICONS.lite : ICONS.full;
  };
  syncLite();
  window.addEventListener("fclm-lite", syncLite);
  for (const b of [liteBtn, liteToggle]) b?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    setLiteMode(!isLite(), { source: "manual" });
  });
  // 설정: 누르면 아래로 사이드바 숨기기·경량 모드 스위치가 펼쳐진다 (사이드바가 접히면 같이 닫힌다)
  const setBtn = document.createElement("button");
  setBtn.type = "button";
  setBtn.className = "sb-hide";
  setBtn.setAttribute("aria-label", "설정");
  setBtn.setAttribute("aria-expanded", "false");
  const setLabel = document.createElement("span");
  setLabel.className = "sb-lb";
  setLabel.textContent = "설정";
  setBtn.append(svgIcon(ICONS.gear), setLabel);
  const setPanel = document.createElement("div");
  setPanel.className = "sb-set-panel";
  setPanel.inert = true; // 닫힘: 높이 0 (스프링 P가 사이드바 폭·라벨과 같은 움직임으로 연다)
  setPanel.append(hideBtn, liteBtn);
  setBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (state !== "expanded") setState("expanded");
    setSettings(setPanel.inert);
  });
  function setSettings(open) {
    if (open !== setPanel.inert) return;
    setPanel.inert = !open;
    setBtn.setAttribute("aria-expanded", String(open));
    P.t = open ? 1 : 0;
    kick();
  }
  const accBtn = document.createElement("button");
  accBtn.type = "button";
  accBtn.className = "sb-hide";
  accBtn.hidden = true;
  const accLabel = document.createElement("span");
  accLabel.className = "sb-lb";
  accBtn.append(svgIcon(ICONS.user), accLabel);
  accBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    onAccount?.();
  });
  foot.append(accBtn, setBtn, setPanel);

  aside.append(top, list, foot);
  wrap.append(hotzone, handle, aside);
  root.replaceChildren(wrap);

  // Mobile bottom bar (fixed, icon + label)
  let mobileBtns = [];
  if (mobileRoot) {
    mobileBtns = items.map((item) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "mnav-btn";
      b.dataset.id = item.id;
      b.append(svgIcon(ICONS[item.icon] || ICONS.home), Object.assign(document.createElement("span"), { textContent: item.label }));
      b.addEventListener("click", () => pick(item.id, { user: true }));
      return b;
    });
    mobileRoot.replaceChildren(...mobileBtns);
  }

  // Spring states (width, X position, active highlight Y, edge handle visibility, staggered labels)
  const makeS = (x, k, c) => ({ x, v: 0, t: x, k, c });
  const W = makeS(76, 260, 24);
  const X = makeS(autoHide ? -80 : 10, 260, 24);
  const Y = makeS(0, 380, 28);
  const H = makeS(autoHide ? 1 : 0, 320, 26);
  const P = makeS(0, 260, 24); // 설정 칸 펼침 (W와 같은 강도)
  const labels = [brand, ...navBtns.map((b) => b.querySelector(".sb-lb")), accLabel, setLabel, hideLabel, liteLabel].map((el) => ({
    el,
    s: makeS(0, 300, 26),
  }));

  let raf = 0;
  let last = 0;

  function render() {
    aside.style.width = `${W.x.toFixed(2)}px`;
    aside.style.transform = `translate3d(${X.x.toFixed(2)}px, -50%, 0)`;
    const vis = clamp((X.x + 80) / 90, 0, 1);
    aside.style.opacity = vis.toFixed(3);
    aside.style.pointerEvents = vis > 0.15 ? "auto" : "none";

    const hVis = autoHide ? clamp(H.x, 0, 1) : 0;
    handle.style.opacity = hVis.toFixed(3);
    handle.style.transform = `translate3d(${((hVis - 1) * 14).toFixed(2)}px, -50%, 0)`;
    handle.style.pointerEvents = hVis > 0.2 ? "auto" : "none";

    logo.style.opacity = (1 - clamp(labels[0].s.x, 0, 1)).toFixed(3); // 펼치면 아이콘이 로고(F 포함)로 교체

    labels.forEach((l) => {
      const o = clamp(l.s.x, 0, 1);
      l.el.style.opacity = o.toFixed(3);
      l.el.style.transform = `translateX(${((1 - o) * -10).toFixed(2)}px)`;
    });

    hl.style.transform = `translateY(${Y.x.toFixed(2)}px)`;
    const p = clamp(P.x, 0, 1);
    setPanel.style.height = `${(p * setPanel.scrollHeight).toFixed(2)}px`;
    setPanel.style.opacity = p.toFixed(3);
  }

  function snapAll() {
    W.x = W.t; W.v = 0;
    X.x = X.t; X.v = 0;
    Y.x = Y.t; Y.v = 0;
    H.x = H.t; H.v = 0;
    P.x = P.t; P.v = 0;
    labels.forEach((l) => { l.s.x = l.s.t; l.s.v = 0; });
    render();
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
      last = 0;
    }
  }

  function tick(now) {
    const dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60;
    last = now;

    if (reduced.matches) {
      snapAll();
      return;
    }

    const springs = [W, X, Y, H, P, ...labels.map((l) => l.s)];
    for (let k = 0; k < 4; k++) {
      springs.forEach((s) => step(s, dt / 4));
    }
    render();

    if (springs.every(settled)) {
      snapAll();
      return;
    }
    raf = requestAnimationFrame(tick);
  }

  function kick() {
    if (reduced.matches) {
      snapAll();
      return;
    }
    if (!raf) {
      last = 0;
      raf = requestAnimationFrame(tick);
    }
  }

  function clearLabelTimers() {
    while (labelTimers.length) clearTimeout(labelTimers.pop());
  }

  function setState(next) {
    if (next !== "peek" && next !== "rail" && next !== "expanded") return;
    if (next === "peek" && !autoHide) next = "rail";
    if (state === next) return;
    state = next;
    clearTimeout(leaveTimer);
    clearTimeout(dwellTimer);
    clearLabelTimers();

    const isExpanded = next === "expanded";
    const isVisible = next !== "peek";
    aside.dataset.state = next;
    wrap.classList.toggle("is-expanded", isExpanded);
    handle.setAttribute("aria-expanded", String(isExpanded));

    X.t = isVisible ? 10 : -80;
    W.t = isExpanded ? 262 : 76;
    H.t = autoHide && !isVisible ? 1 : 0;

    if (isExpanded) {
      labels.forEach((l, i) => {
        if (reduced.matches) {
          l.s.t = 1;
        } else {
          labelTimers.push(setTimeout(() => {
            if (state === "expanded") {
              l.s.t = 1;
              kick();
            }
          }, 35 + i * 28));
        }
      });
    } else {
      labels.forEach((l) => { l.s.t = 0; });
      setSettings(false);
    }
    kick();
  }

  function syncHideUI() {
    hideBtn.setAttribute("aria-checked", String(autoHide));
    hideLabel.textContent = autoHide ? "사이드바 숨기기 ON" : "사이드바 숨기기 OFF";
    hideIconSvg.innerHTML = autoHide ? ICONS.show : ICONS.hide;
    wrap.classList.toggle("is-autohide", autoHide);
    document.body.classList.toggle("sb-autohide", autoHide);
    document.body.classList.remove("sb-pinned");
  }

  function setAutoHide(next) {
    autoHide = Boolean(next);
    try { localStorage.setItem(HIDE_KEY, autoHide ? "1" : "0"); } catch {}
    syncHideUI();
    if (autoHide) {
      hideCooldownUntil = performance.now() + 600;
      setState("peek");
    } else {
      H.t = 0;
      if (state === "peek") setState("rail");
      else kick();
    }
  }

  function syncActiveUI() {
    const idx = Math.max(0, items.findIndex((it) => it.id === activeId));
    navBtns.forEach((b, i) => {
      const on = items[i].id === activeId;
      b.classList.toggle("on", on);
      b.setAttribute("aria-current", on ? "page" : "false");
    });
    mobileBtns.forEach((b, i) => {
      const on = items[i].id === activeId;
      b.classList.toggle("on", on);
      b.setAttribute("aria-current", on ? "page" : "false");
    });
    Y.t = navBtns[idx]?.offsetTop ?? 0;
  }

  function pick(id, { user = false, silent = false } = {}) {
    if (!items.some((it) => it.id === id)) return;
    const changed = activeId !== id;
    activeId = id;
    syncActiveUI();
    kick();
    if (changed && !silent) onChange?.(id, { user });
  }

  function revealRail() {
    if (!autoHide || state !== "peek" || performance.now() < hideCooldownUntil) return;
    clearTimeout(leaveTimer);
    setState("rail");
  }

  function scheduleRest() {
    clearTimeout(leaveTimer);
    if (!autoHide) {
      if (state === "expanded") {
        leaveTimer = setTimeout(() => {
          if (!aside.matches(":hover")) setState("rail");
        }, 220);
      }
      return;
    }

    if (state === "expanded") {
      leaveTimer = setTimeout(() => {
        if (aside.matches(":hover")) return;
        setState("rail");
        leaveTimer = setTimeout(() => {
          if (autoHide && state === "rail" && !aside.matches(":hover") && !handle.matches(":hover") && !hotzone.matches(":hover")) {
            setState("peek");
          }
        }, 350);
      }, 320);
    } else if (state === "rail") {
      leaveTimer = setTimeout(() => {
        if (autoHide && !aside.matches(":hover") && !handle.matches(":hover") && !hotzone.matches(":hover")) {
          setState("peek");
        }
      }, 180);
    }
  }

  hotzone.addEventListener("pointerenter", revealRail);
  hotzone.addEventListener("pointerleave", scheduleRest);
  handle.addEventListener("pointerenter", revealRail);
  handle.addEventListener("pointerleave", scheduleRest);
  handle.addEventListener("click", (ev) => {
    ev.stopPropagation();
    setState("expanded");
  });

  document.addEventListener("pointermove", (e) => {
    if (!autoHide || state !== "peek" || e.pointerType !== "mouse" || e.clientX > 60 || performance.now() < hideCooldownUntil) return;
    const r = hotzone.getBoundingClientRect();
    if (Math.abs(e.clientY - (r.top + r.height / 2)) < 200) revealRail();
  }, { passive: true });

  aside.addEventListener("pointerenter", () => {
    clearTimeout(leaveTimer);
    clearTimeout(dwellTimer);
    if (state === "rail") {
      dwellTimer = setTimeout(() => {
        if (state === "rail") setState("expanded");
      }, 120);
    }
  });

  aside.addEventListener("pointerleave", () => {
    clearTimeout(dwellTimer);
    scheduleRest();
  });

  aside.addEventListener("click", (ev) => {
    if (state === "rail" && !ev.target.closest(".sb-it, .sb-hide")) {
      setState("expanded");
    }
  });

  hideBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    setAutoHide(!autoHide);
  });

  document.addEventListener("pointerdown", (ev) => {
    if (state !== restState() && !wrap.contains(ev.target)) {
      setState(restState());
    }
  });

  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && state !== restState()) {
      setState(restState());
    }
  });

  wrap.addEventListener("focusin", () => {
    clearTimeout(leaveTimer);
    if (state !== "expanded") setState("expanded");
  });

  wrap.addEventListener("focusout", (ev) => {
    if (!wrap.contains(ev.relatedTarget) && state !== restState()) {
      clearTimeout(leaveTimer);
      leaveTimer = setTimeout(() => {
        if (!wrap.contains(document.activeElement)) setState(restState());
      }, 150);
    }
  });

  aside.dataset.state = state;
  wrap.classList.toggle("is-expanded", state === "expanded");
  syncHideUI();
  syncActiveUI();
  Y.x = Y.t;
  snapAll();
  addEventListener("resize", () => { syncActiveUI(); snapAll(); });
  document.fonts?.ready?.then(() => { syncActiveUI(); snapAll(); });

  let accPulseTimer = 0;
  return {
    setActive(id, { silent = true } = {}) {
      pick(id, { silent });
    },
    open() { setState("expanded"); },
    setAccount(label) { // null = 로그인 꺼짐 (버튼 숨김)
      accBtn.hidden = label == null;
      accLabel.textContent = label || "";
      accBtn.setAttribute("aria-label", label || "계정");
    },
    pulseAccount(ms = 320) {
      if (accBtn.hidden) return;
      clearTimeout(accPulseTimer);
      accBtn.classList.remove("is-guided");
      void accBtn.offsetWidth;
      accBtn.classList.add("is-guided");
      accPulseTimer = setTimeout(() => accBtn.classList.remove("is-guided"), ms);
    },
    close() { setState(restState()); },
  };
}
