// Always-visible floating spring sidebar rail with fast hover expand + optional auto-hide toggle, plus synced mobile bar.
// Inspired by DesignBookmark "Sidebar Collapse" (W: 260/24, X: 260/24, Y: 380/28, H: 320/26, staggered labels 300/26).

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
  full: '<path d="M12 3.5 13.9 9l5.6 1.9-5.6 1.9L12 18.5l-1.9-5.7L4.5 10.9 10.1 9z"/>',
};

const HIDE_KEY = "fclm-sb-autohide";
const LITE_KEY = "fclm-lite"; // 경량 모드: 눈 같은 상시 애니메이션을 끈다 (web-ui.js가 "fclm-lite" 이벤트를 듣는다)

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
  let lite = false;
  try { lite = localStorage.getItem(LITE_KEY) === "1"; } catch {}
  const syncLite = () => {
    liteBtn.setAttribute("aria-checked", String(lite));
    liteLabel.textContent = lite ? "경량 모드 ON" : "경량 모드 OFF";
    liteIcon.innerHTML = lite ? ICONS.lite : ICONS.full;
    document.documentElement.toggleAttribute("data-lite", lite); // 흐림 끄기(web-ui.css)
  };
  syncLite();
  liteBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    lite = !lite;
    try { localStorage.setItem(LITE_KEY, lite ? "1" : "0"); } catch {}
    syncLite();
    window.dispatchEvent(new Event("fclm-lite"));
  });
  foot.append(hideBtn, liteBtn);

  aside.append(top, list, foot);
  wrap.append(hotzone, handle, aside);
  root.replaceChildren(wrap);

  // Mobile sync tabs
  let mobileBtns = [];
  if (mobileRoot) {
    mobileBtns = items.map((item) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "mnav-btn";
      b.dataset.id = item.id;
      b.textContent = item.label;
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
  const labels = [brand, ...navBtns.map((b) => b.querySelector(".sb-lb")), hideLabel, liteLabel].map((el) => ({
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
  }

  function snapAll() {
    W.x = W.t; W.v = 0;
    X.x = X.t; X.v = 0;
    Y.x = Y.t; Y.v = 0;
    H.x = H.t; H.v = 0;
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

    const springs = [W, X, Y, H, ...labels.map((l) => l.s)];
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

  return {
    setActive(id, { silent = true } = {}) {
      pick(id, { silent });
    },
    open() { setState("expanded"); },
    close() { setState(restState()); },
  };
}
