// Glide Select — React Bits (reactbits.dev/micro/glide-select), MIT licence.
// 원본은 React 컴포넌트다. 이 사이트는 React·빌드 없이 ES 모듈만 쓰므로 같은 동작을 DOM으로 옮겼다.
// FCLM: 터치 스크럽(손가락으로 훑어 고르기)·크기/색 props는 뺐다. 색은 web-ui.css 토큰을 쓴다.
// 쓰는 곳: 전적검색 정렬 선택칸 (record-view.js)

const ROW = 30, GAP = 1, PAD = 4, MENU_GAP = 6, POP_OUT = 120;
const CHEVRON = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
const CHECK = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';

let uid = 0;

// options: [{ value, label }], onChange(value). 반환 요소의 .value 로 현재 값을 읽고/쓴다.
export function glideSelect({ options, value, onChange, ariaLabel = "선택", className = "", align = "left", disabled = false }) {
  const id = `gs${++uid}`;
  let current = value ?? options[0]?.value;
  let active = null;
  let open = false;
  let closeTimer;

  const root = document.createElement("div");
  root.className = `glide-select ${className}`.trim();

  const label = document.createElement("span");
  label.className = "glide-select__label";
  const chev = document.createElement("span");
  chev.className = "glide-select__chevron";
  chev.setAttribute("aria-hidden", "true");
  chev.innerHTML = CHEVRON;

  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "glide-select__trigger";
  trigger.setAttribute("role", "combobox");
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", `${id}-list`);
  trigger.setAttribute("aria-label", ariaLabel);
  trigger.disabled = disabled;
  trigger.append(label, chev);

  const menu = document.createElement("div");
  menu.className = "glide-select__menu";
  menu.hidden = true;
  menu.dataset.align = align;
  const list = document.createElement("div");
  list.className = "glide-select__list";
  list.id = `${id}-list`;
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", ariaLabel);
  const pill = document.createElement("span");
  pill.className = "glide-select__pill";
  pill.setAttribute("aria-hidden", "true");
  list.append(pill);
  const rows = options.map((o, i) => {
    const row = document.createElement("div");
    row.className = "glide-select__option";
    row.id = `${id}-${i}`;
    row.dataset.index = String(i);
    row.setAttribute("role", "option");
    row.innerHTML = '<span class="glide-select__name"></span><span class="glide-select__check" aria-hidden="true">' + CHECK + "</span>";
    row.firstChild.textContent = o.label;
    list.append(row);
    return row;
  });
  menu.append(list);
  root.append(trigger, menu);

  const selIndex = () => options.findIndex((o) => o.value === current);
  const paintValue = () => {
    const i = selIndex();
    label.textContent = i >= 0 ? options[i].label : "선택…";
    rows.forEach((r, k) => {
      r.setAttribute("aria-selected", String(k === i));
      r.lastChild.toggleAttribute("data-on", k === i);
    });
  };

  const movePill = (i, instant) => {
    active = i;
    list.toggleAttribute("data-live", i !== null);
    if (i === null) { pill.style.opacity = "0"; return; }
    const jump = instant || pill.style.opacity !== "1";
    pill.style.transitionDuration = jump ? "0ms, 150ms" : "";
    pill.style.transform = `translateY(${i * (ROW + GAP)}px)`;
    pill.style.opacity = "1";
    trigger.setAttribute("aria-activedescendant", `${id}-${i}`);
    rows[i].scrollIntoView({ block: "nearest" });
  };

  const doOpen = (viaKey) => {
    clearTimeout(closeTimer);
    open = true;
    const sel = selIndex();
    trigger.setAttribute("aria-expanded", "true");
    menu.hidden = false;
    // 아래 공간이 모자라면 위로 연다.
    const r = root.getBoundingClientRect();
    const need = menu.offsetHeight + MENU_GAP;
    const side = r.bottom + need > window.innerHeight && r.top - need > 0 ? "top" : "bottom";
    menu.dataset.side = side;
    menu.style.setProperty("--gs-origin", `${side === "bottom" ? "top" : "bottom"} ${align}`);
    menu.dataset.state = "closed";
    void menu.offsetHeight;
    menu.dataset.state = "open";
    pill.style.transition = "none";
    pill.style.transform = `translateY(${Math.max(0, sel) * (ROW + GAP)}px)`;
    pill.style.opacity = "0";
    void pill.offsetHeight;
    pill.style.transition = "";
    movePill(sel >= 0 ? sel : viaKey ? 0 : null, true);
    document.addEventListener("pointerdown", onOutside, true);
  };
  const doClose = (instant) => {
    if (!open) return;
    open = false;
    movePill(null, true);
    trigger.setAttribute("aria-expanded", "false");
    trigger.removeAttribute("aria-activedescendant");
    document.removeEventListener("pointerdown", onOutside, true);
    menu.dataset.state = "closed";
    clearTimeout(closeTimer);
    if (instant) menu.hidden = true;
    else closeTimer = setTimeout(() => { menu.hidden = true; }, POP_OUT + 20);
  };
  const onOutside = (e) => { if (!root.contains(e.target)) doClose(false); };

  const pick = (i, viaKey) => {
    const o = options[i];
    if (!o) { doClose(true); return; }
    if (o.value !== current) {
      current = o.value;
      paintValue();
      if (!viaKey) {
        label.style.animation = "none"; void label.offsetWidth; label.style.animation = "";
        root.dataset.swap = "";
      }
      onChange?.(current, o);
    }
    doClose(true);
    trigger.focus({ preventScroll: true });
  };

  trigger.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    trigger.focus({ preventScroll: true });
    open ? doClose(false) : doOpen(false);
  });
  trigger.addEventListener("keydown", (e) => {
    const k = e.key, n = options.length;
    const cur = active ?? Math.max(0, selIndex());
    if (!open) {
      if (["Enter", " ", "ArrowDown", "ArrowUp"].includes(k)) { e.preventDefault(); doOpen(true); }
      return;
    }
    const go = (i) => { e.preventDefault(); movePill(Math.min(n - 1, Math.max(0, i)), true); };
    if (k === "ArrowDown" || k === "ArrowUp") go(active === null ? cur : cur + (k === "ArrowDown" ? 1 : -1));
    else if (k === "Home" || k === "End") go(k === "Home" ? 0 : n - 1);
    else if (k === "Enter" || k === " ") { e.preventDefault(); pick(cur, true); }
    else if (k === "Escape" || k === "Tab") { if (k === "Escape") e.preventDefault(); doClose(true); }
    else if (k.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const c = k.toLowerCase();
      for (let s = 1; s <= n; s++) {
        const i = (cur + s) % n;
        if (options[i].label.toLowerCase().startsWith(c)) { go(i); return; }
      }
    }
  });
  list.addEventListener("pointerover", (e) => {
    const row = e.target.closest("[data-index]");
    if (row && Number(row.dataset.index) !== active) movePill(Number(row.dataset.index), false);
  });
  list.addEventListener("click", (e) => {
    const row = e.target.closest("[data-index]");
    if (row) pick(Number(row.dataset.index), false);
  });
  root.addEventListener("animationend", (e) => {
    if (e.animationName === "gs-swap") delete root.dataset.swap;
  });

  Object.defineProperty(root, "disabled", {
    get: () => trigger.disabled,
    set: (v) => { trigger.disabled = !!v; if (v) doClose(true); },
  });
  Object.defineProperty(root, "value", {
    get: () => current,
    set: (v) => { current = v; paintValue(); },
  });
  paintValue();
  return root;
}
