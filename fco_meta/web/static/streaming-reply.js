// Streaming Reply + Soft Bubble Chat + Typing Indicator for Squad Maker AI.
// Rebuilt without dependencies in ES modules with DesignBookmark Motion springs:
// - Bubble enter (meS / aiS): stiffness 300, damping 22
// - Morphing bubble W / H:     stiffness 260, damping 26
// - Thinking fade T:           stiffness 300, damping 30
// - Word rise + deblur:        stiffness 340, damping 26

const S = (x, k = 300, c = 24) => ({ x, v: 0, t: x, k, c });
const step = (s, dt) => {
  const a = -s.k * (s.x - s.t) - s.c * s.v;
  s.v += a * dt;
  s.x += s.v * dt;
};
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const settled = (s) => Math.abs(s.x - s.t) < 0.04 && Math.abs(s.v) < 0.12;
export { S, step, settled }; // 스쿼드메이커의 가져오기 카드도 교체 카드와 같은 스프링으로 접힌다

export function mountStreamingChat(logEl, { onScroll } = {}) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const activeComps = new Set();
  const squadCards = new Set(); // 새 변경 카드가 뜨면 이전 카드들을 접기 위해
  let raf = 0;
  let last = 0;

  function tick(now) {
    if (!last) last = now;
    const dt = Math.min((now - last) / 1000, 1 / 30);
    last = now;
    for (const comp of [...activeComps]) {
      for (let k = 0; k < 4; k++) comp.frame(dt / 4);
      comp.render();
      if (comp.isIdle()) activeComps.delete(comp);
    }
    if (activeComps.size) {
      raf = requestAnimationFrame(tick);
    } else {
      raf = 0;
      last = 0;
    }
  }

  function kick(comp) {
    activeComps.add(comp);
    if (reduced.matches) {
      comp.snap();
      comp.render();
      activeComps.delete(comp);
      return;
    }
    if (!raf) {
      last = 0;
      raf = requestAnimationFrame(tick);
    }
  }

  function addStaticTurn({ userText = null, aiText = "", chips = [], snapshot = null, onUndo = null, changes = [], fullTitle = "" } = {}) {
    if (userText) {
      const me = document.createElement("div");
      me.className = "sm-msg me";
      me.textContent = userText;
      logEl.append(me);
    }
    let ai = null;
    if (aiText) {
      ai = document.createElement("div");
      ai.className = "sm-msg ai is-settled";
      const p = document.createElement("div");
      p.className = "sm-text";
      p.textContent = aiText;
      ai.append(p);
      logEl.append(ai);
    }
    if (chips.length || changes.length) {
      const card = buildSquadCardNode(chips, snapshot, onUndo, changes, { kick }, fullTitle);
      squadCards.add(card);
      logEl.append(card);
      card.renderNow(); // 지난 대화는 접힌 채로
    }
    onScroll?.({ force: true });
    return ai;
  }

  function addUserBubble(text, tags = []) {
    const me = document.createElement("div");
    me.className = "sm-msg me";
    if (Array.isArray(tags) && tags.length) {
      const row = document.createElement("div");
      row.className = "sm-me-tags";
      for (const lbl of tags) {
        const tag = document.createElement("span");
        tag.className = "sm-me-tag";
        const more = / 외 \d+명$/.exec(lbl); // "외 N명"만 살짝 흐리게
        tag.textContent = more ? lbl.slice(0, more.index) : lbl;
        if (more) { const dim = document.createElement("span"); dim.className = "chip-more"; dim.textContent = more[0]; tag.append(dim); }
        row.append(tag);
      }
      me.append(row);
    }
    const body = document.createElement("div");
    body.className = "sm-me-body";
    body.textContent = text;
    me.append(body);
    logEl.append(me);
    const meS = S(0, 300, 22);
    meS.t = 1;
    const comp = {
      frame: (dt) => step(meS, dt),
      render: () => {
        if (settled(meS)) {
          meS.x = meS.t;
          meS.v = 0;
          me.style.opacity = "";
          me.style.transform = "";
          return;
        }
        const v = clamp(meS.x, 0, 1.05);
        me.style.opacity = clamp(v, 0, 1).toFixed(3);
        me.style.transform = `translateY(${((1 - meS.x) * 14).toFixed(2)}px) scale(${(0.92 + 0.08 * meS.x).toFixed(4)})`;
      },
      snap: () => {
        meS.x = meS.t;
        meS.v = 0;
      },
      isIdle: () => settled(meS),
    };
    if (!reduced.matches) {
      me.style.opacity = "0";
      me.style.transform = "translateY(14px) scale(0.92)";
    }
    kick(comp);
    onScroll?.({ force: true });
    return me;
  }

  function beginAiReply({ statusLabel = "생각 중" } = {}) {
    const PAD_X = 16;
    const PAD_Y = 11;
    const MIN_H = 42;

    const ai = document.createElement("div");
    ai.className = "sm-msg ai";

    const think = document.createElement("div");
    think.className = "sm-think";
    const dots = document.createElement("span");
    dots.className = "sm-dots";
    dots.setAttribute("aria-hidden", "true");
    dots.innerHTML = "<i></i><i></i><i></i>";
    const thinkLabel = document.createElement("span");
    thinkLabel.className = "sm-think-label";
    thinkLabel.textContent = statusLabel;
    think.append(dots, thinkLabel);

    const textEl = document.createElement("div");
    textEl.className = "sm-text";

    ai.append(think, textEl);
    logEl.append(ai);

    const fullWidth = () => {
      const avail = logEl.clientWidth || 340;
      return Math.max(210, avail * 0.88); // 다 쓴 뒤 말풍선 최대 폭(88%)과 같게 — 줄 수가 중간에 바뀌지 않는다
    };
    const pillWidth = () => Math.max(0, Math.min(fullWidth(), think.offsetWidth + PAD_X * 2 + 4));

    const aiS = S(0, 300, 22);
    aiS.t = 1;
    const W = S(pillWidth(), 260, 26);
    const Hh = S(MIN_H, 260, 26);
    const T = S(1, 300, 30);

    let hasWords = false;
    let settledLayout = false;
    let finished = false;
    let buf = "";
    let lastFlush = 0;
    let flushTimer = 0;
    let chipsHost = null;
    let artifactCard = null;
    const words = [];

    ai.style.width = `${W.x.toFixed(1)}px`;
    ai.style.height = `${Hh.x.toFixed(1)}px`;
    if (!reduced.matches) {
      ai.style.opacity = "0";
      ai.style.transform = "translateY(14px)";
    }

    const syncTargetHeight = () => {
      if (!hasWords) {
        Hh.t = MIN_H;
        return;
      }
      const lastWord = words[words.length - 1];
      let targetH = textEl.offsetTop + textEl.offsetHeight + PAD_Y;
      if (lastWord) {
        // 글이 나오면 .sm-text가 static이 되어 단어의 offsetParent가 말풍선이 된다 → 그땐 textEl.offsetTop을 또 더하면 11px 크게 잡혔다가 끝날 때 툭 줄어든다
        const top = lastWord.el.offsetParent === textEl ? textEl.offsetTop + lastWord.el.offsetTop : lastWord.el.offsetTop;
        targetH = Math.max(MIN_H, top + lastWord.el.offsetHeight + PAD_Y);
      }
      if (chipsHost) {
        targetH = Math.max(targetH, textEl.offsetTop + textEl.offsetHeight + PAD_Y);
      }
      Hh.t = Math.max(Hh.t, targetH);
    };

    const appendToken = (token) => {
      if (!token) return;
      if (!hasWords) {
        hasWords = true;
        T.t = 0;
        ai.classList.add("has-text");
        ai.style.width = "";
      }
      if (/^\n+$/.test(token)) {
        for (let i = 0; i < token.length; i++) textEl.append(document.createElement("br"));
        syncTargetHeight();
        kick(comp);
        onScroll?.({ force: false });
        return;
      }
      if (/^\s+$/.test(token)) {
        textEl.append(document.createTextNode(token));
        return;
      }
      const span = document.createElement("span");
      span.className = "sm-wd";
      span.textContent = token;
      const ws = S(0, 340, 26);
      ws.t = 1;
      if (!reduced.matches) {
        span.style.opacity = "0";
        span.style.transform = "translateY(6px)";
        span.style.filter = "blur(4px)";
      } else {
        span.classList.add("is-settled");
      }
      textEl.append(span);
      words.push({ el: span, s: ws, done: reduced.matches });
      syncTargetHeight();
      kick(comp);
      onScroll?.({ force: false });
    };

    const drainBuffer = (forceAll = false) => {
      clearTimeout(flushTimer);
      if (!buf) return;
      if (forceAll) {
        const parts = buf.match(/\n+|[^\S\n]+|[^\s\n]+/g) || [];
        buf = "";
        for (const p of parts) appendToken(p);
        return;
      }
      // Emit complete tokens terminated by whitespace or newline
      while (true) {
        const m = buf.match(/^([^\s\n]+)(\s+|\n+)/) || buf.match(/^(\n+)/) || buf.match(/^([^\S\n]+)/);
        if (!m) break;
        if (m[2] !== undefined) {
          appendToken(m[1]);
          appendToken(m[2]);
          buf = buf.slice(m[0].length);
        } else {
          appendToken(m[1]);
          buf = buf.slice(m[0].length);
        }
        lastFlush = performance.now();
      }
      if (buf && performance.now() - lastFlush > 90 && buf.length >= 6) {
        appendToken(buf);
        buf = "";
        lastFlush = performance.now();
      } else if (buf) {
        flushTimer = setTimeout(() => drainBuffer(true), 95);
      }
    };

    const clearWord = (w) => {
      w.done = true;
      w.s.x = 1;
      w.s.v = 0;
      w.el.style.opacity = "";
      w.el.style.transform = "";
      w.el.style.filter = "";
      w.el.classList.add("is-settled");
    };

    const settleFlow = () => {
      if (settledLayout) return;
      settledLayout = true;
      ai.classList.add("is-settled");
      ai.style.width = "";
      ai.style.height = "";
      ai.style.opacity = "";
      ai.style.transform = "";
      for (const w of words) {
        if (!w.done) clearWord(w);
      }
      think.hidden = hasWords;
      onScroll?.({ force: false });
    };

    const comp = {
      frame(dt) {
        step(aiS, dt);
        step(W, dt);
        step(Hh, dt);
        step(T, dt);
        for (const w of words) if (!w.done) step(w.s, dt);
      },
      render() {
        if (settled(aiS)) {
          aiS.x = aiS.t;
          aiS.v = 0;
          ai.style.opacity = "";
          ai.style.transform = "";
        } else {
          ai.style.opacity = clamp(aiS.x, 0, 1).toFixed(3);
          ai.style.transform = `translateY(${((1 - aiS.x) * 14).toFixed(2)}px)`;
        }
        if (!settledLayout) {
          if (!hasWords) ai.style.width = `${W.x.toFixed(2)}px`;
          ai.style.height = `${Hh.x.toFixed(2)}px`;
        }
        const tOp = clamp(T.x, 0, 1);
        think.style.opacity = tOp.toFixed(3);
        think.style.pointerEvents = tOp < 0.05 ? "none" : "";
        for (const w of words) {
          if (w.done) continue;
          if (settled(w.s)) {
            clearWord(w);
            continue;
          }
          const v = clamp(w.s.x, 0, 1.2);
          w.el.style.opacity = clamp(v, 0, 1).toFixed(3);
          w.el.style.transform = `translateY(${((1 - w.s.x) * 6).toFixed(2)}px)`;
          w.el.style.filter = v < 0.98 ? `blur(${((1 - clamp(v, 0, 1)) * 4).toFixed(2)}px)` : "none";
        }
        if (finished && !settledLayout && settled(aiS) && settled(W) && settled(Hh) && settled(T) && words.every((w) => w.done || settled(w.s))) {
          settleFlow();
        }
      },
      snap() {
        aiS.x = aiS.t; aiS.v = 0;
        ai.style.opacity = "";
        ai.style.transform = "";
        W.x = W.t; W.v = 0;
        Hh.x = Hh.t; Hh.v = 0;
        T.x = T.t; T.v = 0;
        for (const w of words) if (!w.done) clearWord(w);
        if (finished) settleFlow();
      },
      isIdle() {
        return settled(aiS) && settled(W) && settled(Hh) && settled(T) && words.every((w) => w.done || settled(w.s));
      },
    };

    kick(comp);
    onScroll?.({ force: false });

    return {
      el: ai,
      setStatus(nextLabel) {
        thinkLabel.textContent = nextLabel;
        if (!hasWords && !settledLayout) {
          W.t = pillWidth();
          kick(comp);
        }
      },
      pushDelta(chunk) {
        if (!chunk) return;
        buf += chunk;
        drainBuffer(false);
      },
      reset() {
        clearTimeout(flushTimer);
        buf = "";
        words.length = 0;
        textEl.replaceChildren();
        chipsHost?.remove();
        chipsHost = null;
        if (artifactCard) { squadCards.delete(artifactCard); artifactCard.remove(); }
        artifactCard = null;
        hasWords = false;
        settledLayout = false;
        ai.classList.remove("is-settled", "has-text");
        think.hidden = false;
        T.t = 1;
        W.t = pillWidth();
        Hh.t = MIN_H;
        kick(comp);
      },
      addChips(summaryList, onUndo = null) {
        if (!summaryList || !summaryList.length) return;
        if (chipsHost) chipsHost.remove();
        chipsHost = buildChipsNode(summaryList, onUndo);
        textEl.append(chipsHost);
        if (!settledLayout) {
          syncTargetHeight();
          kick(comp);
        }
        onScroll?.({ force: false });
      },
      addSquadCard(summaryList, snapshot = null, onUndo = null, changes = [], fullTitle = "") {
        if (!summaryList?.length && !changes.length) return;
        if (artifactCard) { squadCards.delete(artifactCard); artifactCard.remove(); }
        // 펼쳐지는 동안(과 이전 카드가 접히는 동안) 매 프레임 채팅을 맨 아래로 따라 내린다
        let follow = true;
        const card = buildSquadCardNode(summaryList || [], snapshot, onUndo, changes, { kick, onFrame: () => follow && onScroll?.({ force: true }) }, fullTitle);
        artifactCard = card;
        for (const old of squadCards) old.setOpen(false);
        squadCards.add(card);
        logEl.append(card);
        card.renderNow();
        onScroll?.({ force: true });
        // 접힌 줄로 나타났다가 곧 카드로 펼쳐진다
        setTimeout(() => {
          card.setOpen(true);
          setTimeout(() => { follow = false; }, 1000);
        }, 280);
      },
      finish() {
        clearTimeout(flushTimer);
        drainBuffer(true);
        finished = true;
        if (!hasWords) {
          appendToken("반영했어요.");
        }
        if (reduced.matches) {
          comp.snap();
          comp.render();
        } else {
          syncTargetHeight();
          kick(comp);
        }
        onScroll?.({ force: false });
      },
      fail(message) {
        clearTimeout(flushTimer);
        buf = "";
        words.length = 0;
        textEl.replaceChildren();
        hasWords = false;
        settledLayout = false;
        ai.classList.remove("is-settled", "has-text");
        appendToken(message || "잠시 문제가 생겼어요. 다시 시도해 주세요.");
        finished = true;
        kick(comp);
        onScroll?.({ force: true });
      },
    };
  }

  const refreshCards = () => squadCards.forEach((c) => c.refresh?.());
  return { addStaticTurn, addUserBubble, beginAiReply, refreshCards };
}

