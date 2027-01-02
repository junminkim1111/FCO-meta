import { recordFeature, adminHeader } from "/static/feature-usage.js";

import { chipShow } from "/static/tag-chip.js"; // 입력창 칩이 튀어나오고 줄어드는 움직임 (DesignBookmark Motion)
import { loadingButton } from "/static/loading-button.js"; // 팀 첨부 버튼의 로딩→완료 (DesignBookmark Motion)
import { rubberSegment } from "/static/rubber-segment.js"; // 분포 전환 (React Bits, MIT)
import { mountDone, mountSpringInput } from "/static/spring-input.js";
import { traceBox } from "/static/trace.js";
import { mountOrb } from "/static/orb.js"; // 생각 중 오브
import { mountDither } from "/static/dither.js"; // 로그인 창 왼쪽 물결
import { botAvatar as eyeTracker } from "/static/bot-avatar.js"; // 챗봇 칸 제목·스쿼드메이커의 봇 아바타 (bot-avatars, MIT)
import { renderMarkdown } from "/static/md.js"; // 답의 마크다운 표시
import { mountGooMenu } from "/static/goo-menu.js"; // 입력창 + → @ 내 팀 · # 스쿼드 피드 · > 보고 있는 화면
import { mountWordRoll } from "/static/word-roll.js";
import { mountFileDrop } from "/static/file-drop.js";
import { mountSquadValueFilter, formatSvRange } from "/static/range-slider.js";
import { mountSidebar } from "/static/sidebar.js";
import { isLite, setLiteMode, startAutoLiteMonitor } from "/static/lite-mode.js";
import { createSessionStore, formatRelativeTime, sessionDateBucket, sessionPreview } from "/static/chat-sessions.js";
import { initAuth, authHeader, authUser, login, logout, recheckAuth, remoteSessions, remoteUserData } from "/static/auth.js";
import { mountRecordView } from "/static/record-view.js";
import { mountToolsView } from "/static/tools-view.js";
import { mountEfficiencyView } from "/static/efficiency-view.js";
// 답 끝의 "다음 질문: …" 줄은 답에서 빼고 입력창에 흐리게 채운다 (Tab으로 그대로 보낸다) → [본문, 다음 질문 또는 null]
const NEXT_Q = /(?:\n|[ \t])[ \t>*_#-]*다음 질문\s*[:：][ \t*_]*([^\n]*?)[ \t*_]*$/;
const CHOICES = /(?:^|\n)[ \t>*_#-]*선택지\s*[:：][ \t*_]*([^\n]*?)[ \t*_]*(?=\n|$)/;
const splitChoices = (text) => { const m = text.match(CHOICES); if (!m) return [text, null]; const c = m[1].split("|").map((x) => x.replace(/^[ "“'*_]+|[ "”'*_]+$/g, "")).filter(Boolean); return [text.slice(0, m.index) + text.slice(m.index + m[0].length), c.length ? c : null]; };
const splitNext = (text) => { const m = text.match(NEXT_Q); return m ? [text.slice(0, m.index), m[1].replace(/^["“]|["”]$/g, "").trim() || null] : [text, null]; };
import { mountBeam } from "/static/beam.js"; // 답을 기다리는 동안 입력창 테두리를 도는 빛
const $ = (id) => document.getElementById(id);
const beam = mountBeam($("msg-beam"));

const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") node.className = v; else if (k === "text") node.textContent = v; else if (k.includes("-")) node.setAttribute(k, v); else node[k] = v;
  }
  for (const c of children) if (c != null) node.append(c);
  return node;
};
const pct = (x) => (x * 100).toFixed(1) + "%";
const season = (s) => (s || "?").split(" (")[0];
// "194억 7,800만" → "195억", "1조 2,345억 6,000만" → "1조 2,346억" (억 단위로 반올림). 1억이 안 되거나 못 읽으면 그대로
const manOf = (s) => {
  const m = String(s ?? "").replace(/,/g, "").match(/^(?:(\d+)조)?\s*(?:(\d+)억)?\s*(?:(\d+)만)?/);
  return m ? (+m[1] || 0) * 1e8 + (+m[2] || 0) * 1e4 + (+m[3] || 0) : 0;
};
const toEok = (s, minEok = 1) => {
  const man = manOf(s);
  if (man < minEok * 1e4) return s;
  const eok = Math.round(man / 1e4), jo = Math.floor(eok / 1e4), rest = eok % 1e4;
  return jo ? `${jo}조${rest ? ` ${rest.toLocaleString()}억` : ""}` : `${eok.toLocaleString()}억`;
};
// 구단가치용: 1억이 안 되면 "1억 미만" (데이터센터는 지금 장착한 스쿼드 값이라 다 팔고 빈 스쿼드면 몇천 BP로 나온다)
const squadEok = (s) => (/\d/.test(s ?? "") && manOf(s) < 1e4 ? "1억 미만" : toEok(s));
const toMan = (s) => (s == null ? s : String(s).replace(/([조억만])\s+[\d,]+$/, "$1")); // "15억 4,123만 3,000" → "15억 4,123만", "15억 3,000" → "15억" (만 단위 미만은 버린다)
const squadPrice = (sq) => toMan(sq?.recommended ? toEok(sq.price, 100) : sq?.price);

async function failure(res) {
  const d = (await res.json().catch(() => ({}))).detail;
  const err = new Error(typeof d === "string" ? d : "잠시 문제가 생겼어요. 잠깐 뒤에 다시 해 주세요.");
  if (typeof d !== "string") console.error(res.status, d); // 서버 안내문이 없는 실패: 원인은 콘솔에만
  err.status = res.status;
  return err;
}
async function api(path, options) {
  const res = await fetch(path, options).catch((e) => { // 연결 실패면 브라우저의 영어 오류("Failed to fetch") 대신 안내문
    throw e.name === "AbortError" ? e : new Error("연결이 끊겼어요. 인터넷 연결을 확인하고 다시 해 주세요.");
  });
  if (!res.ok) throw await failure(res);
  return res.json();
}

// --- tooltip ---
const tip = $("tip");
let activePlayerAnchor = null;
function showTip(ev, content) {
  if (typeof content === "string") tip.textContent = content;
  else if (content instanceof Node) tip.replaceChildren(content);
  else if (Array.isArray(content)) tip.replaceChildren(...content);
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  const x = Math.min(ev.clientX + 12, window.innerWidth - r.width - 8);
  const y = ev.clientY - r.height - 10 < 8 ? ev.clientY + 16 : ev.clientY - r.height - 10;
  tip.style.left = Math.max(8, x) + "px";
  tip.style.top = y + "px";
}
const hideTip = () => { tip.hidden = true; };
const hover = (node, text, { showOnClick = true } = {}) => {
  node.tabIndex = 0;
  node.setAttribute("aria-describedby", "tip");
  const show = (ev) => {
    if (activePlayerAnchor === node) return;
    const r = node.getBoundingClientRect();
    const val = typeof text === "function" ? text() : text;
    showTip(ev && ev.clientX != null ? ev : { clientX: r.left, clientY: r.bottom + 24 }, val);
  };
  node.addEventListener("focus", show);
  node.addEventListener("blur", hideTip);
  if (showOnClick) node.addEventListener("click", show);
  node.addEventListener("keydown", (ev) => { if (ev.key === "Escape") hideTip(); });
  node.addEventListener("mousemove", (ev) => show(ev));
  node.addEventListener("mouseleave", hideTip);
  return node;
};

// --- 분포: 공식경기 / 감독모드 · 포메이션 / 팀컬러 · 구단가치 범위 ---
const MAX_BARS = 5;  // 더보기를 누르기 전에 보이는 순위
let rankMode = "official";
const PICK_ROLES = ["전체", "ST", "RW·LW", "CAM", "RM·LM", "CM", "DM", "RB", "CB", "LB", "GK"];
const TIER_SHORT = {
  0: "슈챔", 1: "챔스", 2: "슈챌", 3: "챌1", 4: "챌2", 5: "챌3",
  6: "마1", 7: "마2", 8: "마3", 9: "월1", 10: "월2", 11: "월3",
  12: "프1", 13: "프2", 14: "프3", 15: "세1", 16: "세2", 17: "세3",
  18: "유1", 19: "유2", 20: "유3",
};
const newModeState = () => ({
  mode: "formation", svMin: null, svMax: null, selected: null, loadedKey: null, chartRequest: null,
  pickRole: "전체",
});
const modeState = { official: newModeState(), manager: newModeState() };
const FACES = {
  official: { distMode: "dist-mode", sv: "sv-filter", chart: "fchart", detail: "fdetail" },
  manager: { distMode: "dist-mode-manager", sv: "sv-filter-manager", chart: "fchart-manager", detail: "fdetail-manager" },
};
const NAV_META = {
  home: { path: "/", title: "FCLM | FC Online 랭커 데이터 기반 AI" },
  record: { path: "/record", title: "전적검색 | FCLM" },
  tools: { path: "/tools", title: "편의 기능 | FCLM" },
  efficiency: { path: "/efficiency", title: "효율 분석 | FCLM" },
  "squad-maker": { path: "/squad-maker", title: "스쿼드메이커 | FCLM" },
};
const PATH_TO_NAV = Object.fromEntries(Object.entries(NAV_META).map(([id, m]) => [m.path, id]));
const navFromPath = (pathname = location.pathname) => {
  const norm = (pathname || "/").replace(/\/+$/, "") || "/";
  return PATH_TO_NAV[norm] || "home";
};
const reportedVisits = new Set();
let activeNav = navFromPath();
recordFeature(activeNav);
const mountedViews = {};
const distModePills = {};
let team = null; // 붙인 팀 { view, mention, label }
let viewTag = null; // > 로 붙인 왼쪽 화면 { ...view_context, tagLabel }
let playerTags = []; // 클릭으로 첨부한 선수 [{ _key, label, ...AttachedPlayer }]
const renderedPlayerChipKeys = new Set();
const briefingCache = { official: null, manager: null };
const briefingReq = { official: null, manager: null };
const metaTiersCache = { official: null, manager: null };
const metaTiersReq = { official: null, manager: null };
let metaMode = "official";
let marketMoversCache = null;
let marketMoversReq = null;
let moverTab = "rising";
let metaLayout = null;
const distKey = (rm = rankMode) => {
  const st = modeState[rm];
  return `${rm}|${st.mode}|${st.svMin ?? ""}-${st.svMax ?? ""}`;
};
const distParams = (rm = rankMode, extra = {}) => {
  const q = new URLSearchParams(extra);
  if (rm !== "official") q.set("mode", rm);
  if (modeState[rm].svMin != null) q.set("sv_min", String(modeState[rm].svMin));
  if (modeState[rm].svMax != null) q.set("sv_max", String(modeState[rm].svMax));
  const s = q.toString();
  return s ? "?" + s : "";
};
const MODES = {
  formation: {
    list: (rm) => "/api/formations" + distParams(rm), rows: (d) => d.formations || [], key: (r) => r.formation,
    more: 15,  // 더보기를 누르면 이 순위까지
    detail: (name, rm) => "/api/formation" + distParams(rm, { name }),
  },
  team: {
    list: (rm) => "/api/teamcolors" + distParams(rm), rows: (d) => d.rows || [], key: (r) => r.team_color, icon: (r) => r.icon,
    more: 20,
    detail: (name, rm) => "/api/teamcolor" + distParams(rm, { name }),
  },
};
// 국가 팀컬러는 "브라질(국가)"로 오지만 화면에는 이름만 (조회할 때는 클럽과 구분되도록 원래 이름을 쓴다)
const plain = (name) => name.replace(/\(국가\)$/, "");

function markSelected(rm = rankMode) {
  const st = modeState[rm], f = FACES[rm];
  for (const b of $(f.chart).querySelectorAll(".row")) b.classList.toggle("sel", b.dataset.key === st.selected);
  if (rm !== rankMode) return;
  const example = $("chat-context-example");
  const prefix = rm === "manager" ? "감독모드 " : "";
  if (st.mode === "formation") {
    setHomeExample(example, st.selected ? `${prefix}${st.selected} 포메이션 어때?` : `요즘 ${prefix}랭커들은 어떤 포메이션을 많이 써?`);
  } else {
    setHomeExample(example, st.selected ? `${prefix}${plain(st.selected)} 스쿼드 짜줘.` : `${prefix}랭커들이 많이 쓰는 팀컬러를 알려 줘.`);
  }
}

function syncDetailStageVisibility() {
  $("detail-stage").hidden =
    activeNav !== "home" ||
    metaTabOpen ||
    (!NARROW.matches && (!!shownSquad || !!shownComparison));
}

function openMetaCardDetail(spId, grade) {
  if (!spId) return;
  loadSquadMaker().then((v) => v.openPlayerDetail(spId, grade)).catch(() => {});
}

function ensureMetaLayout() {
  const box = $("meta-briefing");
  if (!box) return null;
  if (metaLayout && metaLayout.root === box && box.contains(metaLayout.briefBody)) return metaLayout;

  const modeSeg = rubberSegment({
    ariaLabel: "오늘의 메타 모드",
    value: metaMode,
    items: [{ value: "official", label: "공식경기" }, { value: "manager", label: "감독모드" }],
    onChange: (v) => {
      metaMode = v;
      renderMetaBriefing();
      loadMetaBriefing(v);
      loadMetaTiers(v);
    },
  });
  const topHead = el("div", { class: "dist-head mb-top-head" }, modeSeg);

  const briefBody = el("div", { class: "mb-brief-body" });
  const briefSec = el("div", { class: "mb-sec mb-brief-sec" }, briefBody);

  const risingBody = el("div", { class: "mb-rising-body" });
  const risingSec = el("div", { class: "mb-sec" },
    el("div", { class: "mb-sec-head" },
      el("h3", { class: "mb-sec-title", text: "급상승 선수 TOP 3" })),
    risingBody);

  const tierBody = el("div", { class: "mb-tier-body" });
  const tierSec = el("div", { class: "mb-sec" },
    el("div", { class: "mb-sec-head" },
      el("h3", { class: "mb-sec-title", text: "오늘의 티어 커트라인" })),
    tierBody);

  const moverSeg = rubberSegment({
    ariaLabel: "시세 변동 보기",
    value: moverTab,
    items: [{ value: "rising", label: "급등" }, { value: "falling", label: "급락" }],
    onChange: (v) => {
      moverTab = v;
      renderMetaBriefing();
    },
  });
  const moverBody = el("div", { class: "mb-mover-body" });
  const moverSec = el("div", { class: "mb-sec" },
    el("div", { class: "mb-sec-head" },
      el("h3", { class: "mb-sec-title", text: "오늘의 급등 · 급락 카드" }),
      moverSeg),
    moverBody);

  box.replaceChildren(topHead, briefSec, risingSec, tierSec, moverSec);
  metaLayout = {
    root: box,
    modeSeg,
    briefBody,
    risingBody,
    tierBody,
    moverSeg,
    moverBody,
  };
  return metaLayout;
}

const metaSkel = (cls, n) => Array.from({ length: n }, () => el("i", { class: `sk ${cls}`, ariaHidden: "true" })); // 불러오는 동안 실제 줄과 같은 자리의 회색 덩어리

function renderMetaBriefing() {
  const ui = ensureMetaLayout();
  if (!ui) return;

  ui.modeSeg.set(metaMode);

  // 1) 선택 모드 3줄 브리핑
  const data = briefingCache[metaMode];
  const list = el("div", { class: "mb-list" });
  if (!data) list.append(...metaSkel("sk-mb-row", 3));
  else if (!data.lines?.length) list.append(el("p", { class: "stat", text: "아직 브리핑이 없어요." }));
  for (const item of data?.lines || []) {
    const row = el("div", { class: "mb-row" },
      el("span", { class: "mb-tag", text: item.tag || "메타" }),
      el("span", { class: "mb-text", text: item.text || "" }));
    list.append(row);
  }
  ui.briefBody.replaceChildren(list);

  // 2) 급상승 선수 TOP 3 (상단 모드 기준)
  const riseList = (data?.rising_players || []).slice(0, 3);
  if (!data) {
    ui.risingBody.replaceChildren(el("div", { class: "mb-rising-grid" }, ...metaSkel("sk-mb-rising", 3)));
  } else if (!riseList.length) {
    ui.risingBody.replaceChildren(el("p", { class: "stat", text: "비교할 급상승 선수 데이터가 아직 없어요." }));
  } else {
    ui.risingBody.replaceChildren(
      el("div", { class: "mb-rising-grid" },
        ...riseList.map((p) => {
          const ch = ((Number(p.change) || 0) * 100).toFixed(1);
          const card = el("button", {
            type: "button",
            class: "mb-rising-card",
            ariaLabel: `${p.season || ""} ${p.player} 상세 보기`,
          },
            el("div", { class: "mb-rc-top" },
              photo({ sp_id: p.sp_id, pid: p.pid, name: p.player, grade: p.grade }),
              el("span", { class: "mb-delta pos", text: `+${ch}%p` })),
            el("div", { class: "mb-rc-name" },
              p.season_img ? el("img", { src: p.season_img, alt: p.season || "", class: "pick-ss", onerror() { this.remove(); } }) : null,
              el("strong", { text: p.player || "-" })),
            el("div", { class: "mb-rc-meta" },
              el("span", { text: [p.main_role, p.usage_rate != null ? pct(p.usage_rate) : null].filter(Boolean).join(" · ") }),
              p.price ? el("span", { class: "mb-rc-price", text: toMan(p.price) }) : null));
          card.addEventListener("click", () => openMetaCardDetail(p.sp_id, p.grade));
          return card;
        })));
  }

  // 3) 오늘의 티어 커트라인 (슈퍼 챔피언스 · 챔피언스만)
  const tierData = metaTiersCache[metaMode];
  const tiers = (tierData?.tiers || []).filter((t) =>
    t.tier_icon === 0 || t.tier_icon === 1 || t.tier === "슈퍼 챔피언스" || t.tier === "챔피언스");
  if (!tierData) {
    ui.tierBody.replaceChildren(el("div", { class: "mb-tier-list" }, ...metaSkel("sk-mb-tier", 2)));
  } else if (!tiers.length) {
    ui.tierBody.replaceChildren(el("p", { class: "stat", text: "티어 커트라인 데이터가 아직 없어요." }));
  } else {
    ui.tierBody.replaceChildren(
      el("div", { class: "mb-tier-list" },
        ...tiers.map((t) => {
          const shortLbl = TIER_SHORT[t.tier_icon] || (t.tier || "-").slice(0, 2);
          const ico = t.tier_icon_url
            ? el("img", {
                src: t.tier_icon_url,
                alt: t.tier || "",
                class: "mb-tier-ico",
                width: 28,
                height: 28,
                loading: "lazy",
                onerror() { this.replaceWith(el("span", { class: "mb-tier-fb", text: shortLbl })); },
              })
            : el("span", { class: "mb-tier-fb", text: shortLbl });
          const eloCut = t.min_elo != null ? `${Math.round(t.min_elo).toLocaleString()}+` : "-";
          const rankRange = t.min_rank != null && t.max_rank != null
            ? `${Number(t.min_rank).toLocaleString()}~${Number(t.max_rank).toLocaleString()}위`
            : "-";
          const avgSv = t.avg_squad_value ? toEok(t.avg_squad_value) : "-";
          return el("div", { class: "mb-tier-row" },
            el("div", { class: "mb-tier-lead" }, ico,
              el("div", { class: "mb-tier-id" },
                el("strong", { text: t.tier || shortLbl }),
                el("span", { class: "stat", text: rankRange }))),
            el("div", { class: "mb-tier-elo" },
              el("span", { class: "mb-tier-k", text: "컷 ELO" }),
              el("strong", { text: eloCut })),
            el("div", { class: "mb-tier-sub" },
              el("strong", { text: avgSv }),
              el("span", { class: "stat", text: `${(t.rankers || 0).toLocaleString()}명` })));
        })));
  }

  // 4) 오늘의 급등 · 급락 카드
  ui.moverSeg.set(moverTab);
  const mvData = marketMoversCache;
  const mvList = moverTab === "falling" ? (mvData?.falling || []) : (mvData?.rising || []);
  if (!mvData) {
    ui.moverBody.replaceChildren(el("div", { class: "mb-mover-list" }, ...metaSkel("sk-mb-mover", 5)));
  } else if (!mvList.length) {
    ui.moverBody.replaceChildren(el("p", { class: "stat", text: "비교할 시세 변동 카드가 아직 없어요." }));
  } else {
    ui.moverBody.replaceChildren(
      el("div", { class: "mb-mover-list" },
        ...mvList.map((it, idx) => {
          const isUp = Number(it.change_pct) > 0;
          const pctStr = `${isUp ? "+" : ""}${Number(it.change_pct).toFixed(1)}%`;
          const row = el("button", {
            type: "button",
            class: "mb-mover-row",
            ariaLabel: `${it.season || ""} ${it.name} ${it.grade}강 상세 보기`,
          },
            el("span", { class: "rk-num", text: String(idx + 1) }),
            photo({ sp_id: it.sp_id, pid: it.pid, name: it.name, grade: it.grade }),
            el("div", { class: "mb-mv-info" },
              el("div", { class: "mb-mv-name" },
                it.season_img ? el("img", { src: it.season_img, alt: it.season || "", class: "pick-ss", onerror() { this.remove(); } }) : null,
                el("strong", { text: it.name || "-" }),
                it.main_position ? el("span", { class: "stat", text: it.main_position }) : null),
              el("span", { class: "stat mb-mv-price", text: `${toMan(it.prev_price)} → ${toMan(it.price)}` })),
            el("span", { class: `mb-delta ${isUp ? "pos" : "neg"}`, text: pctStr }));
          row.addEventListener("click", () => openMetaCardDetail(it.sp_id, it.grade));
          return row;
        })));
  }
}

let metaTabOpen = false;
function setMetaTab(open) {
  metaTabOpen = open;
  const metaTab = $("tab-meta");
  metaTab.setAttribute("aria-selected", String(open));
  metaTab.tabIndex = open ? 0 : -1;
  for (const tab of rankTabs) {
    const active = !open && tab.dataset.mode === rankMode;
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
    $(`dist-${tab.dataset.mode}`).hidden = open || tab.dataset.mode !== rankMode;
  }
  $("meta-briefing").hidden = !open;
  syncDetailStageVisibility();
  if (open) {
    renderMetaBriefing();
    loadMetaBriefing(metaMode);
    loadMetaTiers(metaMode);
    loadMarketMovers();
  }
}

function loadMetaBriefing(rm = rankMode) {
  if (briefingCache[rm]) return Promise.resolve(briefingCache[rm]);
  if (briefingReq[rm]) return briefingReq[rm];
  const req = api("/api/meta-briefing?mode=" + encodeURIComponent(rm))
    .then((d) => {
      briefingCache[rm] = d;
      if (metaTabOpen) renderMetaBriefing();
      return d;
    })
    .catch(() => {
      if (!briefingCache[rm]) briefingCache[rm] = { lines: [], rising_players: [] };
      if (metaTabOpen) renderMetaBriefing();
      return null;
    })
    .finally(() => { briefingReq[rm] = null; });
  briefingReq[rm] = req;
  return req;
}

function loadMetaTiers(rm = metaMode) {
  if (metaTiersCache[rm]) return Promise.resolve(metaTiersCache[rm]);
  if (metaTiersReq[rm]) return metaTiersReq[rm];
  const req = api("/api/tiers?mode=" + encodeURIComponent(rm))
    .then((d) => {
      metaTiersCache[rm] = d;
      if (metaTabOpen) renderMetaBriefing();
      return d;
    })
    .catch(() => {
      if (!metaTiersCache[rm]) metaTiersCache[rm] = { tiers: [] };
      if (metaTabOpen) renderMetaBriefing();
      return null;
    })
    .finally(() => { metaTiersReq[rm] = null; });
  metaTiersReq[rm] = req;
  return req;
}

function loadMarketMovers() {
  if (marketMoversCache) return Promise.resolve(marketMoversCache);
  if (marketMoversReq) return marketMoversReq;
  const req = api("/api/market-movers?limit=5")
    .then((d) => {
      marketMoversCache = d;
      if (metaTabOpen) renderMetaBriefing();
      return d;
    })
    .catch(() => {
      if (!marketMoversCache) marketMoversCache = { rising: [], falling: [] };
      if (metaTabOpen) renderMetaBriefing();
      return null;
    })
    .finally(() => { marketMoversReq = null; });
  marketMoversReq = req;
  return req;
}

function highlightDistRow(rm, key) {
  if (!key) return;
  const box = $(FACES[rm].chart);
  const row = [...box.querySelectorAll(".row")].find((b) => b.dataset.key === key);
  if (!row) return;
  if (row.classList.contains("extra") && !box.classList.contains("open")) {
    box.classList.add("open");
    const more = box.querySelector(".more");
    if (more) more.textContent = "접기";
  }
  row.classList.remove("ui-flash");
  void row.offsetWidth;
  row.classList.add("ui-flash");
  row.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "nearest" });
}

const NAV_SUB_TABS = {
  "수수료 계산기": "fee",
  "집중훈련 계산기": "training",
  "강화 효율": "upgrade",
  "상점 효율": "shop",
};

// 도구 화면에서는 예시 질문도 그 화면에 맞춘다 (버튼 3개와 같은 수). 홈은 examples.txt를 쓴다
const VIEW_EXAMPLES = {
  record: ["현재 1위 랭커의 스쿼드를 보여 줘.", "현재 1위 랭커의 팀컬러는 뭐야?", "상위 10명은 어떤 포메이션을 써?"],
  fee: ["수수료 계산기는 어떻게 써?", "선수를 판 10억으로 살 만한 볼란치를 추천해 줘.", "100억으로 현역 레알 마드리드 스쿼드를 짜 줘."],
  training: ["집중훈련 계산기는 어떻게 써?", "굴리트 상세 능력치를 보여 줘.", "라이스랑 수비멘디 능력치를 비교해 줘."],
  upgrade: ["강화 효율은 어떻게 봐?", "포지션별로 랭커들은 보통 몇 강을 써?", "강화 시뮬레이터는 어떻게 써?"],
  shop: ["3만 FC로 뭐 사는 게 좋아?", "마일리지로 살 만한 상품을 추천해 줘.", "안정적인 FC 패키지를 추천해 줘."],
};
function exampleKey() {
  const tab = document.querySelector(`#view-${activeNav} .tools-head [aria-checked="true"]`);
  return NAV_SUB_TABS[tab?.textContent.trim()] || activeNav;
}
const viewExamples = () => VIEW_EXAMPLES[exampleKey()];
function setHomeExample(button, text) {
  button.dataset.home = text;
  if (!viewExamples()) button.textContent = text;
}

function buildViewContext(focus = null) {
  let vc = null;
  if (activeNav === "home") {
    const st = modeState[rankMode];
    const svLabel = formatSvRange(st.svMin, st.svMax);
    const modeLabel = rankMode === "manager" ? "감독모드" : "공식경기";
    const dmLabel = st.mode === "team" ? "팀컬러 분포" : "포메이션 분포";
    const targetKey = focus?.target || st.selected;
    const selLabel = targetKey ? (st.mode === "team" ? plain(targetKey) : targetKey) : dmLabel;
    const summary = [modeLabel, svLabel || null, selLabel].filter(Boolean).join(" · ");
    const tagLabel = focus?.section === "detail_matchups"
      ? ">" + [modeLabel, svLabel || null, `${selLabel} 상성`].filter(Boolean).join(" · ")
      : ">" + summary;
    vc = {
      nav: "home",
      mode: rankMode,
      dist_mode: st.mode,
      ...(st.svMin != null ? { sv_min: st.svMin } : {}),
      ...(st.svMax != null ? { sv_max: st.svMax } : {}),
      ...(targetKey ? { selected: targetKey } : {}),
      summary,
      tagLabel,
    };
  } else if (activeNav === "record") {
    const rv = mountedViews.record?.getViewContext?.() || { mode: rankMode, coach: null };
    const modeLabel = rv.mode === "manager" ? "감독모드" : "공식경기";
    const summary = rv.coach ? `${modeLabel} · ${rv.coach}님 전적` : `${modeLabel} · 랭커 목록`;
    const tagLabel = focus?.label && rv.coach
      ? `>${modeLabel} · ${rv.coach}님 · ${focus.label}`
      : ">" + summary;
    vc = {
      nav: "record",
      mode: rv.mode,
      ...(rv.coach ? { coach: rv.coach } : {}),
      summary,
      tagLabel,
    };
  } else {
    const activeTabBtn = document.querySelector(`#view-${activeNav} .tools-head [aria-checked="true"]`)
      || document.querySelector(`#view-${activeNav} [role="radiogroup"] [aria-checked="true"]`);
    const subLabel = activeTabBtn?.textContent?.trim();
    const subTab = subLabel ? NAV_SUB_TABS[subLabel] : undefined;
    const baseLabel = activeNav === "tools" ? "편의 기능" : activeNav === "efficiency" ? "효율 분석" : activeNav === "squad-maker" ? "스쿼드메이커" : activeNav;
    const summary = subLabel || baseLabel;
    vc = {
      nav: activeNav,
      mode: rankMode,
      ...(subTab ? { sub_tab: subTab } : {}),
      summary,
      tagLabel: ">" + summary,
    };
    if (activeNav === "efficiency") {
      const evc = mountedViews.efficiency?.getViewContext?.();
      if (evc && evc.sub_tab === "shop") {
        vc.sub_tab = "shop";
        if (evc.shop_category) vc.shop_category = evc.shop_category;
        if (evc.shop_budget) vc.shop_budget = evc.shop_budget;
        if (evc.shop_style) vc.shop_style = evc.shop_style;
        if (evc.selected) vc.selected = evc.selected;
        const catLabel = { fc: "FC 아이템", mileage: "마일리지", special: "스페셜 상점" }[evc.shop_category] || "상점";
        const cur = evc.shop_category === "mileage" ? "MP" : "FC";
        vc.summary = evc.selected
          ? `상점 효율 · ${evc.selected}`
          : evc.shop_budget
            ? `상점 효율 · ${catLabel} · ${Number(evc.shop_budget).toLocaleString()} ${cur}`
            : `상점 효율 · ${catLabel}`;
        vc.tagLabel = ">" + vc.summary;
      }
    }
  }
  if (focus) {
    vc.focus = {
      section: focus.section,
      label: focus.label,
      ...(focus.target ? { target: focus.target } : {}),
    };
  }
  return vc;
}

function showViewTag() {
  const chip = $("view-chip");
  if (!chip) return;
  if (viewTag) $("view-chip-name").textContent = viewTag.tagLabel; // 사라지는 동안은 글자를 그대로 둔다
  chip.title = viewTag ? `보고 있는 화면 연결: ${viewTag.tagLabel.slice(1)}` : "";
  chipShow(chip, !!viewTag);
}

function attachViewTag(focus = null) {
  viewTag = buildViewContext(focus);
  showViewTag();
  $("msg")?.focus();
}

function dropViewTag() {
  if (!viewTag) return;
  viewTag = null;
  showViewTag();
  $("msg")?.focus();
}

function posLabelOf(p) {
  if (typeof p?.position === "number") return POS_NAME[p.position] || "";
  if (typeof p?.code === "number") return POS_NAME[p.code] || "";
  const raw = p?.position || p?.role;
  return raw ? String(raw).trim().toUpperCase().slice(0, 12) : "";
}

function posLineOf(pos) {
  return POS_LINE[pos] || "";
}

function normalizePlayerForChat(p) {
  const name = String(p?.name || p?.player || "").trim().slice(0, 60);
  if (!name) return null;
  const pos = posLabelOf(p);
  const out = { name };
  if (p?.sp_id != null && Number.isFinite(Number(p.sp_id))) out.sp_id = Math.trunc(Number(p.sp_id));
  if (p?.pid != null && Number.isFinite(Number(p.pid))) out.pid = Math.trunc(Number(p.pid));
  if (p?.season) out.season = String(season(p.season)).slice(0, 40);
  if (pos) out.position = pos;
  if (p?.grade != null) {
    const g = Math.trunc(Number(p.grade));
    if (g >= 1 && g <= 13) out.grade = g;
  }
  if (p?.salary != null) {
    const sal = Math.trunc(Number(p.salary));
    if (sal >= 0 && sal <= 99) out.salary = sal;
  }
  const rawPrice = p?.price ?? p?.price_bp;
  if (rawPrice != null && rawPrice !== "") out.price = rawPrice;
  if (p?.ovr != null) {
    const ovr = Math.trunc(Number(p.ovr));
    if (ovr >= 1 && ovr <= 200) out.ovr = ovr;
  }
  if (p?.rating != null && p.rating !== "" && Number.isFinite(Number(p.rating))) {
    out.rating = Number(p.rating);
  }
  if (p?.owned) out.owned = true;
  return out;
}

function buildTeamContext(ctx) {
  if (!ctx?.source) return null;
  const lineup = (ctx.players || []).slice(0, 18).map((p) => {
    const m = normalizePlayerForChat(p);
    if (!m) return null;
    delete m.pid;
    return m;
  }).filter(Boolean);
  const out = {
    source: String(ctx.source).slice(0, 40),
    lineup,
  };
  if (ctx.title) out.title = String(ctx.title).slice(0, 100);
  if (ctx.mode === "manager" || ctx.mode === "official") out.mode = ctx.mode;
  if (ctx.nickname) out.nickname = String(ctx.nickname).slice(0, 40);
  if (ctx.formation) out.formation = String(ctx.formation).slice(0, 20);
  if (ctx.team_color) out.team_color = String(ctx.team_color).slice(0, 120);
  if (ctx.salary != null && Number.isFinite(Number(ctx.salary))) {
    const sal = Math.trunc(Number(ctx.salary));
    if (sal >= 0 && sal <= 999) out.salary = sal;
  }
  if (ctx.price != null && ctx.price !== "") out.price = ctx.price;
  if (ctx.squad_value != null && ctx.squad_value !== "") out.squad_value = ctx.squad_value;
  if (ctx.ref) out.ref = String(ctx.ref).slice(0, 64);
  return out;
}

function playerTagLabel(p) {
  return [p.season, p.name, p.grade ? `+${p.grade}` : null].filter(Boolean).join(" ");
}

function showPlayerTags() {
  const wrap = $("player-chips");
  if (!wrap) return;
  wrap.hidden = !playerTags.length;
  const currentKeys = new Set(playerTags.map((t) => t._key));
  for (const k of [...renderedPlayerChipKeys]) {
    if (!currentKeys.has(k)) renderedPlayerChipKeys.delete(k);
  }
  const nodes = playerTags.map((t, idx) => {
    const text = (t.position ? `[${t.position}] ` : "") + t.label;
    const teamDesc = t.team ? [t.team.source, t.team.title !== t.team.source ? t.team.title : null].filter(Boolean).join(" · ") : "";
    const chip = el("span", { class: "player-chip", title: teamDesc ? `${text} (${teamDesc})` : text },
      el("span", { class: "player-chip-name", text }),
      el("button", { type: "button", class: "player-off", ariaLabel: `${t.label} 떼기`, text: "✕", onclick: () => dropPlayerTag(idx) }));
    if (!renderedPlayerChipKeys.has(t._key)) {
      chip.hidden = true;
      renderedPlayerChipKeys.add(t._key);
      chip._animateIn = true;
    }
    return chip;
  });
  wrap.replaceChildren(...nodes);
  for (const chip of nodes) if (chip._animateIn) chipShow(chip, true);
}

function attachPlayerTag(rawPlayer, rawTeamCtx) {
  const player = normalizePlayerForChat(rawPlayer);
  if (!player) return;
  const teamCtx = buildTeamContext(rawTeamCtx);
  const key = `${player.sp_id || player.name}|${player.position || ""}|${teamCtx?.source || ""}|${teamCtx?.title || ""}`;
  const entry = { _key: key, label: playerTagLabel(player), ...player, ...(teamCtx ? { team: teamCtx } : {}) };
  const idx = playerTags.findIndex((t) => t._key === key);
  if (idx >= 0) playerTags[idx] = entry;
  else {
    if (playerTags.length >= 4) playerTags.shift();
    playerTags.push(entry);
  }
  showPlayerTags();
  $("msg")?.focus();
}

function dropPlayerTag(index = playerTags.length - 1) {
  if (!playerTags.length || index < 0 || index >= playerTags.length) return;
  playerTags.splice(index, 1);
  showPlayerTags();
  $("msg")?.focus();
}

let playerMenuEl = null;
let playerMenuCloseTimer = 0;
let closePlayerMenuFn = null;

function ensurePlayerMenu() {
  if (playerMenuEl) return playerMenuEl;
  playerMenuEl = el("div", { id: "player-menu", class: "who-menu player-menu", role: "menu", hidden: true });
  document.body.append(playerMenuEl);
  return playerMenuEl;
}

function openPlayerMenu(anchor, rawPlayer, rawTeamCtx) {
  const menu = ensurePlayerMenu();
  if (activePlayerAnchor === anchor && !menu.hidden) {
    closePlayerMenuFn?.();
    return;
  }
  closePlayerMenuFn?.();
  hideTip();
  clearTimeout(playerMenuCloseTimer);

  const norm = normalizePlayerForChat(rawPlayer);
  if (!norm) return;
  const lineCls = posLineOf(norm.position);
  const headMain = playerTagLabel(norm);
  const subBits = [
    norm.salary != null ? `급여 ${norm.salary}` : null,
    typeof norm.price === "number" ? toMan(norm.price).replace(/,/g, "") : norm.price ? String(norm.price) : null,
    norm.rating != null ? `평점 ${norm.rating.toFixed(1)}` : null,
  ].filter(Boolean);

  const head = el("div", { class: "pm-head" },
    el("div", {}, norm.position ? el("span", { class: lineCls ? `pos-${lineCls}` : "", text: norm.position + " " }) : null, headMain),
    subBits.length ? el("div", { class: "pm-sub", text: subBits.join(" · ") }) : null);
  const attachBtn = el("button", { type: "button", role: "menuitem", text: "선수 첨부" });
  const copyBtn = el("button", { type: "button", role: "menuitem", text: "선수명 복사" });
  const detailBtn = norm.sp_id ? el("button", { type: "button", role: "menuitem", text: "선수 상세" }) : null;
  menu.className = "who-menu player-menu";
  menu.replaceChildren(...[head, detailBtn, attachBtn, copyBtn].filter(Boolean));

  activePlayerAnchor = anchor;
  anchor.classList.add("menu-open");
  anchor.setAttribute("aria-expanded", "true");
  menu.hidden = false;

  const place = () => {
    const ar = anchor.getBoundingClientRect();
    const mw = menu.offsetWidth || 168;
    const mh = menu.offsetHeight || 110;
    const left = Math.max(8, Math.min(ar.left + ar.width / 2 - mw / 2, window.innerWidth - mw - 8));
    const showAbove = ar.bottom + 6 + mh > window.innerHeight - 8 && ar.top - 6 - mh >= 8;
    const top = showAbove ? ar.top - mh - 6 : Math.min(ar.bottom + 6, window.innerHeight - mh - 8);
    menu.classList.toggle("above", showAbove);
    menu.style.left = `${left}px`;
    menu.style.top = `${Math.max(8, top)}px`;
  };
  place();

  const close = () => {
    clearTimeout(playerMenuCloseTimer);
    menu.hidden = true;
    menu.className = "who-menu player-menu";
    if (activePlayerAnchor === anchor) activePlayerAnchor = null;
    anchor.classList.remove("menu-open");
    anchor.setAttribute("aria-expanded", "false");
    removeEventListener("pointerdown", outside, true);
    removeEventListener("keydown", onKey);
    removeEventListener("scroll", close, true);
    removeEventListener("resize", close);
    if (closePlayerMenuFn === close) closePlayerMenuFn = null;
  };
  const outside = (e) => { if (!menu.contains(e.target) && !anchor.contains(e.target)) close(); };
  const onKey = (e) => { if (e.key === "Escape") { close(); anchor.focus(); } };
  closePlayerMenuFn = close;
  addEventListener("pointerdown", outside, true);
  addEventListener("keydown", onKey);
  addEventListener("scroll", close, { passive: true, capture: true });
  addEventListener("resize", close);

  attachBtn.addEventListener("click", () => {
    attachPlayerTag(rawPlayer, rawTeamCtx);
    attachBtn.textContent = "첨부됨 ✓";
    menu.classList.add("done");
    playerMenuCloseTimer = setTimeout(close, 420);
  });
  detailBtn?.addEventListener("click", () => {
    close();
    loadSquadMaker().then((v) => v.openPlayerDetail(norm.sp_id, norm.grade)).catch(() => {});
  });
  copyBtn.addEventListener("click", async () => {
    const copyName = [norm.season, norm.name].filter(Boolean).join(" ");
    try { await navigator.clipboard.writeText(copyName); copyBtn.textContent = "복사됨"; } catch { copyBtn.textContent = "복사 실패"; }
    playerMenuCloseTimer = setTimeout(close, 600);
  });
}

let suppressDragClickUntil = 0;
let dragGhostEl = null;
let dragGhostHideTimer = 0;

function ensureDragGhost() {
  if (dragGhostEl) return dragGhostEl;
  dragGhostEl = el("div", { class: "drag-player-ghost", ariaHidden: "true", hidden: true });
  document.body.append(dragGhostEl);
  return dragGhostEl;
}

function makePlayerPickable(node, rawPlayer, rawTeamCtx) {
  node.classList.add("pickable");
  node.tabIndex = 0;
  node.setAttribute("aria-haspopup", "menu");
  node.setAttribute("aria-expanded", "false");
  node.addEventListener("dragstart", (ev) => ev.preventDefault());
  node.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (performance.now() < suppressDragClickUntil) return;
    openPlayerMenu(node, rawPlayer, rawTeamCtx);
  });
  node.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      ev.stopPropagation();
      openPlayerMenu(node, rawPlayer, rawTeamCtx);
    }
  });
  node.addEventListener("pointerdown", (ev) => {
    if (!ev.isPrimary || ev.button !== 0 || ev.pointerType === "touch" || NARROW.matches) return;
    const norm = normalizePlayerForChat(rawPlayer);
    if (!norm) return;
    const x0 = ev.clientX, y0 = ev.clientY, pointerId = ev.pointerId;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let active = false, over = false;
    const chatEl = $("chat"), beamEl = $("msg-beam");
    const ghost = ensureDragGhost();

    const posTransform = (cx, cy, isOver) => reduced
      ? `translate3d(${cx}px, ${cy}px, 0) translate(-50%, -120%)`
      : `translate3d(${cx}px, ${cy}px, 0) translate(-50%, -120%) ${isOver ? "scale(1.04)" : "rotate(-2deg)"}`;

    const startDrag = () => {
      active = true;
      hideTip();
      closePlayerMenuFn?.();
      clearTimeout(dragGhostHideTimer);
      const lineCls = posLineOf(norm.position);
      ghost.className = "drag-player-ghost";
      ghost.replaceChildren(
        norm.position ? el("span", { class: lineCls ? `pos-${lineCls}` : "", text: norm.position }) : null,
        playerTagLabel(norm),
      );
      ghost.hidden = false;
      node.classList.add("dragging-src");
      document.body.classList.add("is-dragging-player");
      chatEl?.classList.add("drop-ready");
      const cr0 = chatEl.getBoundingClientRect(), hint = $("chat-drop-hint"); // + 원은 챗봇 칸 한가운데에
      hint.style.left = `${cr0.left + cr0.width / 2}px`; hint.style.top = `${cr0.top + cr0.height / 2}px`;
      hint.classList.add("on");
    };

    const onMove = (me) => {
      if (me.pointerId !== pointerId) return;
      if (!active && Math.hypot(me.clientX - x0, me.clientY - y0) < 8) return;
      if (!active) startDrag();
      const cr = chatEl?.getBoundingClientRect();
      over = !!(cr && me.clientX >= cr.left - 12 && me.clientX <= cr.right + 12 && me.clientY >= cr.top - 12 && me.clientY <= cr.bottom + 12);
      chatEl?.classList.toggle("drop-over", over);
      $("chat-drop-hint").classList.toggle("over", over);
      ghost.classList.toggle("is-over", over);
      ghost.style.transform = posTransform(me.clientX, me.clientY, over);
    };

    const hideGhost = () => {
      ghost.hidden = true;
      ghost.className = "drag-player-ghost";
      ghost.style.transform = "";
      ghost.replaceChildren();
    };

    const finish = (drop) => {
      removeEventListener("pointermove", onMove);
      removeEventListener("pointerup", onUp);
      removeEventListener("pointercancel", onCancel);
      removeEventListener("keydown", onKey);
      removeEventListener("blur", onBlur);
      if (!active) return;
      suppressDragClickUntil = performance.now() + 300;
      node.classList.remove("dragging-src");
      document.body.classList.remove("is-dragging-player");
      chatEl?.classList.remove("drop-ready", "drop-over");
      $("chat-drop-hint").classList.remove("on", "over");
      if (drop && over) {
        attachPlayerTag(rawPlayer, rawTeamCtx);
        if (beamEl) {
          beamEl.classList.add("drop-flash");
          setTimeout(() => beamEl.classList.remove("drop-flash"), 380);
        }
        const br = beamEl?.getBoundingClientRect();
        ghost.classList.add("leaving");
        if (br && br.width) {
          ghost.style.transform = `translate3d(${br.left + br.width / 2}px, ${br.top + br.height / 2}px, 0) translate(-50%, -50%) scale(.75)`;
        }
        dragGhostHideTimer = setTimeout(hideGhost, 160);
      } else {
        ghost.classList.add("leaving");
        dragGhostHideTimer = setTimeout(hideGhost, 150);
      }
    };

    const onUp = (ue) => { if (ue.pointerId === pointerId) finish(true); };
    const onCancel = (ce) => { if (ce.pointerId === pointerId) finish(false); };
    const onKey = (ke) => { if (ke.key === "Escape") finish(false); };
    const onBlur = () => finish(false);
    addEventListener("pointermove", onMove);
    addEventListener("pointerup", onUp);
    addEventListener("pointercancel", onCancel);
    addEventListener("keydown", onKey);
    addEventListener("blur", onBlur);
  });
  return node;
}

