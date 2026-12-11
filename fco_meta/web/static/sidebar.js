// Collapsible spring sidebar navbar + synced mobile bar.
// Inspired by DesignBookmark "Sidebar Collapse" (W: 260/24, R: 300/22, Y: 380/28, staggered labels 300/26).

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
};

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
  let activeId = value;
  let state = "peek"; // "peek" | "rail" | "expanded"
  let leaveTimer = 0;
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
    btn.title = item.label;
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

  aside.append(top, list);
  wrap.append(hotzone, handle, aside);

  // 손잡이를 맨 위 패널(#dist-stage)의 세로 중앙에 맞춘다 (스크롤돼도 화면 안에 머물게 clamp)
  const stage = document.getElementById("dist-stage");
  const placeHandle = () => {
    if (!stage) return;
    const r = stage.getBoundingClientRect();
    if (!r.height) return;
    const y = Math.min(Math.max(r.top + r.height / 2, 70), innerHeight - 70);
    wrap.style.setProperty("--sb-y", y + "px");
  };
  if (stage) {
    addEventListener("scroll", placeHandle, { passive: true });
    addEventListener("resize", placeHandle);
    new ResizeObserver(placeHandle).observe(stage);
    placeHandle();
  }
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

  // Spring states (exact stiffness/damping from DesignBookmark sidebar-collapse)
  const makeS = (x, k, c) => ({ x, v: 0, t: x, k, c });
  const W = makeS(64, 260, 24);
  const X = makeS(-80, 260, 24);
  const R = makeS(1, 300, 22);
  const Y = makeS(0, 380, 28);
  const H = makeS(1, 320, 26); // handle visibility
  const labels = [brand, ...navBtns.map((b) => b.querySelector(".sb-lb"))].map((el) => ({
    el,
    s: makeS(0, 300, 26),
  }));

  let raf = 0;
  let last = 0;

  function render() {
    aside.style.width = `${W.x.toFixed(2)}px`;
    aside.style.transform = `translate3d(${X.x.toFixed(2)}px, -50%, 0)`;
    const vis = clamp((X.x + 80) / 80, 0, 1);
    aside.style.opacity = vis.toFixed(3);
    aside.style.pointerEvents = vis > 0.15 ? "auto" : "none";

    const hVis = clamp(H.x, 0, 1);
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
    R.x = R.t; R.v = 0;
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

    const springs = [W, X, R, Y, H, ...labels.map((l) => l.s)];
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
    if (state === next) return;
    state = next;
    clearTimeout(leaveTimer);
    clearLabelTimers();

    const isExpanded = next === "expanded";
    const isVisible = next !== "peek";
    aside.dataset.state = next;
    wrap.classList.toggle("is-expanded", isExpanded);
    handle.setAttribute("aria-expanded", String(isExpanded));

    X.t = isVisible ? 8 : -80;
    W.t = isExpanded ? 212 : 64;
    R.t = isExpanded ? 0 : 1;
    H.t = isVisible ? 0 : 1;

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
          }, 60 + i * 40));
        }
      });
    } else {
      labels.forEach((l) => { l.s.t = 0; });
    }
    kick();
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

  function schedulePeek() {
    clearTimeout(leaveTimer);
    if (state === "expanded") {
      // 완전히 펼친 상태에서 0.4초 벗어나면 rail로, 다시 0.5초 뒤 접는다
      leaveTimer = setTimeout(() => {
        if (aside.matches(":hover")) return;
        setState("rail");
        leaveTimer = setTimeout(() => {
          if (state === "rail" && !aside.matches(":hover")) setState("peek");
        }, 500);
      }, 400);
      return;
    }
    leaveTimer = setTimeout(() => {
      if (!aside.matches(":hover") && !handle.matches(":hover") && !hotzone.matches(":hover")) {
        setState("peek");
      }
    }, 180);
  }

  const revealRail = () => {
    clearTimeout(leaveTimer);
    if (state === "peek") setState("rail");
  };

  hotzone.addEventListener("pointerenter", revealRail);
  // 가장자리에 딱 붙지 않아도 조금만 가까이 가면(왼쪽 60px, 손잡이 높이 위아래) 열린다. 가로막는 칸은 만들지 않고 포인터 위치로만 본다
  document.addEventListener("pointermove", (e) => {
    if (state !== "peek" || e.pointerType !== "mouse" || e.clientX > 60) return;
    const r = hotzone.getBoundingClientRect();
    if (Math.abs(e.clientY - (r.top + r.height / 2)) < 200) revealRail();
  }, { passive: true });
  handle.addEventListener("pointerenter", revealRail);
  // 반쯤 열린(rail) 상태에서 0.5초 이상 머물면 버튼 없이 완전히 펼친다
  let dwellTimer = 0;
  aside.addEventListener("pointerenter", () => {
    clearTimeout(leaveTimer);
    clearTimeout(dwellTimer);
    dwellTimer = setTimeout(() => { if (state === "rail") setState("expanded"); }, 500);
  });
  aside.addEventListener("pointerleave", () => clearTimeout(dwellTimer));
  hotzone.addEventListener("pointerleave", schedulePeek);
  handle.addEventListener("pointerleave", schedulePeek);
  aside.addEventListener("pointerleave", schedulePeek);

  handle.addEventListener("click", (ev) => {
    ev.stopPropagation();
    setState("expanded");
  });
  aside.addEventListener("click", (ev) => {
    if (state === "rail" && !ev.target.closest(".sb-it")) {
      setState("expanded");
    }
  });

  document.addEventListener("pointerdown", (ev) => {
    if (state === "expanded" && !wrap.contains(ev.target)) {
      setState("peek");
    }
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && state !== "peek") {
      setState("peek");
    }
  });
  wrap.addEventListener("focusin", () => {
    clearTimeout(leaveTimer);
    if (state === "peek") setState("rail");
  });
  wrap.addEventListener("focusout", (ev) => {
    if (!wrap.contains(ev.relatedTarget) && state !== "expanded") {
      schedulePeek();
    }
  });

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
    close() { setState("peek"); },
  };
}
