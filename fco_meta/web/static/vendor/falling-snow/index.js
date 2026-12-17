/*! @fluritheme/falling-snow v1.0.0 | MIT | https://fluri.xyz/falling-snow/ */

// packages/falling-snow/src/overlay.ts
function createOverlay(o = {}) {
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  canvas.dataset.fluri = "overlay";
  Object.assign(canvas.style, {
    position: o.root ? "absolute" : "fixed",
    inset: "0",
    width: "100%",
    height: "100%",
    pointerEvents: "none",
    zIndex: String(o.zIndex ?? 2147483e3),
    contain: "strict"
  });
  const host = o.root ?? document.body;
  if (o.root && getComputedStyle(o.root).position === "static")
    o.root.style.position = "relative";
  host.append(canvas);
  const ctx = canvas.getContext("2d");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let raf = 0, last = 0, paused = false, destroyed = false, frame = null;
  const minStep = 1e3 / (o.maxFPS ?? 60) - 1;
  const overlay = {
    canvas,
    ctx,
    width: 0,
    height: 0,
    reduced,
    origin() {
      if (!o.root) return { x: 0, y: 0 };
      const r = o.root.getBoundingClientRect();
      return { x: r.left, y: r.top };
    },
    start(f) {
      frame = f;
      loop(performance.now());
    },
    pause() {
      paused = true;
      cancelAnimationFrame(raf);
    },
    resume() {
      if (destroyed || !paused) return;
      paused = false;
      last = performance.now();
      loop(last);
    },
    destroy() {
      destroyed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      removeEventListener("resize", size);
      document.removeEventListener("visibilitychange", vis);
      canvas.remove();
    }
  };
  function size() {
    const dpr = Math.min(2, devicePixelRatio || 1);
    const w = o.root ? o.root.clientWidth : innerWidth;
    const h = o.root ? o.root.clientHeight : innerHeight;
    overlay.width = w;
    overlay.height = h;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  function loop(t) {
    if (paused || destroyed) return;
    raf = requestAnimationFrame(loop);
    if (t - last < minStep) return;
    const dt = Math.min(0.05, (t - (last || t)) / 1e3);
    last = t;
    frame?.(dt, t / 1e3);
  }
  function vis() {
    if (document.hidden) cancelAnimationFrame(raf);
    else if (!paused && !destroyed) {
      last = performance.now();
      loop(last);
    }
  }
  const ro = new ResizeObserver(size);
  ro.observe(o.root ?? document.documentElement);
  addEventListener("resize", size);
  document.addEventListener("visibilitychange", vis);
  size();
  return overlay;
}
function surfacesIn(selector, root, limit = 8) {
  let list = [];
  try {
    list = [...(root ?? document).querySelectorAll(selector)];
  } catch {
    list = [];
  }
  return list.filter((el) => !el.closest("[data-fluri-ignore]") && el.offsetWidth > 40).slice(0, limit);
}
var rand = (a, b) => a + Math.random() * (b - a);
var clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// packages/falling-snow/src/falling-snow.ts
var COL = 4;
var DEFAULT_SURFACES = "h1,h2,h3,.card,article,img,button,[data-snow-surface]";
function hexRGB(hex) {
  const m = hex.replace("#", "").match(/^([\da-f]{3}|[\da-f]{6})$/i);
  if (!m) return [255, 255, 255];
  const s = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
  return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16));
}
function isDark(el) {
  for (let e = el; e; e = e.parentElement) {
    const c = getComputedStyle(e).backgroundColor.match(/[\d.]+/g);
    if (c && (c.length < 4 || Number(c[3]) > 0.5)) {
      const [r, g, b] = c.map(Number);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b < 110;
    }
  }
  return false;
}
function sprites(color, dark) {
  let [r, g, b] = hexRGB(color);
  if (!dark) [r, g, b] = [r * 0.86, g * 0.9, b * 0.97].map(Math.round);
  const make = (kind) => {
    const S = 64;
    const c = document.createElement("canvas");
    c.width = c.height = S;
    const x = c.getContext("2d");
    const m = S / 2;
    if (!dark) {
      x.shadowColor = "rgba(40,70,120,.85)";
      x.shadowBlur = 7;
    }
    if (kind === 0) {
      const gr = x.createRadialGradient(m, m, 0, m, m, m * 0.62);
      gr.addColorStop(0, `rgba(${r},${g},${b},1)`);
      gr.addColorStop(0.45, `rgba(${r},${g},${b},.85)`);
      gr.addColorStop(1, `rgba(${r},${g},${b},0)`);
      x.fillStyle = gr;
      x.beginPath();
      x.arc(m, m, m * 0.62, 0, Math.PI * 2);
      x.fill();
    } else {
      x.strokeStyle = `rgba(${r},${g},${b},.95)`;
      x.lineCap = "round";
      x.lineWidth = 3.2;
      const L = m * 0.78;
      for (let i = 0; i < 6; i++) {
        const a = i * Math.PI / 3;
        const cx = Math.cos(a), sy = Math.sin(a);
        x.beginPath();
        x.moveTo(m, m);
        x.lineTo(m + cx * L, m + sy * L);
        for (const t of [0.45, 0.7]) {
          const px = m + cx * L * t, py = m + sy * L * t, bl = L * (0.34 - t * 0.18);
          for (const s of [-1, 1]) {
            const ba = a + s * 0.75;
            x.moveTo(px, py);
            x.lineTo(px + Math.cos(ba) * bl, py + Math.sin(ba) * bl);
          }
        }
        x.stroke();
      }
      x.fillStyle = `rgba(${r},${g},${b},1)`;
      x.beginPath();
      x.arc(m, m, 4, 0, Math.PI * 2);
      x.fill();
    }
    return c;
  };
  return [make(0), make(1)];
}
function createFallingSnow(options = {}) {
  const o = {
    amount: 1,
    size: 1,
    speed: 1,
    wind: 0,
    style: "mixed",
    color: "#ffffff",
    settle: true,
    surfaces: DEFAULT_SURFACES,
    depth: 14,
    ground: true,
    melt: 90,
    interactive: true,
    ...options
  };
  const overlay = createOverlay({ root: o.root, zIndex: o.zIndex, maxFPS: 60 });
  const { ctx } = overlay;
  let dark = isDark(o.root ?? document.body);
  let SPR = sprites(o.color, dark);
  let flakes = [];
  let paused = false, destroyed = false, clock = 0, gust = 0, lastScan = -9, lastRelax = 0, lastDark = 0;
  const piles = /* @__PURE__ */ new Map();
  let ground = { el: null, cols: new Float32Array(0), w: 0 };
  let targets = [];
  function wanted() {
    const area = overlay.width * overlay.height;
    const n = clamp(o.amount, 0.1, 3) * area / 7e3;
    return Math.round(Math.min(450, n) * (overlay.reduced ? 0.35 : 1));
  }
  function flake(top) {
    const z = Math.random() ** 1.6;
    const sz = clamp(o.size, 0.5, 2);
    const kind = o.style === "soft" ? 0 : o.style === "crystal" ? 1 : z > 0.62 && Math.random() < 0.45 ? 1 : 0;
    return {
      x: rand(-20, overlay.width + 20),
      y: top ? rand(-40, -6) : rand(-20, overlay.height),
      r: (1.3 + z * 3.8) * sz * (kind ? 1.5 : 1),
      z,
      vy: (22 + z * 52) * clamp(o.speed, 0.3, 2) * rand(0.85, 1.15),
      vx: 0,
      ph: rand(0, Math.PI * 2),
      sw: rand(6, 22) * (0.5 + z),
      spin: rand(-1, 1),
      kind
    };
  }
  function fill() {
    const n = wanted();
    while (flakes.length < n) flakes.push(flake(false));
    if (flakes.length > n) flakes.length = n;
  }
  const shape = /* @__PURE__ */ new WeakMap();
  function boxOf(el, r) {
    let c = shape.get(el);
    if (!c || Math.abs(c.w - r.width) > 1) {
      c = { w: r.width, dy: 0, dx: 0, tw: r.width };
      const cs = getComputedStyle(el);
      const boxy = el.tagName === "IMG" || el.tagName === "BUTTON" || !/rgba?\([^)]*,\s*0\)|transparent/.test(cs.backgroundColor) || parseFloat(cs.borderTopWidth) > 0 || cs.boxShadow !== "none";
      if (!boxy) {
        const range = document.createRange();
        range.selectNodeContents(el);
        const t = range.getClientRects()[0] ?? range.getBoundingClientRect();
        if (t.height > 0) {
          c.dy = Math.max(0, t.top - r.top) + parseFloat(cs.fontSize) * 0.14;
          c.dx = Math.max(0, t.left - r.left);
          c.tw = Math.max(40, Math.min(r.width - c.dx, t.width));
        }
      }
      shape.set(el, c);
    }
    return { top: r.top + c.dy, left: r.left + c.dx, width: c.tw };
  }
  function pileFor(el, width) {
    const n = Math.max(2, Math.ceil(width / COL) + 1);
    let p = piles.get(el);
    if (!p) {
      p = { el, cols: new Float32Array(n), w: width };
      piles.set(el, p);
    } else if (p.cols.length !== n) {
      const old = p.cols, next = new Float32Array(n);
      for (let i = 0; i < n; i++) next[i] = old[Math.min(old.length - 1, Math.floor(i / n * old.length))];
      p.cols = next;
      p.w = width;
    }
    return p;
  }
  function scan() {
    targets = o.settle ? surfacesIn(o.surfaces, o.root, 24) : [];
    for (const el of [...piles.keys()]) if (!el.isConnected || !targets.includes(el)) piles.delete(el);
  }
  function deposit(p, i, amt) {
    const max = clamp(o.depth, 4, 40);
    const n = p.cols.length;
    for (let k = -4; k <= 4; k++) {
      const j = i + k;
      if (j < 0 || j >= n) continue;
      const edge = Math.min(j, n - 1 - j) * COL;
      const cap = max * clamp(edge / 18, 0.12, 1);
      const add = amt * 0.25 * Math.exp(-(k * k) / 5);
      p.cols[j] = Math.min(cap, p.cols[j] + add);
    }
  }
  function relax(p, dt) {
    const c = p.cols, n = c.length;
    if (n < 3) return;
    const prev = c.slice();
    for (let i = 1; i < n - 1; i++) c[i] = prev[i] * 0.6 + (prev[i - 1] + prev[i + 1]) * 0.2;
    c[0] = Math.min(prev[0], c[1] * 0.5);
    c[n - 1] = Math.min(prev[n - 1], c[n - 2] * 0.5);
    if (o.melt > 0) {
      const k = Math.pow(0.5, dt / o.melt);
      for (let i = 0; i < n; i++) c[i] = c[i] * k - 2e-3;
    }
    for (let i = 0; i < n; i++) if (c[i] < 0) c[i] = 0;
  }
  const total = (p) => p.cols.reduce((a, v) => a + v, 0);
  const ptr = { x: -999, y: -999, vx: 0, vy: 0, t: 0 };
  const onMove = (e) => {
    if (!o.interactive || paused) return;
    const org = overlay.origin();
    const x = e.clientX - org.x, y = e.clientY - org.y;
    const now = performance.now();
    const dtm = Math.max(8, now - ptr.t) / 1e3;
    if (ptr.x > -900) {
      ptr.vx = ptr.vx * 0.5 + (x - ptr.x) / dtm * 0.5;
      ptr.vy = ptr.vy * 0.5 + (y - ptr.y) / dtm * 0.5;
    }
    ptr.x = x;
    ptr.y = y;
    ptr.t = now;
  };
  const onLeave = () => {
    ptr.x = ptr.y = -999;
    ptr.vx = ptr.vy = 0;
  };
  const listenOn = o.root ?? window;
  listenOn.addEventListener("pointermove", onMove, { passive: true });
  document.documentElement.addEventListener("pointerleave", onLeave);
  function kick(x, y, vx, n) {
    for (let i = 0; i < n && flakes.length < 700; i++) {
      const f = flake(true);
      f.x = x + rand(-6, 6);
      f.y = y - rand(0, 4);
      f.z = rand(0.6, 1);
      f.r = (1.2 + f.z * 2) * clamp(o.size, 0.5, 2);
      f.kind = 0;
      f.vx = vx * rand(0.3, 0.8) + rand(-30, 30);
      f.vy = -rand(30, 90);
      flakes.push(f);
    }
  }
  function brush(p, left, top, dt) {
    const speed = Math.hypot(ptr.vx, ptr.vy);
    if (speed < 120) return;
    const i = Math.round((ptr.x - left) / COL);
    if (i < -1 || i > p.cols.length) return;
    const h = p.cols[clamp(i, 0, p.cols.length - 1)];
    if (ptr.y < top - h - 10 || ptr.y > top + 6) return;
    let removed = 0;
    for (let k = -4; k <= 4; k++) {
      const j = i + k;
      if (j < 0 || j >= p.cols.length) continue;
      const take = p.cols[j] * Math.min(1, dt * 14);
      p.cols[j] = p.cols[j] - take;
      removed += take;
    }
    if (removed > 0.4) kick(ptr.x, top - h, ptr.vx, Math.min(6, Math.ceil(removed / 2)));
  }
  function drawPile(p, left, top, up) {
    const c = p.cols, n = c.length;
    let any = false;
    for (let i = 0; i < n; i++)
      if (c[i] > 0.6) {
        any = true;
        break;
      }
    if (!any) return;
    const dir = up ? -1 : 1;
    ctx.beginPath();
    ctx.moveTo(left, top);
    for (let i = 0; i < n; i++) {
      const x = left + i * COL, y = top + dir * c[i];
      if (i === 0) ctx.lineTo(x, y);
      else {
        const px = left + (i - 1) * COL, py = top + dir * c[i - 1];
        ctx.quadraticCurveTo(px, py, (px + x) / 2, (py + y) / 2);
      }
    }
    ctx.lineTo(left + (n - 1) * COL, top);
    ctx.closePath();
    ctx.fill();
    if (!dark) {
      const sc = ctx.shadowColor;
      ctx.shadowColor = "transparent";
      ctx.strokeStyle = "rgba(120,150,195,.55)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.shadowColor = sc;
    }
  }
  function frame(dt) {
    clock += dt;
    const w = overlay.width, h = overlay.height, org = overlay.origin();
    ctx.clearRect(0, 0, w, h);
    if (clock - lastScan > 1.2) {
      lastScan = clock;
      scan();
      fill();
    }
    if (clock - lastDark > 4) {
      lastDark = clock;
      const d = isDark(o.root ?? document.body);
      if (d !== dark) {
        dark = d;
        SPR = sprites(o.color, dark);
      }
    }
    gust *= Math.pow(0.35, dt);
    const sp = clamp(o.speed, 0.3, 2);
    const wind = (clamp(o.wind, -1, 1) * 60 + Math.sin(clock * 0.21) * 14 + Math.sin(clock * 0.057 + 1) * 10 + gust * 220) * sp;
    ptr.vx *= Math.pow(0.02, dt);
    ptr.vy *= Math.pow(0.02, dt);
    const live = [];
    if (o.settle) {
      for (const el of targets) {
        const b = boxOf(el, el.getBoundingClientRect());
        const top = b.top - org.y, left = b.left - org.x;
        if (top < -40 || top > h + 20 || b.width < 40) continue;
        live.push({ p: pileFor(el, b.width), left, top });
      }
    }
    if (o.ground && o.settle) {
      const n = Math.ceil(w / COL) + 1;
      if (ground.cols.length !== n) {
        const next = new Float32Array(n);
        next.set(ground.cols.subarray(0, Math.min(n, ground.cols.length)));
        ground.cols = next;
      }
    }
    const reduced = overlay.reduced;
    for (let i = flakes.length - 1; i >= 0; i--) {
      const f = flakes[i];
      const prevY = f.y;
      f.vx *= Math.pow(0.25, dt);
      if (o.interactive && ptr.x > -900) {
        const dx = f.x - ptr.x, dy = f.y - ptr.y, d2 = dx * dx + dy * dy;
        if (d2 < 130 * 130) {
          const k = (1 - Math.sqrt(d2) / 130) * (0.4 + f.z);
          f.vx += ptr.vx * k * dt * 2.2;
          f.y += ptr.vy * k * dt * 0.25;
        }
      }
      const sway = reduced ? 0 : Math.cos(clock * (0.7 + f.z * 0.6) + f.ph) * f.sw;
      f.x += (wind * (0.35 + f.z * 0.65) + sway + f.vx) * dt;
      f.vy += ((22 + f.z * 52) * sp - f.vy) * Math.min(1, dt * 1.5);
      f.y += f.vy * dt * (reduced ? 0.45 : 1);
      if (f.x < -30) f.x += w + 60;
      else if (f.x > w + 30) f.x -= w + 60;
      let landed = false;
      if (o.settle && f.z > 0.42 && f.vy > 0) {
        for (const s2 of live) {
          if (f.x < s2.left || f.x > s2.left + s2.p.w) continue;
          const ci = Math.round((f.x - s2.left) / COL);
          const top = s2.top - (s2.p.cols[ci] ?? 0);
          if (prevY <= top && f.y >= top) {
            deposit(s2.p, ci, f.r * 2.6);
            landed = true;
            break;
          }
        }
        if (!landed && o.ground) {
          const ci = Math.round(f.x / COL);
          if (ci >= 0 && ci < ground.cols.length && f.y >= h - ground.cols[ci]) {
            deposit(ground, ci, f.r * 1.8);
            landed = true;
          }
        }
      }
      if (landed || f.y > h + 12) {
        if (flakes.length > wanted()) flakes.splice(i, 1);
        else Object.assign(f, flake(true));
        continue;
      }
      const img = SPR[f.kind];
      const s = f.r * 2 * (f.kind ? 1.35 : 1.6);
      ctx.globalAlpha = 0.35 + f.z * 0.65;
      if (f.kind) {
        ctx.save();
        ctx.translate(f.x, f.y);
        ctx.rotate(clock * f.spin * 0.6);
        ctx.drawImage(img, -s / 2, -s / 2, s, s);
        ctx.restore();
      } else ctx.drawImage(img, f.x - s / 2, f.y - s / 2, s, s);
    }
    ctx.globalAlpha = 1;
    if (o.settle) {
      const relaxNow = clock - lastRelax > 0.2;
      const step = clock - lastRelax;
      if (relaxNow) lastRelax = clock;
      const [r, g, b] = hexRGB(o.color);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.shadowColor = dark ? "rgba(180,210,255,.35)" : "rgba(40,70,120,.5)";
      ctx.shadowBlur = dark ? 6 : 7;
      ctx.shadowOffsetY = dark ? 0 : 1.5;
      for (const s of live) {
        if (o.interactive && ptr.x > -900) brush(s.p, s.left, s.top, dt);
        if (relaxNow) relax(s.p, step);
        drawPile(s.p, s.left, s.top, true);
      }
      if (o.ground) {
        if (o.interactive && ptr.x > -900) brush(ground, 0, h, dt);
        if (relaxNow) relax(ground, step);
        drawPile(ground, 0, h, true);
      }
      ctx.shadowColor = "transparent";
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      if (relaxNow) {
        for (const p of piles.values()) if (!live.some((s) => s.p === p)) relax(p, step);
      }
    }
  }
  fill();
  overlay.start(frame);
  const api = {
    /** A gust of wind; also blows some settled snow back into the air. */
    gust(strength = 1) {
      const s = clamp(strength, 0.2, 2);
      gust += s * (Math.random() < 0.5 ? -1 : 1);
      const org = overlay.origin();
      for (const el of targets) {
        const p = piles.get(el);
        if (!p) continue;
        const r = boxOf(el, el.getBoundingClientRect());
        const top = r.top - org.y;
        if (top < 0 || top > overlay.height) continue;
        for (let i = 0; i < p.cols.length; i += 3) {
          const take = p.cols[i] * 0.5 * s;
          if (take > 1) kick(r.left - org.x + i * COL, top - p.cols[i], gust * 120, 1);
          for (let k = 0; k < 3 && i + k < p.cols.length; k++) p.cols[i + k] = p.cols[i + k] * (1 - 0.5 * s);
        }
      }
    },
    /** Melts all settled snow at once. */
    clear() {
      piles.clear();
      ground.cols.fill(0);
    },
    /** Changes how much snow falls, 0.1–3. */
    setAmount(n) {
      o.amount = n;
      fill();
    },
    update(next) {
      const colorChanged = next.color !== void 0 && next.color !== o.color;
      Object.assign(o, next);
      if (colorChanged) SPR = sprites(o.color, dark);
      if (next.size !== void 0 || next.style !== void 0 || next.speed !== void 0)
        flakes = flakes.map(() => flake(false));
      if (next.settle === false) api.clear();
      lastScan = -9;
      fill();
    },
    pause() {
      paused = true;
      overlay.pause();
    },
    resume() {
      paused = false;
      overlay.resume();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      listenOn.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
      overlay.destroy();
    },
    getState: () => ({
      flakes: flakes.length,
      surfaces: piles.size,
      settled: Math.round([...piles.values()].reduce((a, p) => a + total(p), 0) + total(ground)),
      paused
    })
  };
  return api;
}
export {
  createFallingSnow
};