// 팀컬러 엠블럼·국기 (넥슨 CDN). 모르거나 못 불러오면 같은 크기 빈 자리로 둬서 이름 줄을 맞춘다
function logo(path) {
  if (!path) return el("span", { class: "logo" });
  return tcImg(path, "logo", (img) => { img.style.visibility = "hidden"; });
}
// 시즌 단일은 시즌 엠블럼(…/WG_big.png) 주소가 통째로 온다. 엠블럼이 없는 시즌은 카드에 붙는 작은 배지(…/live.png)로 바꾼다
function tcImg(path, cls, fail) {
  return el("img", {
    class: cls, src: new URL(path, `${IMG}/`).href, alt: "", loading: "lazy",
    onerror() {
      const badge = this.src.replace(/(\w+)_big\.png$/, (_, key) => `${key.toLowerCase()}.png`);
      if (badge !== this.src) this.src = badge;
      else fail(this);
    },
  });
}

async function loadChart(rm = rankMode, { closePanels = false, selectKey = null, highlightKey = null } = {}) {
  const st = modeState[rm], f = FACES[rm], box = $(f.chart);
  box.className = "fchart";
  const m = MODES[st.mode], want = distKey(rm);
  if (st.chartRequest?.key === want) {
    if (selectKey || highlightKey) Object.assign(st.chartRequest, { selectKey, highlightKey });
    return;
  }
  const request = { key: want, selectKey, highlightKey };
  st.chartRequest = request;
  st.loadedKey = null;
  box.ariaBusy = "true";
  try {
    const d = await api(m.list(rm));
    if (st.chartRequest !== request || distKey(rm) !== want) return;
    st.loadedKey = want;
    const all = m.rows(d);
    if (m.icon) st.icons = Object.fromEntries(all.map((r) => [m.key(r), m.icon(r)])); // 상세 머리글의 팀 로고용
    if (!all.length) {
      if (rankMode === rm) chartTransition = null;
      st.selected = null;
      markSelected(rm);
      box.replaceChildren(el("p", { class: "stat", text: d.note || "아직 랭킹 데이터가 없어요. 내일 다시 확인해 주세요." }));
      const svText = formatSvRange(st.svMin, st.svMax);
      $(f.detail).replaceChildren(el("p", { class: "stat", text: svText ? `${svText} 구간에 해당하는 데이터가 없어요.` : "표시할 상세 정보가 없어요." }));
      return;
    }
    const shown = all.slice(0, m.more);
    box.classList.remove("open");
    const max = shown[0].share || 1;
    const rows = [];
    for (const [i, r] of shown.entries()) {
      const key = m.key(r);
      const isExtra = i >= MAX_BARS;
      const row = el("button", { type: "button", class: isExtra ? "row extra" : "row", ariaLabel: `${plain(key)}, ${pct(r.share)} — 누르면 상세` },
        el("span", { class: "f" }, m.icon ? logo(m.icon(r)) : null, plain(key)),
        el("span", { class: "track" }, el("span", { style: `width:${(r.share / max) * 100}%` })),
        el("span", { class: "v", text: pct(r.share) }));
      row.dataset.key = key;
      row.addEventListener("click", () => { if (distKey(rm) === want) showDetail(key, rm, { closePanels: true }); });
      rows.push(row);
    }
    if (shown.length > MAX_BARS) {
      const more = el("button", { type: "button", class: "more", text: "더보기" });
      more.addEventListener("click", () => { more.textContent = box.classList.toggle("open") ? "접기" : "더보기"; });
      rows.push(more);
    }
    box.replaceChildren(...rows);
    animateChart(rm);
    const targetKey = request.selectKey || m.key(shown[0]);
    const res = showDetail(targetKey, rm, { closePanels }); // 첫 화면 스켈레톤이 상세까지 기다리게 (finally는 바로 돈다)
    if (rm === rankMode && (request.highlightKey || request.selectKey)) highlightDistRow(rm, request.highlightKey || targetKey);
    return res;
  } catch (e) {
    if (st.chartRequest !== request || distKey(rm) !== want) return;
    st.loadedKey = null;
    if (rankMode === rm) chartTransition = null;
    box.replaceChildren(el("p", { class: "error", text: e.message }));
  } finally {
    if (st.chartRequest === request) {
      st.chartRequest = null;
      box.ariaBusy = "false";
    }
  }
}

// 보기 전환 토글 (분포·스쿼드 같은 모양): 누르면 그 쪽이 밝아지고 onChange
function mountPills(container, items, { value = items[0].value, onChange, ariaLabel = "보기 전환" } = {}) {
  const seg = rubberSegment({ items, value, onChange, ariaLabel });
  container.replaceChildren(seg);
  return { set: (v) => seg.set(v) };
}

// --- formation detail ---
// 선수 사진: 카드 사진 → 선수 기본 사진 → 이름 첫 글자 (넥슨 이미지 CDN을 못 쓰면 글자로 표시)
const IMG = "https://fco.dn.nexoncdn.co.kr/live/externalAssets/common";
// 신규특성 → 넥슨 육각형 아이콘 번호 (datacenter PlayerPreView의 trait_icon_NN.png, 2026-11-21 카드 상세에서 확인)
const TRAIT_IMG = "https://fco.dn.nexoncdn.co.kr/live/externalAssets/common/traits/trait_icon_";
const TRAIT_ICON = { "아크로바틱 피니셔": 50, "크로스 포쳐": 51, "라인 브레이커": 52, "와일드 태클러": 53, "체이서": 54, "2개의 심장": 55, "파이터": 56,
  "GK 빠른 반응": 57, "커맨더": 59, "GK 공중볼 장악": 60, "블로커": 62, "스피드스터": 63, "타이탄": 64, "트릭스터": 65, "레이저 슈터": 66,
  "프레데터": 67, "GK 데드아이": 68 };
const gradeTier = (g) => (g >= 11 ? "platinum" : g >= 8 ? "gold" : g >= 5 ? "silver" : g >= 2 ? "bronze" : "");
const gradeBadge = (g) => (g ? el("span", { class: "gr " + gradeTier(g), text: String(g), ariaLabel: `${g}강` }) : null);
function photo(p, { showSalary = false } = {}) {
  const box = el("div", { class: "ph", ariaHidden: "true" });
  const sources = [`${IMG}/playersAction/p${p.sp_id}.png`, `${IMG}/players/p${p.pid}.png`];
  const next = () => {
    const src = sources.shift();
    if (!src) { box.replaceChildren((p.name || "?").slice(0, 1)); return; }
    const img = el("img", { src, alt: "", loading: "lazy" });
    img.onerror = next;
    box.replaceChildren(img);
  };
  next();
  const g = p.grade, tier = g >= 11 ? "platinum" : g >= 8 ? "gold" : g >= 5 ? "silver" : g >= 2 ? "bronze" : "";
  const traits = (p.new_traits || []).filter((t) => TRAIT_ICON[t]); // 사진 왼쪽 아래에 신규특성 육각형 (이름은 툴팁에)
  const hex = traits.length ? el("span", { class: "tr" }, ...traits.map((t) =>
    el("img", { src: `${TRAIT_IMG}${TRAIT_ICON[t]}.png`, alt: t, loading: "lazy", onerror() { this.remove(); } }))) : null;
  const sal = showSalary && p.salary != null && p.salary !== "" ? el("span", { class: "sal", text: String(p.salary), ariaLabel: `급여 ${p.salary}` }) : null;
  return el("div", { class: "pw" }, box, sal, g ? el("span", { class: "gr " + tier, text: String(g), ariaLabel: `${g}강` }) : null, hex);
}

// spposition 코드 → 경기장 위치 [x%, y%] (위쪽이 공격 방향, 오른쪽이 R 포지션)
const POS = {
  0: [50, 91], 1: [50, 80], 2: [88, 57], 3: [85, 73], 4: [66, 78], 5: [50, 79], 6: [34, 78], 7: [15, 73], 8: [12, 57],
  9: [64, 62], 10: [50, 63], 11: [36, 62], 12: [86, 44], 13: [68, 48], 14: [50, 49], 15: [32, 48], 16: [14, 44],
  17: [70, 32], 18: [50, 33], 19: [30, 32], 20: [66, 20], 21: [50, 21], 22: [34, 20],
  23: [84, 17], 24: [63, 10], 25: [50, 10], 26: [37, 10], 27: [16, 17],
};
const POS_NAME = ["GK", "SW", "RWB", "RB", "RCB", "CB", "LCB", "LB", "LWB", "RDM", "CDM", "LDM", "RM", "RCM", "CM", "LCM", "LM",
  "RAM", "CAM", "LAM", "RF", "CF", "LF", "RW", "RS", "ST", "LS", "LW"];
const POS_LINE = {
  GK: "gk",
  SW: "df", RWB: "df", RB: "df", RCB: "df", CB: "df", LCB: "df", LB: "df", LWB: "df",
  RDM: "mf", CDM: "mf", LDM: "mf", DM: "mf",
  RM: "mf", RCM: "mf", CM: "mf", LCM: "mf", LM: "mf",
  RAM: "mf", CAM: "mf", LAM: "mf",
  RF: "fw", CF: "fw", LF: "fw",
  RW: "fw", RS: "fw", ST: "fw", LS: "fw", LW: "fw",
};

function playerTip(p, detailOf) {
  const pos = (typeof p.position === "number" ? POS_NAME[p.position] : (p.position ? String(p.position).toUpperCase() : "")) || "";
  const ss = p.season ? season(p.season) : "";
  const nm = (p.name || p.player || "").trim();
  const gr = p.grade ? `+${p.grade}` : "";
  const rest = [ss, nm, gr].filter(Boolean).join(" ");

  const posLine = typeof p.position === "number"
    ? (p.position === 0 ? "gk" : p.position <= 8 ? "df" : p.position <= 19 ? "mf" : "fw")
    : (POS_LINE[pos] || "");

  const doc = document.createDocumentFragment();
  const line1 = el("div");
  if (pos) {
    line1.append(el("span", { class: posLine ? `pos-${posLine}` : "", text: pos }));
    if (rest) line1.append(" " + rest);
  } else if (rest) {
    line1.append(rest);
  }
  doc.append(line1);

  if (p.owned) {
    doc.append(el("div", { text: "보유 카드" }));
  } else if (p.price) {
    doc.append(el("div", { text: toMan(p.price).replace(/,/g, "") }));
  }

  if (p.salary != null && p.salary !== "") {
    doc.append(el("div", { text: `급여 ${p.salary}` }));
  }

  let rating = p.rating;
  if (rating == null && detailOf) {
    const d = detailOf(p);
    const m = typeof d === "string" && d.match(/평점\s*([\d.]+)/);
    if (m) rating = m[1];
  }
  if (rating != null && rating !== "") {
    const r = Number(rating);
    doc.append(el("div", { text: `평점 ${!isNaN(r) ? r.toFixed(1) : rating}` }));
  }

  return doc;
}

function pitch(players, emptyText, detailOf, teamContext = null) {
  const box = el("div", { class: "pitch" }, el("div", { class: "mid" }), el("div", { class: "circle" }),
    el("div", { class: "box top" }), el("div", { class: "box bottom" }));
  if (!players || !players.length) {
    box.append(el("div", { class: "empty-pitch", text: emptyText }));
    return box;
  }
  for (const p of players) {
    const [x, y] = POS[p.position] || [50, 50];
    const short = (p.name || "?").trim().split(" ").pop(); // DB 이름 끝에 공백이 붙은 선수가 있다 ("A. 우에다 ")
    const icon = p.season_img ? el("img", { src: p.season_img, alt: "", loading: "lazy", onerror() { this.remove(); } }) : null;
    const node = el("div", { class: "pp", style: `left:${x}%;top:${y}%` }, photo(p, { showSalary: true }), el("div", { class: "nm" }, icon, short));
    hover(node, () => playerTip(p, detailOf), { showOnClick: !teamContext });
    if (teamContext) makePlayerPickable(node, p, teamContext);
    box.append(node);
  }
  return box;
}

function tile(k, val, sub) {
  return el("div", { class: "tile" }, el("div", { class: "k", text: k }), el("div", { class: "val", text: val }),
            sub ? el("div", { class: "sub", text: sub }) : null);
}

// text의 숫자만 위로 굴러가 멈춘다. from이 있으면 그 숫자에서 출발 (같은 자리 숫자). 오른쪽 자리일수록 오래 구른다
function roll(text, from = "") {
  const box = el("span", { class: "roll", ariaLabel: text });
  const digits = [...text].filter((c) => /\d/.test(c)).length;
  const old = [...from].filter((c) => /\d/.test(c)).reverse();
  let k = digits;
  for (const c of text) {
    if (!/\d/.test(c)) { box.append(el("span", { text: c, ariaHidden: "true" })); continue; }
    k--;
    const strip = el("span", {}, ...Array.from({ length: 20 }, (_, i) => el("span", { text: String(i % 10) })));
    const start = Number(old[k] ?? 0), end = 10 + Number(c);
    strip.style.transform = `translateY(${-start * 1.2}em)`;
    strip.style.setProperty("--t", `${0.7 + (digits - k) * 0.12}s`);
    requestAnimationFrame(() => requestAnimationFrame(() => (strip.style.transform = `translateY(${-end * 1.2}em)`)));
    box.append(el("span", { class: "digit", ariaHidden: "true" }, strip));
    if (k === 0) strip.addEventListener("transitionend", () => box.replaceWith(text), { once: true }); // 다 멈추면 보통 글자로
  }
  return box;
}

let spkSeq = 0;
const picksCache = new Map();

function renderPicksBody(d, box, pickCtx = null) {
  const rows = d.rows || [];
  if (!d.squads || !rows.length) {
    box.replaceChildren(el("p", { class: "caption", text: "이 조건에 맞는 선수 기록이 아직 없어요." }));
    return;
  }
  const max = rows[0].usage_rate || 1;
  const nodes = [];
  const hasLow = rows.some((r) => r.low_sample);
  if (hasLow) {
    nodes.push(el("p", { class: "caption", text: `선발 스쿼드 ${d.squads.toLocaleString()}명 기준 · 흐린 카드는 2명 이하 소표본` }));
  } else {
    nodes.push(el("p", { class: "caption", text: `선발 스쿼드 ${d.squads.toLocaleString()}명 기준` }));
  }
  const pickTeam = pickCtx ? {
    source: "포지션별 랭커 픽",
    title: `${pickCtx.scope} · ${pickCtx.role} 랭커 픽`,
    mode: pickCtx.mode,
    formation: pickCtx.formation,
    team_color: pickCtx.team_color,
    players: [],
  } : null;
  const list = el("div", { class: "pick-list" },
    ...rows.map((p, i) => {
      const foot = p.left_foot && p.right_foot ? (p.left_foot === 5 && p.right_foot === 5 ? "양발" : `L${p.left_foot}·R${p.right_foot}`) : null;
      const meta = [p.ovr ? `OVR ${p.ovr}` : null, p.salary ? `급여 ${p.salary}` : null, foot, p.price ? toEok(p.price) : null].filter(Boolean).join(" · ");
      const icon = p.season_img ? el("img", { class: "pick-ss", src: p.season_img, alt: p.season || "", loading: "lazy", onerror() { this.remove(); } }) : null;
      const row = el("div", { class: (p.low_sample ? "pick-row low" : "pick-row") + (i < 3 ? ` top podium p${i + 1}` : "") },
        photo({ sp_id: p.sp_id, pid: p.pid, name: p.player, grade: p.grade }),
        el("div", { class: "pick-info" },
          el("div", { class: "pick-name" }, icon, el("span", { text: p.player }), gradeBadge(p.grade)),
          el("div", { class: "pick-meta", text: meta || (p.season ? season(p.season) : "-") })),
        el("div", { class: "pick-use" },
          el("span", { class: "v", text: pct(p.usage_rate) }),
          el("span", { class: "pick-track" }, el("span", { style: `width:${(p.usage_rate / max) * 100}%` })),
          el("span", { class: "sub", text: `${p.rankers}명` })));
      if (pickTeam) {
        const rp = (p.position || p.role || !pickCtx.role || pickCtx.role === "전체") ? p : { ...p, position: pickCtx.role };
        makePlayerPickable(row, rp, pickTeam);
      }
      return row;
    }));
  nodes.push(list);
  box.replaceChildren(...nodes);
}