function buildChipsNode(summaryList, onUndo) {
  const wrap = document.createElement("div");
  wrap.className = "sm-ai-chips";
  for (const label of summaryList) {
    const chip = document.createElement("span");
    chip.className = "sm-ai-chip";
    chip.textContent = label;
    wrap.append(chip);
  }
  if (onUndo) {
    const undo = document.createElement("button");
    undo.type = "button";
    undo.className = "sm-ai-undo";
    undo.textContent = "되돌리기";
    undo.addEventListener("click", () => {
      onUndo();
      undo.disabled = true;
      undo.textContent = "되돌림";
    });
    wrap.append(undo);
  }
  return wrap;
}

// 스쿼드 변경 카드 (DesignBookmark "Expand Card"를 옮김).
// 접힌 줄: 얼굴 요약(한 명 교체면 전 → 후, 여러 명이면 겹친 얼굴) + 제목. 누르면 카드로 펼쳐지고
// 얼굴 띠가 커지며 제목이 그 아래로, 체크 목록과 되돌리기가 흐려졌다 나타난다. 다시 누르면 접힌다.
// 스프링: 진행 p = 240/21, 내용 a = 260/28 (원본 expand.js와 같은 값), 내용은 0.16초 늦게.
// changes: [{ slot, from: {name, season, grade, imgs}, to: {...} }] (없으면 summaryList 글만)
const ROW = 56, VIS_C = 34, VIS_E = 88, FACE = 44, FACE_C = 26, LAP = 15;
// fullTitle: 스쿼드를 통째로 짠 경우 ("밀라노 FC 스쿼드 구성") — 제목만 두고 체크 목록은 뺀다
function buildSquadCardNode(summaryList, snapshot, onUndo, changes = [], motion = null, fullTitle = "") {
  const mk = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const face = (p) => {
    const f = mk("span", "sm-xc-face");
    if (!p) { f.classList.add("is-empty"); return f; }
    const srcs = [...(p.imgs || [])];
    const img = mk("img");
    img.alt = "";
    img.loading = "lazy";
    const next = () => { const s = srcs.shift(); if (s) img.src = s; else img.replaceWith(mk("b", null, (p.name || "?").slice(0, 1))); };
    img.onerror = next;
    next();
    f.append(img);
    return f;
  };
  const who = (p) => (p ? `${p.season ? p.season + " " : ""}${p.name}${p.grade ? " +" + p.grade : ""}` : "빈 자리");

  const card = mk("div", "sm-artifact-card");
  // 얼굴 요약: 한 명이면 전 → 후, 여러 명이면 바뀐 선수(후)를 겹쳐서 (5명까지, 나머지는 +N)
  const vis = mk("div", "sm-xc-vis");
  const faces = mk("div", "sm-xc-faces");
  let facesW = FACE;
  if (changes.length === 1) {
    const arrow = mk("span", "sm-xc-arrow");
    arrow.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
    faces.append(face(changes[0].from), arrow, face(changes[0].to));
    facesW = FACE * 2 + 34;
  } else if (changes.length > 1) {
    const shown = changes.slice(0, 5);
    shown.forEach((c, i) => { const f = face(c.to || c.from); f.style.zIndex = String(shown.length - i); faces.append(f); });
    if (changes.length > 5) faces.append(mk("span", "sm-xc-face sm-xc-more-n", `+${changes.length - 5}`));
    const n = faces.childElementCount;
    facesW = FACE + (n - 1) * (FACE - LAP);
  } else {
    const ok = mk("span", "sm-xc-face sm-xc-ok");
    ok.innerHTML = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
    faces.append(ok);
  }
  vis.append(faces);

  const head = mk("div", "sm-xc-head");
  const fm = snapshot?.formation || "";
  const modeLabel = snapshot?.mode === "manager" ? "감독모드" : "공식경기";
  const title = fullTitle || (changes.length === 1 ? "선수 1명 교체" : changes.length ? `선수 ${changes.length}명 변경` : "스쿼드 업데이트");
  head.append(mk("strong", null, title), mk("span", null, fm ? `${fm} · ${modeLabel}` : modeLabel));
  const chev = mk("span", "sm-xc-chev");
  chev.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

  // 펼치면 보이는 것: 체크 목록 + 되돌리기
  const more = mk("div", "sm-xc-more");
  const list = mk("ul", "sm-art-changes");
  const CHECK = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
  const lines = fullTitle ? [] : changes.length ? changes.map((c) => `[${c.slot}] ${who(c.from)} → ${who(c.to)}`) : summaryList;
  const rows = lines.slice(0, 6).concat(lines.length > 6 ? [`외 ${lines.length - 6}건`] : []);
  for (const label of rows) {
    const li = mk("li");
    const ic = mk("i");
    ic.innerHTML = CHECK;
    li.append(ic, mk("span", null, label));
    list.append(li);
  }
  if (rows.length) more.append(list);
  if (onUndo) {
    // onUndo = { isApplied, undo, apply }: 캔버스가 이 카드의 결과와 같으면 되돌리기(카드의 적용 전으로), 다르면 적용하기(카드의 결과로)
    const btn = mk("button", "sm-art-undo");
    btn.type = "button";
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (onUndo.isApplied()) onUndo.undo(); else onUndo.apply(); // 캔버스가 바뀌면 refreshCards가 모든 카드의 버튼을 다시 맞춘다
    });
    card.refresh = () => {
      const on = onUndo.isApplied();
      btn.textContent = on ? "되돌리기" : "적용하기";
      card.classList.toggle("is-undone", !on);
    };
    card.refresh();
    const foot = mk("div", "sm-xc-foot");
    foot.append(btn);
    more.append(foot);
  }
  card.append(vis, head, chev, more);
  card.tabIndex = 0;
  card.setAttribute("role", "button");
  card.setAttribute("aria-label", `${title} 펼치기`);

  // 스프링 하나(p)가 높이·얼굴 띠·제목 위치를, 다른 하나(a)가 내용 등장을 맡는다
  const p = S(0, 240, 21), a = S(0, 260, 28);
  let aTimer = 0;
  const render = () => {
    const W = card.offsetWidth;
    const x = p.x, q = clamp(x, 0, 1);
    const sC = FACE_C / FACE;
    const fScale = sC + q * (1 - sC);
    const visW = facesW * sC + q * (W - 22 - facesW * sC);
    const visH = VIS_C + x * (VIS_E - VIS_C);
    vis.style.width = `${Math.max(VIS_C, visW).toFixed(2)}px`;
    vis.style.height = `${Math.max(VIS_C, visH).toFixed(2)}px`;
    vis.style.borderRadius = `${(10 + q * 4).toFixed(2)}px`;
    const fx = q * ((W - 22 - facesW) / 2);
    faces.style.transform = `translate(${fx.toFixed(2)}px, -50%) scale(${fScale.toFixed(4)})`;
    const headX = 11 + Math.max(VIS_C, facesW * sC) + 11;
    const hx = headX + (14 - headX) * q;
    head.style.transform = `translate(${hx.toFixed(2)}px, ${(8 + (VIS_E + 6) * x).toFixed(2)}px)`;
    head.style.width = `${Math.max(0, W - hx - 38).toFixed(2)}px`;
    chev.style.transform = `rotate(${(180 * q).toFixed(1)}deg)`;
    const full = VIS_E + 64 + more.offsetHeight;
    card.style.height = `${(ROW + x * (full - ROW)).toFixed(2)}px`;
    const av = clamp(a.x, 0, 1);
    more.style.opacity = av.toFixed(3);
    more.style.transform = `translateY(${(VIS_E + 64 + (1 - a.x) * 10).toFixed(2)}px)`;
    more.style.pointerEvents = a.t > .5 ? "auto" : "none";
    motion?.onFrame?.(); // 펼쳐지는 동안 채팅을 맨 아래로 따라 내리기 등
  };
  const comp = {
    frame: (dt) => { step(p, dt); step(a, dt); },
    render,
    snap: () => { p.x = p.t; p.v = 0; a.x = a.t; a.v = 0; },
    isIdle: () => settled(p) && settled(a),
  };
  const setOpen = (open) => {
    clearTimeout(aTimer);
    p.t = open ? 1 : 0;
    if (open) aTimer = setTimeout(() => { a.t = 1; motion?.kick(comp); }, 160);
    else a.t = 0;
    card.classList.toggle("is-open", open);
    card.setAttribute("aria-expanded", String(open));
    if (motion) motion.kick(comp); else { comp.snap(); render(); }
  };
  card.addEventListener("click", (ev) => { if (!ev.target.closest("button")) setOpen(p.t < .5); });
  card.addEventListener("keydown", (ev) => { if ((ev.key === "Enter" || ev.key === " ") && ev.target === card) { ev.preventDefault(); setOpen(p.t < .5); } });
  card.setOpen = setOpen;
  card.renderNow = render;
  return card;
}