// 랭커 이름 버튼: 누르면 바로 아래에 [전적검색 · 스쿼드 첨부]를 띄운다. 바깥을 누르거나 Esc면 닫는다
function rankerMenu(nickname, label, rm, cls = "caption-link") {
  const btn = el("button", { type: "button", class: cls, text: label, ariaHasPopup: "menu", ariaExpanded: "false" });
  const record = el("button", { type: "button", role: "menuitem", text: "전적검색" });
  const attach = el("button", { type: "button", role: "menuitem", text: "스쿼드 첨부" });
  const toMaker = el("button", { type: "button", role: "menuitem", text: "스쿼드메이커로 보내기" });
  const copy = el("button", { type: "button", role: "menuitem", text: "구단주명 복사" });
  const menu = el("div", { class: "who-menu", role: "menu", hidden: true }, record, attach, toMaker, copy);
  const close = () => {
    menu.hidden = true; btn.setAttribute("aria-expanded", "false");
    removeEventListener("pointerdown", outside); removeEventListener("keydown", onKey);
  };
  const outside = (e) => { if (!wrap.contains(e.target)) close(); };
  const onKey = (e) => { if (e.key === "Escape") { close(); btn.focus(); } };
  btn.addEventListener("click", () => {
    if (!menu.hidden) return close();
    menu.hidden = false; btn.setAttribute("aria-expanded", "true");
    addEventListener("pointerdown", outside); addEventListener("keydown", onKey);
  });
  record.addEventListener("click", () => { close(); openRecordFor(nickname, rm); });
  copy.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(nickname); copy.textContent = "복사됨"; } catch { copy.textContent = "복사 실패"; }
    setTimeout(close, 700);
    setTimeout(() => { copy.textContent = "구단주명 복사"; }, 900);
  });
  attach.addEventListener("click", async () => {
    // 메뉴 전체(전적검색·스쿼드 첨부)가 하나의 원이 되어 돈다 → 성공하면 초록 알약을 잠깐 보여 주고 닫는다 (실패면 그대로 둔다)
    const ok = await attachRankerTeam(nickname, rm, menu, { circle: 36 });
    if (ok) setTimeout(close, 1400);
  });
  toMaker.addEventListener("click", async () => {
    if (await sendToSquadMaker(nickname, rm, menu, { circle: 36 })) close();
  });
  const wrap = el("span", { class: "who-wrap" }, btn, menu);
  return wrap;
}

function renderPitchArea(d, rm = rankMode) {
  const area = el("div", { style: "margin-top:24px" }); // 위 타일과 띄운다 (전에는 "스쿼드" 제목이 띄웠다)
  const top = d.top_ranker_squad, best = d.best_eleven;
  const st = modeState[rm];
  const emptySquad = "아직 이 조건에 맞는 스쿼드가 없어요. 경기 기록은 매일 업데이트해요.";
  const body = el("div"), seg = el("div");

  const views = {
    top: () => {
      if (!top) return [pitch([], emptySquad)];
      // 포메이션 보기는 팀컬러를, 팀컬러 보기는 그 경기 배치를 함께 보여 준다
      const side = d.formation ? top.team_color || "팀컬러 알 수 없음" : top.played_formation || "배치 알 수 없음";
      // 구단가치 = 선발 11명 최신 시세 합. 시세를 모르는 선수가 있으면 그만큼 빠져 있어 "이상"
      const value = top.squad_value ? ` · ${squadEok(top.squad_value)}${top.unpriced ? " 이상" : ""}` : "";
      const who = rankerMenu(top.nickname, `${top.rank}위 ${top.nickname || "랭커"}`, rm);
      const cap = el("p", { class: "caption" }, who, ` · ${side}${value} · ELO ${Math.round(top.elo)}`);
      const out = [cap];
      if (d.formation && !top.formation_match)
        out.push(el("div", { class: "notice", text: `이 경기 실제 배치: ${top.played_formation || "알 수 없음"} · 랭킹 표시: ${d.formation}` }));
      out.push(pitch(top.players, "", (p) => (p.rating != null ? ` · 평점 ${p.rating}` : ""), {
        source: "최상위 랭커 스쿼드",
        title: `${top.rank}위 ${top.nickname || "랭커"}`,
        mode: rm,
        nickname: top.nickname || null,
        formation: top.played_formation || d.formation || null,
        team_color: top.team_color || d.team_color || null,
        squad_value: top.squad_value ?? null,
        players: top.players,
      }));
      return out;
    },
    best: () => {
      if (!best) return [pitch([], emptySquad)];
      // 최상위 랭커 스쿼드의 캡션 줄만큼 띄워 버튼과 경기장 사이 간격을 맞춘다
      return [el("p", { class: "caption", text: "\u00a0" }), pitch(best.players, "", () => "", {
        source: "랭커 베스트 11",
        title: `${d.formation || plain(d.team_color || "")} 베스트 11`,
        mode: rm,
        formation: d.formation || best.formation || null,
        team_color: d.team_color || null,
        players: best.players,
      })];
    },
    picks: () => {
      const roles = el("div", { class: "pick-roles", role: "group", ariaLabel: "포지션 선택" });
      const listWrap = el("div", {}, el("div", { class: "rec-loading" }, el("div", { class: "logo-loader", role: "status", ariaLabel: "불러오는 중" })));
      let currentRole = st.pickRole || "전체";
      const syncRoleBtns = () => {
        for (const b of roles.querySelectorAll("button")) b.classList.toggle("on", b.textContent === currentRole);
      };
      const loadRole = async (roleName) => {
        currentRole = st.pickRole = roleName;
        syncRoleBtns();
        const extra = { role: roleName, limit: "10" };
        if (d.formation) extra.formation = d.formation;
        if (d.team_color) extra.team_color = d.team_color;
        const url = "/api/ranker-picks" + distParams(rm, extra);
        const pickCtx = {
          mode: rm,
          role: roleName,
          scope: d.formation || plain(d.team_color || "") || "랭커",
          formation: d.formation || null,
          team_color: d.team_color || null,
        };
        if (picksCache.has(url)) {
          renderPicksBody(picksCache.get(url), listWrap, pickCtx);
          return;
        }
        listWrap.ariaBusy = "true";
        try {
          const data = await api(url);
          picksCache.set(url, data);
          if (currentRole === roleName && listWrap.isConnected) renderPicksBody(data, listWrap, pickCtx);
        } catch (e) {
          if (listWrap.isConnected) listWrap.replaceChildren(el("p", { class: "error", text: e.message }));
        } finally {
          listWrap.ariaBusy = "false";
        }
      };
      for (const rName of PICK_ROLES) {
        const b = el("button", { type: "button", text: rName });
        b.addEventListener("click", () => loadRole(rName));
        roles.append(b);
      }
      loadRole(currentRole);
      return [roles, listWrap];
    },
  };
  const show = (key) => body.replaceChildren(...views[key]());
  const first = top ? "top" : "best";
  mountPills(seg, [
    { value: "top", label: "최상위 랭커 스쿼드" },
    { value: "best", label: "랭커 베스트 11" },
    ...(d.formation ? [] : [{ value: "picks", label: "포지션별 픽률" }]), // 팀컬러에서만
  ], { value: first, onChange: show, ariaLabel: "스쿼드·픽률 보기" }); // 분포 전환과 같은 알약 토글
  area.append(seg, body);
  show(first);
  return area;
}

function renderMatchups(m) {
  if (!m.opponents.length)
    return [el("p", { class: "stat", text: "아직 이 포메이션의 경기 기록이 없어요. 매일 약 300경기씩 쌓여요." })];
  const rows = [];
  for (const o of m.opponents.slice(0, 8)) {
    const stack = el("div", { class: "stack", role: "img", ariaLabel: `${o.wins}승 ${o.draws}무 ${o.losses}패` });
    for (const [n, color] of [[o.wins, "var(--win)"], [o.draws, "var(--draw)"], [o.losses, "var(--loss)"]])
      if (n) stack.append(el("span", { style: `flex:${n};background:${color}` }));
    rows.push(el("span", { class: "f", text: "vs " + o.opponent }),
              hover(stack, `vs ${o.opponent}\n${o.games}경기 ${o.wins}승 ${o.draws}무 ${o.losses}패 · 승률 ${pct(o.win_rate)}`),
              el("span", { class: "v", text: pct(o.win_rate) }));
  }
  return [
    el("div", { class: "legend" }, el("span", {}, el("i", { style: "background:var(--win)" }), "승"),
       el("span", {}, el("i", { style: "background:var(--draw)" }), "무"), el("span", {}, el("i", { style: "background:var(--loss)" }), "패")),
    el("div", { class: "mu" }, ...rows),
  ];
}

function renderSparkline(history) {
  const pts = (history || []).filter((h) => h.elo != null);
  if (!pts.length) return null;
  const wrap = el("div", { class: "sparkline" });
  const head = el("div", { class: "spk-head" },
    el("span", { class: "k", text: `최근 ${history.length}일 ELO 추이` }),
    el("span", { class: "stat", text: `${history[0].date.slice(5)} ~ ${history[history.length - 1].date.slice(5)}` }));
  wrap.append(head);
  if (pts.length < 2) {
    wrap.append(el("p", { class: "stat", text: `${pts[0].date} · ${Math.round(pts[0].elo)}점 (2일 이상 쌓이면 그래프가 표시돼요)` }));
    return wrap;
  }
  const elos = pts.map((p) => p.elo);
  const lo = Math.min(...elos), hi = Math.max(...elos);
  const span = Math.max(hi - lo, 1);
  const w = 320, h = 76, padX = 6, padY = 8;
  const coords = pts.map((p, i) => {
    const x = padX + (i / (pts.length - 1)) * (w - padX * 2);
    const y = h - padY - ((p.elo - lo) / span) * (h - padY * 2);
    return [x.toFixed(1), y.toFixed(1)];
  });
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-label", "30일 ELO 변동 그래프");
  const gid = `spk-grad-${++spkSeq}`;
  const defs = document.createElementNS(NS, "defs");
  const grad = document.createElementNS(NS, "linearGradient");
  grad.setAttribute("id", gid); grad.setAttribute("x1", "0"); grad.setAttribute("y1", "0"); grad.setAttribute("x2", "0"); grad.setAttribute("y2", "1");
  const s1 = document.createElementNS(NS, "stop"); s1.setAttribute("offset", "0%"); s1.setAttribute("stop-color", "var(--bar)"); s1.setAttribute("stop-opacity", "0.35");
  const s2 = document.createElementNS(NS, "stop"); s2.setAttribute("offset", "100%"); s2.setAttribute("stop-color", "var(--bar)"); s2.setAttribute("stop-opacity", "0");
  grad.append(s1, s2); defs.append(grad); svg.append(defs);
  const area = document.createElementNS(NS, "polygon");
  area.setAttribute("points", `${coords[0][0]},${h} ${coords.map((c) => c.join(",")).join(" ")} ${coords[coords.length - 1][0]},${h}`);
  area.setAttribute("fill", `url(#${gid})`);
  const line = document.createElementNS(NS, "polyline");
  line.setAttribute("points", coords.map((c) => c.join(",")).join(" "));
  line.setAttribute("fill", "none"); line.setAttribute("stroke", "var(--bar)"); line.setAttribute("stroke-width", "2.2");
  line.setAttribute("stroke-linecap", "round"); line.setAttribute("stroke-linejoin", "round");
  svg.append(area, line);
  wrap.append(svg, el("div", { class: "spk-foot" },
    el("span", { text: `최저 ${Math.round(lo)} · 최고 ${Math.round(hi)}` }),
    el("span", { text: `현재 ${Math.round(pts[pts.length - 1].elo)}` })));
  return wrap;
}

async function attachRankerTeam(nickname, rm, btn, { circle } = {}) {
  if (!nickname) return false;
  const lb = loadingButton(btn, { circle });
  if (!lb.start()) return false; // 이미 불러오는 중
  try {
    const res = await fetch("/api/team", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ nickname, session_id: sessionId, mode: rm }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok && res.status === 401 && beta) askLogin(data.detail);
    if (!res.ok) {
      btn.title = data.detail || "팀을 불러오지 못했어요.";
      lb.fail("불러오기 실패");
      return false;
    }
    recordFeature("team_attach");
    sessionId = data.session_id;
    const mentionText = data.mode === "manager" ? `${data.mention} (감독모드)` : data.mention;
    team = { view: data.view, mention: mentionText, nickname: data.nickname || nickname, mode: data.mode || rm, label: data.label + (data.old ? " (30일 넘은 경기)" : "") };
    showTeam();
    $("msg").focus();
    btn.title = "";
    lb.done("적용됨", { iconOnly: true }); // 체크 표시만
    return true;
  } catch {
    lb.fail("연결 오류");
    return false;
  }
}

// 랭커 스쿼드를 스쿼드메이커 캔버스로 불러오고 그 화면으로 넘어간다
async function sendToSquadMaker(nickname, rm, btn, { circle } = {}) {
  if (!nickname) return false;
  const lb = loadingButton(btn, { circle });
  if (!lb.start()) return false;
  recordFeature("squad_send");
  let error;
  try {
    const maker = await loadSquadMaker();
    error = await maker.importTeam(nickname, rm);
  } catch {
    error = "스쿼드를 불러오지 못했어요.";
  }
  recordFeature(error ? "squad_failed" : "squad_loaded");
  if (error) { btn.title = error; lb.fail("불러오기 실패"); return false; }
  btn.title = "";
  lb.done("보냄", { iconOnly: true });
  setNavView("squad-maker");
  return true;
}

// 추천 스쿼드 패널의 11명을 스쿼드메이커 캔버스로
async function sendSquadToMaker(sq, btn) {
  const lb = loadingButton(btn);
  if (!lb.start()) return;
  recordFeature("squad_send");
  try {
    await (await loadSquadMaker()).applyExternalView(sq);
  } catch {
    lb.fail("보내기 실패");
    return;
  }
  lb.done("보냄", { iconOnly: true });
  setNavView("squad-maker");
}

let coachingBusy = false;
async function requestCoachCoaching(nickname, rm = "official", btn = null) {
  if (!nickname || inflight || coachingBusy) return false;
  coachingBusy = true;
  recordFeature("record_ai_coaching");
  const sameAttached = Boolean(
    team &&
    team.nickname &&
    team.nickname.toLowerCase() === nickname.toLowerCase() &&
    team.mode === rm
  );
  const lb = !sameAttached && btn ? loadingButton(btn) : null;
  if (lb && !lb.start()) {
    coachingBusy = false;
    return false;
  }
  try {
    if (!sameAttached) {
      try {
        const res = await fetch("/api/team", {
          method: "POST",
          headers: headers(),
          body: JSON.stringify({ nickname, session_id: sessionId, mode: rm }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok && res.status === 401 && beta) askLogin(data.detail);
        if (res.ok) {
          recordFeature("team_attach");
          sessionId = data.session_id;
          const mentionText = data.mode === "manager" ? `${data.mention} (감독모드)` : data.mention;
          team = {
            view: data.view,
            mention: mentionText,
            nickname: data.nickname || nickname,
            mode: data.mode || rm,
            label: data.label + (data.old ? " (30일 넘은 경기)" : ""),
          };
          showTeam();
          lb?.done("입력창에 담음", { iconOnly: true });
        } else {
          if (team) {
            if (sessionId) fetch("/api/team?session_id=" + encodeURIComponent(sessionId), { method: "DELETE", headers: headers() }).catch(() => {});
            team = null;
            showTeam();
          }
          lb?.done("입력창에 담음", { iconOnly: true });
        }
      } catch {
        lb?.done("입력창에 담음", { iconOnly: true });
      }
    }
    attachViewTag();
    const modeLabel = rm === "manager" ? "감독모드" : "공식경기";
    const prompt = `${nickname} 구단주의 최근 ${modeLabel} 전적·포메이션·플레이스타일을 분석해서 강점과 보완할 약점·추천 개선 포인트를 코칭해 줘.`;
    if (NARROW.matches) document.querySelector(".side")?.scrollIntoView({ behavior: "smooth", block: "start" });
    const m = $("msg"); // 바로 보내지 않고 입력창에 적어 둔다 (엔터는 사용자가 누르게)
    if (m) {
      m.value = prompt;
      m.dispatchEvent(new Event("input"));
      m.focus({ preventScroll: NARROW.matches });
      m.setSelectionRange(m.value.length, m.value.length);
    }
    return true;
  } finally {
    coachingBusy = false;
  }
}

async function showDetail(name, rm = rankMode, { closePanels = true } = {}) {
  if (closePanels) showSquad(null); // 위에서 항목을 고르면 열려 있던 스쿼드는 접힌다
  const st = modeState[rm], f = FACES[rm];
  st.selected = name;
  markSelected(rm);
  const want = distKey(rm), isForm = st.mode === "formation";
  const box = $(f.detail);
  if (box.childElementCount) box.ariaBusy = "true"; // 이미 보이는 내용은 흐리게만 두고 그 자리를 지킨다
  else box.replaceChildren(el("div", { class: "rec-loading" }, el("div", { class: "logo-loader", role: "status", ariaLabel: "불러오는 중" })));
  try {
    const d = await api(MODES[st.mode].detail(name, rm));
    if (st.selected !== name || distKey(rm) !== want) return;  // 그사이 다른 막대를 눌렀거나 전환했으면 버린다
    recordFeature("rank_detail");
    const r = d.ranking;
    const svText = formatSvRange(st.svMin, st.svMax);
    const statText = r
      ? (svText ? `${svText} · 사용률 ${r.usage_rank}위 · ${pct(r.share)} (${r.rankers.toLocaleString()}명)`
                : `사용률 ${r.usage_rank}위 · ${pct(r.share)}`)
      : (d.note || "");
    const icon = !isForm && st.icons?.[name];
    const out = [el("div", { class: "fd-head" },
      icon ? logo(icon) : null,
      el("h2", { text: isForm ? name : plain(d.team_color) }),
      el("span", { class: "stat", text: statText }))];
    if (r) {
      out.push(el("div", { class: "tiles" },
        tile("시즌 승률", pct(r.season_win_rate), ""),
        tile("평균 ELO", String(Math.round(r.avg_elo)), ""),
        tile("평균 구단가치", squadEok(r.avg_squad_value) || "-", ""),
        tile("최고 순위", `${r.best_rank}위`, "")));
    }
    out.push(renderPitchArea(d, rm));
    if (isForm) {
      out.push(el("h3", { text: "상대 포메이션별 전적" }), ...renderMatchups(d.matchups));
    }
    if (r) {
      // 포메이션 보기: 그 포메이션을 쓰는 팀컬러 / 팀컬러 보기: 그 팀컬러가 쓰는 포메이션
      const [title, list] = isForm ? ["많이 쓰는 팀컬러", d.team_colors.map((t) => [t.team_color, t])]
                                   : ["많이 쓰는 포메이션", d.formations.map((f) => [f.formation, f])];
      const top5 = el("div", { class: "rows" }, ...list.flatMap(([label, t]) =>
        [el("span", { text: plain(label) }), el("span", { class: "v", text: pct(t.share) })]));
      const maxBand = Math.max(...d.rank_bands.map((b) => b.share_of_band), 0.0001);
      const bands = el("div", { class: "band" }, ...d.rank_bands.flatMap((b) => [
        el("span", { text: b.rank_band }),
        hover(el("div", { class: "track" }, el("span", { style: `width:${(b.share_of_band / maxBand) * 100}%` })),
              `${b.rank_band}\n구간의 ${pct(b.share_of_band)}`),
        el("span", { class: "v", text: pct(b.share_of_band) })]));
      out.push(el("div", { class: "two" },
        el("div", {}, el("h3", { text: title }), top5),
        el("div", {}, el("h3", { text: "순위 구간별 사용 비율" }), bands)));
    }
    box.replaceChildren(...out);
  } catch (e) {
    box.replaceChildren(el("p", { class: "error", text: e.message }));
  } finally {
    if (st.selected === name && distKey(rm) === want) box.ariaBusy = "false";
  }
}

// --- chat ---
let sessionId = null;
let snowFall = null;
let snowUsed = false; // 첫 질문을 보내거나 세션을 연 뒤에는 경량 모드를 꺼도 다시 내리지 않는다
function stopSnow() {
  snowUsed = true;
  snowFall?.destroy();
  snowFall = null;
}
// 로그인한 회원은 자기 칸(u-회원id)에 두고 Supabase와 맞춘다. 로그인에서 막 돌아온 첫 화면은 authReady 뒤에 다시 만든다
const sessionStore = () => createSessionStore(authUser() ? `u-${authUser().id}` : "main", { maxSessions: 30, remote: authUser() ? remoteSessions : null });
let mainSessions = sessionStore();
const BULK_TRASH_SVG = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 7h13l-.81 10.97c-.13 1.77-.95 2.53-2.73 2.53H9.04c-1.78 0-2.6-.76-2.73-2.53L5.5 7Z"/><path d="M3.5 7h17"/><path d="M9 7V5.05c0-.91.39-1.3 1.3-1.3h3.4c.91 0 1.3.39 1.3 1.3V7"/><path d="M10 11v5.5M14 11v5.5"/></svg>';
const CHECK_SVG = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 13l4 4L19 7"/></svg>';
let sessionsEnabled = false;
let activeSessionId = null;
let needsHistoryRestore = false;
let sessDrawerOpen = false;
let sessFocusTimer = 0;
let editingSessionId = null;
let sessSearchQuery = "";
let sessSelectMode = false;
const sessSelectedIds = new Set();
let pendingDeleteSessions = [];

function syncSessBulkButton(totalCount) {
  const btn = $("sess-bulk-btn");
  if (!btn) return;
  if (!totalCount) {
    sessSelectMode = false;
    sessSelectedIds.clear();
    btn.disabled = true;
    btn.classList.remove("is-selecting", "is-danger");
    btn.innerHTML = BULK_TRASH_SVG;
    btn.setAttribute("aria-pressed", "false");
    btn.setAttribute("aria-label", "대화 선택 삭제");
    btn.title = "대화 선택 삭제";
    return;
  }
  btn.disabled = false;
  if (!sessSelectMode) {
    btn.classList.remove("is-selecting", "is-danger");
    btn.innerHTML = BULK_TRASH_SVG;
    btn.setAttribute("aria-pressed", "false");
    btn.setAttribute("aria-label", "대화 선택 삭제");
    btn.title = "대화 선택 삭제";
  } else if (sessSelectedIds.size === 0) {
    btn.classList.add("is-selecting");
    btn.classList.remove("is-danger");
    btn.innerHTML = BULK_TRASH_SVG;
    btn.setAttribute("aria-pressed", "true");
    btn.setAttribute("aria-label", "선택 모드 종료");
    btn.title = "선택 모드 종료";
  } else {
    btn.classList.add("is-selecting", "is-danger");
    btn.textContent = "삭제하기";
    btn.setAttribute("aria-pressed", "true");
    btn.setAttribute("aria-label", `선택한 ${sessSelectedIds.size}개 대화 삭제하기`);
    btn.title = `선택한 ${sessSelectedIds.size}개 대화 삭제하기`;
  }
}

function openDeleteConfirm(items) {
  const modal = $("sess-confirm"), title = $("sess-confirm-title"), desc = $("sess-confirm-desc");
  const list = (Array.isArray(items) ? items : [items]).filter(Boolean);
  if (!modal || !list.length) return;
  pendingDeleteSessions = list;
  if (list.length === 1) {
    if (title) title.textContent = "대화를 삭제할까요?";
    if (desc) desc.textContent = `"${list[0].title || "새 대화"}" 대화를 삭제하면 되돌릴 수 없어요.`;
  } else {
    if (title) title.textContent = `선택한 ${list.length}개의 대화를 삭제할까요?`;
    if (desc) desc.textContent = "삭제하면 되돌릴 수 없어요.";
  }
  modal.hidden = false;
  $("sess-confirm-no")?.focus({ preventScroll: true });
}

function closeDeleteConfirm() {
  const modal = $("sess-confirm");
  pendingDeleteSessions = [];
  if (modal) modal.hidden = true;
}

function setSessDrawer(open) {
  const layer = $("chat-sess-layer"), drawer = $("chat-sess-drawer"), listBtn = $("sess-list-btn");
  if (!layer || !sessionsEnabled) return;
  clearTimeout(sessFocusTimer);
  sessDrawerOpen = !!open;
  layer.classList.toggle("is-open", sessDrawerOpen);
  if (drawer) drawer.inert = !sessDrawerOpen;
  listBtn?.classList.toggle("is-open", sessDrawerOpen);
  listBtn?.setAttribute("aria-expanded", String(sessDrawerOpen));
  if (sessDrawerOpen) {
    renderSessionList();
    sessFocusTimer = setTimeout(() => {
      if (sessDrawerOpen) $("sess-close-btn")?.focus({ preventScroll: true });
    }, 240);
  } else {
    editingSessionId = null;
    sessSelectMode = false;
    sessSelectedIds.clear();
    sessSearchQuery = "";
    const inp = $("sess-search"), clr = $("sess-search-clear");
    if (inp) inp.value = "";
    if (clr) clr.hidden = true;
    closeDeleteConfirm();
  }
}

function resetChatSurface() {
  if (inflight) inflight.abort();
  pinned = null; pinFree = false; pinReady = false;
  const log = $("log");
  log.style.paddingBottom = "";
  log.replaceChildren();
  $("jump").hidden = true;
  closeTeamBox?.();
  if (!$("ss-box").hidden) closeScreenshotBox?.({ focus: false });
  if (team) { team = null; showTeam(); }
  if (viewTag) { viewTag = null; showViewTag(); }
  if (playerTags.length) { playerTags = []; showPlayerTags(); }
  if (shownSquad) showSquad(null);
  if (shownComparison) showComparison(null);
}

function renderSessionList() {
  const box = $("chat-sess-list");
  if (!box) return;
  const allItems = mainSessions.list();
  const validIds = new Set(allItems.map((it) => it.id));
  for (const id of [...sessSelectedIds]) {
    if (!validIds.has(id)) sessSelectedIds.delete(id);
  }
  syncSessBulkButton(allItems.length);
  const countEl = $("sess-total-count");
  if (countEl) countEl.textContent = String(allItems.length);
  if (!allItems.length) {
    box.replaceChildren(el("div", { class: "csd-empty", text: "저장된 대화가 아직 없어요. 질문을 보내면 자동으로 저장돼요." }));
    return;
  }
  const q = sessSearchQuery.trim().toLowerCase();
  const filtered = q
    ? allItems.filter((item) => {
        const hay = [
          item.title,
          item.subtitle,
          sessionPreview(item),
          ...(item.turns || []).map((t) => t.q),
        ].filter(Boolean).join(" ").toLowerCase();
        return hay.includes(q);
      })
    : allItems;
  if (!filtered.length) {
    box.replaceChildren(el("div", { class: "csd-empty", text: "검색 결과가 없어요." }));
    return;
  }

  const bucketOrder = ["오늘", "어제", "최근 7일", "이전"];
  const grouped = new Map();
  for (const item of filtered) {
    const b = sessionDateBucket(item.updatedAt);
    if (!grouped.has(b)) grouped.set(b, []);
    grouped.get(b).push(item);
  }

  const groupNodes = [];
  for (const bucket of bucketOrder) {
    const items = grouped.get(bucket);
    if (!items?.length) continue;
    const rows = items.map((item) => {
      const isActive = item.id === activeSessionId;
      const isSelected = sessSelectMode && sessSelectedIds.has(item.id);
      const row = el("div", {
        class: `csd-row${isActive ? " is-active" : ""}${sessSelectMode ? " is-selecting" : ""}${isSelected ? " is-selected" : ""}`,
        role: sessSelectMode ? "checkbox" : "button",
        tabIndex: 0,
        ariaCurrent: !sessSelectMode && isActive ? "true" : null,
      });
      if (sessSelectMode) row.setAttribute("aria-checked", String(isSelected));
      const status = el("span", { class: "csd-status", ariaHidden: "true" });
      if (sessSelectMode) {
        const chk = el("span", { class: `csd-check${isSelected ? " is-checked" : ""}` });
        if (isSelected) chk.innerHTML = CHECK_SVG;
        status.append(chk);
      } else {
        status.append(el("span", { class: "csd-status-ring" }));
      }
      const copy = el("div", { class: "csd-copy" });

      if (!sessSelectMode && editingSessionId === item.id) {
        const inp = el("input", {
          type: "text",
          class: "csd-rename-input",
          value: item.title || "새 대화",
          maxLength: 60,
          ariaLabel: "대화 제목 수정",
        });
        let committed = false;
        const finish = (save) => {
          if (committed) return;
          committed = true;
          const val = inp.value.trim();
          editingSessionId = null;
          if (save && val) mainSessions.rename(item.id, val);
          renderSessionList();
        };
        inp.addEventListener("click", (ev) => ev.stopPropagation());
        inp.addEventListener("keydown", (ev) => {
          if (ev.isComposing) return;
          if (ev.key === "Enter") { ev.preventDefault(); finish(true); }
          else if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); finish(false); }
        });
        inp.addEventListener("blur", () => finish(true));
        copy.append(inp);
        requestAnimationFrame(() => { inp.focus(); inp.select(); });
      } else {
        const acts = sessSelectMode ? null : (() => {
          const editBtn = el("button", { type: "button", class: "csd-act", title: "제목 수정", ariaLabel: "제목 수정" });
          editBtn.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
          editBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            editingSessionId = item.id;
            renderSessionList();
          });

          const delBtn = el("button", { type: "button", class: "csd-act is-del", title: "대화 삭제", ariaLabel: "대화 삭제" });
          delBtn.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4.5A1.5 1.5 0 0 1 9.5 3h5A1.5 1.5 0 0 1 16 4.5V6"/><path d="M6 6l1 14a1.5 1.5 0 0 0 1.5 1.5h7A1.5 1.5 0 0 0 17 20l1-14"/></svg>';
          delBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            openDeleteConfirm(item);
          });
          return el("span", { class: "csd-acts" }, editBtn, delBtn);
        })();

        const timeText = formatRelativeTime(item.updatedAt);
        const topRow = el("div", { class: "csd-top" },
          el("span", { class: "csd-title", text: item.title || "새 대화", title: item.title || "새 대화" }),
          el("span", { class: "csd-right" },
            timeText ? el("span", { class: "csd-time", text: timeText }) : null,
            acts));

        const lastMention = [...(item.turns || [])].reverse().find((t) => t.mention)?.mention || "";
        const preview = sessionPreview(item);
        const turnsCount = (item.turns || []).length;
        const subRow = el("div", { class: "csd-sub" },
          lastMention ? el("span", { class: "csd-team-tag", text: lastMention }) : null,
          preview ? el("span", { class: "csd-preview", text: preview }) : null,
          turnsCount ? el("span", { class: "csd-turns", text: `${turnsCount}턴` }) : null);
        copy.append(topRow, subRow);
      }

      const open = () => {
        if (sessSelectMode) {
          if (sessSelectedIds.has(item.id)) sessSelectedIds.delete(item.id);
          else sessSelectedIds.add(item.id);
          renderSessionList();
          return;
        }
        if (editingSessionId === item.id) return;
        loadSavedSession(item.id);
      };
      row.addEventListener("click", open);
      row.addEventListener("keydown", (ev) => {
        if (ev.target !== row) return;
        if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); open(); }
      });
      row.append(status, copy);
      return row;
    });
    groupNodes.push(el("div", { class: "csd-group" },
      el("div", { class: "csd-group-label", text: bucket }),
      ...rows));
  }
  box.replaceChildren(...groupNodes);
}

function startNewSession({ focus = true, keepDrawer = false } = {}) {
  resetChatSurface();
  sessionId = null;
  activeSessionId = null;
  needsHistoryRestore = false;
  sessSelectMode = false;
  sessSelectedIds.clear();
  mainSessions.setActiveId(null);
  if (!keepDrawer) setSessDrawer(false);
  renderSessionList();
  if (focus) $("msg").focus({ preventScroll: true });
}

function renderSavedTurn(turn) {
  const log = $("log");
  const me = el("div", { class: "msg me", text: turn.q || "" });
  if (Array.isArray(turn.players)) {
    for (let i = turn.players.length - 1; i >= 0; i--) {
      const p = turn.players[i];
      const lbl = (p.position ? `[${p.position}] ` : "") + (p.label || p.name || "");
      me.prepend(el("span", { class: "mention is-player", text: lbl, title: p.teamTitle || lbl }), " ");
    }
  }
  if (turn.viewLabel) {
    me.prepend(el("span", { class: "mention is-view", text: turn.viewLabel, title: turn.viewLabel.slice(1) }), " ");
  }
  if (turn.mention) {
    const chip = turn.teamView
      ? el("button", { type: "button", class: "mention", text: turn.mention, title: `${turn.mention} 스쿼드 보기` })
      : el("span", { class: "mention", text: turn.mention });
    if (turn.teamView) chip.addEventListener("click", () => openSquad(turn.teamView));
    me.prepend(chip, " ");
  }
  log.append(me);

  const bot = el("div", { class: "msg bot md" });
  renderMarkdown(bot, turn.a || "", new Set(turn.links || []), new Set(turn.reviewSources || []));
  log.append(bot);

  if (turn.modelLabel) bot.after(el("div", { class: "applied", text: turn.modelLabel }));
  if (turn.squad || (Array.isArray(turn.views) && turn.views.length)) {
    bot.after(feedRow(turn.squad || null, turn.views || []));
  }
  if (turn.comparison) {
    const button = el("button", { type: "button", class: "comparison-toggle" });
    button.comparison = turn.comparison;
    button.setAttribute("aria-controls", "comparison-panel");
    button.onclick = () => showComparison(shownComparison === turn.comparison ? null : turn.comparison, true);
    syncComparisonButtons(button);
    bot.after(el("div", { class: "rate feed" }, button));
  }
  if (Array.isArray(turn.uiActions) && turn.uiActions.length) {
    const row = el("div", { class: "rate feed" },
      ...turn.uiActions.map((spec) => {
        const btn = el("button", { type: "button", text: spec.label || "이 조건 다시 보기" });
        btn.addEventListener("click", () => applyUiAction(spec, { fromClick: true }));
        return btn;
      }));
    bot.after(row);
  }
}

function loadSavedSession(id) {
  const sess = mainSessions.get(id);
  if (!sess) return;
  resetChatSurface();
  stopSnow();
  stopWordRoll();
  startChatNotices();
  sessionId = sess.id;
  activeSessionId = sess.id;
  needsHistoryRestore = true;
  mainSessions.setActiveId(sess.id);
  for (const turn of sess.turns || []) renderSavedTurn(turn);
  const log = $("log");
  log.scrollTop = log.scrollHeight;
  setSessDrawer(false);
  renderSessionList();
}

function saveCompletedTurn(turn) {
  if (!sessionsEnabled) return;
  const now = Date.now();
  const id = sessionId || activeSessionId || (globalThis.crypto?.randomUUID?.() || `sess-${now}-${Math.random().toString(36).slice(2, 8)}`);
  sessionId = id;
  activeSessionId = id;
  const existing = mainSessions.get(id);
  const sess = existing || {
    id,
    title: mainSessions.makeAutoTitle(turn.q),
    customTitle: false,
    createdAt: now,
    updatedAt: now,
    subtitle: "",
    turns: [],
  };
  sess.turns = [...(sess.turns || []), turn];
  sess.updatedAt = now;
  const lastMention = [...sess.turns].reverse().find((t) => t.mention)?.mention || "";
  sess.subtitle = lastMention ? `${lastMention} · ${sess.turns.length}턴` : `대화 ${sess.turns.length}턴`;
  mainSessions.save(sess);
  mainSessions.setActiveId(id);
  needsHistoryRestore = false;
  renderSessionList();
}
function appendChatMessage(node) {
  const log = $("log");
  if (log.childElementCount) {
    log.append(node);
    return;
  }
  const sub = $("chat-sub");
  stopSnow();
  stopWordRoll();
  gooMenu.close();
  startChatNotices();
  if (matchMedia("(prefers-reduced-motion: reduce)").matches || !chatAvatar?.animate) {
    log.append(node);
    sub.animate?.([{ opacity: 0 }, { opacity: 1 }], 150);
    return;
  }

  const start = chatAvatar.getBoundingClientRect();
  const form = $("chat-form"), formStart = form.getBoundingClientRect().top;
  const outgoing = [$("chat-greeting"), $("chat-word-roll"), $("chat-examples")].map((element) => {
    const { fontSize, lineHeight } = getComputedStyle(element);
    return { element, rect: element.getBoundingClientRect(), fontSize, lineHeight };
  });
  log.append(node);

  // 대화 레이아웃은 바로 적용하고, 아바타만 이전 위치와 크기에서 이동시킨다.
  const end = chatAvatar.getBoundingClientRect();
  chatAvatar.animate([
    { transform: `translate(${start.left - end.left}px, ${start.top - end.top}px) scale(${start.width / end.width})`, transformOrigin: "top left" },
    { transform: "none", transformOrigin: "top left" },
  ], { duration: 420, easing: "cubic-bezier(.25, .8, .25, 1)" });
  // 첫 화면처럼 입력창이 가운데에 있었으면 그 자리에서 아래로 내려온다
  const drop = formStart - form.getBoundingClientRect().top;
  if (Math.abs(drop) > 1) form.animate([{ translate: `0 ${drop}px` }, { translate: "0 0" }], { duration: 420, easing: "cubic-bezier(.25, .8, .25, 1)" });

  const chat = $("chat"), frame = chat.getBoundingClientRect();
  for (const { element, rect, fontSize, lineHeight } of outgoing) {
    element.inert = true;
    element.classList.add("leaving");
    Object.assign(element.style, {
      left: `${rect.left - frame.left - chat.clientLeft}px`,
      top: `${rect.top - frame.top - chat.clientTop}px`,
      width: `${rect.width}px`, fontSize, lineHeight,
    });
    const fade = element.animate([{ opacity: 1 }, { opacity: 0, translate: "0 6px" }],
                                 { duration: 180, easing: "ease-out", fill: "forwards" });
    const cleanup = () => {
      element.classList.remove("leaving");
      element.removeAttribute("style");
      element.inert = false;
      fade.cancel();
    };
    fade.finished.then(cleanup, cleanup);
  }
  sub.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, delay: 145, fill: "backwards" });
  log.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, delay: 155, fill: "backwards" });
}
const say = (who, text) => {
  const node = el("div", { class: "msg " + who, text });
  appendChatMessage(node);
  $("log").scrollTop = $("log").scrollHeight;
  return node;
};
// 질문을 채팅창 맨 위로 (LLM 서비스처럼): #log 아래 여백을 늘려 올릴 자리를 만들고, 답이 길어지는 만큼 여백을 줄인다
let pinned = null;
const PIN_GAP = 4; // 맨 위로 올린 질문과 채팅창 위 가장자리 사이
function fillPin() {
  const log = $("log");
  if (!pinned || !log.lastElementChild) return 0;
  const room = log.clientHeight - PIN_GAP - (log.lastElementChild.getBoundingClientRect().bottom - pinned.getBoundingClientRect().top); // 맨 아래로 내려도 질문이 위에서 PIN_GAP 아래에 오게
  log.style.paddingBottom = `${Math.max(12, room)}px`; // 12 = 원래 아래 여백
  return room;
}
// trace 상자가 접히는 등 질문 아래 높이가 줄면 여백이 모자라 질문이 아래로 밀린다: 다시 맞추고 질문을 맨 위로 되돌린다 (사용자가 직접 스크롤하기 전, 답이 아직 화면보다 짧을 때만)
let pinFree = false, pinReady = false; // pinReady: 올라가는 애니메이션이 끝난 뒤부터 되돌린다 (도중에 끼어들면 툭 튄다)
const holdPin = new ResizeObserver(() => {
  const log = $("log");
  if (!pinned || pinFree || !pinReady || fillPin() < 12) return;
  log.scrollTop += pinned.getBoundingClientRect().top - log.getBoundingClientRect().top - PIN_GAP;
});
$("log").addEventListener("wheel", () => { pinFree = true; }, { passive: true });
$("log").addEventListener("touchmove", () => { pinFree = true; }, { passive: true });
function pinQuestion(q, ...below) {
  const log = $("log");
  pinned = q;
  pinFree = false;
  pinReady = false;
  setTimeout(() => { pinReady = true; }, 700);
  holdPin.disconnect();
  below.forEach((e) => e && holdPin.observe(e));
  fillPin();
  log.scrollTo({ top: log.scrollTop + q.getBoundingClientRect().top - log.getBoundingClientRect().top - PIN_GAP,
                 behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}
const THINKING = "랭커 데이터를 살펴보고 있어요…";
const RECHECK = "더 정확하게 답하려고 수치를 다시 확인하고 있어요…";
// 오래 걸리면 도구별 문구 대신: 1분이 넘으면 둘 중 하나(질문마다 무작위), 1분 30초가 넘으면 마지막 문구
const LONG_WAIT = ["열심히 찾아보고 있어요…", "확실한 답을 찾고 있어요…"];
const ALMOST = "거의 다 찾아봤어요…";
// 모델이 도구를 부르면 기다리는 문구를 그 도구에 맞게 바꾼다 (a = 도구 인자)
const tc = (a) => (a.team_color ? a.team_color + " " : "");
const TOOL_STATUS = {
  escalate: () => "공개 웹에서 FC온라인 자료를 조사하고 있어요…",
  resolve_terms: () => "팀컬러·포지션 이름을 확인하고 있어요…",
  get_site_guide: () => "FCLM 사이트 안내를 확인하고 있어요…",
  get_shop_efficiency: (a) => a.budget ? `${Number(a.budget).toLocaleString()} ${a.category === "mileage" ? "MP" : "FC"} 예산에 맞는 상점 조합을 계산하고 있어요…` : "상점 패키지 효율과 기대 BP를 계산하고 있어요…",
  list_available_data: () => "수집된 데이터 범위를 확인하고 있어요…",
  list_formations: (a) => `${tc(a)}포메이션 사용률을 세고 있어요…`,
  search_players: () => "데이터센터에서 조건에 맞는 선수를 찾고 있어요…",
  get_card_reviews: (a) => `${a.season ? a.season + " " : ""}${a.player || "선수"} 후기를 모으고 있어요…`,
  get_official_info: (a) => (a.category === "훈련코치·특성" ? "포지션별 인기 훈련코치·특성을 확인하고 있어요…" : `넥슨 공식 ${a.category || "자료"}를 찾아보고 있어요…`),
  recommend_players: (a) => `${tc(a)}랭커들이 쓰는 선수를 추리고 있어요…`,
  recommend_squad: (a) => `${tc(a)}예산에 맞춰 스쿼드를 짜고 있어요…`,
  squad_candidates: (a) => `${tc(a)}자리별 후보와 기록을 모으고 있어요…`,
  check_squad: () => "고른 선수들의 급여·조건을 검사하고 있어요…",
  diagnose_team: (a) => `${tc(a)}랭커들과 팀을 자리별로 비교하고 있어요…`,
  show_squad: () => "스쿼드를 열고 있어요…",
  get_current_view: () => "지금 보고 계신 화면의 수치를 확인하고 있어요…",
  control_panel: (a) => a.action === "open_coach"
    ? `${a.nickname ? a.nickname + " " : ""}전적 화면을 열고 있어요…`
    : a.action === "open_distribution"
      ? "조건에 맞춰 랭커 분포 화면을 바꾸고 있어요…"
      : a.action === "start_tour"
        ? "둘러보기를 준비하고 있어요…"
        : a.action === "open_account"
          ? (a.sub_tab === "coach" ? "내 구단주명 설정을 열고 있어요…" : a.sub_tab === "prompt" ? "AI 맞춤 지침을 열고 있어요…" : "계정 창을 열고 있어요…")
          : a.action === "open_nav" && a.sub_tab === "meta"
            ? "오늘의 메타 탭을 열고 있어요…"
            : "요청하신 화면을 열고 있어요…",
  analyze_playstyle: () => "최근 경기 기록을 모아 플레이스타일을 분석하고 있어요…",
  compare_players: () => "두 선수의 카드와 랭커 기록을 비교하고 있어요…",
  get_player_detail: (a) => `${a.player || a.name ? (a.player || a.name) + " " : ""}선수 기록을 살펴보고 있어요…`,
  get_ranker_squad: (a) => `${a.rank ? a.rank + "위 " : a.nickname ? a.nickname + " " : ""}랭커 선발을 살펴보고 있어요…`,
  search_rankers: () => "상위 10,000명 랭킹에서 조건에 맞는 구단주를 찾고 있어요…",
  get_ranker_profile: (a) => `${a.nickname || (a.rank ? a.rank + "위" : "랭커")} 기록과 추이를 살펴보고 있어요…`,
  query_squads: () => "랭커 스쿼드를 조건대로 집계하고 있어요…",
  query_rankers: () => "상위 10,000명 랭킹을 집계하고 있어요…",
  get_formation_overview: (a) => `${a.formation || "포메이션"} 전적을 살펴보고 있어요…`,
  get_team_color_overview: (a) => `${a.team_color || "팀컬러"} 랭커들을 살펴보고 있어요…`,
  get_team_color_info: (a) => `${a.team_color || a.player || a.effect || ""} 팀컬러 정보를 찾고 있어요…`,
  get_meta_trends: () => "요즘 메타 흐름을 비교하고 있어요…",
  get_daily_chart: (a) => `${a.mode === "manager" ? "감독모드 " : ""}데일리 차트를 확인하고 있어요…`,
  check_numbers: () => RECHECK, // 답에 조회 결과에 없는 수치가 있어 고쳐 쓰는 중
};
// 명령어 상태 (새로고침하면 처음으로): model = 모델 선택창에서 고른 것 (새로고침 전까지), /trace = 사고과정 표시 (한 번 더 치면 끔)
let model = null, traceOn = true; // { key: "gpt" }, null이면 기본 (Standard). /trace는 기본으로 켬 (한 번 더 치면 끔, 새로고침하면 다시 켬)
// 선택창의 모델: key → [서버 mode, 보이는 이름]. 이름은 모델명 대신 Standard · Preview. 둘 다 생각 켬
const MODELS = { deepseek: ["deep_r", "Standard"], gpt: ["luna_r", "Preview"] }; // 선택창 순서
const DEFAULT_MODEL = "deepseek"; // 서버 mode auto가 답하는 모델 (선택창에 '기본' 표시)
const modelText = (m) => `model: ${MODELS[m.key][1]}`;
const modeOf = (m) => (m ? MODELS[m.key][0] : "auto"); // 서버에 보낼 mode
// 로그인 (auth.js): 서버가 로그인을 켜 두면 토큰을 Authorization으로 붙인다. 로그인 없이도 하루 체험(질문 5개·팀 불러오기)은 되고,
// 서버가 401을 주면(체험을 다 씀·회원 전용) 로그인 창을 띄운다
let beta = false;
const headers = () => ({ "Content-Type": "application/json", ...authHeader() });
function reportVisit(path, ref = "") {
  const norm = (path || "/").split("?")[0].split("#")[0].replace(/\/+$/, "") || "/";
  if (reportedVisits.has(norm)) return;
  reportedVisits.add(norm);
  fetch("/api/visit", { method: "POST", keepalive: true, headers: { ...headers(), ...adminHeader() }, body: JSON.stringify({ path: norm, ref }) }).catch(() => {}); // 방문 통계 (IP·UA는 서버가 해시로만)
}
function syncAccountUI() {
  const user = authUser();
  if (!user) setCustomPromptState({ text: "", main: true, squad_maker: true });
  const label = user ? user.name : "로그인";
  $("account-wrap").hidden = !beta;
  $("account-link").textContent = label;
  const mobileAcc = $("mobile-acc");
  if (mobileAcc) {
    mobileAcc.hidden = !beta;
    mobileAcc.setAttribute("aria-label", user ? `${label} 계정` : "로그인");
    const mLabel = $("mobile-acc-label");
    if (mLabel) mLabel.textContent = label;
  }
  sidebar?.setAccount(beta ? label : null);
}
// 계정 창: 로그아웃 상태면 안내 + 구글·카카오 버튼, 로그인 상태면 이름 + 로그아웃
function askLogin(note = "", checked = false) {
  const dialog = $("login-dialog");
  const user = authUser();
  if (user && !note) return openAccount(); // 로그인한 사람이 내 이름을 누르면 계정 창
  if (user && !checked) { // 로그인했는데 서버가 401로 거절 → 토큰을 새로 받아 본다 (리프레시도 거절되면 로그아웃돼 로그인 버튼이 보인다)
    recheckAuth().then((u) => { syncAccountUI(); askLogin(u ? "로그인을 다시 확인했어요. 한 번 더 시도해 주세요." : note, true); });
    return;
  }
  $("login-note").textContent = note;
  $("login-title").textContent = user ? `${user.name}님으로 로그인했어요` : "로그인";
  $("login-out").hidden = !!user;
  $("login-in").hidden = !user;
  $("login-logout").hidden = !user;
  if (dialog.open) return;
  dialog.showModal();
  const stop = $("login-dither").offsetWidth ? mountDither($("login-dither")) : () => {}; // 모바일은 그림 패널이 숨어 있어 안 돌린다
  dialog.addEventListener("close", stop, { once: true });
}
// 로그인한 뒤의 계정 창: 이름·이메일·로그인 방식, 오늘 남은 질문·저장된 대화 수, 대화 기록·AI 맞춤 지침·관리자 페이지, 로그아웃
const PROVIDER_NAME = { google: "Google", kakao: "카카오" };
let customPromptMax = 200;
let promptLoadSeq = 0;
let customPromptState = { text: "", main: true, squad_maker: true };
function setCustomPromptState(next) {
  customPromptState = {
    text: next?.text || "",
    main: next?.main !== false,
    squad_maker: next?.squad_maker !== false,
  };
  window.__fclmCustomPrompt = customPromptState;
  const sub = $("acc-prompt-sub");
  if (sub) {
    sub.textContent = customPromptState.text
      ? `적용 중 · ${customPromptState.text.slice(0, 22)}${customPromptState.text.length > 22 ? "…" : ""}`
      : "말투·선호 조건 설정";
  }
  const bar = $("chat-cp-bar");
  if (bar) bar.hidden = !(authUser() && customPromptState.text && customPromptState.main);
  window.dispatchEvent(new CustomEvent("fclm:custom-prompt", { detail: customPromptState }));
}
function syncPromptCount() {
  const input = $("acc-prompt-input"), count = $("acc-prompt-count");
  if (input && count) count.textContent = `${input.value.length} / ${customPromptMax}`;
}
function setPromptMsg(text = "", kind = "") {
  const elMsg = $("acc-prompt-msg");
  if (!elMsg) return;
  elMsg.textContent = text;
  elMsg.className = "acc-prompt-msg" + (kind ? ` is-${kind}` : "");
}
async function authedFetch(url, opts = {}) {
  let res = await fetch(url, { ...opts, headers: { ...opts.headers, ...authHeader() } });
  if (res.status === 401) {
    const user = await recheckAuth();
    if (user) res = await fetch(url, { ...opts, headers: { ...opts.headers, ...authHeader() } });
  }
  return res;
}
async function loadCustomPrompt({ quiet = false } = {}) {
  const seq = ++promptLoadSeq;
  const input = $("acc-prompt-input"), mainCb = $("acc-scope-main"), smCb = $("acc-scope-sm"), saveBtn = $("acc-prompt-save");
  if (!authUser()) {
    setCustomPromptState({ text: "", main: true, squad_maker: true });
    return;
  }
  if (!quiet && saveBtn) {
    saveBtn.disabled = true;
    setPromptMsg("불러오는 중…");
  }
  try {
    const res = await authedFetch("/api/account/custom-prompt");
    if (seq !== promptLoadSeq) return;
    if (res.status === 401) {
      setCustomPromptState({ text: "", main: true, squad_maker: true });
      if (!quiet) {
        if ($("account-dialog").open) $("account-dialog").close();
        askLogin("로그인이 만료됐어요. 다시 로그인해 주세요.");
      }
      return;
    }
    if (!res.ok) throw new Error("load failed");
    const d = await res.json();
    if (seq !== promptLoadSeq) return;
    if (typeof d.max_length === "number" && d.max_length > 0) {
      customPromptMax = d.max_length;
      if (input) input.maxLength = customPromptMax;
    }
    const next = { text: d.text || "", main: d.main !== false, squad_maker: d.squad_maker !== false };
    setCustomPromptState(next);
    if (input) input.value = next.text;
    if (mainCb) mainCb.checked = next.main;
    if (smCb) smCb.checked = next.squad_maker;
    syncPromptCount();
    if (!quiet) setPromptMsg("");
  } catch {
    if (!quiet && seq === promptLoadSeq) setPromptMsg("맞춤 지침을 불러오지 못했어요.", "err");
  } finally {
    if (!quiet && seq === promptLoadSeq && saveBtn) saveBtn.disabled = false;
  }
}
async function saveCustomPrompt() {
  const input = $("acc-prompt-input"), mainCb = $("acc-scope-main"), smCb = $("acc-scope-sm"), saveBtn = $("acc-prompt-save");
  if (!input || !mainCb || !smCb || !saveBtn) return;
  const text = input.value.replace(/\r\n?/g, "\n").trim();
  const main = mainCb.checked, squad_maker = smCb.checked;
  saveBtn.disabled = true;
  saveBtn.ariaBusy = "true";
  $("acc-prompt-box").classList.remove("err");
  const isScopeOnly = !!text && text === customPromptState.text;
  setPromptMsg(text && !isScopeOnly ? "안전성 검토 중…" : "저장 중…");
  try {
    const res = await authedFetch("/api/account/custom-prompt", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, main, squad_maker }),
    });
    if (res.status === 401) {
      setCustomPromptState({ text: "", main: true, squad_maker: true });
      if ($("account-dialog").open) $("account-dialog").close();
      askLogin("로그인이 만료됐어요. 다시 로그인해 주세요.");
      return;
    }
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      setPromptMsg(d.detail || "저장하지 못했어요. 잠시 후 다시 시도해 주세요.", "err");
      $("acc-prompt-box").classList.add("err");
      return;
    }
    const next = { text: d.text || "", main: d.main !== false, squad_maker: d.squad_maker !== false };
    setCustomPromptState(next);
    input.value = next.text;
    mainCb.checked = next.main;
    smCb.checked = next.squad_maker;
    syncPromptCount();
    if (!input.value) setPromptMsg("맞춤 지침을 비웠어요.", "ok");
    else if (!mainCb.checked && !smCb.checked) setPromptMsg("저장했어요. (적용 범위가 모두 꺼져 있어 지금은 사용되지 않아요)", "ok");
    else {
      setPromptMsg("");
      showAccDone("acc-prompt-dialog", "저장했어요");
    }
  } catch {
    setPromptMsg("네트워크 오류로 저장하지 못했어요.", "err");
    $("acc-prompt-box").classList.add("err");
  } finally {
    saveBtn.disabled = false;
    saveBtn.ariaBusy = "false";
  }
}
// 저장이 끝나면 창 자체가 작은 초록 알약으로 줄어들며 알려 주고, 읽을 만큼 뒤에 닫는다
let accCloseTimer = 0;
function closeAccDialogAfterSave(id, delay = 1600) {
  clearTimeout(accCloseTimer);
  accCloseTimer = setTimeout(() => $(id)?.close(), delay);
}
const accDone = Object.fromEntries(["acc-coach-dialog", "acc-prompt-dialog"].map((id) => [id, mountDone($(id))]));
function showAccDone(id, message) {
  const dlg = $(id);
  dlg.style.width = `${dlg.offsetWidth}px`;
  dlg.style.height = `${dlg.offsetHeight}px`;
  accDone[id](message);
  const width = Math.min(innerWidth - 32, dlg.querySelector(":scope > .spring-done span").scrollWidth + 92); // 글자 + 체크·간격·양옆 여백
  dlg.classList.add("ok");
  void dlg.offsetWidth;
  dlg.style.width = `${width}px`;
  dlg.style.height = "60px";
  closeAccDialogAfterSave(id);
}
const coachInput = mountSpringInput($("acc-coach-input"), { busyLabel: "구단주명을 저장하는 중" });
function setCoachValue(v) { $("acc-coach-input").value = v; coachInput.refresh(); }
const LOCAL_COACH_KEY = "fclm-local-coach-nickname";
let myCoachNickname = "";
let coachNickLoaded = false;
let coachNickPromise = null;
let coachHighlightTimer = 0;

function setCoachMsg(text = "", kind = "") {
  const elMsg = $("acc-coach-msg");
  if (!elMsg) return;
  elMsg.textContent = text;
  elMsg.className = "acc-prompt-msg" + (kind ? ` is-${kind}` : "");
}
function setCoachNicknameState(nick) {
  myCoachNickname = String(nick || "").trim().replace(/^@+/, "");
  window.__fclmCoachNickname = myCoachNickname;
  const sub = $("acc-coach-sub");
  if (sub) sub.textContent = myCoachNickname ? `등록됨 · ${myCoachNickname}` : "미등록 · 내 스쿼드 바로 불러오기";
  const input = $("acc-coach-input");
  if (input && document.activeElement !== input) setCoachValue(myCoachNickname);
  window.dispatchEvent(new CustomEvent("fclm:coach-nickname", { detail: myCoachNickname }));
}
async function loadCoachNickname({ quiet = false } = {}) {
  const saveBtn = $("acc-coach-save"), input = $("acc-coach-input");
  if (!beta) {
    let saved = "";
    try { saved = localStorage.getItem(LOCAL_COACH_KEY) || ""; } catch {}
    setCoachNicknameState(saved);
    coachNickLoaded = true;
    if (input) setCoachValue(myCoachNickname);
    if (!quiet) setCoachMsg("");
    return myCoachNickname;
  }
  if (!authUser()) {
    setCoachNicknameState("");
    coachNickLoaded = false;
    return "";
  }
  if (!quiet && saveBtn) { saveBtn.disabled = true; setCoachMsg("불러오는 중…"); }
  coachNickPromise = (async () => {
    try {
      const res = await authedFetch("/api/account/coach-nickname");
      if (res.status === 401) return "";
      if (!res.ok) throw new Error("load failed");
      const d = await res.json();
      setCoachNicknameState(d.coach_nickname || "");
      coachNickLoaded = true;
      if (input) setCoachValue(myCoachNickname);
      if (!quiet) setCoachMsg("");
      return myCoachNickname;
    } catch {
      if (!quiet) setCoachMsg("구단주명을 불러오지 못했어요.", "err");
      return myCoachNickname;
    } finally {
      if (!quiet && saveBtn) saveBtn.disabled = false;
    }
  })();
  return coachNickPromise;
}
function coachSaved() {
  coachNickLoaded = true;
  $("acc-coach-box")?.classList.remove("is-highlight");
  if (!myCoachNickname) {
    setCoachMsg("구단주명을 비웠어요.", "ok");
    return closeAccDialogAfterSave("acc-coach-dialog", 340);
  }
  setCoachMsg("");
  showAccDone("acc-coach-dialog", `${myCoachNickname} 구단주님 반가워요!`);
}
async function saveCoachNickname() {
  const input = $("acc-coach-input"), saveBtn = $("acc-coach-save");
  if (!input || !saveBtn) return;
  const cleaned = input.value.trim().replace(/^@+/, "").trim();
  if (cleaned.length > 30) {
    setCoachMsg("구단주명은 30자 이하로 입력해 주세요.", "err");
    coachInput.error();
    return;
  }
  if (!beta) {
    try { cleaned ? localStorage.setItem(LOCAL_COACH_KEY, cleaned) : localStorage.removeItem(LOCAL_COACH_KEY); } catch {}
    setCoachNicknameState(cleaned);
    setCoachValue(cleaned);
    coachSaved();
    return;
  }
  if (!authUser()) {
    if ($("account-dialog").open) $("account-dialog").close();
    askLogin("구단주명 저장은 로그인하면 쓸 수 있어요.");
    return;
  }
  saveBtn.disabled = true;
  coachInput.loading(true);
  setCoachMsg("저장 중…");
  try {
    const res = await authedFetch("/api/account/coach-nickname", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nickname: cleaned }),
    });
    if (res.status === 401) {
      if ($("account-dialog").open) $("account-dialog").close();
      askLogin("로그인이 만료됐어요. 다시 로그인해 주세요.");
      return;
    }
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      setCoachMsg(d.detail || "구단주명을 저장하지 못했어요.", "err");
      coachInput.error();
      return;
    }
    setCoachNicknameState(d.coach_nickname || "");
    setCoachValue(myCoachNickname);
    coachSaved();
  } catch {
    setCoachMsg("네트워크 오류로 저장하지 못했어요.", "err");
    coachInput.error();
  } finally {
    saveBtn.disabled = false;
    coachInput.loading(false);
  }
}
let guideSeq = 0;
const guideTimers = [];
function cancelGuideFlow() {
  guideSeq++;
  while (guideTimers.length) clearTimeout(guideTimers.pop());
  $("mobile-acc")?.classList.remove("is-guided");
  $("acc-coach-open")?.classList.remove("is-guided");
}
function closeAccSubDialogs() {
  const cDlg = $("acc-coach-dialog"), pDlg = $("acc-prompt-dialog");
  if (cDlg?.open) cDlg.close();
  if (pDlg?.open) pDlg.close();
}
function openAccSubDialog(kind, { guide = false } = {}) {
  cancelGuideFlow();
  const dlg = $(kind === "coach" ? "acc-coach-dialog" : "acc-prompt-dialog");
  const other = $(kind === "coach" ? "acc-prompt-dialog" : "acc-coach-dialog");
  if (other?.open) other.close();
  if (!dlg) return;
  clearTimeout(accCloseTimer);
  dlg.classList.remove("ok");
  dlg.style.width = dlg.style.height = "";
  if (kind === "coach") {
    if (!coachNickLoaded && (authUser() || !beta)) loadCoachNickname({ quiet: guide });
    else {
      setCoachValue(myCoachNickname);
      if (!guide) setCoachMsg("");
    }
    if (!dlg.open) dlg.showModal();
    coachInput.reset();
    requestAnimationFrame(() => {
      const box = $("acc-coach-box"), input = $("acc-coach-input");
      if (guide) {
        if (box) {
          box.classList.remove("is-highlight");
          void box.offsetWidth;
          box.classList.add("is-highlight");
          clearTimeout(coachHighlightTimer);
          coachHighlightTimer = setTimeout(() => box.classList.remove("is-highlight"), 2400);
        }
        setCoachMsg("먼저 내 구단주명을 입력하고 저장해 주세요.", "guide");
      }
      input?.focus({ preventScroll: true });
    });
  } else {
    if (authUser()) loadCustomPrompt();
    $("acc-prompt-box").classList.remove("err");
    syncPromptCount();
    if (!dlg.open) dlg.showModal();
    requestAnimationFrame(() => $("acc-prompt-input")?.focus({ preventScroll: true }));
  }
}
function openAccount({ focusPrompt = false, focusCoach = false } = {}) {
  const dialog = $("account-dialog"), user = authUser();
  if (!user && beta) return askLogin(focusCoach ? "나의 스쿼드 가져오기는 로그인 후 구단주명을 등록하면 쓸 수 있어요." : "");
  if (user) {
    $("acc-name").textContent = user.name;
    $("acc-email").textContent = user.email && user.email !== user.name ? user.email : "";
    const prov = $("acc-provider");
    prov.textContent = PROVIDER_NAME[user.provider] ? `${PROVIDER_NAME[user.provider]} 로그인` : "";
    prov.classList.toggle("kakao", user.provider === "kakao");
    const since = user.since && new Date(user.since);
    $("acc-since").textContent = since && !isNaN(since) ? `${since.getFullYear()}년 ${since.getMonth() + 1}월부터 함께했어요` : "";
    $("acc-saved").innerHTML = `${mainSessions.list().length}<small> 개</small>`;
    $("acc-left").textContent = "–";
    $("acc-reset").textContent = "";
    $("acc-logout").hidden = false;
    fetch("/api/account", { headers: authHeader() }).then((r) => {
      if (r.status === 401) {
        if (dialog.open) dialog.close();
        askLogin("로그인이 만료됐어요. 다시 로그인해 주세요.");
        return null;
      }
      return r.ok ? r.json() : null;
    }).then((d) => {
      if (!d) return;
      $("acc-plan").textContent = (d.plan || "free").toUpperCase();
      $("acc-left").innerHTML = d.questions_left == null ? "무제한" : `${d.questions_left}<small> / ${d.per_day}회</small>`;
      if (d.questions_left != null) $("acc-reset").textContent = untilKstMidnight();
      $("acc-admin-badge").hidden = !d.admin;
      $("acc-admin").hidden = !d.admin;
      if (typeof d.coach_nickname === "string") {
        setCoachNicknameState(d.coach_nickname);
        coachNickLoaded = true;
      }
    }).catch(() => {});
    loadCustomPrompt({ quiet: true });
    loadCoachNickname({ quiet: true });
  } else {
    $("acc-name").textContent = "게스트";
    $("acc-email").textContent = "로컬 환경 설정";
    $("acc-provider").textContent = "";
    $("acc-since").textContent = "";
    $("acc-saved").innerHTML = `${mainSessions.list().length}<small> 개</small>`;
    $("acc-plan").textContent = "LOCAL";
    $("acc-left").textContent = "–";
    $("acc-reset").textContent = "";
    $("acc-admin-badge").hidden = true;
    $("acc-admin").hidden = true;
    $("acc-logout").hidden = true;
    loadCoachNickname({ quiet: true });
  }
  if (!dialog.open) dialog.showModal();
  if (focusCoach) {
    requestAnimationFrame(() => openAccSubDialog("coach", { guide: true }));
  } else if (focusPrompt) {
    requestAnimationFrame(() => openAccSubDialog("prompt"));
  }
}
function guideToCoachNickname() {
  if (beta && !authUser()) {
    askLogin("나의 스쿼드 가져오기는 로그인 후 마이페이지에 구단주명을 등록하면 쓸 수 있어요.");
    return;
  }
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    openAccount({ focusCoach: true });
    return;
  }
  cancelGuideFlow();
  const seq = guideSeq;
  const desktop = matchMedia("(min-width: 861px)").matches;
  const later = (ms, fn) => {
    guideTimers.push(setTimeout(() => { if (seq === guideSeq) fn(); }, ms));
  };
  if (desktop) {
    sidebar?.open();
    later(150, () => sidebar?.pulseAccount(240));
  } else {
    const mAcc = $("mobile-acc");
    if (mAcc) {
      mAcc.classList.remove("is-guided");
      void mAcc.offsetWidth;
      mAcc.classList.add("is-guided");
      later(280, () => mAcc.classList.remove("is-guided"));
    }
  }
  later(310, () => {
    openAccount();
    if (desktop) sidebar?.close();
  });
  later(470, () => {
    if (!$("account-dialog").open) return;
    const btn = $("acc-coach-open");
    if (btn) {
      btn.classList.remove("is-guided");
      void btn.offsetWidth;
      btn.classList.add("is-guided");
      later(240, () => btn.classList.remove("is-guided"));
    }
  });
  later(640, () => {
    if (!$("account-dialog").open || $("acc-coach-dialog")?.open) return;
    openAccSubDialog("coach", { guide: true });
  });
}
// 하루 질문 수는 한국 시간 자정에 다시 채워진다 → "6시간 뒤 초기화" / "40분 뒤 초기화"
function untilKstMidnight() {
  const day = 86_400_000, kst = (Date.now() + 9 * 3_600_000) % day, left = day - kst;
  return left >= 3_600_000 ? `${Math.floor(left / 3_600_000)}시간 뒤 초기화` : `${Math.max(1, Math.ceil(left / 60_000))}분 뒤 초기화`;
}
$("acc-close").addEventListener("click", () => $("account-dialog").close());
$("account-dialog").addEventListener("close", () => { cancelGuideFlow(); closeAccSubDialogs(); });
$("account-dialog").addEventListener("click", (ev) => { if (ev.target === ev.currentTarget) ev.currentTarget.close(); }); // 바깥(배경) 누르면 닫기
$("acc-coach-open")?.addEventListener("click", () => openAccSubDialog("coach"));
$("acc-prompt-open")?.addEventListener("click", () => openAccSubDialog("prompt"));
$("acc-coach-close")?.addEventListener("click", () => $("acc-coach-dialog")?.close());
$("acc-prompt-close")?.addEventListener("click", () => $("acc-prompt-dialog")?.close());
for (const id of ["acc-coach-dialog", "acc-prompt-dialog"]) $(id).addEventListener("close", () => clearTimeout(accCloseTimer));
$("acc-coach-dialog")?.addEventListener("click", (ev) => { if (ev.target === ev.currentTarget) ev.currentTarget.close(); });
$("acc-prompt-dialog")?.addEventListener("click", (ev) => { if (ev.target === ev.currentTarget) ev.currentTarget.close(); });
$("acc-logout").addEventListener("click", () => logout());
$("acc-prompt-input")?.addEventListener("input", () => { syncPromptCount(); setPromptMsg(""); $("acc-prompt-box").classList.remove("err"); });
$("acc-scope-main")?.addEventListener("change", () => setPromptMsg(""));
$("acc-scope-sm")?.addEventListener("change", () => setPromptMsg(""));
$("acc-prompt-save")?.addEventListener("click", () => saveCustomPrompt());
$("acc-coach-save")?.addEventListener("click", () => saveCoachNickname());
$("acc-coach-input")?.addEventListener("input", () => setCoachMsg(""));
$("acc-coach-input")?.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter" && !ev.isComposing) { ev.preventDefault(); saveCoachNickname(); }
});
$("chat-cp-pill")?.addEventListener("click", () => openAccount({ focusPrompt: true }));
window.addEventListener("fclm:open-account-prompt", () => openAccount({ focusPrompt: true }));
window.addEventListener("fclm:open-account-coach", () => guideToCoachNickname());
$("acc-history").addEventListener("click", () => {
  $("account-dialog").close();
  setNavView("home");
  setSessDrawer(true);
});
$("login-cancel").addEventListener("click", () => $("login-dialog").close());
$("login-logout").addEventListener("click", () => logout());
for (const b of document.querySelectorAll("[data-login]")) b.addEventListener("click", () => login(b.dataset.login));
$("account-link").addEventListener("click", (ev) => { ev.preventDefault(); askLogin(); });
$("mobile-acc")?.addEventListener("click", () => askLogin());
const authReady = initAuth().then((b) => {
  beta = !!b.login;
  mainSessions = sessionStore();
  syncAccountUI();
  if (squadMakerPromise) {
    squadMakerPromise.then((m) => m.onAuthReady?.()).catch(() => {});
  }
  reportVisit(location.pathname, document.referrer);
  if (b.loginError) askLogin(b.loginError, true); // 로그인 실패 안내 (예전 로그인은 그대로)
  if (beta && authUser()) {
    loadCustomPrompt({ quiet: true });
    loadCoachNickname({ quiet: true });
  } else if (!beta) {
    loadCoachNickname({ quiet: true });
  }
  if (beta && !authUser()) { // 로그인 전용 기능의 입구를 보여 준다 (누르면 로그인 창)
    refreshScreenshotMenus();
    $("chat-sess-bar").hidden = false;
    $("chat").classList.add("has-sessions");
  }
});
// 답을 기다리는 동안 보내기 버튼은 정지 버튼이 되고, 누르면 그 요청을 취소한다
let inflight = null;
let chatAvatar = null; // 제목의 봇 아바타: 답을 만드는 동안 '작업 중' 동작
function updateSendButton() {
  $("send").disabled = !inflight && !$("msg").value.trim();
}
function setBusy(ctrl) {
  inflight = ctrl;
  chatAvatar?.setWorking(!!ctrl);
  setHint("");
  beam.set(!!ctrl);
  $("send").type = ctrl ? "button" : "submit";
  $("send").toggleAttribute("data-busy", !!ctrl); // 위쪽 화살표 ↔ 정지 사각형
  $("send").setAttribute("aria-label", ctrl ? "답 멈추기" : "보내기");
  updateSendButton();
}
$("send").addEventListener("click", (ev) => {
  if (!inflight) return;
  ev.preventDefault(); // 취소하면 버튼이 곧바로 '보내기'로 돌아오므로, 이 클릭이 폼 제출까지 되지 않게 막는다
  inflight.abort();
});
// 반짝이는 문구. 새로 만들어도 빛이 지나가는 위치가 처음으로 튀지 않게 같은 시계에 맞춘다
const shimmer = (text, cls = "") => {
  const node = el("span", { class: ("shimmer " + cls).trim(), text });
  node.style.animationDelay = `${-(performance.now() % 2200)}ms, 0s`;
  return node;
};
// 답을 기다리는 말풍선: 오브 + "랭커 데이터를 살펴보고 있어요…". 멈추는 함수를 돌려준다
function thinking(bubble) {
  bubble.className = "msg bot pending";
  bubble.title = "답을 만드는 동안 왼쪽 포메이션을 둘러보세요";
  return orbStatus(bubble);
}
function orbStatus(box) {
  const canvas = el("canvas", { ariaHidden: "true" });
  box.replaceChildren(canvas, el("span", { class: "status" }, shimmer(THINKING)));
  return mountOrb(canvas, "connecting", 20);
}
// 서버는 답을 몇 단어씩 묶어 보낸다(/api/chat, 한 줄에 JSON 이벤트 하나). 받은 글은 프레임마다 몇 글자씩 풀어 그린다
async function send(text) {
  if (inflight) return;
  stopSnow();
  const ctrl = new AbortController();
  setBusy(ctrl);
  document.querySelector("#log .quiz:not(.leaving)")?.remove(); // 카드에서 보낸 것이면 카드가 스스로 접히며 사라진다
  const activeTag = viewTag;
  const activeVc = activeTag ? (({ tagLabel, ...rest }) => rest)(activeTag) : null;
  const activePlayers = playerTags.map(({ _key, label, ...rest }) => rest);
  const activePlayerTags = [...playerTags];
  const activeTeam = team ? { mention: team.mention, view: team.view || null } : null;
  const restorePayload = sessionsEnabled && needsHistoryRestore && activeSessionId
    ? (() => {
        const saved = mainSessions.get(activeSessionId);
        const h = mainSessions.buildRestoreHistory(saved);
        return h.length ? h : null;
      })()
    : null;
  const question = mention(say("me", text), activeTag, activePlayerTags);
  const used = model, mode = modeOf(used); // 답 도중에 모델을 바꿔도 이 답의 표시는 그대로
  const trace = traceOn ? traceBox() : null;
  if (trace) $("log").append(trace.element);
  const bubble = el("div");
  $("log").append(bubble);
  pinQuestion(question, trace?.element, bubble);
  // /trace를 켜면 오브와 기다리는 문구는 말풍선 대신 trace 머리줄에 (답이 다 써질 때까지)
  const head = trace?.head, stopHead = head && orbStatus(head);
  const wait = () => head ? (bubble.className = "", bubble.replaceChildren(), () => {}) : thinking(bubble);
  let traceOutcome = "error", refused = false; // refused: 로그인·횟수 제한처럼 다시 보내도 같은 답인 거절
  const finishTrace = () => { stopHead?.(); trace?.finish(ctrl.signal.aborted ? "cancelled" : traceOutcome); };
  let stopOrb = wait(), answer = "", shown = 0, frame = 0, answerId = null, squad = false, built = null, mine = null;
  const views = new Map();
  const uiActions = [];
  let deferredModalAction = null;
  let comparison = null;
  const links = new Set(), reviewSources = new Set(); // 후기 출처는 작업 과정에서만 연다
  let expectedPanel = shownSquad;
  const draw = () => {
    shown = Math.min(answer.length, shown + Math.max(2, Math.ceil((answer.length - shown) / 12))); // 밀리면 빨리 따라잡는다
    const log = $("log"), stick = log.scrollHeight - log.scrollTop - log.clientHeight < 40; // 위로 올려 읽는 중이면 끌어내리지 않는다
    renderMarkdown(bubble, splitNext(splitChoices(answer.slice(0, shown))[0])[0], links, reviewSources);
    // 답이 아직 화면보다 짧으면(여백이 남으면) 질문 고정은 holdPin이 맡는다 — 여기서 맨 아래로 내리면 둘이 몇 px씩 서로 당겨 화면이 떨린다
    const fits = fillPin() > 12;
    if (!stick) $("jump").hidden = false;
    else if (!fits) log.scrollTop = log.scrollHeight;
    frame = shown < answer.length ? requestAnimationFrame(draw) : 0;
    if (!frame && !inflight) { $("jump").hidden = true; finishTrace(); } // 답이 다 써지면 '…'를 지운다
  };
  // 기다리는 문구: 도구에 맞는 문구, 1분·1분 30초가 넘으면 오래 걸린다는 안내 (수치 재검토 안내는 그대로)
  const started = performance.now(), longWait = LONG_WAIT[Math.floor(Math.random() * LONG_WAIT.length)];
  let waitLine = THINKING;
  const status = (line) => {
    waitLine = line;
    const waited = (performance.now() - started) / 1000;
    const text = line === RECHECK ? line : waited >= 90 ? ALMOST : waited >= 60 ? longWait : line;
    const box = (head || bubble).querySelector(".status"), node = box?.lastElementChild; // 답이 나오기 시작했으면 없다
    if (!node || node.textContent === text) return;
    node.className = "shimmer out"; // 이전 문구는 흐려지며 사라지고 새 문구가 떠오른다
    node.ariaHidden = "true";
    node.addEventListener("animationend", (e) => e.animationName === "status-out" && node.remove());
    box.append(shimmer(text, "fresh"));
  };
  const timers = [60, 90].map((sec) => setTimeout(() => status(waitLine), sec * 1000));
  const grow = (piece) => {
    if (stopOrb) { stopOrb(); stopOrb = null; bubble.className = "msg bot arrive"; bubble.removeAttribute("title"); bubble.replaceChildren(); }
    answer += piece;
    if (!frame) frame = requestAnimationFrame(draw);
  };
  try {
    const chatHeaders = headers();
    recordFeature("main_chat");
    const res = await fetch("/api/chat", { method: "POST", headers: chatHeaders, signal: ctrl.signal,
                                           body: JSON.stringify({
                                             message: text,
                                             session_id: sessionId,
                                             visible_squad: shownSquad?.ref,
                                             ...(activeVc ? { view_context: activeVc } : {}),
                                             ...(activePlayers.length ? { selected_players: activePlayers } : {}),
                                             ...(restorePayload ? { restore_history: restorePayload } : {}),
                                             mode,
                                             trace: !!trace,
                                           }) });
    if (!res.ok) throw await failure(res);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let rest = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const lines = (rest + value).split("\n");
      rest = lines.pop();
      for (const line of lines) {
        const ev = JSON.parse(line);
        if (trace && ev.type === "trace") trace.event(ev); // 서버가 보낸 도구 호출·결과 확인 줄만
        // 왼쪽 스쿼드 칸: 스쿼드 도구가 돌기 시작하면 빈 경기장부터 열고, 짤 때마다 선수를 채운다
        // (사용자가 닫았거나 다른 스쿼드를 보는 중이면 그대로 둔다)
        const ours = shownSquad === (mine || expectedPanel);
        if (ev.type === "tool" && SQUAD_STEPS.includes(ev.name) && ours) {
          chatAvatar?.lookAt($("squad-panel")); // 스쿼드를 짜는 동안 아바타가 스쿼드 칸을 본다 (답이 끝날 때까지)
          if (!mine) {
            // 이미 짠 스쿼드가 열려 있으면 그걸 고쳐 짠다 (바뀐 선수만 교체). 아니면 빈 경기장부터
            if (shownSquad?.players.length) mine = shownSquad, squadStatus(TOOL_STATUS[ev.name](ev.args || {}));
            else showSquad(mine = { players: [] }, { status: TOOL_STATUS[ev.name](ev.args || {}) });
            // 왼쪽에서 어딜 보고 있었든 스쿼드 칸을 화면 가운데로 (모바일은 칸이 챗봇 아래라 답을 읽던 자리를 지킨다)
            scrollToSquad();
          }
          else squadStatus(TOOL_STATUS[ev.name](ev.args || {}));
        }
        if (ev.type === "squad" && ev.open != null) {
          views.set(ev.ref, ev);
          if (ev.open && ours) {
            openSquad(ev);
            expectedPanel = ev;
            mine = null;
          }
        } else if (ev.type === "squad") {
          if (ours) showSquad(ev, { status: "스쿼드를 다듬고 있어요…", prev: mine });
          mine = built = ev;
        }
        if (ev.type === "comparison") {
          comparison = ev;
          showComparison(ev);
          chatAvatar?.lookAt($("comparison-panel"));
        }
        if (ev.type === "ui_action") {
          const { type: _t, coach_data: _cd, ...cleanSpec } = ev;
          const sig = JSON.stringify([cleanSpec.action, cleanSpec.mode, cleanSpec.nickname, cleanSpec.dist_mode, cleanSpec.sv_min, cleanSpec.sv_max, cleanSpec.selected, cleanSpec.highlight, cleanSpec.nav, cleanSpec.sub_tab, cleanSpec.shop_category, cleanSpec.shop_budget, cleanSpec.shop_style, cleanSpec.shop_risk]);
          if (!uiActions.some((u) => u.sig === sig)) uiActions.push({ sig, spec: cleanSpec });
          const isModal = cleanSpec.action === "start_tour" || cleanSpec.action === "open_account";
          if (ev.auto_open) {
            if (isModal) deferredModalAction = cleanSpec;
            else if (!NARROW.matches) {
              const overlay = !!(built || mine || comparison || views.size);
              applyUiAction(ev, { keepOverlay: overlay });
              if (!overlay) requestAnimationFrame(() => alignToChat(ev)); // 질문이 연 왼쪽 패널의 위를 챗봇 칸 위와 맞춘다 (스쿼드 칸처럼)
            }
          }
        }
        if (ev.type === "delta" && !answer && mine && shownSquad === mine) squadStatus("설명을 쓰고 있어요…", false);
        if (ev.type === "links") {
          for (const url of ev.urls) links.add(url);
          if (ev.review_source) reviewSources.add(ev.review_source);
        }
        if (ev.type === "start") sessionId = ev.session_id ?? sessionId;
        else if (ev.type === "done") { answerId = ev.id || null; squad = !!ev.squad; traceOutcome = ev.error ? "error" : "done"; } // 끝까지 받은 답에만 온다 (좋아요·아쉬워요가 이 id로 간다)
        else if (ev.type === "delta") { trace?.writing(); grow(ev.text); }
        else if (ev.type === "tool" && stopOrb) status(TOOL_STATUS[ev.name]?.(ev.args || {}) || THINKING); // 기다리는 중이면 문구를 그 도구에 맞게
        else if (ev.type === "reset" && !stopOrb) { // 도구를 부르기 전에 쓴 글 → 지우고 다시 기다린다
          cancelAnimationFrame(frame);
          answer = "", shown = 0, frame = 0;
          stopOrb = wait();
          status(THINKING); // 1분이 넘었으면 오래 걸린다는 안내로
        }
      }
    }
  } catch (e) {
    traceOutcome = "error";
    refused = e.status >= 400 && e.status < 500;
    // 질문 수 제한(429)은 안내 문구 그대로, 그 밖의 실패는 "오류:"를 붙여 보여 준다
    if (!ctrl.signal.aborted) grow((answer ? "\n\n" : "") + (e.status ? e.message : "연결이 끊겨 답을 받지 못했어요. 잠깐 뒤에 다시 물어봐 주세요.")); // 서버 실패는 failure()의 안내문 그대로
    if (e.status === 401 && beta) { if (!$("msg").value) $("msg").value = text; askLogin(e.message); } // 거절당한 질문 글은 입력창에 되돌려 둔다
  }
  timers.forEach(clearTimeout);
  setBusy(null);
  if (traceOutcome === "done" && !ctrl.signal.aborted) chatAvatar?.smile(); // 답을 끝까지 받았으면 아바타가 웃는다
  else if (!ctrl.signal.aborted) chatAvatar?.sad(); // 오류로 끝났으면 시무룩 (사용자가 멈춘 건 빼고)
  if (!frame) $("jump").hidden = true;
  if (mine && shownSquad === mine) built || mine.players.length ? squadStatus(null) : showSquad(null); // 다 짰거나 원래 있던 스쿼드면 진행 문구만 떼고, 빈 칸이면 닫는다
  if (ctrl.signal.aborted && !answer) {
    stopOrb();
    bubble.removeAttribute("title");
    bubble.className = "msg bot cancelled";
    bubble.textContent = "답을 멈췄어요.";
    finishTrace();
    return;
  }
  if (ctrl.signal.aborted) grow("\n\n*(여기서 멈췄어요)*");
  else if (!answer) grow("답을 받지 못했어요. 다시 물어봐 주세요.");
  const [body, choices] = splitChoices(answer);
  const next = !ctrl.signal.aborted && splitNext(body)[1];
  if (next) setHint(next, true);
  if (used) bubble.after(el("div", { class: "applied", text: modelText(used) }));
  if (answerId && !ctrl.signal.aborted && Math.random() < RATE_CHANCE) bubble.after(rateRow(answerId));
  if (answerId && !ctrl.signal.aborted && (squad || views.size)) {
    if (squad && built) views.delete(built.ref);
    bubble.after(feedRow(squad ? built : null, views.values()));
  }
  if (comparison && !ctrl.signal.aborted) {
    const button = el("button", { type: "button", class: "comparison-toggle" });
    button.comparison = comparison;
    button.setAttribute("aria-controls", "comparison-panel");
    button.onclick = () => showComparison(shownComparison === comparison ? null : comparison, true);
    syncComparisonButtons(button);
    bubble.after(el("div", { class: "rate feed" }, button));
  }
  if (uiActions.length && !ctrl.signal.aborted) {
    const row = el("div", { class: "rate feed" },
      ...uiActions.map(({ spec }) => {
        const btn = el("button", { type: "button", text: spec.label || "이 조건 다시 보기" });
        btn.addEventListener("click", () => applyUiAction(spec, { fromClick: true }));
        return btn;
      }));
    bubble.after(row);
  }
  if (deferredModalAction && !ctrl.signal.aborted) {
    const modalAct = deferredModalAction;
    setTimeout(() => applyUiAction(modalAct), 260);
  }
  if (choices && !ctrl.signal.aborted) bubble.after(choiceRow(choices));
  if (traceOutcome !== "done" && !refused && !ctrl.signal.aborted) bubble.after(retryRow(() => send(text)));
  if (!ctrl.signal.aborted && answer && sessionsEnabled) {
    saveCompletedTurn({
      q: text,
      a: splitNext(body)[0].trim(),
      ts: Date.now(),
      ...(activeTeam?.mention ? { mention: activeTeam.mention } : {}),
      ...(activeTeam?.view ? { teamView: activeTeam.view } : {}),
      ...(activeTag?.tagLabel ? { viewLabel: activeTag.tagLabel } : {}),
      ...(activePlayerTags.length ? {
        players: activePlayerTags.map((p) => ({
          label: p.label,
          position: p.position || null,
          teamTitle: p.team?.title || p.team?.source || null,
        })),
      } : {}),
      ...(used ? { modelLabel: modelText(used) } : {}),
      ...(answerId ? { answerId } : {}),
      ...(squad && built ? { squad: built } : {}),
      ...(views.size ? { views: [...views.values()] } : {}),
      ...(comparison ? { comparison } : {}),
      ...(uiActions.length ? { uiActions: uiActions.map((u) => u.spec) } : {}),
      ...(links.size ? { links: [...links] } : {}),
      ...(reviewSources.size ? { reviewSources: [...reviewSources] } : {}),
    });
  }
  if (!frame) finishTrace();
}
// 실패한 답 아래 '다시 시도': 같은 질문을 지금 붙어 있는 팀·화면·선수와 함께 다시 보낸다
function retryRow(run) {
  const btn = el("button", { type: "button", text: "다시 시도" });
  const row = el("div", { class: "rate feed" }, btn);
  btn.addEventListener("click", () => { if (!inflight) { row.remove(); run(); } });
  return row;
}
// 되묻는 답 아래 선택지 카드(Questionnaire): 라디오 목록 + 맨 끝 "기타" 인라인 입력 + 보내기. 1~n 단축키는 카드 안에 포커스가 있을 때만.
// 보내면 접히며 사라지고, 다음 질문을 입력창으로 보내도 사라진다
function choiceRow(choices) {
  const form = el("form", { class: "quiz", noValidate: true });
  const radios = [], rows = [];
  const err = el("div", { role: "alert" });
  const add = (label, extra) => {
    const radio = el("input", { type: "radio", name: "quiz" });
    const row = el("label", { class: "q-row" }, radio, el("span", { class: "q-dot", ariaHidden: "true" }),
                   el("kbd", { text: String(rows.length + 1) }), extra);
    radios.push(radio); rows.push(row);
    return radio;
  };
  choices.forEach((c) => {
    const [label, desc] = c.split(/\s+[—–]\s+/, 2);
    const radio = add(label, el("span", { class: "q-text" }, el("span", { class: "q-label", text: label }), desc ? el("span", { class: "q-desc", text: desc }) : null));
    radio.value = label;
  });
  const other = el("input", { type: "text", class: "q-input", placeholder: "직접 입력…", autocomplete: "off", ariaLabel: "기타(직접 작성)" });
  const otherRadio = add("", other);
  other.addEventListener("input", () => { otherRadio.checked = true; });
  other.addEventListener("focus", () => { otherRadio.checked = true; });
  const submit = el("button", { type: "submit", class: "q-submit", text: "보내기" });
  const dismiss = () => { form.classList.add("leaving"); setTimeout(() => form.remove(), 250); }; // 접히며 사라진다
  const close = el("button", { type: "button", class: "q-close", text: "✕", ariaLabel: "선택지 닫기", title: "닫기" });
  close.addEventListener("click", dismiss);
  form.append(el("div", { class: "q-in" }, close,
    el("fieldset", {}, el("legend", { text: "선택해 주세요" }), ...rows),
    el("div", { class: "q-err" }, el("div", {}, err)),
    el("div", { class: "q-actions" }, submit)));
  const fail = (msg) => { err.textContent = ""; void err.offsetWidth; err.textContent = msg; form.classList.add("has-err"); };
  const clear = () => { form.classList.remove("has-err"); };
  form.addEventListener("change", clear);
  other.addEventListener("input", clear);
  const go = () => {
    if (inflight) return;
    const i = radios.findIndex((r) => r.checked);
    const text = i < 0 ? "" : i === radios.length - 1 ? other.value.trim() : radios[i].value;
    if (!text) return fail(i < 0 ? "선택지를 하나 골라 주세요." : "내용을 입력해 주세요.");
    dismiss();
    send(text);
  };
  form.addEventListener("submit", (ev) => { ev.preventDefault(); go(); });
  form.addEventListener("keydown", (ev) => {
    if (ev.isComposing || ev.altKey) return;
    if (ev.key === "Escape") { ev.preventDefault(); dismiss(); $("msg").focus(); return; }
    if (ev.key === "Enter" && ev.target.type !== "submit" && ev.target !== close) { ev.preventDefault(); go(); return; }
    if (ev.target === other || ev.ctrlKey || ev.metaKey || !/^[1-9]$/.test(ev.key)) return;
    const r = radios[+ev.key - 1];
    if (!r) return;
    ev.preventDefault();
    r.checked = true; r.focus(); clear();
    if (r === otherRadio) other.focus();
  });
  return form;
}
// 스쿼드 답 아래: 그 답의 스쿼드 열기·접기 버튼
function feedRow(sq, views) {
  const row = el("div", { class: "rate feed" });
  for (const view of [sq, ...views].filter(Boolean)) {
    const b = el("button", { type: "button", class: "squad-toggle" });
    b.squad = view;
    b.addEventListener("click", () => isShown(view) ? showSquad(null) : openSquad(view));
    syncSquadButtons(b);
    row.append(b);
  }
  return row;
}

function isShown(sq) {
  return $("comparison-panel").hidden && (shownSquad === sq || (sq.ref && shownSquad?.ref === sq.ref));
}

// 지금 보이는 왼쪽 패널(홈이면 분포 칸, 아니면 그 뷰)의 위를 챗봇 칸 위에 맞춘다. 맞출 위치는 CSS scroll-margin-top
function alignToChat(act) {
  // 포메이션·팀컬러를 골라 열었으면 분포 막대 칸이 아니라 그 아래 상세 칸을 맞춘다
  const panel = activeNav === "home" ? $(act?.selected ? "detail-stage" : "dist-stage") : document.querySelector(`.nav-view[data-view="${activeNav}"]`);
  if (!panel || panel.hidden) return;
  panel.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

function scrollToSquad() {
  if (!NARROW.matches) {
    const panel = $("squad-panel");
    panel.scrollIntoView({ block: "start", // 칸 위가 챗봇 칸 위와 맞게 (scroll-margin-top)
                           behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }
}

function openSquad(sq) {
  showSquad(sq);
  scrollToSquad();
}
let shownSquad = null;
const SQUAD_STEPS = ["squad_candidates", "recommend_squad", "check_squad"];
// prev: 바로 앞에 그린 스쿼드. 처음이면 골키퍼부터 한 명씩, 고쳐 짠 거면 바뀐 선수만 새로 들어온다
// 모바일(한 줄로 쌓인 화면): 스쿼드 칸은 챗봇 바로 아래 따로 뜨고(상세 칸을 가리지 않는다), 화면 밖이면 "아래에서 확인" 말풍선
const NARROW = matchMedia("(max-width: 860px)");
const squadHint = el("button", { type: "button", class: "squad-hint", text: "아래에서 스쿼드를 확인해보세요! ↓", hidden: true });
document.body.append(squadHint);
squadHint.addEventListener("click", () => { squadHint.hidden = true; $("squad-panel").scrollIntoView({ behavior: "smooth", block: "start" }); });
let hintY = 0;
addEventListener("scroll", () => { if (!squadHint.hidden && scrollY > hintY + 24) squadHint.hidden = true; }, { passive: true }); // 아래로 내리면 사라진다
function showSquadHint() {
  if (!NARROW.matches || $("squad-panel").getBoundingClientRect().top < innerHeight * .6) return; // 칸이 화면 위쪽까지 올라와 있으면(이미 보이면) 띄우지 않는다
  hintY = scrollY; squadHint.hidden = false;
}
const COMPARISON_STATS = {
  GK: ["GK 반응속도", "GK 다이빙", "GK 위치 선정", "GK 핸들링", "GK 킥", "반응 속도", "점프", "민첩성", "속력", "짧은 패스"],
  CB: ["대인 수비", "태클", "가로채기", "몸싸움", "점프", "헤더", "속력", "가속력", "반응 속도", "슬라이딩 태클"],
  wideBack: ["속력", "가속력", "태클", "가로채기", "스태미너", "크로스", "대인 수비", "슬라이딩 태클", "짧은 패스", "몸싸움"],
  DM: ["가로채기", "태클", "몸싸움", "짧은 패스", "긴 패스", "스태미너", "대인 수비", "반응 속도", "시야", "볼 컨트롤"],
  CM: ["짧은 패스", "긴 패스", "시야", "볼 컨트롤", "스태미너", "드리블", "침착성", "중거리 슛", "가로채기", "몸싸움"],
  CAM: ["시야", "짧은 패스", "볼 컨트롤", "드리블", "중거리 슛", "골 결정력", "위치 선정", "민첩성", "가속력", "침착성"],
  wide: ["속력", "가속력", "드리블", "크로스", "민첩성", "볼 컨트롤", "커브", "골 결정력", "짧은 패스", "스태미너"],
  ST: ["골 결정력", "위치 선정", "슛 파워", "속력", "가속력", "몸싸움", "침착성", "볼 컨트롤", "헤더", "반응 속도"],
  CF: ["골 결정력", "위치 선정", "드리블", "볼 컨트롤", "짧은 패스", "민첩성", "가속력", "슛 파워", "침착성", "시야"],
};

function comparisonStats(role) {
  if (["LB", "RB", "LWB", "RWB"].includes(role)) return COMPARISON_STATS.wideBack;
  if (["LW", "RW", "LM", "RM", "LAM", "RAM"].includes(role)) return COMPARISON_STATS.wide;
  return COMPARISON_STATS[role === "CDM" ? "DM" : role] || COMPARISON_STATS.CM;
}

let comparisonObserver;
let shownComparison = null;
function syncComparisonButtons(...buttons) {
  for (const button of buttons) {
    const shown = button.comparison === shownComparison;
    button.textContent = shown ? "선수 비교 접기" : "선수 비교 열기";
    button.setAttribute("aria-expanded", String(shown));
  }
}
function showComparison(comparison, scroll = !NARROW.matches) {
  if (comparison && activeNav !== "home") setNavView("home");
  comparisonObserver?.disconnect();
  const panel = $("comparison-panel");
  panel.hidden = !comparison;
  if (comparison && comparison !== shownComparison) recordFeature("comparison");
  shownComparison = comparison;
  syncComparisonButtons(...document.querySelectorAll(".comparison-toggle"));
  $("squad-panel").hidden = !!comparison || !shownSquad;
  syncDetailStageVisibility();
  syncSquadButtons(...document.querySelectorAll(".squad-toggle"));
  if (!comparison) return;
  squadHint.hidden = true;
  const close = el("button", { type: "button", text: "✕", ariaLabel: "선수 비교 닫기" });
  close.onclick = () => showComparison(null);
  const [left, right] = comparison.players;
  const sameRole = !!left.role && left.role === right.role;
  const identity = p => el("strong", { class: "compare-name" },
    p.season_img ? el("img", { class: "compare-season", src: p.season_img, alt: season(p.season),
      onerror() { this.replaceWith(this.alt); } }) : p.season ? season(p.season) : null,
    el("span", { text: p.name }));
  const compareCtx = {
    source: "선수 비교",
    title: `${left.name} vs ${right.name}`,
    players: comparison.players,
  };
  const cards = comparison.players.map(p => {
    const role = p.role;
    const group = ["ST", "CF", "LW", "RW"].includes(role) ? "fw"
      : ["DM", "CDM", "CM", "CAM", "RAM", "LAM", "RM", "LM"].includes(role) ? "mf"
      : ["CB", "SW", "LB", "RB", "LWB", "RWB"].includes(role) ? "df"
      : role === "GK" ? "gk" : "";
    const card = el("div", { class: "compare-player" },
      photo({ ...p, new_traits: [] }),
      identity(p),
      role ? el("span", { class: `compare-role ${group}`, text: role }) : null,
      p.grade == null && comparison.max_price ? el("span", { class: "stat", text: "예산 안 강화 단계는 알 수 없어요" }) : null);
    makePlayerPickable(card, p, compareCtx);
    return card;
  });
  const row = (label, a, b, { direction = 0, format = String, score = value => value, showGap = false } = {}) => {
    const values = [a, b];
    const [aScore, bScore] = values.map(value => value == null ? null : score(value));
    const winner = direction && Number.isFinite(aScore) && Number.isFinite(bScore) && format(a) !== format(b)
      ? Math.sign(aScore - bScore) * direction : 0;
    const gap = showGap && winner ? Math.abs(aScore - bScore) : 0;
    return el("div", { class: "compare-row" },
      el("div", { class: "compare-label", text: label }),
      ...values.map((value, i) => {
        const better = winner === (i === 0 ? 1 : -1);
        return el("div", { class: better ? "compare-value better" : "compare-value" },
          value == null ? "—" : format(value),
          better && gap ? el("small", { class: "compare-gap", text: `+${gap}` }) : null,
          better ? el("span", { class: "sr-only", text: " (우세)" }) : null);
      }));
  };
  const rightStats = comparisonStats(right.role);
  const stats = [...new Set(comparisonStats(left.role).flatMap((key, i) => [key, rightStats[i]]))]
    .filter(key => left.stats[key] != null || right.stats[key] != null).slice(0, 10);
  const feet = p => p.foot?.match(/^L([1-5])-R([1-5])$/)?.slice(1).map(Number);
  const build = p => [
    p.height == null ? "—" : `${p.height}cm`,
    p.weight == null ? "—" : `${p.weight}kg`,
  ].join(" / ");
  const traits = names => names.length ? el("span", { class: "compare-traits" }, ...names.map(name =>
    TRAIT_ICON[name] ? el("img", { src: `${TRAIT_IMG}${TRAIT_ICON[name]}.png`, alt: name, title: name,
      onerror() { this.replaceWith(name); } }) : name)) : "없음";
  const profiles = el("div", { class: "compare-players" }, cards[0], el("span", { class: "compare-vs", text: "VS", ariaHidden: "true" }), cards[1]);
  const miniClose = close.cloneNode(true);
  miniClose.onclick = close.onclick;
  const mini = el("div", { class: "compare-sticky" }, el("div", { class: "compare-mini" },
    ...comparison.players.map(p => el("div", { class: "compare-mini-player" }, identity(p),
      p.grade ? el("span", { text: `${p.grade}강` }) : null)), miniClose));
  const group = (title, ...rows) => el("div", { class: "compare-group" }, el("h3", { class: "compare-section", text: title }), ...rows);
  const grid = el("div", { class: "compare-grid" }, profiles, mini,
    group("기본 스펙",
      row("키/몸무게", build(left), build(right)),
      row("약발", feet(left), feet(right), { direction: 1, format: pair => pair.join("/"), score: pair => Math.min(...pair) }),
      row("신규특성", left.new_traits, right.new_traits, { format: traits })),
    group("유저·시장 지표",
      row("급여", left.salary, right.salary, { direction: -1 }),
      row("가격", left.price ? left : null, right.price ? right : null, { direction: -1, format: p => p.price, score: p => p.price_bp }),
      row("랭커 사용률", left.usage_rate, right.usage_rate, { direction: sameRole ? 1 : 0, format: pct }),
      row("평점", left.rating, right.rating, { direction: sameRole ? 1 : 0, format: n => n.toFixed(2) })),
    group("주요 능력치",
      ...stats.map(key => row(key, left.stats[key], right.stats[key], { direction: 1, showGap: true }))));
  grid.querySelectorAll(".compare-players, .compare-section, .compare-row").forEach((node, index) =>
    node.style.setProperty("--arrival-delay", `${index * 28}ms`));
  comparisonObserver = new IntersectionObserver(([entry]) => {
    mini.classList.toggle("on", !entry.isIntersecting && entry.boundingClientRect.bottom <= 0);
  });
  panel.replaceChildren(
    el("div", { class: "fd-head" }, el("h2", { id: "comparison-title", text: "선수 비교" }), close),
    grid);
  comparisonObserver.observe(profiles);
  // 넓은 화면: 챗봇 칸 높이에 맞춘다 — 주요 능력치를 중요도 낮은 것(뒤)부터 빼되 4개는 남긴다
  if (!NARROW.matches) {
    const statRows = [...grid.lastElementChild.querySelectorAll(".compare-row")];
    while (panel.offsetHeight > $("chat").offsetHeight && statRows.length > 4) statRows.pop().remove();
  }
  if (scroll) panel.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

// 왼쪽 스쿼드 칸: 챗봇이 짠 스쿼드를 랭커 스쿼드와 같은 경기장에 그린다. null이면 닫고 상세 칸을 다시 보인다
function showSquad(sq, { status = null, prev = null } = {}) {
  if (sq && activeNav !== "home") setNavView("home");
  const panel = $("squad-panel"), opening = sq && !shownSquad;
  if (sq && !$("comparison-panel").hidden) showComparison(null);
  if (sq && sq !== shownSquad) recordFeature("squad_view");
  shownSquad = sq;
  panel.hidden = !sq;
  syncDetailStageVisibility();
  if (!sq) squadHint.hidden = true;
  else if (opening) requestAnimationFrame(showSquadHint);
  syncSquadButtons(...document.querySelectorAll(".squad-toggle"));
  if (!sq) return;
  const close = el("button", { type: "button", text: "✕", ariaLabel: "스쿼드 닫기", title: "닫기" });
  close.addEventListener("click", () => showSquad(null));
  const players = sq.players.map((p) => ({ ...p, position: p.code, name: p.player }));
  const sqCtx = {
    source: sq.recommended ? "추천 스쿼드" : (sq.title || "스쿼드 패널"),
    title: sq.title || null,
    mode: sq.mode === "manager" || /\(감독모드\)/.test(sq.title || "") ? "manager" : "official",
    formation: sq.formation || null,
    team_color: sq.team_color || null,
    salary: sq.salary ?? null,
    price: sq.price ?? null,
    ref: sq.ref || null,
    players,
  };
  const field = pitch(players, "", () => "", sqCtx);
  field.append(el("div", { class: "sq-loader", role: "status" }));
  // 경기장 왼쪽 위: 줄별 OVR 평균 (spposition 20~ 공격, 9~19 미드필드, 1~8 수비. 골키퍼는 뺀다)
  const lines = [["FW", (c) => c >= 20], ["MF", (c) => c >= 9 && c < 20], ["DF", (c) => c >= 1 && c < 9]].map(([k, inLine]) => {
    const ovrs = players.filter((p) => inLine(p.code) && p.ovr != null).map((p) => p.ovr);
    return ovrs.length ? el("div", { class: k.toLowerCase() }, el("b", { text: k }), el("strong", { text: String(Math.round(ovrs.reduce((a, b) => a + b) / ovrs.length)) })) : null;
  }).filter(Boolean);
  // 경기장이 좁으면 모서리에 윙어·투톱이 붙어 가리니 경기장 위 한 줄(.outside)로 — 둘 중 하나만 CSS가 보인다
  const ovrBox = lines.length ? el("div", { class: "ovr-box", ariaLabel: "줄별 평균 OVR" }, ...lines) : null;
  const ovrRow = ovrBox?.cloneNode(true);
  ovrRow?.classList.add("outside");
  if (ovrBox) field.append(ovrBox);
  if (status) {
    const before = new Map((prev?.players || []).map((p) => [p.code, p]));
    const subs = [];
    let n = 0;
    field.querySelectorAll(".pp").forEach((node, i) => {
      const old = before.get(players[i].code);
      if (old?.sp_id === players[i].sp_id) return; // 그대로인 선수는 가만히
      if (old) return subs.push([old, sq.players[i], node]); // 같은 자리에 다른 선수 → 교체
      node.classList.add("enter");
      node.style.animationDelay = `${n++ * (before.size ? 60 : 110)}ms`;
    });
    if (subs.length) substitute(field, subs);
  }
  const [firstColor] = (sq.team_color || "").split(" · ");
  const mainColor = / 케미 \d+명$/.test(firstColor) ? "" : plain(firstColor.replace(/(?: 단일팀)? \d+명$/, ""));
  const price = squadPrice(sq);
  const tiles = el("div", { class: "tiles" }, tile("팀컬러", mainColor || (sq.players.length ? "없음" : "-"), ""),
                  tile("포메이션", sq.formation || "-", ""), tile("총 금액", price || "-", ""),
                  tile("총 급여", sq.salary != null ? String(sq.salary) : "-", ""));
  // 짜는 중에 값이 바뀌면 금액·급여 숫자를 굴린다 (다시 열 때나 움직임 줄이기 설정이면 그냥 보인다)
  if (status && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    [[2, price, squadPrice(prev)], [3, sq.salary, prev?.salary]].forEach(([i, now, was]) => {
      if (now == null || String(now) === String(was ?? "")) return;
      tiles.children[i].querySelector(".val").replaceChildren(roll(String(now), String(was ?? "")));
    });
  }
  const recTitle = sq.mode === "manager" ? "감독모드 추천 스쿼드" : "추천 스쿼드";
  // 11명이 다 올라오면 "스쿼드메이커로 보내기": 그 자리 그대로 스쿼드메이커 캔버스에 놓고 그 화면으로.
  // 넓은 경기장은 오른쪽 위(OVR 박스 맞은편), 좁으면 공격수를 가리니 경기장 아래 — 둘 중 하나만 CSS가 보인다
  const toMaker = (where) => {
    const btn = el("button", { type: "button", class: `ranker-load-btn sq-to-maker ${where}`, text: "스쿼드메이커로 보내기" });
    btn.addEventListener("click", () => sendSquadToMaker(sq, btn));
    return btn;
  };
  const full = sq.players.length === 11;
  if (full) field.append(toMaker("on-pitch"));
  panel.replaceChildren(el("div", { class: "fd-head" }, el("h2", { text: sq.recommended ? recTitle : sq.title || "추천 스쿼드" }), close),
                        tiles, ...(ovrRow ? [ovrRow] : []), field, ...(full ? [toMaker("below")] : []));
  squadStatus(status, !sq.players.length); // 선수가 올라왔으면 로고는 내린다
}
// 중계 화면 선수 교체처럼: 나가는 선수(▼ 빨강)는 흐려지며 내려가고, 들어오는 선수(▲ 초록)가 그 자리로 들어온다
function substitute(field, subs) {
  const moving = !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const ghosts = moving ? pitch(subs.map(([o]) => ({ ...o, position: o.code, name: o.player })), "", () => "").querySelectorAll(".pp") : [];
  subs.forEach(([, , node], i) => {
    const ghost = ghosts[i];
    if (ghost) {
      ghost.classList.add("sub-out");
      ghost.style.animationDelay = `${i * 300}ms`;
      ghost.addEventListener("animationend", () => ghost.remove(), { once: true });
      field.append(ghost);
    }
    node.classList.add("sub-in");
    node.style.animationDelay = `${i * 300 + 450}ms`;
    setTimeout(() => node.classList.remove("sub-in"), 4500);
  });
}
// 짜는 중 표시 (진행 문구는 화면에 쓰지 않고 스크린리더에만). null이면 뗀다.
// working: 도구가 도는 중이라 경기장에 로고 로딩도 띄운다 (false = 스쿼드는 다 짰고 설명을 쓰는 중: 테두리 빛만)
function squadStatus(text, working = true) {
  const box = $("squad-panel").querySelector(".sq-loader");
  if (box) box.ariaLabel = text || "";
  $("squad-panel").classList.toggle("building", !!text); // 짜는 동안 칸 테두리·바탕을 강조색으로
  $("squad-panel").classList.toggle("working", !!text && working);
}
function syncSquadButtons(...buttons) {
  for (const b of buttons) {
    const shown = !!isShown(b.squad);
    b.textContent = (b.squad.open != null ? b.squad.title + " · " : "") + (shown ? "스쿼드 접기" : "스쿼드 열기");
    b.setAttribute("aria-expanded", String(shown));
  }
}
// 답 아래 좋아요·아쉬워요: 매번이 아니라 RATE_CHANCE 확률로만 묻는다 (관리자 페이지에서 그 질문 옆에 보인다)
const RATE_CHANCE = 0.3;
const THUMB = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/></svg>';
function rateRow(id) {
  const row = el("div", { class: "rate" }, el("span", { text: "이 답이 도움이 됐나요?" }));
  for (const [vote, label] of [["up", "도움이 됐어요"], ["down", "아쉬워요"]]) {
    const b = el("button", { type: "button", class: vote, innerHTML: THUMB, ariaLabel: label, title: label });
    b.addEventListener("click", () => {
      if (vote === "up") chatAvatar?.celebrate(); // 좋아요엔 아바타가 한 바퀴 돌며 기뻐한다
      recordFeature("feedback");
      fetch("/api/feedback", { method: "POST", headers: headers(), body: JSON.stringify({ id, vote }) }).catch(() => {});
      row.replaceChildren(el("span", { text: vote === "up" ? "고마워요" : "알려 주셔서 고마워요. 더 나아질게요." }));
      setTimeout(() => { row.classList.add("gone"); row.addEventListener("transitionend", () => row.remove(), { once: true }); }, 2000);
    });
    row.append(b);
  }
  return row;
}
$("msg").addEventListener("keydown", (ev) => { // Enter는 보내기 (한글 조합 중인 Enter는 무시)
  if (ev.key === "Enter" && !ev.isComposing) {
    ev.preventDefault();
    if (!ev.shiftKey) $("chat-form").requestSubmit();
  } else if (ev.key === "Tab" && !ev.shiftKey && !$("msg").value && tabFill) {
    ev.preventDefault(); // 빈 입력창에서 Tab = 흐리게 보이는 예시 질문을 그대로 채운다 (Shift+Tab은 원래대로 이동)
    $("msg").value = tabFill;
    $("msg").dispatchEvent(new Event("input"));
  }
});
let tabFill = "";
function setHint(text, fill = false) { $("msg").placeholder = text; tabFill = fill ? text : ""; }
// 입력창의 글씨를 지우고 새 글씨를 한 글자씩 친다 (타자기). 다 치면 done. as: 회색 글씨(placeholder)로 칠지 진짜 글씨(value)로 칠지
let typing = 0;
function typeHint(text, done, as = "placeholder") {
  clearTimeout(typing); // 앞 문장을 아직 치는 중이면 그만둔다
  const msg = $("msg");
  let shown = [...msg[as]], typed = 0;
  tabFill = ""; // 치는 동안은 Tab으로 채우지 않는다
  (function tick() {
    if ($("log").childElementCount && !touring) return;
    if (shown.length) { shown.pop(); msg[as] = shown.join(""); typing = setTimeout(tick, 18); return; }
    msg[as] = [...text].slice(0, ++typed).join("");
    updateSendButton();
    if (typed < [...text].length) { typing = setTimeout(tick, 45); return; }
    done();
  })();
}
// @닉네임: 빈 입력창에 @를 치면 위에 작은 칸이 뜨고, 그 유저의 최근 경기 선발 11명을 불러와 다음 질문에 붙인다 (멘션처럼 그 질문 한 번)
// #피드ID: 같은 칸으로 스쿼드메이커 피드의 선발 11명을 붙인다
let teamMark = "@";
let teamMode = "official";
const teamModePills = mountPills($("team-mode"), [{ value: "official", label: "공식경기" }, { value: "manager", label: "감독모드" }], {
  ariaLabel: "불러올 팀 모드",
  onChange: (v) => { teamMode = v; $("team-hint").className = "hint"; $("team-hint").textContent = ""; $("team-name").focus(); },
});
const teamInput = mountSpringInput($("team-name"));
function openTeamBox(mark = "@") {
  closeScreenshotBox({ focus: false });
  teamMark = mark;
  $("team-box").hidden = false; $("team-hint").textContent = ""; $("team-hint").className = "hint";
  if (mark === "@") {
    teamMode = rankMode;
    teamModePills.set(teamMode);
    $("team-mode").hidden = false;
  } else {
    $("team-mode").hidden = true;
  }
  $("team-name").value = ""; $("team-name").focus();
  $("team-name").placeholder = mark === "#" ? "스쿼드 피드 ID" : "구단주명";
  $("team-name").setAttribute("aria-label", mark === "#" ? "팀을 불러올 스쿼드 피드 ID" : "팀을 불러올 구단주명");
  teamInput.reset();
  showTeam(mark); // 닉네임을 넣는 동안 입력창에는 같은 모양의 @(#)만
}
function closeTeamBox() { if (!$("team-box").hidden) { $("team-box").hidden = true; showTeam(); $("msg").focus(); } }
// 입력창 앞에 "@닉네임"을 표시한다. pending = 닉네임을 넣는 중의 "@" (✕ 없음)
function showTeam(pending = null) {
  const text = pending || (team ? team.mention : "");
  if (text) $("team-chip-name").textContent = text; // 사라지는 동안은 글자를 그대로 둔다
  $("team-chip-name").disabled = !!pending || !team?.view;
  $("team-chip-name").ariaLabel = team?.view && !pending ? text + " 스쿼드 보기" : text;
  $("team-off").hidden = !!pending;
  $("team-chip").title = !pending && team ? team.label : "";
  chipShow($("team-chip"), !!text);
}
$("team-chip-name").addEventListener("click", () => { if (team?.view) openSquad(team.view); });
$("view-off").addEventListener("click", dropViewTag);
async function loadTeam() {
  if ($("team-ok").disabled) return;
  const value = $("team-name").value.trim().replace(/^[@#]/, "");
  if (!value) { teamInput.error(); $("team-name").focus(); return; }
  const nickname = teamMark === "#" ? "#" + value : value;
  teamInput.loading(true);
  $("team-ok").disabled = true; $("team-hint").className = "hint"; $("team-hint").textContent = "팀을 불러오는 중…";
  try {
    const body = { nickname, session_id: sessionId, ...(teamMark === "@" ? { mode: teamMode } : {}) };
    const res = await fetch("/api/team", { method: "POST", headers: headers(), body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok && res.status === 401 && beta) askLogin(data.detail);
    if (!res.ok) { $("team-hint").className = "hint err"; $("team-hint").textContent = data.detail || "팀을 불러오지 못했어요. 잠깐 뒤에 다시 해 주세요."; teamInput.error(); return; }
    recordFeature("team_attach");
    sessionId = data.session_id;
    const mentionText = data.mode === "manager" ? `${data.mention} (감독모드)` : data.mention;
    team = {
      view: data.view,
      mention: mentionText,
      ...(teamMark === "@" ? { nickname: data.nickname || value, mode: data.mode || teamMode } : {}),
      label: data.label + (data.old ? " (30일 넘은 경기)" : ""),
    };
    await teamInput.success();
    closeTeamBox();
  } catch {
    $("team-hint").className = "hint err"; $("team-hint").textContent = "연결이 끊겼어요. 인터넷 연결을 확인하고 다시 해 주세요."; teamInput.error();
  } finally { teamInput.loading(false); $("team-ok").disabled = false; }
}
// 질문 말풍선 앞에 파란 @닉네임·청록 >화면·금색 선택 선수를 남긴다. 한 질문에 붙였다가 보내면 입력창에서는 뗀다
function mention(bubble, vc = null, players = []) {
  for (let i = players.length - 1; i >= 0; i--) {
    const p = players[i];
    const label = (p.position ? `[${p.position}] ` : "") + p.label;
    bubble.prepend(el("span", { class: "mention is-player", text: label, title: p.team?.title || p.team?.source || label }), " ");
  }
  if (players.length) {
    playerTags = [];
    showPlayerTags();
  }
  if (vc?.tagLabel) {
    const vChip = el("span", { class: "mention is-view", text: vc.tagLabel, title: vc.tagLabel.slice(1) });
    bubble.prepend(vChip, " ");
    viewTag = null;
    showViewTag();
  }
  if (team) {
    const { mention: m, view } = team;
    const chip = view ? el("button", { type: "button", class: "mention", text: m, title: m + " 스쿼드 보기" })
                      : el("span", { class: "mention", text: m });
    if (view) chip.addEventListener("click", () => openSquad(view));
    bubble.prepend(chip, " ");
    team = null;
    showTeam();
  }
  return bubble;
}
function dropTeam() {
  if (!team) return;
  if (sessionId) fetch("/api/team?session_id=" + encodeURIComponent(sessionId), { method: "DELETE", headers: headers() }).catch(() => {});
  team = null; showTeam();
  document.querySelector("#log .ss-amb-quiz")?.remove();
  $("msg").focus();
}
$("msg").addEventListener("input", () => {
  const v = $("msg").value;
  if (v === "@" || v === "#") { $("msg").value = ""; openTeamBox(v); }
  else if (v === ">") { $("msg").value = ""; attachViewTag(); }
});
$("msg").addEventListener("input", updateSendButton);
let screenshotEnabled = false;
const screenshotListeners = new Set();
// 비로그인: 로그인하면 쓸 수 있는 기능도 메뉴엔 보이고, 누르면 로그인 창을 띄운다
const screenshotLocked = () => !screenshotEnabled && beta && !authUser();
const askScreenshotLogin = () => askLogin("스크린샷으로 스쿼드 가져오기는 로그인하면 쓸 수 있어요.");
async function attachMySquadInMainChat() {
  if (beta && !authUser()) {
    askLogin("나의 스쿼드 가져오기는 로그인 후 마이페이지에 구단주명을 등록하면 쓸 수 있어요.");
    return;
  }
  if (!coachNickLoaded) await loadCoachNickname({ quiet: true });
  if (!myCoachNickname) {
    guideToCoachNickname();
    return;
  }
  closeScreenshotBox({ focus: false });
  showTeam(`@${myCoachNickname} 불러오는 중…`);
  try {
    const res = await fetch("/api/team", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ nickname: myCoachNickname, session_id: sessionId, mode: rankMode }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showTeam();
      openTeamBox("@");
      $("team-name").value = myCoachNickname;
      teamMode = rankMode;
      teamModePills.set(teamMode);
      $("team-hint").className = "hint err";
      $("team-hint").textContent = data.detail || "내 스쿼드를 불러오지 못했어요. 구단주명을 확인해 주세요.";
      return;
    }
    recordFeature("team_attach");
    sessionId = data.session_id;
    const mentionText = data.mode === "manager" ? `${data.mention} (감독모드)` : data.mention;
    team = {
      view: data.view,
      mention: mentionText,
      nickname: data.nickname || myCoachNickname,
      mode: data.mode || rankMode,
      label: data.label + (data.old ? " (30일 넘은 경기)" : ""),
    };
    showTeam();
    $("msg")?.focus();
  } catch {
    showTeam();
    openTeamBox("@");
    $("team-name").value = myCoachNickname;
    $("team-hint").className = "hint err";
    $("team-hint").textContent = "연결이 끊겼어요. 인터넷 연결을 확인하고 다시 해 주세요.";
  }
}
const MY_SQUAD_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block;margin:auto"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>';
const buildMainGooActions = () => {
  // 메뉴는 + 위로 쌓이므로 배열의 뒤쪽 항목이 화면 위쪽에 보인다.
  const actions = [];
  if (screenshotEnabled || screenshotLocked()) {
    actions.push({
      mark: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block;margin:auto"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="1.5"/><path d="m21 16-5-5-4 4-2-2-7 7"/></svg>',
      label: "스크린샷으로 스쿼드 가져오기",
      run: () => (screenshotLocked() ? askScreenshotLogin() : openScreenshotBox()),
    });
  }
  actions.push(
    { mark: "#", label: "스쿼드 피드 ID로 스쿼드 가져오기", run: () => openTeamBox("#") },
    { mark: "@", label: "구단주명으로 스쿼드 가져오기", run: () => openTeamBox("@") },
    { mark: MY_SQUAD_ICON, label: "나의 스쿼드 가져오기", run: () => attachMySquadInMainChat() },
    { mark: ">", label: "보고 있는 화면 연결", run: () => attachViewTag() },
  );
  return actions;
};
// 입력창의 + (구 메뉴): @·#·>를 몰라도 팀·화면 연결을 찾을 수 있게
let gooMenu = mountGooMenu($("goo"), buildMainGooActions());
function refreshScreenshotMenus() {
  gooMenu.destroy();
  gooMenu = mountGooMenu($("goo"), buildMainGooActions());
  for (const fn of screenshotListeners) fn(true);
}
$("sess-list-btn")?.addEventListener("click", () => (sessionsEnabled ? setSessDrawer(!sessDrawerOpen) : askLogin("대화 기록 저장은 로그인하면 쓸 수 있어요.")));
$("sess-close-btn")?.addEventListener("click", () => setSessDrawer(false));
$("chat-sess-scrim")?.addEventListener("click", () => setSessDrawer(false));
$("sess-drawer-new")?.addEventListener("click", () => startNewSession());
$("sess-bulk-btn")?.addEventListener("click", () => {
  const allItems = mainSessions.list();
  if (!allItems.length) return;
  if (!sessSelectMode) {
    sessSelectMode = true;
    sessSelectedIds.clear();
    editingSessionId = null;
    renderSessionList();
    return;
  }
  if (!sessSelectedIds.size) {
    sessSelectMode = false;
    renderSessionList();
    return;
  }
  const targets = allItems.filter((it) => sessSelectedIds.has(it.id));
  if (targets.length) openDeleteConfirm(targets);
});
$("sess-search")?.addEventListener("input", (ev) => {
  sessSearchQuery = ev.target.value || "";
  const clr = $("sess-search-clear");
  if (clr) clr.hidden = !sessSearchQuery;
  renderSessionList();
});
$("sess-search-clear")?.addEventListener("click", () => {
  sessSearchQuery = "";
  const inp = $("sess-search"), clr = $("sess-search-clear");
  if (inp) { inp.value = ""; inp.focus({ preventScroll: true }); }
  if (clr) clr.hidden = true;
  renderSessionList();
});
$("sess-confirm-no")?.addEventListener("click", () => closeDeleteConfirm());
$("sess-confirm")?.addEventListener("click", (ev) => { if (ev.target === $("sess-confirm")) closeDeleteConfirm(); });
$("sess-confirm-yes")?.addEventListener("click", () => {
  const targets = [...pendingDeleteSessions];
  closeDeleteConfirm();
  if (!targets.length) return;
  const ids = targets.map((t) => t.id);
  const deletingActive = ids.includes(activeSessionId);
  mainSessions.removeMany(ids);
  sessSelectMode = false;
  sessSelectedIds.clear();
  if (deletingActive) startNewSession({ focus: false, keepDrawer: true });
  else renderSessionList();
});
window.addEventListener("keydown", (ev) => {
  if (ev.key !== "Escape") return;
  if ($("sess-confirm") && !$("sess-confirm").hidden) {
    ev.preventDefault();
    closeDeleteConfirm();
    return;
  }
  if (sessDrawerOpen && sessSelectMode) {
    ev.preventDefault();
    sessSelectMode = false;
    sessSelectedIds.clear();
    renderSessionList();
    return;
  }
  if (sessDrawerOpen && !editingSessionId) {
    setSessDrawer(false);
    $("sess-list-btn")?.focus({ preventScroll: true });
  }
});
authReady.then(() => fetch("/api/meta", { headers: { ...adminHeader(), ...authHeader() } }))
  .then((r) => (r.ok ? r.json() : null))
  .then(async (d) => {
    if (d?.screenshot_enabled && !screenshotEnabled) {
      screenshotEnabled = true;
      refreshScreenshotMenus();
    }
    if (d?.sessions_enabled && !sessionsEnabled) {
      sessionsEnabled = true;
      $("chat-sess-bar").hidden = false;
      $("chat-sess-layer").hidden = false;
      $("chat").classList.add("has-sessions");
      const pullStartedAt = Date.now();
      const pulled = await remoteSessions.pull(30).catch(() => null); // 회원: 다른 기기에서 쓴 대화까지 (실패하면 이 기기의 사본)
      if (Array.isArray(pulled)) {
        const merged = new Map();
        for (const s of pulled) {
          if (s && typeof s.id === "string" && Array.isArray(s.turns)) merged.set(s.id, s);
        }
        for (const loc of mainSessions.list()) {
          if (merged.has(loc.id)) {
            if ((loc.updatedAt || 0) > (merged.get(loc.id).updatedAt || 0)) merged.set(loc.id, loc);
          } else if ((loc.updatedAt || 0) >= pullStartedAt || (activeSessionId && loc.id === activeSessionId)) {
            merged.set(loc.id, loc);
          }
        }
        mainSessions.replaceAll([...merged.values()]);
      }
      // 새로고침하면 새 대화로 시작한다. 지난 대화는 대화 목록에서 연다.
      mainSessions.setActiveId(null);
      renderSessionList();
    }
  })
  .catch(() => {});

let ssMode = "official";
let ssImg = null;
let ssCropNorm = null;
let ssBusy = false;
let ssFileMeta = { name: "", size: 0 };
const ssModePills = mountPills($("ss-mode"), [{ value: "official", label: "공식경기" }, { value: "manager", label: "감독모드" }], {
  ariaLabel: "불러올 팀 모드",
  onChange: (v) => { ssMode = v; },
});

function syncSsFoot() {
  $("ss-ok").hidden = !ssImg;
  $("ss-foot").hidden = !ssImg && !$("ss-hint").textContent;
}

const ssDrop = mountFileDrop($("ss-drop"), {
  idleTitle: "여기에 스크린샷을 놓아주세요",
  idleSub: "클릭 · 드래그 · Ctrl+V · JPG, PNG, WEBP",
  onFile: (file) => loadSsImageFile(file),
  onError: (msg) => {
    $("ss-hint").className = "hint err";
    $("ss-hint").textContent = msg;
    syncSsFoot();
  },
  onEscape: () => closeScreenshotBox(),
});

function syncSsCrop() {
  const box = $("ss-crop-box");
  const hasCrop = !!(ssCropNorm && ssCropNorm.w > 0.04 && ssCropNorm.h > 0.04);
  box.hidden = !hasCrop;
  $("ss-clear-crop").hidden = !hasCrop;
  if (hasCrop) {
    box.style.left = `${(ssCropNorm.x * 100).toFixed(2)}%`;
    box.style.top = `${(ssCropNorm.y * 100).toFixed(2)}%`;
    box.style.width = `${(ssCropNorm.w * 100).toFixed(2)}%`;
    box.style.height = `${(ssCropNorm.h * 100).toFixed(2)}%`;
  }
}

function resetSsImage() {
  ssImg = null;
  ssCropNorm = null;
  ssFileMeta = { name: "", size: 0 };
  ssDrop.reset();
  $("ss-img").removeAttribute("src");
  $("ss-preview-wrap").hidden = true;
  $("ss-drop").hidden = false;
  syncSsCrop();
  $("ss-ok").disabled = true;
  $("ss-hint").className = "hint";
  $("ss-hint").textContent = "";
  syncSsFoot();
}

function loadSsImageFile(file) {
  if (!file || !file.type?.startsWith("image/")) {
    ssDrop.reset();
    $("ss-hint").className = "hint err";
    $("ss-hint").textContent = "이미지 파일(JPEG·PNG·WEBP)만 올릴 수 있어요.";
    syncSsFoot();
    return;
  }
  ssFileMeta = { name: file.name || "클립보드 이미지.png", size: file.size || 0 };
  $("ss-hint").className = "hint";
  $("ss-hint").textContent = "";
  syncSsFoot();
  const reader = new FileReader();
  reader.onload = () => {
    const im = new Image();
    im.onload = () => {
      ssImg = im;
      ssCropNorm = null;
      $("ss-img").src = im.src;
      $("ss-drop").hidden = true;
      $("ss-preview-wrap").hidden = false;
      syncSsCrop();
      $("ss-ok").disabled = false;
      syncSsFoot();
    };
    im.onerror = () => {
      ssDrop.reset();
      $("ss-hint").className = "hint err";
      $("ss-hint").textContent = "이미지를 읽지 못했어요. 다른 파일로 시도해 주세요.";
      syncSsFoot();
    };
    im.src = String(reader.result || "");
  };
  reader.readAsDataURL(file);
}

function sharpenScreenshotCanvas(ctx, w, h, amount = 0.32) {
  if (w * h > 2_200_000 || w < 3 || h < 3) return;
  try {
    const imgData = ctx.getImageData(0, 0, w, h);
    const src = imgData.data;
    const copy = new Uint8ClampedArray(src);
    const row = w * 4;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const idx = (y * w + x) * 4;
        for (let c = 0; c < 3; c++) {
          const i = idx + c;
          const blur = (copy[i - 4] + copy[i + 4] + copy[i - row] + copy[i + row]) * 0.25;
          const v = copy[i] + amount * (copy[i] - blur);
          src[i] = v < 0 ? 0 : v > 255 ? 255 : v;
        }
      }
    }
    ctx.putImageData(imgData, 0, 0);
  } catch {}
}

function encodeScreenshotCanvas(img, cropNorm = null, maxSide = 1920) {
  const nw = img.naturalWidth || img.width;
  const nh = img.naturalHeight || img.height;
  let sx = 0, sy = 0, sw = nw, sh = nh;
  if (cropNorm && cropNorm.w > 0.04 && cropNorm.h > 0.04) {
    sx = Math.max(0, Math.round(cropNorm.x * nw));
    sy = Math.max(0, Math.round(cropNorm.y * nh));
    sw = Math.max(1, Math.min(nw - sx, Math.round(cropNorm.w * nw)));
    sh = Math.max(1, Math.min(nh - sy, Math.round(cropNorm.h * nh)));
  }
  const maxDim = Math.max(sw, sh);
  const scale = maxDim < 1280 ? Math.min(1.5, 1440 / maxDim) : Math.min(1, maxSide / maxDim);
  const dw = Math.max(1, Math.round(sw * scale));
  const dh = Math.max(1, Math.round(sh * scale));
  const canvas = document.createElement("canvas");
  canvas.width = dw;
  canvas.height = dh;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);
  sharpenScreenshotCanvas(ctx, dw, dh, 0.24);
  let dataUrl = canvas.toDataURL("image/webp", 0.94);
  if (!dataUrl.startsWith("data:image/webp") || dataUrl.length > 2_600_000) {
    const pngUrl = canvas.toDataURL("image/png");
    dataUrl = pngUrl.length <= 2_600_000 ? pngUrl : canvas.toDataURL("image/jpeg", 0.9);
  }
  if (dataUrl.length > 2_800_000) dataUrl = canvas.toDataURL("image/jpeg", 0.8);
  return dataUrl;
}

function openScreenshotBox() {
  if (!screenshotEnabled) return;
  closeTeamBox();
  ssMode = rankMode;
  ssModePills.set(ssMode);
  resetSsImage();
  $("ss-box").hidden = false;
  ssDrop.focus();
}

function closeScreenshotBox({ focus = true } = {}) {
  if ($("ss-box").hidden || ssBusy) return;
  $("ss-box").hidden = true;
  resetSsImage();
  if (focus) $("msg").focus();
}

$("ss-close").addEventListener("click", () => closeScreenshotBox());
$("ss-clear-crop").addEventListener("click", () => { ssCropNorm = null; syncSsCrop(); });
$("ss-reset").addEventListener("click", () => { if (!ssBusy) resetSsImage(); });

{
  let ssDragStart = null;
  const normPoint = (ev) => {
    const r = $("ss-preview").getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (ev.clientX - r.left) / Math.max(1, r.width))),
      y: Math.max(0, Math.min(1, (ev.clientY - r.top) / Math.max(1, r.height))),
    };
  };
  $("ss-preview").addEventListener("pointerdown", (ev) => {
    if (ssBusy || !ssImg || ev.button !== 0) return;
    ev.preventDefault();
    $("ss-preview").setPointerCapture?.(ev.pointerId);
    ssDragStart = normPoint(ev);
    ssCropNorm = { x: ssDragStart.x, y: ssDragStart.y, w: 0, h: 0 };
    syncSsCrop();
  });
  $("ss-preview").addEventListener("pointermove", (ev) => {
    if (!ssDragStart) return;
    const cur = normPoint(ev);
    ssCropNorm = {
      x: Math.min(ssDragStart.x, cur.x),
      y: Math.min(ssDragStart.y, cur.y),
      w: Math.abs(cur.x - ssDragStart.x),
      h: Math.abs(cur.y - ssDragStart.y),
    };
    syncSsCrop();
  });
  const endSsDrag = () => {
    if (!ssDragStart) return;
    ssDragStart = null;
    if (!ssCropNorm || ssCropNorm.w <= 0.04 || ssCropNorm.h <= 0.04) ssCropNorm = null;
    syncSsCrop();
  };
  $("ss-preview").addEventListener("pointerup", endSsDrag);
  $("ss-preview").addEventListener("pointercancel", endSsDrag);
}

window.addEventListener("paste", (ev) => {
  if ($("ss-box").hidden || ssBusy) return;
  for (const it of ev.clipboardData?.items || []) {
    if (it.type?.startsWith("image/")) {
      const f = it.getAsFile();
      if (f) {
        ev.preventDefault();
        if ($("ss-preview-wrap").hidden) ssDrop.absorbFile(f, (file) => loadSsImageFile(file));
        else loadSsImageFile(f);
        break;
      }
    }
  }
});

$("ss-box").addEventListener("keydown", (ev) => {
  if (ev.key === "Escape") { ev.stopPropagation(); closeScreenshotBox(); }
});

function addScreenshotAmbiguousCard(ambiguous, unmatched = []) {
  document.querySelector("#log .ss-amb-quiz")?.remove();
  if (!Array.isArray(ambiguous) || !ambiguous.length) return;
  const multiStep = ambiguous.length > 1;
  let step = 0;
  const form = el("form", { class: "quiz ss-amb-quiz", noValidate: true, ariaLabel: "헷갈리는 시즌 확인" });
  const err = el("div", { role: "alert" });
  const clearErr = () => form.classList.remove("has-err");
  const fail = (msg) => { err.textContent = ""; void err.offsetWidth; err.textContent = msg; form.classList.add("has-err"); };
  const stepRadios = [];
  const groups = [];

  for (let gi = 0; gi < ambiguous.length; gi++) {
    const amb = ambiguous[gi];
    let activeSpid = amb.chosen_spid;
    let busy = false;
    const radios = [];
    const curRadios = [];
    const lineCls = posLineOf(String(amb.slot || "").toUpperCase());
    const group = el("fieldset", { class: "q-group" },
      el("legend", {},
        el("span", { class: `q-slot-pill${lineCls ? ` pos-${lineCls}` : ""}`, text: amb.slot }),
        el("span", { class: "q-slot-name", text: amb.extracted?.name || amb.candidates?.[0]?.name || "" }),
        multiStep ? el("span", { class: "q-step-count", text: `${gi + 1} / ${ambiguous.length}` }) : null));

    (amb.candidates || []).forEach((cand, ci) => {
      const radio = el("input", {
        type: "radio",
        name: `ss-amb-${amb.slot_index}`,
        value: String(cand.sp_id),
        checked: cand.sp_id === activeSpid,
      });
      const sImg = cand.season_img ? el("img", { class: "q-simg", src: cand.season_img, alt: cand.season || "" }) : null;
      const priceVal = cand.price_text || cand.price || "";
      const salEl = cand.salary != null && cand.salary !== ""
        ? el("span", { class: "sal q-sal", text: String(cand.salary), title: `급여 ${cand.salary}`, ariaLabel: `급여 ${cand.salary}` })
        : null;
      const label = [cand.season || "", cand.name || ""].filter(Boolean).join(" ").trim() || cand.name || "";
      const row = el("label", { class: "q-row" },
        radio,
        el("span", { class: "q-dot", ariaHidden: "true" }),
        el("kbd", { text: String(ci + 1) }),
        sImg,
        el("span", { class: "q-text" },
          el("span", { class: "q-label", text: label }),
          priceVal ? el("span", { class: "q-desc", text: priceVal }) : null),
        salEl);
      radios.push({ spid: cand.sp_id, radio });
      curRadios.push(radio);

      radio.addEventListener("change", async () => {
        if (!radio.checked || busy || !sessionId || cand.sp_id === activeSpid) return;
        recordFeature("squad_screenshot_pick");
        clearErr();
        const prevActive = activeSpid;
        const prevView = team?.view || null;
        busy = true;
        radios.forEach(({ radio: r }) => { r.disabled = true; });
        try {
          const res = await fetch("/api/team/screenshot-pick", {
            method: "POST",
            headers: { ...headers(), ...adminHeader() },
            body: JSON.stringify({
              session_id: sessionId,
              slot_index: amb.slot_index,
              sp_id: cand.sp_id,
              grade: cand.grade || 8,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            const restore = radios.find((x) => x.spid === prevActive);
            if (restore) restore.radio.checked = true;
            fail(data.detail || "선수를 바꾸지 못했어요.");
            return;
          }
          activeSpid = cand.sp_id;
          if (data.view) {
            if (team) {
              team = { ...team, view: data.view, label: data.label || team.label };
              showTeam();
            }
            if (prevView && shownSquad === prevView) showSquad(data.view);
          }
        } catch {
          const restore = radios.find((x) => x.spid === prevActive);
          if (restore) restore.radio.checked = true;
          fail("연결이 끊겨 선수를 바꾸지 못했어요.");
        } finally {
          busy = false;
          radios.forEach(({ radio: r }) => { r.disabled = false; });
        }
      });

      group.append(row);
    });
    groups.push(group);
    stepRadios.push(curRadios);
  }

  let prevBtn = null;
  const submit = el("button", { type: "submit", class: "q-submit", text: multiStep ? "다음" : "확인 완료" });

  const goStep = (nextIdx) => {
    const clamped = Math.max(0, Math.min(ambiguous.length - 1, nextIdx));
    if (clamped === step && groups.some((g) => !g.hidden)) return;
    const dir = clamped >= step ? "is-enter-next" : "is-enter-prev";
    step = clamped;
    clearErr();
    groups.forEach((g, i) => {
      const show = i === step;
      g.hidden = !show;
      g.classList.remove("is-enter-next", "is-enter-prev");
      if (show) {
        void g.offsetWidth;
        g.classList.add(dir);
      }
    });
    if (multiStep && prevBtn) prevBtn.disabled = step === 0;
    submit.textContent = step < ambiguous.length - 1 ? "다음" : "확인 완료";
  };

  if (multiStep) {
    prevBtn = el("button", { type: "button", class: "q-prev", text: "이전", disabled: true });
    prevBtn.addEventListener("click", () => goStep(step - 1));
  }

  const dismiss = () => { form.classList.add("leaving"); setTimeout(() => form.remove(), 250); };
  const close = el("button", { type: "button", class: "q-close", text: "✕", ariaLabel: "선택지 닫기", title: "닫기" });
  close.addEventListener("click", dismiss);
  const missNote = Array.isArray(unmatched) && unmatched.length
    ? el("p", { class: "q-miss", text: `인식하지 못한 선수: ${unmatched.join(", ")}` })
    : null;
  const actions = el("div", { class: multiStep ? "q-actions is-stepper" : "q-actions" }, prevBtn, submit);

  form.append(el("div", { class: "q-in" },
    close,
    el("div", { class: "q-sub", text: "가장 유력한 카드로 먼저 첨부했어요. 다르면 골라 주세요." }),
    ...groups,
    missNote,
    el("div", { class: "q-err" }, el("div", {}, err)),
    actions));

  if (multiStep) {
    groups.forEach((g, i) => { g.hidden = i !== 0; });
  }

  const advance = () => {
    if (step < ambiguous.length - 1) goStep(step + 1);
    else dismiss();
  };
  form.addEventListener("submit", (ev) => { ev.preventDefault(); advance(); });
  form.addEventListener("keydown", (ev) => {
    if (ev.isComposing || ev.altKey) return;
    if (ev.key === "Escape") { ev.preventDefault(); dismiss(); $("msg").focus(); return; }
    if (ev.key === "Enter" && ev.target.type !== "submit" && ev.target !== close && ev.target !== prevBtn) {
      ev.preventDefault();
      advance();
      return;
    }
    if (multiStep && !ev.ctrlKey && !ev.metaKey && (ev.key === "ArrowLeft" || ev.key === "ArrowRight")) {
      ev.preventDefault();
      goStep(step + (ev.key === "ArrowRight" ? 1 : -1));
      return;
    }
    if (ev.ctrlKey || ev.metaKey || !/^[1-9]$/.test(ev.key)) return;
    const r = (stepRadios[step] || [])[+ev.key - 1];
    if (!r || r.disabled) return;
    ev.preventDefault();
    r.checked = true;
    r.focus();
    r.dispatchEvent(new Event("change", { bubbles: true }));
  });
  appendChatMessage(form);
  $("log").scrollTop = $("log").scrollHeight;
}

$("ss-ok").addEventListener("click", async () => {
  if (!ssImg || ssBusy) return;
  ssBusy = true;
  $("ss-ok").disabled = true;
  $("ss-preview-wrap").hidden = true;
  $("ss-hint").className = "hint";
  $("ss-hint").textContent = "";
  $("ss-foot").hidden = true;
  $("ss-drop").hidden = false;
  ssDrop.startProgress(ssFileMeta.name, ssFileMeta.size);
  recordFeature("squad_screenshot");
  try {
    const dataUrl = encodeScreenshotCanvas(ssImg, ssCropNorm, ssCropNorm ? 1400 : 1920);
    const res = await fetch("/api/squad-maker/import-screenshot", {
      method: "POST",
      headers: { ...headers(), ...adminHeader() },
      body: JSON.stringify({ image: dataUrl, mode: ssMode, session_id: sessionId, surface: "main_chat" }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok && res.status === 401 && beta) askLogin(data.detail);
    if (!res.ok) {
      recordFeature("squad_screenshot_fail");
      ssDrop.reset();
      $("ss-drop").hidden = true;
      $("ss-preview-wrap").hidden = false;
      $("ss-hint").className = "hint err";
      $("ss-hint").textContent = data.detail || "스쿼드 이미지를 읽지 못했어요.";
      syncSsFoot();
      return;
    }
    recordFeature("squad_screenshot_ok");
    recordFeature("team_attach");
    const count = data.matched_count || data.view?.players?.length || 0;
    await ssDrop.complete({
      title: "첨부 완료",
      sub: `${ssFileMeta.name || "스크린샷"} · ${count}명 인식`,
    });
    sessionId = data.session_id || sessionId;
    const mentionText = data.mode === "manager" ? `${data.mention} (감독모드)` : data.mention;
    team = { view: data.view, mention: mentionText, label: data.label || "스크린샷 인식" };
    showTeam();
    ssBusy = false;
    closeScreenshotBox();
    if (data.ambiguous?.length) {
      addScreenshotAmbiguousCard(data.ambiguous, data.unmatched);
    } else if (data.unmatched?.length) {
      appendChatMessage(el("div", { class: "msg note", text: `스크린샷에서 인식하지 못한 선수: ${data.unmatched.join(", ")}` }));
      $("log").scrollTop = $("log").scrollHeight;
    }
  } catch {
    recordFeature("squad_screenshot_fail");
    ssDrop.reset();
    $("ss-drop").hidden = true;
    $("ss-preview-wrap").hidden = false;
    $("ss-hint").className = "hint err";
    $("ss-hint").textContent = "연결이 끊겼어요. 인터넷 연결을 확인하고 다시 해 주세요.";
    syncSsFoot();
  } finally {
    ssBusy = false;
    $("ss-ok").disabled = !ssImg;
  }
});
$("msg").addEventListener("keydown", (ev) => { // 빈 입력창에서 지우기 = 붙인 태그 떼기
  if (ev.key === "Backspace" && !$("msg").value) {
    if (playerTags.length) dropPlayerTag();
    else if (viewTag) dropViewTag();
    else if (team) dropTeam();
  }
});
$("team-ok").addEventListener("click", loadTeam);
document.addEventListener("pointerdown", (ev) => { // 칸 밖을 누르면 닫힌다
  if (!$("team-box").hidden && !$("team-box").contains(ev.target)) closeTeamBox();
  if (!$("ss-box").hidden && !$("ss-box").contains(ev.target)) closeScreenshotBox();
});
$("team-off").addEventListener("click", dropTeam);
$("team-name").addEventListener("keydown", (ev) => {
  if (ev.key === "Enter" && !ev.isComposing) { ev.preventDefault(); loadTeam(); }
  if (ev.key === "Escape") closeTeamBox();
});
// 채팅에 "/admin": 답변 기록 페이지로 간다 (관리자 계정인지는 그 페이지가 확인한다)
function adminPrompt() {
  location.href = "/admin";
}
const note = (text) => say("bot note done", text); // 명령어가 적용됐다는 안내
$("model-cancel").addEventListener("click", () => $("model-dialog").close("no")); // 제출 버튼이 아니어야 창 안의 Enter가 '적용'이 된다
// /model이나 명령어 목록에서 /model을 고르면 뜨는 선택창. 지금 설정이 골라져 있다
async function pickModel() {
  const dialog = $("model-dialog"), now = model || { key: DEFAULT_MODEL }; // 고르지 않았으면 기본 Standard
  $("model-opts").replaceChildren(...Object.entries(MODELS).map(([key, [, name]]) => el("label", { class: "opt" },
    el("input", { type: "radio", name: "model", value: key, checked: key === now.key }), el("b", { text: name }),
    key === DEFAULT_MODEL ? el("span", { class: "tag", text: "기본" }) : null)));
  dialog.returnValue = "";
  dialog.showModal();
  dialog.querySelector("input[name=model]:checked").focus(); // 처음 포커스는 고른 줄에 (아니면 맨 위 줄에 가서 두 줄이 강조돼 보인다)
  await new Promise((done) => dialog.addEventListener("close", done, { once: true }));
  $("msg").focus();
  if (dialog.returnValue !== "yes") return;
  const picked = { key: dialog.querySelector("input[name=model]:checked").value };
  model = picked.key === DEFAULT_MODEL ? null : picked; // 기본과 같으면 기본으로 (첫 질문 답 캐시도 쓴다)
  note(modelText(picked));
}
// /unlimit·/labs: 이 대화(세션)의 설정을 서버가 기억해야 해서 서버에 보내지만, 모델을 거치지 않으니 질문처럼 그리지 않고 안내 한 줄만
async function sessionCommand(name) {
  try {
    const res = await fetch("/api/chat", { method: "POST", headers: headers(),
                                           body: JSON.stringify({ message: name, session_id: sessionId }) });
    if (res.status === 404) return invalidCommand(); // 로그인하지 않았거나, /labs는 웹 조사를 쓸 수 없는 서버면 없는 명령어
    if (res.status === 401) {
      const d = await res.json().catch(() => ({}));
      if (beta) askLogin(typeof d.detail === "string" ? d.detail : "로그인하면 쓸 수 있어요.");
      return;
    }
    let text = "";
    for (const line of (await res.text()).split("\n")) {
      if (!line) continue;
      const ev = JSON.parse(line);
      if (ev.type === "start") sessionId = ev.session_id ?? sessionId;
      if (ev.type === "delta") text += ev.text;
    }
    note(res.ok && text ? `${name}: ${text}` : `${name}: 적용하지 못했어요.`);
  } catch { note(`${name}: 적용하지 못했어요.`); }
}
// "/"로 시작하면 모델에 보내지 않는다: 아는 명령어면 실행, 아니면 invalid command.
function command(text) {
  const [name, ...flags] = text.split(/\s+/);
  const cmd = name.toLowerCase();
  const only = (allowed) => new Set(flags).size === flags.length && flags.every((f) => allowed.includes(f));
  if ((cmd === "/unlimit" || cmd === "/labs") && !flags.length) return sessionCommand(cmd);
  if (cmd === "/admin" && !flags.length) return adminPrompt();
  if (cmd === "/trace" && !flags.length) {
    traceOn = !traceOn; // 기본으로 켬. 한 번 더 치면 끈다 (새로고침하면 다시 켬)
    return note(traceOn ? "/trace 적용: 모델이 생각하는 과정을 보여 줘요." : "/trace 해제: 모델이 생각하는 과정을 더는 보여 주지 않아요.");
  }
  if (cmd === "/model" && !flags.length) return pickModel(); // 모델 선택창
  if ((cmd === "/help" || cmd === "/tour") && !flags.length) { // /tour는 처음 이름
    note(`${cmd}: 둘러보기를 시작해요.`);
    return launchTour();
  }
  invalidCommand();
}
function invalidCommand() {
  appendChatMessage(el("div", { class: "msg bot note" }, el("em", { text: "invalid command." })));
  $("log").scrollTop = $("log").scrollHeight;
}

// '…': 답이 써지는 중에 위로 올려 읽으면 뜬다. 누르면 맨 아래로, 맨 아래 가까이 내려오면 저절로 사라진다
$("jump").addEventListener("click", () => {
  const log = $("log");
  log.scrollTo({ top: log.scrollHeight, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
});
$("log").addEventListener("scroll", () => {
  const log = $("log");
  if (log.scrollHeight - log.scrollTop - log.clientHeight < 40) $("jump").hidden = true;
}, { passive: true });

$("chat-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const text = $("msg").value.trim();
  if (!text || inflight) return; // 답을 기다리는 중에는 입력한 글을 그대로 둔다
  $("msg").value = "";
  updateSendButton();
  if (text.startsWith("/")) return command(text);
  send(text);
});
// 봇 아바타는 챗봇 칸 안에서 포인터를 따라 보고, 누르면 표정으로 반응한다.
chatAvatar = eyeTracker({ size: 36, shape: "Hex flat", eyeScale: 1.35, follow: 25, within: "#chat", label: "FCLM" });
$("chat-avatar").replaceWith(chatAvatar);
const stopWordRoll = mountWordRoll($("chat-word-roll"), [
  { text: "스쿼드", color: "var(--accent)" },
  { text: "신규 특성", color: "#fbbf24" },
  { text: "선수", color: "#f9a8d4" },
  { text: "포메이션", color: "#7dd3fc" },
  { text: "경기력", color: "#86efac" },
  { text: "모든 FC온라인", color: "#fdba74" },
]);
// 12~1월에만 메인 챗봇 칸(#chat) 안에서 눈이 내리고 쌓이며, 마우스로 쓸어 치울 수 있다
// 첫 질문을 보내거나 저장된 세션을 열면 눈은 걷는다 (stopSnow)
const snowMonth = new Date().getMonth();
const snowSeason = snowMonth === 11 || snowMonth === 0;
const liteOn = () => isLite();
const syncSnow = () => {
  if (!snowSeason || snowUsed || $("log")?.childElementCount) return;
  if (liteOn() || matchMedia("(prefers-reduced-motion: reduce)").matches) { snowFall?.destroy(); snowFall = null; return; } // 동작 줄이기: 눈은 장식이라 아예 내리지 않는다
  if (snowFall) return;
  import("/static/vendor/falling-snow/index.js").then(({ createFallingSnow }) => {
    const chatEl = $("chat");
    if (!chatEl || snowFall || snowUsed || liteOn() || $("log")?.childElementCount) return;
    snowFall = createFallingSnow({
      root: chatEl,
      surfaces: "#msg-beam",
      amount: 0.45,
      size: 0.82,
      speed: 0.85,
      wind: 0.12,
      style: "mixed",
      depth: 8,
      ground: true,
      melt: 90,
      interactive: true,
      zIndex: 4,
    });
  }).catch(() => {});
};
syncSnow();
window.addEventListener("fclm-lite", syncSnow);
$("msg").addEventListener("input", () => chatAvatar.peek($("msg"))); // 질문을 입력하는 동안 입력창을 내려다본다
for (const button of $("chat-examples").querySelectorAll("button")) {
  button.addEventListener("click", () => {
    const input = $("msg");
    input.value = button.textContent;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const pickLine = (lines) => lines[Math.floor(Math.random() * lines.length)];
const loadLines = (url) => fetch(url).then((r) => r.ok ? r.text() : "").then(
  (text) => text.split("\n").map((line) => line.trim()).filter(Boolean),
);
let homePool = [], shownExamples = "home";
// 화면이 바뀌면 예시 질문도 바꾼다: 모바일은 버튼, PC는 입력창 회색 글씨
function syncExamples() {
  const key = exampleKey();
  if (key === shownExamples) return;
  shownExamples = key;
  const lines = VIEW_EXAMPLES[key];
  $("chat-examples").querySelectorAll("button").forEach((button, i) => {
    button.dataset.home ??= button.textContent;
    button.textContent = lines?.[i] ?? button.dataset.home;
  });
  if (NARROW.matches || touring || $("log").childElementCount || !(lines || homePool.length)) return;
  clearTimeout(typing);
  setHint(pickLine(lines || homePool), true);
}
loadLines("/static/examples.txt").then((examples) => {
  const buttons = $("chat-examples").querySelectorAll("[data-random-example]");
  const pool = homePool = [...new Set(examples)];
  const desktop = matchMedia("(min-width: 861px)").matches; // 모바일은 예시 질문 버튼을 그대로 쓴다
  if (desktop && pool.length && !$("log").childElementCount) setHint(pickLine(viewExamples() ?? pool), true); // PC 첫 화면 예시는 입력창 회색 글씨 (Tab으로 채움)
  // 인사 단어가 다 굴러가고(10초) 조금 뒤인 15초부터 9초마다 예시를 바꾼다. 두 번째는 @ 도움말 (Tab으로 채우지 않음). 첫 질문을 보내면 멈춘다
  // 바꿀 때는 지금 글씨를 지우고 새 글씨를 한 글자씩 친다 (타자기)
  // 창이 가려져 있는 동안은 건너뛴다: 브라우저가 숨은 탭의 타이머를 몰아 두었다가 돌아올 때 한꺼번에 돌려 예시가 수십 번 휙휙 바뀌었다
  let turn = 0;
  const rotate = () => {
    if (document.hidden || touring) return setTimeout(rotate, 9000); // 화면을 구경하는 동안은 tourChat이 쓴다
    if (!desktop || !pool.length || $("log").childElementCount) return;
    const help = ++turn === 2 && chatGuides.find((line) => line.startsWith("@"));
    const text = help || pickLine(viewExamples() ?? pool);
    typeHint(text, () => setHint(text, !help));
    setTimeout(rotate, 9000);
  };
  setTimeout(rotate, 15000);
  if (pool.length < buttons.length) return;
  for (const button of buttons) {
    const question = pickLine(pool);
    setHomeExample(button, question);
    pool.splice(pool.indexOf(question), 1);
  }
}).catch(() => {});

let chatGuides = [];
loadLines("/static/hints.txt").then((lines) => {
  const start = lines.indexOf("# 가이드");
  if (start < 0) return;
  const end = lines.findIndex((line, index) => index > start && line.startsWith("# "));
  chatGuides = lines.slice(start + 1, end < 0 ? undefined : end);
}).catch(() => {});

function startChatNotices() {
  const sub = $("chat-sub");
  const lines = ["시세와 게임 데이터는 수집한 시각 기준이라 이적시장에 따라 조금 다를 수 있어요.",
    "FCLM도 틀릴 수 있어요. 중요한 정보는 한 번 더 확인해 주세요.", null];
  let i = -1;
  setInterval(() => { // 흐려지며 살짝 위로 빠지고, 다음 문구가 아래에서 떠오른다 (CSS #chat-sub)
    i = (i + 1) % lines.length;
    if (i === 2 && !chatGuides.length) i = 0;
    sub.classList.add("out");
    setTimeout(() => {
      sub.textContent = lines[i] ?? pickLine(chatGuides);
      sub.classList.replace("out", "in");
      void sub.offsetWidth; // 'in' 자리에서 시작해 제자리로 돌아오게
      sub.classList.remove("in");
    }, 300);
  }, 20000);
}

const svFilters = {};
const rankTabs = [...$("rank-mode").querySelectorAll('[role="tab"][data-mode]')];
let chartTransition = null;

function chartRows(rm) {
  const chart = $(FACES[rm].chart);
  const top = chart.getBoundingClientRect().top;
  const rows = new Map();
  for (const row of chart.querySelectorAll(".row")) {
    const rect = row.getBoundingClientRect();
    if (!rect.height) continue;
    const bar = row.querySelector(".track > span");
    rows.set(row.dataset.key, { row, bar, y: rect.top - top, width: bar.getBoundingClientRect().width });
  }
  return rows;
}

function animateChart(rm) {
  if (rankMode !== rm || !chartTransition) return;
  const { key, rows } = chartTransition;
  chartTransition = null;
  if (key !== distKey(rm) || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const timing = { id: "rank-change", duration: 330, easing: "cubic-bezier(.22,.8,.25,1)" };
  for (const [name, { row, bar, y, width }] of chartRows(rm)) {
    const old = rows.get(name);
    if (!old) {
      row.animate([{ opacity: 0 }, { opacity: 1 }], timing);
      continue;
    }
    row.animate([{ translate: `0 ${old.y - y}px` }, { translate: "0 0" }], timing);
    bar.animate([{ width: `${old.width}px` }, { width: `${width}px` }], timing);
  }
}

function showDistribution(m, dm, min, max, selected = null, highlight = null, { closePanels = false } = {}) {
  if (metaTabOpen) setMetaTab(false);
  const st = modeState[m];
  const changed = st.mode !== dm || st.svMin !== min || st.svMax !== max;
  const switching = rankMode !== m;
  const previous = switching && modeState[rankMode].mode === dm && !matchMedia("(prefers-reduced-motion: reduce)").matches
    ? chartRows(rankMode) : null;
  if (changed) {
    Object.assign(st, { mode: dm, svMin: min, svMax: max, selected: null });
    distModePills[m].set(dm);
    svFilters[m].setRange(min, max, { silent: true });
  }
  if (switching) {
    Object.values(svFilters).forEach((f) => f.close());
    rankMode = m;
    if (m === "manager" && activeNav === "home") recordFeature("manager_open");
    for (const tab of rankTabs) {
      const mode = tab.dataset.mode, active = mode === m;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      $(`dist-${mode}`).hidden = !active;
      $(`detail-${mode}`).hidden = !active;
    }
    // 연속 전환 시 돌아온 차트의 최종 위치를 기준으로 새 모션을 시작한다.
    for (const animation of $(FACES[m].chart).getAnimations({ subtree: true })) {
      if (animation.id === "rank-change") animation.cancel();
    }
    chartTransition = previous?.size ? { key: distKey(m), rows: previous } : null;
  }
  markSelected(m);
  if (st.loadedKey !== distKey(m)) {
    loadChart(m, { closePanels, selectKey: selected, highlightKey: highlight });
    return;
  }
  animateChart(m);
  if (selected && st.selected !== selected) showDetail(selected, m, { closePanels });
  highlightDistRow(m, highlight || selected);
}

for (const [i, tab] of rankTabs.entries()) {
  tab.addEventListener("click", () => {
    if (metaTabOpen) setMetaTab(false);
    if (tab.dataset.mode === rankMode) return;
    const { mode, svMin, svMax } = modeState[rankMode];
    showDistribution(tab.dataset.mode, mode, svMin, svMax);
  });
  tab.addEventListener("keydown", (ev) => {
    if ((ev.key === "ArrowRight" && i === rankTabs.length - 1) || ev.key === "End") { // 맨 끝은 오늘의 메타 탭
      ev.preventDefault();
      $("tab-meta").focus();
      $("tab-meta").click();
      return;
    }
    const next = { ArrowLeft: 1 - i, ArrowRight: 1 - i, Home: 0 }[ev.key];
    if (next === undefined) return;
    ev.preventDefault();
    rankTabs[next].focus();
    rankTabs[next].click();
  });
}
$("tab-meta").addEventListener("click", () => { if (!metaTabOpen) setMetaTab(true); });
$("tab-meta").addEventListener("keydown", (ev) => {
  if (ev.key !== "ArrowLeft" && ev.key !== "Home") return;
  ev.preventDefault();
  rankTabs[ev.key === "Home" ? 0 : 1].focus();
  rankTabs[ev.key === "Home" ? 0 : 1].click();
});
for (const [rm, f] of Object.entries(FACES)) {
  distModePills[rm] = mountPills($(f.distMode), [{ value: "formation", label: "포메이션 분포" }, { value: "team", label: "팀컬러 분포" }], {
    ariaLabel: "분포 보기 전환",
    onChange: (v) => {
      modeState[rm].mode = v;
      modeState[rm].selected = null;
      markSelected(rm);
      loadChart(rm, { closePanels: false });
    },
  });
  svFilters[rm] = mountSquadValueFilter($(f.sv), {
    onChange: ({ min, max }) => {
      modeState[rm].svMin = min;
      modeState[rm].svMax = max;
      modeState[rm].selected = null;
      markSelected(rm);
      loadChart(rm, { closePanels: false });
    },
  });
}

// --- 사이드바 네비게이션 + 왼쪽 칸 뷰 전환 (홈 / 전적검색 / 편의 기능 / 효율) ---
const sharedDeps = {
  api, el, pct, toEok, plain, tile, pitch, photo, IMG, tcImg,
  renderSparkline, attachRankerTeam, sendToSquadMaker, requestCoachCoaching, rankerMenu, TIER_SHORT,
};
// 메뉴 안의 화면(전적 상세·효율 탭·상품 상세…)을 주소의 ? 뒤에 남긴다: 뒤로 가기가 한 단계씩 돌아가고, 새로고침·공유해도 같은 화면이 열린다
const navQuery = {}; // 메뉴별 지금 화면의 ? 뒷부분
const routeQuery = (params) => {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v)).toString();
  return q && `?${q}`;
};
const hereUrl = () => location.pathname + location.search;
let routing = false; // 주소를 보고 화면을 여는 동안에는 화면이 기록을 새로 쌓지 않는다
function setRoute(nav, params, { replace = false } = {}) {
  if (touring) return;
  syncExamples();
  navQuery[nav] = routeQuery(params);
  if (routing || nav !== activeNav) return; // 아직 다른 메뉴면 setNavView가 옮겨 갈 때 이 주소를 쓴다
  const url = NAV_META[nav].path + navQuery[nav];
  if (url === hereUrl()) return;
  if (replace) history.replaceState({ ...history.state, nav }, "", url);
  else history.pushState({ nav, from: hereUrl() }, "", url);
}
// 화면 안의 뒤로 버튼: 바로 앞 기록이 그 윗단계면 기록째 돌아간다(true). 주소로 바로 들어온 화면이면 false → 부른 쪽이 직접 닫는다
function goUp(nav, params) {
  if (touring || history.state?.from !== NAV_META[nav].path + routeQuery(params)) return false;
  history.back();
  return true;
}
function applyRoute(nav) {
  if (!["record", "tools", "efficiency"].includes(nav)) return;
  routing = true;
  try { getPanel(nav).applyRoute(new URLSearchParams(location.search)); } finally { routing = false; }
  syncExamples();
}
function getPanel(id) {
  if (mountedViews[id]) return mountedViews[id];
  const mount = { record: mountRecordView, tools: mountToolsView, efficiency: mountEfficiencyView }[id];
  const deps = { ...sharedDeps, ...(id === "record" && { toEok: squadEok }),
    setRoute: (params, opts) => setRoute(id, params, opts), goUp: (params) => goUp(id, params) };
  return mountedViews[id] = mount($("view-" + id), deps);
}
let squadMakerPromise;
function loadSquadMaker() {
  return squadMakerPromise ??= import("/static/squad-maker-view.js").then(({ mountSquadMakerView }) =>
    mountSquadMakerView($("view-squad-maker"), {
      ...sharedDeps,
      eyeTracker,
      rubberSegment,
      roll,
      POS,
      POS_NAME,
      POS_LINE,
      playerTip,
      hover,
      toMan,
      TRAIT_IMG,
      TRAIT_ICON,
      betaHeaders: authHeader,
      isScreenshotEnabled: () => screenshotEnabled,
      screenshotLocked,
      askScreenshotLogin,
      remoteUserData,
      waitAuthReady: () => authReady,
      getAuthUser: () => authUser(),
      isLoginEnabled: () => beta,
      askAccountLogin: (msg) => askLogin(msg || "로그인하면 계정에 저장되어 다른 기기에서도 이어 볼 수 있어요."),
      getMyCoachNickname: async () => {
        if (!coachNickLoaded && (authUser() || !beta)) await loadCoachNickname({ quiet: true });
        return myCoachNickname;
      },
      openMyCoachSettings: () => guideToCoachNickname(),
      isLoggedIn: () => !!authUser(),
      askReviewLogin: () => askLogin("선수 후기 요약은 로그인하면 쓸 수 있어요."),
      onAuthRequired: (msg) => { if (beta) askLogin(msg || "로그인하면 계속 쓸 수 있어요."); },
      onScreenshotAccessChange: (fn) => { screenshotListeners.add(fn); if (screenshotEnabled) fn(true); },
      sendToMainChat: async (sqPayload) => {
        try {
          const res = await fetch("/api/team/custom", {
            method: "POST",
            headers: headers(),
            body: JSON.stringify({
              title: sqPayload.title || "스쿼드메이커 스쿼드",
              formation: sqPayload.formation || null,
              mode: sqPayload.mode === "manager" ? "manager" : "official",
              team_color: sqPayload.team_color || null,
              slots: sqPayload.slots || [],
              totals: sqPayload.totals || {},
              session_id: sessionId,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) return data.detail || "메인 챗봇으로 보내지 못했어요.";
          recordFeature("team_attach");
          sessionId = data.session_id;
          const mentionText = data.mode === "manager" ? `${data.mention} (감독모드)` : data.mention;
          team = { view: data.view, mention: mentionText, label: data.label };
          showTeam();
          setNavView("home");
          if (data.view) openSquad(data.view);
          $("msg")?.focus();
          return "";
        } catch {
          return "연결이 끊겨 메인 챗봇으로 보내지 못했어요.";
        }
      },
    })
  ).catch((err) => {
    squadMakerPromise = null;
    throw err;
  });
}
let sidebar = null;
const tourHash = location.hash.match(/^#tour(?:=([1-7]))?$/); // 가이드 홈의 "둘러보기"(#tour)나 카드(#tour=단계 번호)로 들어왔다 (tour.js)
let touring = !!tourHash; // 도는 동안은 이용 통계·소식 말풍선을 쉰다
let smExpandRaf = 0;
function animateSquadMakerExpand(fromW, onDone) { // 끝나면 onDone (애니메이션이 없으면 바로)
  cancelAnimationFrame(smExpandRaf);
  const view = $("view-squad-maker");
  if (!view || !fromW || NARROW.matches || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    if (view) view.style.maxWidth = "";
    return onDone();
  }
  const toW = view.getBoundingClientRect().width;
  if (!(toW > fromW + 12)) return onDone();
  const s = { x: fromW, v: 0, t: toW, k: 260, c: 24 };
  let last = 0;
  view.style.maxWidth = `${fromW}px`;
  const tick = (now) => {
    if (!last) last = now;
    const dt = Math.min((now - last) / 1000, 1 / 30);
    last = now;
    for (let k = 0; k < 4; k++) {
      const a = -s.k * (s.x - s.t) - s.c * s.v;
      s.v += a * dt / 4;
      s.x += s.v * (dt / 4);
    }
    view.style.maxWidth = `${Math.max(fromW, s.x).toFixed(1)}px`;
    if (Math.abs(s.x - s.t) < 0.8 && Math.abs(s.v) < 3) {
      view.style.maxWidth = "";
      smExpandRaf = 0;
      onDone();
      return;
    }
    smExpandRaf = requestAnimationFrame(tick);
  };
  smExpandRaf = requestAnimationFrame(tick);
}
function syncNavUrl(nav, { push = true } = {}) {
  const meta = NAV_META[nav];
  if (!meta) return;
  document.title = meta.title;
  const url = meta.path + (navQuery[nav] || "");
  if (url === hereUrl()) return;
  const curPath = (location.pathname || "/").replace(/\/+$/, "") || "/";
  if (push && curPath !== meta.path) history.pushState({ nav }, "", url);
  else history.replaceState({ nav }, "", url);
}
function setNavView(next, { skipOnShow = false, push = true } = {}) {
  if (!["home", "record", "tools", "efficiency", "squad-maker"].includes(next)) return;
  const prevNav = activeNav;
  const prevColW = prevNav !== "squad-maker" && next === "squad-maker" && !NARROW.matches
    ? document.querySelector("main .col")?.getBoundingClientRect().width || 0
    : 0;
  if (next !== prevNav && !touring) {
    recordFeature(next);
    reportVisit(NAV_META[next].path, "");
  }
  if (next === "squad-maker") markSquadMakerSeen();
  activeNav = next;
  document.body.classList.toggle("col-slide", prevNav !== "squad-maker" && next !== "squad-maker"); // 두 칸이 다 보일 때만 폭을 이어서 바꾼다 (스쿼드메이커는 아래에서 따로 늘린다)
  document.body.dataset.nav = next;
  sidebar?.setActive(next, { silent: true });
  syncNavUrl(next, { push });
  Object.values(svFilters).forEach((f) => f.close());
  if (next !== "home") {
    if (shownSquad) showSquad(null);
    if (shownComparison) showComparison(null);
  }
  for (const node of document.querySelectorAll("[data-home-el]")) {
    node.hidden = next !== "home";
  }
  syncDetailStageVisibility();
  for (const node of document.querySelectorAll(".nav-view")) {
    node.hidden = node.dataset.view !== next;
  }
  const show = async () => {
    if (next === "home" || skipOnShow || activeNav !== next) return;
    if (next !== "squad-maker") return getPanel(next).onShow();
    const container = $("view-squad-maker");
    let maker;
    try {
      maker = await loadSquadMaker();
    } catch (err) {
      console.error("loadSquadMaker failed:", err);
      container.textContent = "스쿼드메이커를 불러오지 못했어요. 다른 메뉴로 이동한 뒤 다시 열어 주세요.";
      return;
    }
    if (activeNav === next) {
      maker.onShow();
      liteMonitor?.probeNow("squad-maker", 1200);
    }
  };
  // 폭이 늘어나는 동안엔 검색·렌더를 미뤄 프레임을 비운다 (끝난 뒤 실행)
  if (next === "squad-maker" && prevColW > 0) animateSquadMakerExpand(prevColW, show); else show();
  syncExamples();
}
// 화면 구경(tour.js)의 챗봇 시범: 서버에 묻지 않고 받아 둔 답을 보여준다. clear()가 붙인 말풍선을 떼고 쓰던 글을 돌려놓는다
let tourKeep = null;
const tourChat = {
  start() {
    clearTimeout(typing);
    tourKeep ??= { draft: $("msg").value, hint: $("msg").placeholder, fill: tabFill, nodes: [], timer: 0, stopOrb: null };
    $("msg").value = "";
  },
  ask({ q, a }) {
    const keep = tourKeep, log = $("log"), question = el("div", { class: "msg me", text: q }), bubble = el("div");
    $("msg").value = "";
    $("msg").dispatchEvent(new Event("input"));
    keep.nodes.push(question, bubble);
    log.append(question, bubble);
    pinQuestion(question, bubble);
    keep.stopOrb = thinking(bubble);
    let shown = 0;
    keep.timer = setTimeout(function draw() {
      if (!shown) { keep.stopOrb(); bubble.className = "msg bot arrive"; bubble.removeAttribute("title"); }
      shown += Math.max(2, Math.ceil((a.length - shown) / 12));
      renderMarkdown(bubble, a.slice(0, shown), new Set(), new Set());
      fillPin();
      if (shown < a.length) keep.timer = setTimeout(draw, 16);
    }, 1000);
  },
  hints(lines, i = 0) { // 예시 질문을 쳤다 지웠다 한다
    $("msg").placeholder = ""; // 다 지운 사이에 회색 글씨가 비치지 않게
    typeHint(lines[i], () => { typing = setTimeout(() => tourChat.hints(lines, (i + 1) % lines.length), 1500); }, "value");
  },
  clear() {
    if (!tourKeep) return;
    const { draft, hint, fill, nodes, timer, stopOrb } = tourKeep;
    tourKeep = null;
    stopOrb?.();
    clearTimeout(timer);
    clearTimeout(typing);
    if (nodes.length) { pinned = null; $("log").style.paddingBottom = ""; nodes.forEach((n) => n.remove()); }
    $("msg").value = draft;
    $("msg").dispatchEvent(new Event("input"));
    $("msg").placeholder = hint; tabFill = fill;
  },
};
function resetStats() { // 통계 칸을 처음 모습(공식경기 · 포메이션 분포)으로
  if (metaTabOpen) setMetaTab(false);
  if (rankMode !== "official" || modeState.official.mode !== "formation") showDistribution("official", "formation", null, null);
}
function launchTour(from = 0) {
  if (touring && document.querySelector("dialog.tour[open]")) return;
  touring = true;
  for (const id of ["account-dialog", "acc-coach-dialog", "acc-prompt-dialog", "login-dialog", "model-dialog"]) {
    const dlg = $(id);
    if (dlg?.open) dlg.close();
  }
  showSquad(null);
  showComparison(null);
  setSessDrawer(false);
  gooMenu.close();
  if (activeNav !== "home") setNavView("home", { push: false });
  resetStats();
  Promise.all([import("/static/tour.js"), firstPaint]).then(([{ startTour }]) => startTour({
    go: (view) => setNavView(view, { push: false }),
    stats: resetStats,
    sidebar,
    goo: { open: () => gooMenu.open(), close: () => gooMenu.close() },
    chat: tourChat,
    record: (data) => getPanel("record").openCoachWithData(data),
    demo: () => loadSquadMaker().then((v) => v.demo),
    shop: () => getPanel("efficiency").demo,
    onEnd: () => { touring = false; },
  }, from)).catch((err) => { touring = false; console.error("tour failed:", err); });
}
function applyUiAction(act, { fromClick = false, keepOverlay = false } = {}) {
  if (!act || !act.action) return;
  if (act.action === "start_tour") {
    launchTour();
    return;
  }
  if (act.action === "open_account") {
    openAccount({ focusCoach: act.sub_tab === "coach", focusPrompt: act.sub_tab === "prompt" });
    return;
  }
  if (act.action === "open_coach") {
    showSquad(null);
    showComparison(null);
    const m = act.mode === "manager" ? "manager" : "official";
    if (act.coach_data && !fromClick) {
      getPanel("record").openCoachWithData(act.coach_data, m, { highlight: act.highlight || null });
      setNavView("record", { skipOnShow: true });
    } else if (act.nickname) {
      getPanel("record").openCoach(act.nickname, m, { highlight: act.highlight || null });
      setNavView("record", { skipOnShow: true });
    }
    return;
  }
  if (act.action === "open_distribution") {
    if (!keepOverlay) {
      showSquad(null);
      showComparison(null);
    }
    setNavView("home");
    const m = act.mode === "manager" ? "manager" : "official";
    const dm = act.dist_mode === "team" ? "team" : "formation";
    showDistribution(m, dm, act.sv_min ?? null, act.sv_max ?? null, act.selected, act.highlight, { closePanels: !keepOverlay });
    return;
  }
  if (act.action === "open_nav" && act.nav) {
    if (act.nav === "home") {
      showSquad(null);
      showComparison(null);
    }
    setNavView(act.nav);
    if (act.nav === "home") {
      if (act.sub_tab === "meta") {
        if (act.mode === "official" || act.mode === "manager") metaMode = act.mode;
        setMetaTab(true);
      } else if (metaTabOpen) {
        setMetaTab(false);
      }
    }
    if (act.nav === "tools" && act.sub_tab) getPanel("tools").setTab(act.sub_tab);
    if (act.nav === "efficiency" && act.sub_tab) {
      const panel = getPanel("efficiency");
      if (act.sub_tab === "shop" && (act.shop_category || act.shop_budget || act.shop_style || act.shop_risk) && panel.setShopState) {
        panel.setShopState({
          category: act.shop_category,
          budget: act.shop_budget,
          style: act.shop_style,
          risk: act.shop_risk,
        });
      } else {
        panel.setTab(act.sub_tab);
      }
    }
  }
}
function openRecordFor(nickname, mode = rankMode) {
  getPanel("record").openCoach(nickname, mode);
  setNavView("record", { skipOnShow: true });
}
document.body.dataset.nav = activeNav;
for (const a of document.querySelectorAll(".skip-link")) a.addEventListener("click", (e) => { e.preventDefault(); document.querySelector(a.hash).focus(); }); // 주소의 #은 화면 이동에 쓰여 남기지 않는다
sidebar = mountSidebar({
  root: $("sidebar-root"),
  mobileRoot: $("mobile-nav"),
  liteToggle: $("foot-lite"),
  value: activeNav,
  onChange: (id) => setNavView(id),
  onAccount: () => askLogin(),
});
navQuery[activeNav] = location.search;
if (activeNav !== "home") openFromUrl(activeNav);
else syncNavUrl("home", { push: false });
function openFromUrl(nav) {
  navQuery[nav] = location.search;
  const panel = ["record", "tools", "efficiency"].includes(nav);
  setNavView(nav, { push: false, skipOnShow: panel });
  applyRoute(nav); // 처음 여는 메뉴가 기본 화면을 먼저 받아 오지 않게 onShow보다 앞
  if (panel) getPanel(nav).onShow();
}
window.addEventListener("popstate", () => {
  const target = navFromPath();
  if (target !== activeNav) openFromUrl(target);
  else { navQuery[target] = location.search; applyRoute(target); }
});
// 첫 화면: 분포·상세 데이터와 글꼴이 다 오면 스켈레톤을 걷고 한 번에 보여 준다 (늦어도 8초 뒤에는 걷는다)
if (NARROW.matches) $("chat").classList.add("ready"); // 휴대폰은 챗봇 칸이 첫 화면이라 데이터·글꼴을 기다리지 않는다
let liteMonitor = null;
function showLiteAutoToast() {
  document.querySelector(".lite-toast")?.remove();
  const undo = el("button", { type: "button", class: "lite-toast-undo", text: "원래대로" });
  const x = el("button", { type: "button", class: "lite-toast-x", ariaLabel: "닫기", text: "✕" });
  const toast = el("div", { class: "lite-toast", role: "status" },
    el("span", { text: "부드러운 화면을 위해 경량 모드를 켰어요" }),
    undo,
    x,
  );
  let timer = 0;
  const close = () => {
    clearTimeout(timer);
    toast.remove();
    removeEventListener("keydown", onKey);
    removeEventListener("fclm-lite", onLite);
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (!toast.matches(":hover")) close(); }, 10000);
  };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  const onLite = () => close();
  undo.addEventListener("click", () => {
    close();
    setLiteMode(false, { source: "manual" });
  });
  x.addEventListener("click", close);
  toast.addEventListener("pointerleave", schedule);
  addEventListener("keydown", onKey);
  addEventListener("fclm-lite", onLite);
  document.body.append(toast);
  schedule();
}
const firstPaint = Promise.race([Promise.allSettled([loadChart("official"), document.fonts.ready]), new Promise((r) => setTimeout(r, 8000))])
  .then(() => {
    document.documentElement.classList.remove("loading");
    liteMonitor = startAutoLiteMonitor({
      onAutoEnable: () => { if (!touring) showLiteAutoToast(); },
    });
    loadMetaBriefing("official");
    loadMetaBriefing("manager");
    if (!modeState.manager.loadedKey && !modeState.manager.chartRequest) loadChart("manager", { closePanels: false });
  });

function returningGreeting(hour) {
  const lines = ["천천히 둘러볼까요?", "오늘은 어떤 게 궁금해요?", "다시 오셨네요, 구단주님!",
    "구단주님, 안녕하세요!", "또 만났네요, 구단주님!"];
  if (hour < 6) lines.push("구단주님, 아직 안 주무셨어요?", "조용한 새벽이네요.", "한 판만 더 하고 잘까요?");
  else if (hour < 11) lines.push("좋은 아침이에요!", "커피 한 잔 마시며 이야기해 볼까요?");
  else if (hour < 14) lines.push("점심은 드셨나요, 구단주님?", "FC 온라인 얘기 좀 할까요?");
  else if (hour < 18) lines.push("나른한 오후네요.");
  else if (hour < 21) lines.push("저녁은 드셨나요, 구단주님?", "오늘 경기는 어떠셨어요?");
  return pickLine(lines);
}

// 기존 가이드의 방문 기록을 함께 사용해 이전부터 방문한 구단주도 알아본다.
let firstVisit = false;
try {
  firstVisit = localStorage.getItem("fclm-guide-hint") !== "1";
  if (firstVisit) localStorage.setItem("fclm-guide-hint", "1");
  else $("chat-greeting").textContent = returningGreeting(new Date().getHours());
} catch {}

// 스쿼드메이커 소식: 이 기기에서 한 번만 말풍선을 띄우고, 스쿼드메이커에 들어가 볼 때까지 메뉴에 점을 남긴다.
// 처음 온 사람은 이 소식이 먼저고, 가이드 말풍선은 다음 방문으로 미룬다 (한 화면에 말풍선 하나)
function store(k, v) { try { return v === undefined ? localStorage.getItem(k) : v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { return "1"; } }
function markSquadMakerSeen() {
  store("fclm-sm-seen", "1");
  document.querySelectorAll('[data-id="squad-maker"].has-new').forEach((b) => b.classList.remove("has-new"));
}
if (store("fclm-sm-seen") !== "1") document.querySelectorAll('.sb-it[data-id="squad-maker"], .mnav-btn[data-id="squad-maker"]').forEach((b) => b.classList.add("has-new"));
const smNews = !touring && store("fclm-sm-news") !== "1";
let guideLater = store("fclm-guide-later") === "1";
if (smNews) {
  store("fclm-sm-news", "1");
  if (firstVisit) { store("fclm-guide-later", "1"); firstVisit = false; }
  firstPaint.then(() => setTimeout(showSquadNews, 900));
} else if (guideLater) { store("fclm-guide-later", null); firstVisit = true; }

function showSquadNews() {
  if (activeNav === "squad-maker") return;
  const narrow = NARROW.matches;
  const btn = document.querySelector(narrow ? '.mnav-btn[data-id="squad-maker"]' : '.sb-it[data-id="squad-maker"]');
  if (!btn) return;
  if (!narrow) sidebar.open();
  const bubble = el("div", { class: `sm-news${narrow ? " above" : ""}`, role: "status" });
  const go = el("button", { type: "button", class: "sm-news-go" }, el("strong", {}, "스쿼드메이커에 새 기능이 생겼어요."), el("span", {}, "챗봇이 추천한 스쿼드를 옮겨 와 고치고, 카드형·수묵화 이미지로 저장해 보세요."));
  const x = el("button", { type: "button", class: "sm-news-x", ariaLabel: "닫기" }, "✕");
  bubble.append(go, x);
  document.body.append(bubble);
  const place = () => {
    const r = btn.getBoundingClientRect();
    if (!narrow) return Object.assign(bubble.style, { position: "fixed", top: `${r.top + r.height / 2}px`, left: `${r.right + 14}px` });
    const beam = $("msg-beam").getBoundingClientRect(); // 휴대폰: 아래쪽 메뉴 위. 질문 입력칸이 보이면 그 위 (가리지 않게)
    bubble.style.bottom = `${innerHeight - (beam.height && beam.top > innerHeight / 2 ? Math.min(beam.top, r.top) : r.top) + 8}px`;
  };
  if (narrow) place(); else setTimeout(place, 450); // 넓은 화면: 메뉴가 다 펼쳐진 뒤 자리를 잡는다
  bubble.hidden = !narrow; if (!narrow) setTimeout(() => (bubble.hidden = false), 450);
  const close = (keepMenu) => {
    bubble.remove(); clearTimeout(timer);
    removeEventListener("keydown", onKey); removeEventListener("resize", onResize); document.removeEventListener("pointerdown", onDown, true);
    if (!narrow && !keepMenu) sidebar.close();
  };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  const onResize = () => close();
  const onDown = (e) => { if (!bubble.contains(e.target) && !btn.contains(e.target)) close(); };
  const timer = setTimeout(() => { if (!bubble.matches(":hover")) close(); }, 10000);
  addEventListener("keydown", onKey); addEventListener("resize", onResize); document.addEventListener("pointerdown", onDown, true);
  go.addEventListener("click", () => { close(); sidebar.setActive("squad-maker", { silent: false }); });
  x.addEventListener("click", () => close());
  btn.addEventListener("click", () => close(true), { once: true });
  if (narrow) return;
  // 사용자가 메뉴를 스쳐 지나가 메뉴가 스스로 접히면 말풍선도 같이 닫는다 (말풍선 위에 있는 동안은 기다린다)
  const rail = btn.closest(".sb-rail"), folded = () => rail.dataset.state !== "expanded" && !bubble.matches(":hover") && close(true);
  new MutationObserver(folded).observe(rail, { attributes: true, attributeFilter: ["data-state"] });
  bubble.addEventListener("pointerleave", folded);
}

if (touring) {
  history.replaceState(history.state, "", location.pathname); // 새로고침하면 다시 시작하지 않게
  touring = false;
  launchTour(Number(tourHash[1]) || 0);
}

const guideBubble = document.querySelector(".guide-bubble");
if (guideBubble && firstVisit && !touring) {
  let dismissed = false;
  const hide = () => {
    if (dismissed) return;
    dismissed = true;
    guideBubble.hidden = true;
    clearTimeout(timer);
    removeEventListener("keydown", onKey);
    $("msg")?.removeEventListener("focus", hide);
    $("send")?.removeEventListener("pointerdown", hide);
  };
  const onKey = (e) => { if (e.key === "Escape") hide(); };
  const timer = setTimeout(hide, 15000); // 읽고 넘어가지 않아도 이만큼 지나면 스스로 사라진다
  setTimeout(() => { if (!dismissed) guideBubble.hidden = false; }, 700); // 첫 화면이 그려진 뒤 살짝 늦게
  addEventListener("keydown", onKey);
  $("msg")?.addEventListener("focus", hide);
  $("send")?.addEventListener("pointerdown", hide);
  guideBubble.closest("a")?.addEventListener("click", hide);
  // ✕: 링크 안에 있으니 가이드로 넘어가지 않게 막고 말풍선만 닫는다 (키보드는 Esc)
  guideBubble.querySelector(".gb-x")?.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); hide(); });
}

// 두 칸 사이 손잡이 (메인, 넓은 화면): 왼쪽으로 끌면 채팅창이 넓어진다. 왼쪽 칸은 스쿼드 경기장(최대 494px + 칸 여백)까지만 줄고,
// 오른쪽으로는 기본 폭(45:55, 효율 분석은 반반)까지. 키보드: ←→ 40px. 새로고침하면 기본 폭으로
const split = $("split");
if (split) {
  const main = document.querySelector("main"), MIN = 536, STEP = 40;
  let left = null; // null = 기본 폭 (CSS와 같은 식)
  const padL = () => parseFloat(getComputedStyle(main).paddingLeft); // 넓은 화면은 사이드바 손잡이 자리까지 30px
  const base = () => { const w = main.clientWidth - padL() - 16 - 16; return document.body.dataset.nav === "efficiency" ? w / 2 : Math.max(w * .45, Math.min(MIN, w / 2)); }; // main 오른쪽 여백 16px, 두 칸 사이 16px
  const set = (px) => {
    const h = base();
    left = Math.max(MIN, px) >= h ? null : Math.max(MIN, px); // 화면이 좁아 최소 폭이 기본 폭을 넘으면 기본 그대로
    if (left === null) main.style.removeProperty("--left"); else main.style.setProperty("--left", `${left}px`);
    split.setAttribute("aria-valuenow", String(Math.round(((left ?? h) / (main.clientWidth - padL() - 32)) * 100)));
  };
  split.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    split.setPointerCapture(e.pointerId);
    split.classList.add("dragging");
    document.body.classList.add("resizing");
  });
  split.addEventListener("pointermove", (e) => {
    if (split.hasPointerCapture(e.pointerId)) set(e.clientX - main.getBoundingClientRect().left - padL() - 8); // 손잡이 가운데 = 왼쪽 칸 끝 + 8px
  });
  const end = () => { split.classList.remove("dragging"); document.body.classList.remove("resizing"); };
  split.addEventListener("lostpointercapture", end);
  split.addEventListener("keydown", (e) => {
    const now = left ?? base();
    if (e.key === "ArrowLeft") set(now - STEP);
    else if (e.key === "ArrowRight") set(now + STEP);
    else return;
    e.preventDefault();
  });
  set(Infinity); // 처음 폭을 화면낭독기 값(aria-valuenow)에도 맞춘다
  addEventListener("resize", () => left && set(left)); // 창이 줄어 기본 폭을 넘으면 기본으로
  // 효율 분석은 기본 폭이 달라서 드나들 때 기본으로 되돌린다
  new MutationObserver(([m]) => [m.oldValue, document.body.dataset.nav].includes("efficiency") && set(Infinity)).observe(document.body, { attributeFilter: ["data-nav"], attributeOldValue: true });
}
