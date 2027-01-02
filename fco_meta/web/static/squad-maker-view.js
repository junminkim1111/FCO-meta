import { recordFeature, adminHeader } from "/static/feature-usage.js";
// Interactive Squad Maker workspace (Nexon Squad Maker parity):
// - Left: squad maker (title·tabs → one-line summary → toolbar with ⋯ menu → pitch → collapsible bench)
// - Right: squad AI chat, always shown; the search icon in its header swaps to the manual name search
// - 11 starters + 7 bench subs + adapt level + affiliation/enhance/relation team colors
// - Team tactics, player detail (shared with compare) and season switch, localStorage vault

import { warmTooltip } from "/static/warm-tooltip.js";
import { mountStreamingChat, S as spring, step as springStep, settled as springSettled } from "/static/streaming-reply.js";
import { dynamicMenu } from "/static/dynamic-menu.js";
import { squishSwitch } from "/static/squish-switch.js";
import { glideSelect } from "/static/glide-select.js";
import { chipShow } from "/static/tag-chip.js"; // 메인 챗봇과 같은 칩 움직임
import { mountGooMenu } from "/static/goo-menu.js"; // 메인 챗봇의 + 메뉴 (@ 구단주 · # 피드)
import { electricBorder } from "/static/electric-border.js"; // 스쿼드봇 원 테두리
import { pixelSwap } from "/static/pixel-swap.js"; // AI가 바꾼 자리 픽셀 교체
import { mountFileDrop } from "/static/file-drop.js";
import { mountOrb } from "/static/orb.js";
import { mergeSyncedCollection } from "/static/auth.js";

const STORAGE_KEY = "fclm-squad-maker-v1";
const VAULT_KEY = "fclm-squad-maker-vault-v1";
const SALARY_CAP = 315;
const BENCH_COUNT = 7;
const OVR_INCREASE = { 1: 0, 2: 1, 3: 2, 4: 4, 5: 6, 6: 8, 7: 11, 8: 15, 9: 17, 10: 19, 11: 21, 12: 24, 13: 27 };
const PREFER_FAMILIES = [["RW", "RM", "RAM"], ["LW", "LM", "LAM"], ["RB", "RWB"], ["LB", "LWB"]];
const DEFAULT_ROLE_OF = {
  0: "GK", 1: "CB", 2: "RWB", 3: "RB", 4: "CB", 5: "CB", 6: "CB", 7: "LB", 8: "LWB",
  9: "DM", 10: "DM", 11: "DM", 12: "RM", 13: "CM", 14: "CM", 15: "CM", 16: "LM",
  17: "RAM", 18: "CAM", 19: "LAM", 20: "CF", 21: "CF", 22: "CF", 23: "RW", 24: "ST", 25: "ST", 26: "ST", 27: "LW",
};
const POS_ALIAS = { LS: "ST", RS: "ST", LF: "CF", RF: "CF", LAM: "CAM", RAM: "CAM", LCM: "CM", RCM: "CM", LDM: "CDM", RDM: "CDM", DM: "CDM", LCB: "CB", RCB: "CB" };

// 공식 넥슨 스쿼드메이커 28개 포지션 존 (Ev) 및 자동 포메이션 판별 (LC)
const PITCH_ZONES = [
  { id: "sw", slot: "SW", code: 1, left: 35, top: 80, width: 30, height: 20 },
  { id: "rwb", slot: "RWB", code: 2, left: 75, top: 60, width: 20, height: 40 },
  { id: "rb", slot: "RB", code: 3, left: 75, top: 77, width: 20, height: 23 },
  { id: "rcb", slot: "RCB", code: 4, left: 50, top: 80, width: 25, height: 20 },
  { id: "cb", slot: "CB", code: 5, left: 25, top: 80, width: 50, height: 20 },
  { id: "lcb", slot: "LCB", code: 6, left: 25, top: 80, width: 25, height: 20 },
  { id: "lb", slot: "LB", code: 7, left: 5, top: 77, width: 20, height: 23 },
  { id: "lwb", slot: "LWB", code: 8, left: 5, top: 60, width: 20, height: 40 },
  { id: "rdm", slot: "RDM", code: 9, left: 50, top: 55, width: 25, height: 20 },
  { id: "cdm", slot: "CDM", code: 10, left: 25, top: 55, width: 50, height: 25 },
  { id: "ldm", slot: "LDM", code: 11, left: 25, top: 55, width: 25, height: 20 },
  { id: "rm", slot: "RM", code: 12, left: 75, top: 30, width: 20, height: 30 },
  { id: "rcm", slot: "RCM", code: 13, left: 50, top: 40, width: 25, height: 20 },
  { id: "cm", slot: "CM", code: 14, left: 25, top: 40, width: 50, height: 20 },
  { id: "lcm", slot: "LCM", code: 15, left: 25, top: 40, width: 25, height: 20 },
  { id: "lm", slot: "LM", code: 16, left: 5, top: 30, width: 20, height: 30 },
  { id: "ram", slot: "RAM", code: 17, left: 50, top: 25, width: 35, height: 20 },
  { id: "cam", slot: "CAM", code: 18, left: 25, top: 25, width: 50, height: 20 },
  { id: "lam", slot: "LAM", code: 19, left: 15, top: 25, width: 35, height: 20 },
  { id: "rf", slot: "RF", code: 20, left: 50, top: 15, width: 25, height: 20 },
  { id: "cf", slot: "CF", code: 21, left: 25, top: 10, width: 50, height: 20 },
  { id: "lf", slot: "LF", code: 22, left: 25, top: 15, width: 25, height: 20 },
  { id: "rw", slot: "RW", code: 23, left: 75, top: 0, width: 20, height: 35 },
  { id: "rs", slot: "RS", code: 24, left: 50, top: 0, width: 25, height: 15 },
  { id: "st", slot: "ST", code: 25, left: 25, top: 0, width: 50, height: 15 },
  { id: "ls", slot: "LS", code: 26, left: 25, top: 0, width: 25, height: 15 },
  { id: "lw", slot: "LW", code: 27, left: 5, top: 0, width: 20, height: 35 },
  { id: "gk", slot: "GK", code: 0, left: 30, top: 105, width: 40, height: 15 },
];
const OUTFIELD_ZONES = PITCH_ZONES.filter((z) => z.id !== "gk");
const ZONE_TIE_PRIORITY = { cb: 0, rcb: 1, lcb: 2, sw: 3 };
const FW_SLOTS = new Set(["LW", "LS", "ST", "RS", "LF", "CF", "RF", "RW"]);
const CAM_SLOTS = new Set(["LAM", "CAM", "RAM"]);
const CM_SLOTS = new Set(["LM", "LCM", "CM", "RCM", "RM"]);
const DM_SLOTS = new Set(["LDM", "CDM", "RDM"]);
const DF_SLOTS = new Set(["LWB", "LB", "LCB", "CB", "RCB", "RWB", "RB", "SW"]);

function nexonXToPx(x) {
  return 6 + Math.max(0, Math.min(100, Number(x ?? 50))) * 0.88;
}
function pxToNexonX(px) {
  return Math.max(4, Math.min(96, (px - 6) / 0.88));
}
function nexonYToPy(y, isGk = false) {
  if (isGk) return 90;
  return 76 - Math.max(0, Math.min(100, Number(y ?? 50))) * 0.67;
}
function nexonTopToPy(top) {
  return 9 + Math.max(0, Math.min(100, Number(top ?? 50))) * 0.67;
}
function pyToNexonTop(py) {
  return Math.max(0, Math.min(100, ((py - 9) / 67) * 100));
}

function resolvePitchZone(nx, nTop, prevZoneId, otherOccupiedIds) {
  const hasCb = otherOccupiedIds?.has("cb");
  const filterSw = (list) => (hasCb ? list : list.filter((z) => z.id !== "sw"));
  const inside = filterSw(
    OUTFIELD_ZONES.filter((z) => nx >= z.left && nx <= z.left + z.width && nTop >= z.top && nTop <= z.top + z.height),
  );
  const pool = inside.length ? inside : filterSw(OUTFIELD_ZONES);
  const swPreferred = hasCb && nTop >= 80 ? (Math.abs(nx - 50) <= 10 ? "sw" : "cb") : null;
  const dist = (z) => Math.hypot(nx - (z.left + z.width / 2), nTop - (z.top + z.height / 2));
  const ranked = [...pool].sort((a, b) => {
    const da = dist(a);
    const db = dist(b);
    if (Math.abs(da - db) > 0.25) return da - db;
    if (swPreferred) {
      if (a.id === swPreferred) return -1;
      if (b.id === swPreferred) return 1;
    }
    if (a.id === prevZoneId) return -1;
    if (b.id === prevZoneId) return 1;
    return (ZONE_TIE_PRIORITY[a.id] ?? 99) - (ZONE_TIE_PRIORITY[b.id] ?? 99);
  });
  const topZone = ranked[0];
  if (!topZone || !prevZoneId || topZone.id === prevZoneId) return topZone;
  const prevCand = pool.find((z) => z.id === prevZoneId);
  if (prevCand && dist(topZone) + 2.5 >= dist(prevCand)) return prevCand;
  return topZone;
}

function calcFormationFromSlots(slots, fallback = "4-2-2-2") {
  const list = Array.isArray(slots) ? slots.slice(0, 11) : [];
  if (!list.length) return fallback;
  const roles = list.map((s) => String(s?.slot || "").toUpperCase());
  const fw = roles.filter((r) => FW_SLOTS.has(r)).length;
  const cam = roles.filter((r) => CAM_SLOTS.has(r)).length;
  const cm = roles.filter((r) => CM_SLOTS.has(r)).length;
  const dm = roles.filter((r) => DM_SLOTS.has(r)).length;
  const df = roles.filter((r) => DF_SLOTS.has(r)).length;
  const mids = [dm, cm, cam].filter((n) => n !== 0);
  const midPart = mids.length ? mids.join("-") : "0";
  const res = `${df}-${midPart}-${fw}`;
  return res === "0-0-0" ? fallback : res;
}

const DEFAULT_SLOTS = [ // 4-2-2-2 (서버 메타가 오기 전 기본 배치)
  { index: 0, slot: "GK", code: 0, x: 50, y: -15 },
  { index: 1, slot: "RCB", code: 4, x: 63, y: 0 },
  { index: 2, slot: "LCB", code: 6, x: 38, y: 0 },
  { index: 3, slot: "RB", code: 3, x: 91, y: 15 },
  { index: 4, slot: "LB", code: 7, x: 11, y: 15 },
  { index: 5, slot: "RDM", code: 9, x: 63, y: 42 },
  { index: 6, slot: "LDM", code: 11, x: 38, y: 42 },
  { index: 7, slot: "RM", code: 12, x: 85, y: 62 },
  { index: 8, slot: "LM", code: 16, x: 15, y: 62 },
  { index: 9, slot: "RS", code: 24, x: 60, y: 100 },
  { index: 10, slot: "LS", code: 26, x: 40, y: 100 },
];

const DEFAULT_TEAM_TACTICS = {
  defensivestyle: 1,
  defwidth: 6,
  defdepth: 6,
  offensive_style_buildup: 1,
  offensive_style_chancecreation: 1,
  offwidth: 6,
  offplayerinbox: 6,
  offcornerkick: 3,
  offfreekick: 3,
  teammentality: 3,
};

// 메인 챗봇과 같은 가격 표시 규칙 (web-ui.js toMan·squadPrice)
// 선수 가격: 만 단위 아래만 버린다 (예: 13억 6,000만, 1조 2,345억 6,000만)
function formatBpClient(bp) {
  if (bp == null || bp <= 0) return "0 BP";
  if (bp < 1e4) return `${Math.round(bp).toLocaleString()} BP`;
  const man = Math.floor(bp / 1e4);
  const jo = Math.floor(man / 1e8), eok = Math.floor((man % 1e8) / 1e4), rest = man % 1e4;
  return [jo && `${jo}조`, eok && `${eok.toLocaleString()}억`, rest && `${rest.toLocaleString()}만`].filter(Boolean).join(" ");
}
// 스쿼드 총 가치: 100억 이상이면 억 단위로 반올림 (예: 194억 7,800만 → 195억, 1조 2,345억 6,000만 → 1조 2,346억)
function formatSquadBp(bp) {
  if (!(bp >= 1e10)) return formatBpClient(bp);
  const eok = Math.round(bp / 1e8), jo = Math.floor(eok / 1e4), rest = eok % 1e4;
  return jo ? `${jo}조${rest ? ` ${rest.toLocaleString()}억` : ""}` : `${eok.toLocaleString()}억`;
}

const TAG_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><g transform="translate(-1.32 1.32)"><path d="M7.02 18.54C5.93 18.54 5.46 18.07 5.46 16.98L5.46 10.95C5.46 10.57 5.57 10.29 5.84 10.03L11.87 4C13.45 2.42 14.8 2.42 16.37 4L20 7.63C21.58 9.2 21.58 10.55 20 12.13L13.97 18.16C13.71 18.43 13.43 18.54 13.05 18.54L7.02 18.54Z"/><circle cx="10.59" cy="13.41" r="1.5"/></g></svg>';
// 경기장 가격 표시: 만 단위 아래는 버린다 (예: 1억 2,345만)
function formatManFloor(bp) {
  const man = Math.floor((bp || 0) / 1e4);
  if (!man) return "–";
  const jo = Math.floor(man / 1e8), eok = Math.floor((man % 1e8) / 1e4), rest = man % 1e4;
  return [jo && `${jo}조`, eok && `${eok.toLocaleString()}억`, rest && `${rest.toLocaleString()}만`].filter(Boolean).join(" ");
}
// 휴대폰 경기장용 짧은 가격: 소수 한 자리까지, 아래는 버린다 (8억 8,500만 → 8.8억, 1조 2,345억 → 1.2조, 1억 미만은 그대로)
function formatShortFloor(bp) {
  if (!(bp >= 1e8)) return formatManFloor(bp);
  const [v, unit] = bp >= 1e12 ? [Math.floor(bp / 1e11) / 10, "조"] : [Math.floor(bp / 1e7) / 10, "억"];
  return `${v.toLocaleString()}${unit}`;
}

function slotOvrForGrade(player, slotName, grade) {
  const g = Math.max(1, Math.min(13, Number(grade || player.grade || 8)));
  const positions = player.positions || {};
  const alias = POS_ALIAS[(slotName || "").toUpperCase()] || (slotName || "").toUpperCase();
  const base = positions[(slotName || "").toUpperCase()] ?? positions[alias] ?? player.base_ovr;
  if (base == null) return player.ovr ?? null;
  return Number(base) + (OVR_INCREASE[g] ?? 0);
}

function refreshPlayerStats(player, slotName, slotCode, grade) {
  const g = Math.max(1, Math.min(13, Number(grade ?? player.grade ?? 8)));
  const prices = player.prices || {};
  const priceBp = prices[String(g)] ?? null;
  const ovr = slotOvrForGrade(player, slotName, g);
  const bonus = player.bonus_detail?.total || 0;
  return {
    ...player,
    position: slotCode,
    code: slotCode,
    slot: slotName,
    grade: g,
    ovr,
    final_ovr: ovr != null ? ovr + bonus : null,
    price_bp: priceBp,
    price: priceBp != null ? formatBpClient(priceBp) : null,
  };
}

export function mountSquadMakerView(container, deps) {
  const {
    api, el, photo, eyeTracker, rubberSegment, roll, IMG, tcImg,
    POS, POS_LINE, playerTip, hover, betaHeaders, sendToMainChat, TRAIT_IMG, TRAIT_ICON,
    isScreenshotEnabled = () => false, onScreenshotAccessChange, screenshotLocked = () => false, askScreenshotLogin, onAuthRequired,
    isLoggedIn = () => false, askReviewLogin,
    remoteUserData = null, waitAuthReady = null, getAuthUser = () => null, isLoginEnabled = () => false, askAccountLogin,
    getMyCoachNickname, openMyCoachSettings,
  } = deps;
  const logoLoading = () => el("div", { class: "rec-loading" }, el("div", { class: "logo-loader", role: "status", ariaLabel: "불러오는 중" }));

  let meta = {
    salary_cap: SALARY_CAP,
    default_formation: "4-2-2-2",
    default_adap: 5,
    default_team_tactics: DEFAULT_TEAM_TACTICS,
    new_traits: [],
    formations: { "4-2-2-2": DEFAULT_SLOTS },
    seasons: [],
  };
  let metaPromise = null;
  let state = loadSavedState();
  const mobile = matchMedia("(max-width: 980px)");
  const defaultTarget = { type: "starter", index: 10 }; // 직접 선택하기 전 배치 기본값
  let selectedTarget = null;
  const multiSel = new Set(); // 경기장에서 범위로 고른 선발 자리들 (2명 이상일 때만 채운다)
  let swapSource = null; // null | { type: "starter"|"sub", index }
  let activeLeftTab = "squad"; // squad | teamcolor | vault
  let tcHighlightIndices = new Set();
  const undoStack = [];
  let refreshSquadCards = () => {}; // 캔버스가 바뀔 때마다 채팅 카드들의 되돌리기/적용하기를 다시 맞춘다 (streamer가 생긴 뒤 연결)
  let aiUpdatedIndices = new Set();
  let evalTimer = 0;
  let evalSeq = 0;

  // Search state
  let advOpen = false;
  let previewGrade = 8;
  let searchResults = [];
  let searchTimer = 0;
  let liveTimer = 0;
  let searchSeq = 0;

  // AI chat overlay state
  let chatOpen = false; // 처음엔 챗봇을 내린 채 (선수 검색 + 빈 경기장)
  let smSessionId = "";
  let attachedTeam = null;
  let busy = false;
  let streamerAbort = null;
  let compPopOpen = false;
  let compMark = "@";
  let compTeamMode = state.mode;
  let syncModeControls = () => {};
  let choiceCardSeq = 0;
  const activeChoiceCards = new Set();
  function dismissActiveChoiceCards(titleText = "직접 답변함", subText = "채팅으로 직접 답변했어요") {
    for (const dismiss of [...activeChoiceCards]) dismiss(titleText, subText);
  }

  // --- Persistence & State Helpers ---
  function emptySlots(formation) {
    const tpls = meta.formations[formation] || DEFAULT_SLOTS;
    return tpls.map((t) => ({ ...t, player: null }));
  }

  function emptySubs() {
    return Array.from({ length: BENCH_COUNT }, (_, index) => ({ index, player: null }));
  }

  function loadSavedState() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      if (raw && Array.isArray(raw.slots) && raw.slots.length === 11) {
        return recomputeClientTotals({
          title: raw.title || "스쿼드메이커",
          formation: raw.formation || "4-2-2-2",
          mode: raw.mode === "manager" ? "manager" : "official",
          adap: 5,
          selected_aff: raw.selected_aff || null,
          selected_rel: raw.selected_rel || null,
          team_tactics: { ...DEFAULT_TEAM_TACTICS, ...(raw.team_tactics || {}) },
          slots: raw.slots,
          subs: Array.isArray(raw.subs) && raw.subs.length === BENCH_COUNT ? raw.subs : emptySubs(),
          team_colors_detail: raw.team_colors_detail || null,
        });
      }
    } catch {}
    return recomputeClientTotals({
      title: "스쿼드메이커",
      formation: "4-2-2-2",
      mode: "official",
      adap: 5,
      selected_aff: null,
      selected_rel: null,
      team_tactics: { ...DEFAULT_TEAM_TACTICS },
      slots: emptySlots("4-2-2-2"),
      subs: emptySubs(),
      team_colors_detail: null,
    });
  }

  let demoKeep = null; // 화면 구경(tour.js)의 시범 중이면, 끝나고 되돌릴 원래 스쿼드
  function persistState() {
    if (demoKeep) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        title: state.title,
        formation: state.formation,
        mode: state.mode,
        adap: state.adap,
        selected_aff: state.selected_aff,
        selected_rel: state.selected_rel,
        team_tactics: state.team_tactics,
        slots: state.slots,
        subs: state.subs,
        team_colors_detail: state.team_colors_detail,
      }));
    } catch {}
  }

  function cloneState() {
    return JSON.parse(JSON.stringify({
      title: state.title,
      formation: state.formation,
      mode: state.mode,
      adap: state.adap,
      selected_aff: state.selected_aff,
      selected_rel: state.selected_rel,
      team_tactics: state.team_tactics,
      slots: state.slots,
      subs: state.subs,
      team_colors_detail: state.team_colors_detail,
    }));
  }

  function pushUndo() {
    undoStack.push(cloneState());
    if (undoStack.length > 15) undoStack.shift();
  }

  function recomputeClientTotals(next) {
    const slots = next.slots;
    const subs = next.subs || emptySubs();
    const adapBonus = Math.max(0, Math.min(5, Number(next.adap || 5)) - 1);
    const filledPlayers = slots.map((s) => s.player).filter(Boolean);
    const subPlayers = subs.map((s) => s.player).filter(Boolean);

    let totalSalary = 0;
    let starterPriceBp = 0;
    let subsPriceBp = 0;
    let unpriced = 0;
    const ovrs = [];
    const lineOvrs = { FW: [], MF: [], DF: [], GK: [] };
    const clubCounts = new Map();
    const nationCounts = new Map();

    for (const s of slots) {
      const p = s.player;
      if (!p) continue;
      if (p.salary != null) totalSalary += Number(p.salary);
      if (p.price_bp != null) starterPriceBp += Number(p.price_bp);
      else unpriced += 1;

      const b = p.bonus_detail?.total != null ? p.bonus_detail.total : adapBonus;
      const effOvr = p.final_ovr != null ? Number(p.final_ovr) : (p.ovr != null ? Number(p.ovr) + b : null);
      if (effOvr != null) {
        ovrs.push(effOvr);
        if (s.code >= 20) lineOvrs.FW.push(effOvr);
        else if (s.code >= 9) lineOvrs.MF.push(effOvr);
        else if (s.code >= 1) lineOvrs.DF.push(effOvr);
        else lineOvrs.GK.push(effOvr);
      }
      for (const c of p.clubs || []) clubCounts.set(c, (clubCounts.get(c) || 0) + 1);
      if (p.nation) nationCounts.set(p.nation, (nationCounts.get(p.nation) || 0) + 1);
    }

    for (const s of subs) {
      const p = s.player;
      if (!p) continue;
      if (p.price_bp != null) subsPriceBp += Number(p.price_bp);
      else unpriced += 1;
    }

    const tcList = [];
    for (const [name, count] of clubCounts) if (count >= 2) tcList.push({ name, count, kind: "club" });
    for (const [name, count] of nationCounts) if (count >= 2) tcList.push({ name, count, kind: "nation" });
    tcList.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

    const lineAvg = {};
    for (const [k, arr] of Object.entries(lineOvrs)) {
      if (arr.length) lineAvg[k] = Math.round(arr.reduce((a, b) => a + b, 0) / arr.length);
    }
    const totalPriceBp = starterPriceBp + subsPriceBp;
    return {
      ...next,
      subs,
      totals: {
        filled: filledPlayers.length,
        subs_filled: subPlayers.length,
        total_salary: totalSalary,
        salary_cap: meta.salary_cap || SALARY_CAP,
        over_salary: totalSalary > (meta.salary_cap || SALARY_CAP),
        starter_price_bp: starterPriceBp,
        subs_price_bp: subsPriceBp,
        total_price_bp: totalPriceBp,
        total_price: totalPriceBp > 0 ? formatSquadBp(totalPriceBp) : "0 BP",
        unpriced,
        avg_ovr: ovrs.length ? Number((ovrs.reduce((a, b) => a + b, 0) / ovrs.length).toFixed(1)) : null,
        line_ovr: lineAvg,
        team_colors: tcList.slice(0, 4),
      },
    };
  }

  function scheduleServerEval(delayMs = 90) {
    clearTimeout(evalTimer);
    const seq = ++evalSeq; // 새 배치 직후 대기 중에도 이전 응답이 덮어쓰지 않게 한다
    evalTimer = setTimeout(async () => {
      const snap = cloneState();
      try {
        const evaluated = await api("/api/squad-maker/evaluate", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...betaHeaders() },
          body: JSON.stringify(snap),
        });
        if (seq !== evalSeq || !evaluated || !Array.isArray(evaluated.slots)) return;
        // 보낸 뒤 캔버스가 바뀌었으면(팀 불러오기처럼 평가를 다시 예약하지 않는 변경 포함) 늦게 온 평가로 덮지 않는다
        if (squadKey(state) !== squadKey(snap)) return;
        state = {
          ...state,
          formation: evaluated.formation || state.formation,
          selected_aff: evaluated.selected_aff,
          selected_rel: evaluated.selected_rel,
          slots: evaluated.slots,
          subs: evaluated.subs || state.subs,
          team_colors_detail: evaluated.team_colors_detail,
          totals: evaluated.totals,
        };
        persistState();
        renderSquadSide();
      } catch {}
    }, delayMs);
  }

  function commitState(next, { pushHistory = true, persist = true, evalServer = true, placement = null, keepMulti = false } = {}) {
    if (!keepMulti) multiSel.clear();
    if (!placement) toastStack.replaceChildren();
    lastPlacement = placement && !mobile.matches ? { ...placement, time: performance.now() } : null;
    notice.hidden = true;
    if (pushHistory) {
      recordFeature(next.formation !== state.formation ? "formation_change" : "squad_edit");
      pushUndo();
    }
    state = recomputeClientTotals(next);
    if (persist) persistState();
    renderSquadSide();
    if (evalServer) scheduleServerEval();
  }

  function remapFormation(nextFm) {
    const tpls = meta.formations[nextFm];
    if (!tpls) return;
    const oldPlayers = state.slots.map((s) => s.player).filter(Boolean);
    const taken = new Array(tpls.length).fill(null);
    const left = [...oldPlayers];

    const pCode = (p) => p.code ?? p.position ?? null;
    tpls.forEach((tpl, i) => {
      const idx = left.findIndex((p) => pCode(p) === tpl.code || (p.slot || "").toUpperCase() === tpl.slot);
      if (idx >= 0) taken[i] = left.splice(idx, 1)[0];
    });
    tpls.forEach((tpl, i) => {
      if (taken[i]) return;
      const role = DEFAULT_ROLE_OF[tpl.code];
      const idx = left.findIndex((p) => DEFAULT_ROLE_OF[pCode(p)] === role);
      if (idx >= 0) taken[i] = left.splice(idx, 1)[0];
    });
    tpls.forEach((tpl, i) => {
      if (taken[i]) return;
      const role = DEFAULT_ROLE_OF[tpl.code];
      const idx = left.findIndex((p) => PREFER_FAMILIES.some((f) => f.includes(role) && f.includes(DEFAULT_ROLE_OF[pCode(p)])));
      if (idx >= 0) taken[i] = left.splice(idx, 1)[0];
    });
    tpls.forEach((_, i) => {
      if (!taken[i] && left.length) taken[i] = left.shift();
    });

    const newSlots = tpls.map((tpl, i) => ({
      ...tpl,
      player: taken[i] ? refreshPlayerStats(taken[i], tpl.slot, tpl.code, taken[i].grade) : null,
    }));
    swapSource = null;
    selectedTarget = null;
    commitState({ ...state, formation: nextFm, slots: newSlots });
  }

  function clearDuplicatePid(nextSlots, nextSubs, pid, keepTarget) {
    if (pid == null) return;
    nextSlots.forEach((s, i) => {
      if (!(keepTarget.type === "starter" && keepTarget.index === i) && s.player?.pid === pid) s.player = null;
    });
    nextSubs.forEach((s, i) => {
      if (!(keepTarget.type === "sub" && keepTarget.index === i) && s.player?.pid === pid) s.player = null;
    });
  }

  // 골키퍼는 GK 자리에만, 필드 선수는 GK 자리 말고만 (후보석은 누구나)
  const isGkCard = (p) => (p?.main_position || "").toUpperCase() === "GK";
  const posBlocked = (p, loc) => !!p && loc.type !== "sub" && isGkCard(p) !== (state.slots[loc.index]?.code === 0);
  function warnPos(p) {
    noticeText.textContent = isGkCard(p) ? "골키퍼는 GK 자리에만 넣을 수 있어요" : "필드 선수는 GK 자리에 넣을 수 없어요";
    noticeUndo.hidden = true;
    notice.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { notice.hidden = true; }, 3000);
  }

  function placeCardInTarget(card, target) {
    const t = target || selectedTarget || defaultTarget;
    if (posBlocked(card, { type: t.type, index: Math.max(0, Math.min(10, t.index)) })) { warnPos(card); return; }
    const nextSlots = state.slots.map((s) => ({ ...s, player: s.player ? { ...s.player } : null }));
    const nextSubs = state.subs.map((s) => ({ ...s, player: s.player ? { ...s.player } : null }));
    clearDuplicatePid(nextSlots, nextSubs, card.pid, t);
    const desiredGrade = card.grade || previewGrade || 8;
    if (t.type === "sub") {
      const idx = Math.max(0, Math.min(BENCH_COUNT - 1, t.index));
      const pos = (card.main_position || "ST").toUpperCase();
      nextSubs[idx].player = refreshPlayerStats(card, pos, card.code ?? 25, desiredGrade);
      if (target) selectedTarget = { type: "sub", index: idx };
    } else {
      const idx = Math.max(0, Math.min(10, t.index));
      const tpl = nextSlots[idx];
      nextSlots[idx].player = refreshPlayerStats(card, tpl.slot, tpl.code, desiredGrade);
      if (target) selectedTarget = { type: "starter", index: idx };
    }
    swapSource = null;
    commitState({ ...state, slots: nextSlots, subs: nextSubs }, { placement: t });
    if (!mobile.matches) showPlacementToast(card.name, targetName());
    if (picker.open) {
      picker.close();
      noticeText.textContent = `${targetName()}에 ${card.name} 배치 완료`;
      noticeUndo.hidden = false;
      notice.hidden = false;
      clearTimeout(noticeTimer);
      noticeTimer = setTimeout(() => { notice.hidden = true; }, 4500);
    }
  }

  function swapTargets(src, dst) {
    if (!src || !dst || (src.type === dst.type && src.index === dst.index)) return;
    const nextSlots = state.slots.map((s) => ({ ...s, player: s.player ? { ...s.player } : null }));
    const nextSubs = state.subs.map((s) => ({ ...s, player: s.player ? { ...s.player } : null }));
    const getP = (loc) => (loc.type === "sub" ? nextSubs[loc.index].player : nextSlots[loc.index].player);
    const setP = (loc, val) => {
      if (loc.type === "sub") {
        if (!val) { nextSubs[loc.index].player = null; return; }
        const pos = (val.main_position || val.slot || "ST").toUpperCase();
        nextSubs[loc.index].player = refreshPlayerStats(val, pos, val.code ?? 25, val.grade);
      } else {
        const tpl = nextSlots[loc.index];
        nextSlots[loc.index].player = val ? refreshPlayerStats(val, tpl.slot, tpl.code, val.grade) : null;
      }
    };
    const pa = getP(src);
    const pb = getP(dst);
    const bad = posBlocked(pa, dst) ? pa : posBlocked(pb, src) ? pb : null;
    if (bad) { swapSource = null; warnPos(bad); renderSquadSide(); return; }
    setP(src, pb);
    setP(dst, pa);
    selectedTarget = { ...dst };
    swapSource = null;
    commitState({ ...state, slots: nextSlots, subs: nextSubs });
  }

  function applyRemoteState(nextState, { highlightChanged = true } = {}) {
    toastStack.replaceChildren();
    pushUndo();
    multiSel.clear();
    const prevIds = new Map(state.slots.map((s) => [s.index, s.player?.sp_id ?? null]));
    const prevGrades = new Map(state.slots.map((s) => [s.index, s.player?.grade ?? null]));
    const prevPlayers = state.slots.map((s) => s.player || null);
    const nextObj = {
      title: nextState.title || state.title,
      formation: nextState.formation || state.formation,
      mode: nextState.mode === "manager" ? "manager" : nextState.mode === "official" ? "official" : (state.mode || "official"),
      adap: Number(nextState.adap ?? state.adap ?? 5),
      selected_aff: nextState.selected_aff ?? state.selected_aff,
      selected_rel: nextState.selected_rel ?? state.selected_rel,
      team_tactics: nextState.team_tactics ? { ...DEFAULT_TEAM_TACTICS, ...nextState.team_tactics } : state.team_tactics,
      slots: (nextState.slots || state.slots).map((s) => ({ ...s })),
      subs: Array.isArray(nextState.subs) && nextState.subs.length === BENCH_COUNT ? nextState.subs.map((s) => ({ ...s })) : state.subs,
      team_colors_detail: nextState.team_colors_detail || null,
    };
    state = nextState.totals ? { ...nextObj, totals: nextState.totals } : recomputeClientTotals(nextObj);
    persistState();
    syncModeControls(state.mode);
    titleInput.value = state.title || "스쿼드메이커";
    syncMenus();

    if (highlightChanged) {
      aiUpdatedIndices = new Set();
      for (const s of state.slots) {
        const spNow = s.player?.sp_id ?? null;
        const grNow = s.player?.grade ?? null;
        if (spNow !== prevIds.get(s.index) || grNow !== prevGrades.get(s.index)) aiUpdatedIndices.add(s.index);
      }
      setTimeout(() => {
        aiUpdatedIndices.clear();
        pitchBox.querySelectorAll(".sm-slot.is-ai-updated").forEach((n) => n.classList.remove("is-ai-updated"));
      }, 1500);
    }
    renderSquadSide();
    if (highlightChanged) playPixelSwaps(prevPlayers);
    // 서버 평가가 돌아오면 경기장을 다시 그리므로, 픽셀 교체가 끝난 뒤로 미룬다
    if (!nextState.team_colors_detail) scheduleServerEval(highlightChanged ? 1300 : 10);
  }

  // AI가 바꾼 자리마다: 이전 얼굴을 새 선수 강화 색 픽셀로 덮었다가 걷으면 새 얼굴 (0.09초 간격으로 차례로)
  const GRADE_COLOR = (g) => (g >= 11 ? "#dfe3f5" : g >= 8 ? "#f9dd62" : g >= 5 ? "#d8d9dc" : g >= 2 ? "#de946b" : "#ffffff");
  const EMPTY_COVER = "/static/favicon-144.png";
  new Image().src = EMPTY_COVER; // 미리 받아 둬야 첫 픽셀부터 로고 색이 나온다
  function playPixelSwaps(prevPlayers) {
    const nodes = pitchBox.querySelectorAll(".sm-slot");
    let n = 0;
    state.slots.forEach((slot, i) => {
      const before = prevPlayers[i], now = slot.player || null;
      if ((before?.sp_id ?? null) === (now?.sp_id ?? null) && (before?.grade ?? null) === (now?.grade ?? null)) return;
      const host = nodes[i]?.querySelector(".ph, .sm-empty-circle");
      if (!host) return;
      let cover = null, from = null;
      if (before) {
        const srcs = [`${IMG}/playersAction/p${before.sp_id}.png`, `${IMG}/players/p${before.pid}.png`];
        cover = el("img", { alt: "", src: srcs.shift() });
        cover.onerror = () => { const s = srcs.shift(); if (s) cover.src = s; else cover.remove(); };
      } else from = el("img", { src: EMPTY_COVER, style: "opacity: .5" }); // 빈 칸은 연한 회색 FCLM 로고 조각이 얼굴로 변한다
      pixelSwap(host, { cover, from, pixelColor: GRADE_COLOR((now || before)?.grade || 1), gridSize: from ? 22 : 14, animationStepDuration: 0.35, delay: n++ * 90 });
    });
  }

  function undoLast() {
    if (!undoStack.length) return false;
    showState(undoStack.pop());
    return true;
  }

  // 챗봇 카드의 되돌리기: 되돌린 뒤 다시 적용할 함수를 돌려준다 (카드 버튼이 "적용하기"로 바뀜)
  // 챗봇 카드용: 보내기 전·후 스쿼드에서 바뀐 선수 (자리, 전, 후)
  function squadChanges(before, after) {
    if (!after) return [];
    const brief = (p) => p && {
      name: (p.name || "?").trim().split(" ").pop(), season: p.season || "", grade: p.grade || null,
      imgs: [`${IMG}/playersAction/p${p.sp_id}.png`, `${IMG}/players/p${p.pid}.png`],
    };
    const key = (p) => (p ? `${p.sp_id}:${p.grade || ""}` : "");
    const out = [];
    const diff = (a = [], b = [], label) => b.forEach((s, i) => {
      const from = a[i]?.player || null, to = s?.player || null;
      if (key(from) !== key(to)) out.push({ slot: label(s, i), from: brief(from), to: brief(to) });
    });
    diff(before.slots, after.slots, (s) => s.slot);
    diff(before.subs, after.subs, (_, i) => `후보${i + 1}`);
    return out;
  }

  // 주전 전원이 바뀌었으면 "통째로 짠 스쿼드"로 보고 카드 제목을 "{소속 팀컬러} 스쿼드 구성"으로
  function addChangeCard(reply, before, after, summaries, undoAvailable) {
    const changes = squadChanges(before, after);
    const starters = after?.slots || [];
    const starterChanged = changes.filter((c) => !c.slot.startsWith("후보")).length;
    const fullBuild = starters.length && starterChanged === starters.length && starters.every((s) => s.player);
    const fullTitle = fullBuild ? `${after.selected_aff ? after.selected_aff + " " : ""}스쿼드 구성` : "";
    reply.addSquadCard(summaries, after || state, undoAvailable ? cardSync(state) : null, changes, fullTitle);
  }

  // 캔버스가 카드의 결과와 같으면 되돌리기(상단 되돌리기와 같이 바로 이전 상태로), 다르면 적용하기(→ 카드의 결과).
  // 같은지는 포메이션·선발·후보(선수+강화)·적응도·팀 전술로 본다 (제목 제외). 적용하기도 상단 되돌리기에 남는다.
  const squadKey = (s) => JSON.stringify([
    s.formation, Number(s.adap ?? 5),
    Object.entries(s.team_tactics || {}).sort(([a], [b]) => (a < b ? -1 : 1)),
    (s.slots || []).map((x) => (x?.player ? `${x.player.sp_id}:${x.player.grade || 8}` : "")),
    (s.subs || []).map((x) => (x?.player ? `${x.player.sp_id}:${x.player.grade || 8}` : "")),
  ]);
  function cardSync(after) {
    const a = JSON.parse(JSON.stringify(after));
    const afterKey = squadKey(a);
    return {
      isApplied: () => squadKey(state) === afterKey,
      undo: () => undoLast(),
      apply: () => { pushUndo(); showState(JSON.parse(JSON.stringify(a))); },
    };
  }

  function showState(next) {
    lastPlacement = null;
    toastStack.firstElementChild?.remove();
    notice.hidden = true;
    state = recomputeClientTotals(next);
    swapSource = null;
    multiSel.clear();
    persistState();
    syncModeControls(state.mode);
    titleInput.value = state.title || "스쿼드메이커";
    syncMenus();
    renderSquadSide();
    scheduleServerEval(20);
  }

  // --- Left Panel DOM: Topbars ---
  const titleInput = el("input", {
    type: "text",
    class: "sm-title-in",
    value: state.title || "스쿼드메이커",
    maxLength: 50,
    placeholder: "스쿼드 제목",
    ariaLabel: "스쿼드 제목",
  });
  titleInput.addEventListener("input", () => {
    state.title = titleInput.value.trim() || "스쿼드메이커";
    persistState();
  });

  // 왼쪽에 떠 있는 Dynamic Menu 하나: 누르면 포메이션·일괄 강화·적응도가 떠오르고,
  // 그중 하나를 누르면 같은 자리에서 그 선택창이 한 번 더 열린다 (dynamic-menu.js)
  const gradeOptions = Array.from({ length: 13 }, (_, i) => ({ value: i + 1, label: `+${i + 1}` }));
  function applyBulkGrade(g) {
    const nextSlots = state.slots.map((s) => (
      s.player ? { ...s, player: refreshPlayerStats(s.player, s.slot, s.code, g) } : { ...s }
    ));
    const nextSubs = state.subs.map((s) => {
      if (!s.player) return { ...s };
      const pos = (s.player.main_position || s.player.slot || "ST").toUpperCase();
      return { ...s, player: refreshPlayerStats(s.player, pos, s.player.code ?? 25, g) };
    });
    commitState({ ...state, slots: nextSlots, subs: nextSubs });
  }
  const fmOptions = () => {
    const names = Object.keys(meta.formations || {});
    return (names.length ? names : [state.formation]).map((fm) => ({ value: fm, label: fm }));
  };
  let lastShownFm = state.formation;
  let fmPulseTimer = 0;
  const fmMenu = dynamicMenu({
    label: state.formation,
    options: fmOptions(),
    value: state.formation,
    columns: 3,
    width: 300,
    ariaLabel: "포메이션 선택",
    headH: 40,
    onChange: (fm) => remapFormation(fm),
  });
  fmMenu.classList.add("sm-fm-menu");

  // 표시 설정 (톱니): 지금은 가격 표시 토글 하나. 켜면 OVR은 사진 왼쪽 위로, 그 자리엔 가격
  let showPrice = localStorage.getItem("sm-show-price") !== "0"; // 처음엔 켜짐
  const priceLabel = el("span", { class: "sm-set-label", text: "가격 표시" });
  priceLabel.insertAdjacentHTML("afterbegin", TAG_SVG);
  const priceRow = el("label", { class: "sm-set-row" }, priceLabel,
    squishSwitch({ checked: showPrice, ariaLabel: "가격 표시", onChange: (on) => {
      showPrice = on;
      localStorage.setItem("sm-show-price", on ? "1" : "0");
      renderPitch();
    } }));
  const GEAR_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.65 5.55C10.03 5.33 10.22 5.05 10.28 4.62L10.38 3.97C10.5 3.19 10.89 2.86 11.67 2.86L12.33 2.86C13.11 2.86 13.5 3.19 13.62 3.97L13.72 4.62C13.78 5.05 13.97 5.33 14.35 5.55L16.41 6.74C16.79 6.96 17.12 6.98 17.53 6.82L18.15 6.58C18.88 6.3 19.36 6.47 19.75 7.14L20.08 7.72C20.47 8.39 20.38 8.89 19.77 9.38L19.25 9.8C18.91 10.07 18.76 10.38 18.76 10.81L18.76 13.19C18.76 13.63 18.91 13.93 19.25 14.2L19.77 14.62C20.38 15.11 20.47 15.61 20.08 16.28L19.75 16.86C19.36 17.53 18.88 17.7 18.15 17.42L17.53 17.18C17.12 17.02 16.79 17.04 16.41 17.26L14.35 18.45C13.97 18.67 13.78 18.95 13.72 19.38L13.62 20.03C13.5 20.8 13.11 21.14 12.33 21.14L11.67 21.14C10.89 21.14 10.5 20.8 10.38 20.03L10.28 19.38C10.22 18.95 10.03 18.67 9.65 18.45L7.59 17.26C7.21 17.04 6.88 17.02 6.47 17.18L5.85 17.42C5.12 17.7 4.64 17.53 4.25 16.86L3.92 16.28C3.53 15.61 3.63 15.11 4.24 14.62L4.75 14.2C5.09 13.93 5.24 13.63 5.24 13.19L5.24 10.81C5.24 10.38 5.09 10.07 4.75 9.8L4.24 9.38C3.63 8.89 3.53 8.39 3.92 7.72L4.25 7.14C4.64 6.47 5.12 6.3 5.85 6.58L6.47 6.82C6.88 6.98 7.21 6.96 7.59 6.74L9.65 5.55Z"/><circle cx="12" cy="12" r="3"/></svg>`;

  // 일괄 강화: 메뉴에서 고르면 같은 자리에 선택창이 떠서 +1~13을 고른다 (적응도는 5로 고정)
  const bulkGradeMenu = () => ({
    label: "일괄 강화", options: gradeOptions, columns: 4, width: 230, ariaLabel: "전체 선수 강화 일괄 적용",
    onChange: (g) => applyBulkGrade(g),
  });
  function syncMenus() {
    fmMenu.setLabel(state.formation);
    fmMenu.setValue(state.formation);
    if (state.formation !== lastShownFm) {
      lastShownFm = state.formation;
      fmMenu.classList.add("is-fm-changed");
      clearTimeout(fmPulseTimer);
      fmPulseTimer = setTimeout(() => fmMenu.classList.remove("is-fm-changed"), 600);
    }
  }

  const subTabsBar = rubberSegment({
    items: [{ value: "squad", label: "스쿼드" }, { value: "teamcolor", label: "팀컬러" }, { value: "vault", label: "보관함" }],
    value: activeLeftTab,
    ariaLabel: "스쿼드메이커 섹션",
    className: "sm-subtabs",
    onChange: (v) => setLeftTab(v),
  });

  const undoBtn = el("button", { type: "button", class: "sm-act sm-icon-act", ariaLabel: "되돌리기", title: "되돌리기" });
  undoBtn.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>`;
  const exportBanner = el("div", { class: "sm-export-banner", hidden: true });

  // 스쿼드 가져오기 메뉴 (저장 위): 나의 스쿼드·구단주명·피드 ID·스크린샷
  const ICON = (p) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
  const MY_SQUAD_SVG = ICON('<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>');
  const buildImportOptions = () => {
    const opts = [
      { value: "my-squad", label: "나의 스쿼드", icon: MY_SQUAD_SVG },
      { value: "import", label: "구단주명", icon: ICON('<circle cx="12" cy="12" r="3.5"/><path d="M15.5 12v1.5a2.5 2.5 0 0 0 5 0V12a8.5 8.5 0 1 0-3.4 6.8"/>') },
      { value: "feed", label: "피드 ID", icon: ICON('<path d="M10 3 8 21M16 3l-2 18M4 8.5h16M3.5 15.5h16"/>') },
    ];
    if (isScreenshotEnabled() || screenshotLocked()) {
      opts.push({ value: "screenshot", label: "스크린샷", icon: ICON('<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="1.8"/><path d="m21 16-5-5-4 4-2-2-7 7"/>') });
    }
    return opts;
  };
  // 오른쪽 위 톱니바퀴 메뉴: 일괄 강화 → 가격 표시 (폰은 초기화도)
  const buildActionOptions = () => {
    const opts = [
      { value: "grade", label: "일괄 강화", hint: "+1~13", icon: ICON('<path d="M7 11l5-5 5 5"/><path d="M7 18l5-5 5 5"/>') },
      { node: priceRow },
    ];
    if (mobile.matches) opts.push({ value: "reset", label: "스쿼드 초기화", danger: true });
    return opts;
  };
  // 포메이션 아래 저장 메뉴 (다운로드 아이콘): 보관함·이미지 저장·메인 챗봇으로 보내기
  const saveActions = [
    { value: "vault", label: "보관함에 저장하기", icon: ICON('<path d="M12 3.5v10.85"/><path d="M7.5 10.5l3.12 3.12c.97.97 1.79.97 2.76 0l3.12-3.12"/><path d="M4 15.5v1.1C4 19.33 5.17 20.5 7.9 20.5h8.2c2.73 0 3.9-1.17 3.9-3.9v-1.1"/>') },
    { value: "image", label: "스쿼드 이미지 저장하기", icon: ICON('<path d="M3 9.79C3 7.49 3.99 6.5 6.29 6.5h.63c.62 0 1.02-.23 1.33-.76l.6-.98C9.16 4.23 9.56 4 10.18 4h3.64c.62 0 1.02.23 1.33.76l.6.98c.31.53.71.76 1.33.76h.63C20.01 6.5 21 7.49 21 9.79v6.8c0 2.39-1.02 3.41-3.41 3.41H6.41C4.02 20 3 18.98 3 16.59V9.79Z"/><circle cx="12" cy="13" r="3.5"/>') },
    { value: "to-chat", label: "메인 챗봇으로 보내기", icon: ICON('<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>') },
  ];
  const actionMenu = dynamicMenu({
    label: "",
    width: 200,
    headH: 38,
    ariaLabel: "설정",
    options: buildActionOptions(),
    onChange: (key) => {
      if (key === "grade") {
        const r = actionMenu.getBoundingClientRect();
        setTimeout(() => { // 메뉴가 접힌 뒤, 같은 자리·같은 크기에서 선택창이 열린다 (밑의 메뉴 칸은 숨겨 겹쳐 비치지 않게)
          const sub = dynamicMenu({ ...bulkGradeMenu(), headH: 40, floating: true, onRemove: () => { actionMenu.style.visibility = ""; } });
          sub.classList.add("dm-right");
          sub.style.left = `${r.left}px`;
          sub.style.top = `${r.top}px`;
          sub.querySelector(".dm-sizer").style.minWidth = `${r.width}px`;
          actionMenu.style.visibility = "hidden";
          document.body.append(sub);
        }, 120);
      }
      else if (key === "reset") resetBtn.click();
    },
  });
  actionMenu.classList.add("sm-action-menu");
  actionMenu.querySelector(".dm-label").innerHTML = GEAR_SVG;
  const importMenu = dynamicMenu({
    label: "", options: buildImportOptions(), width: 200, headH: 40, ariaLabel: "스쿼드 가져오기",
    onChange: (key) => {
      if (key === "my-squad") importMySquad({ fromChat: false });
      else if (key === "import") askImport("@");
      else if (key === "feed") askImport("#");
      else if (key === "screenshot") askScreenshotImport();
    },
  });
  importMenu.classList.add("sm-save-menu"); // 저장 칸과 같은 모양
  importMenu.querySelector(".dm-label").innerHTML = `${ICON('<path d="M13.5 4h2.6C18.83 4 20 5.17 20 7.9v8.2c0 2.73-1.17 3.9-3.9 3.9h-2.6"/><path d="M4 12h10.85"/><path d="M11 7.5l3.12 3.12c.97.97.97 1.79 0 2.76L11 16.5"/>')}<span><span class="sm-open-only">스쿼드 </span>가져오기</span>`;
  const saveMenu = dynamicMenu({
    label: "", options: saveActions, width: 224, headH: 40, ariaLabel: "저장",
    onChange: (key) => {
      if (key === "vault") saveCurrentToVault();
      else if (key === "image") saveSquadImage();
      else if (key === "to-chat") sendCurrentSquadToMainChat();
    },
  });
  saveMenu.classList.add("sm-save-menu");
  saveMenu.querySelector(".dm-label").innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5L12 14.35"/><path d="M7.5 10.5L10.62 13.62C11.59 14.59 12.41 14.59 13.38 13.62L16.5 10.5"/><path d="M4 15.5L4 16.6C4 19.33 5.17 20.5 7.9 20.5L16.1 20.5C18.83 20.5 20 19.33 20 16.6L20 15.5"/></svg><span>저장</span>';
  // 메뉴 위의 따로 칸: 되돌리기(기존 undoBtn) · 초기화
  const resetBtn = el("button", { type: "button", class: "sm-act sm-icon-act sm-act-danger", ariaLabel: "초기화", title: "초기화" });
  resetBtn.innerHTML = ICON('<path d="M5.5 7h13l-.81 10.97c-.13 1.77-.95 2.53-2.73 2.53H9.04c-1.78 0-2.6-.76-2.73-2.53L5.5 7Z"/><path d="M3.5 7h17"/><path d="M9 7V5.05c0-.91.39-1.3 1.3-1.3h3.4c.91 0 1.3.39 1.3 1.3V7"/><path d="M10 11v5.5M14 11v5.5"/>');
  resetBtn.addEventListener("click", () => { allResetConfirm.hidden = false; allResetYes.focus(); });
  warmTooltip(undoBtn, "되돌리기", { side: "bottom" });
  warmTooltip(resetBtn, "초기화", { side: "bottom" });
  warmTooltip(actionMenu.querySelector(".dm-head"), "더보기", { side: "bottom" });
  // 전체 초기화 확인 창 (왼쪽 칸 가운데)
  const allResetYes = el("button", { type: "button", class: "sm-confirm-yes", text: "초기화" });
  const allResetNo = el("button", { type: "button", class: "sm-confirm-no", text: "닫기" });
  const allResetConfirm = el("div", { class: "sm-confirm sm-confirm-left", hidden: true },
    el("div", { class: "sm-confirm-box", role: "alertdialog", ariaLabel: "초기화 확인" },
      el("p", { class: "sm-confirm-title", text: "스쿼드를 초기화할까요?" }),
      el("p", { class: "sm-confirm-desc", text: "선수와 전술, 스쿼드 봇과 나눈 대화가 지워져요. 선수와 전술은 되돌리기로 다시 불러올 수 있어요." }),
      el("div", { class: "sm-confirm-row" }, allResetNo, allResetYes)));
  allResetNo.addEventListener("click", () => { allResetConfirm.hidden = true; });
  allResetConfirm.addEventListener("pointerdown", (ev) => { if (ev.target === allResetConfirm) allResetConfirm.hidden = true; });
  allResetConfirm.addEventListener("keydown", (ev) => { if (ev.key === "Escape") { ev.stopPropagation(); allResetConfirm.hidden = true; } });
  allResetYes.addEventListener("click", () => {
    allResetConfirm.hidden = true;
    swapSource = null;
    smAttached.length = 0;
    renderAttachedChips();
    selectedTarget = null;
    commitState({
      ...state,
      title: "스쿼드메이커",
      mode: "official",
      selected_aff: null,
      selected_rel: null,
      team_tactics: { ...DEFAULT_TEAM_TACTICS },
      slots: emptySlots(state.formation),
      subs: emptySubs(),
      team_colors_detail: null,
    });
    syncModeControls("official");
    titleInput.value = "스쿼드메이커";
    resetChat();
  });

  const headRow = el("div", { class: "sm-head" }, el("div", { class: "sm-head-title" }, el("h2", { class: "sr-only", text: "스쿼드메이커" }), titleInput), subTabsBar);
  const summaryBox = el("div", { class: "sm-summary" });
  const toolbar = el("div", { class: "sm-toolbar" },
    el("div", { class: "sm-tool-stack" },
      el("div", { class: "sm-tool-pair" }, undoBtn, resetBtn, actionMenu),
      fmMenu,
      importMenu,
      saveMenu,
    ),
  );

  // --- Sub-views on Left ---
  const zoneHighlight = el("div", { class: "sm-zone-hl", hidden: true });
  const pitchBox = el("div", { class: "sm-pitch pitch" },
    el("div", { class: "mid" }), el("div", { class: "circle" }),
    el("div", { class: "box top" }), el("div", { class: "box bottom" }),
    zoneHighlight,
  );
  const subsBox = el("div", { class: "sm-subs-wrap" });
  const benchLabel = el("strong");
  const benchBox = el("details", { class: "sm-bench", open: state.subs.some((s) => s.player) },
    el("summary", {}, benchLabel),
    subsBox,
  );

  const squadSubView = el("div", { class: "sm-subview sm-squad-view" }, toolbar, el("div", { class: "sm-pitch-wrap" }, pitchBox), benchBox);
  const tcSubView = el("div", { class: "sm-subview", hidden: true });
  const vaultSubView = el("div", { class: "sm-subview", hidden: true });

  function setLeftTab(nextTab) {
    activeLeftTab = nextTab;
    subTabsBar.set(nextTab);
    squadSubView.hidden = nextTab !== "squad";
    tcSubView.hidden = nextTab !== "teamcolor";
    vaultSubView.hidden = nextTab !== "vault";
    if (nextTab === "teamcolor") renderTeamColorsView();
    if (nextTab === "vault") {
      renderVaultView();
      syncAccountStorage(true);
    }
  }

  const leftPane = el("section", { class: "sm-left sm-panel", ariaLabel: "스쿼드 구성" },
    headRow, summaryBox, exportBanner, squadSubView, tcSubView, vaultSubView, allResetConfirm,
  );

  // --- Player Detail Modal Dialog ---
  const detailDialog = el("dialog", { class: "sm-detail-dialog", ariaLabel: "선수 상세 정보" });
  document.body.append(detailDialog); // 메인 화면에서도 열리게 (스쿼드메이커 화면이 숨어 있어도)

  let dialogSeq = 0; // 상세 창 내용이 바뀔 때마다 +1. 늦게 온 응답이 다른 창을 덮지 않게
  function closeDetailDialog() {
    if (detailDialog.open) detailDialog.close();
  }

  // 능력치 값 색: 넥슨 데이터센터와 같은 규칙(10 단위로 내린 overNN, 170 이상은 over170). 상세·비교 창이 같이 쓴다
  const statTier = (v) => `over${Math.max(0, Math.min(170, Math.floor(v / 10) * 10))}`;
  // 특성: 신규특성(가장 중요)을 아이콘·이름으로 크게, 그 아래 나머지 특성
  const traitIcon = (t) => (TRAIT_ICON[t] ? el("img", { class: "sm-card-tr", src: `${TRAIT_IMG}${TRAIT_ICON[t]}.png`, alt: "", loading: "lazy" }) : null);
  const traitView = (d) => {
    const fresh = d.new_traits || [];
    const rest = (d.traits || []).filter((t) => !fresh.includes(t));
    return el("div", { class: "sm-trait-box" },
      ...fresh.map((t) => el("div", { class: "sm-trait-new" }, traitIcon(t), el("strong", { text: t }))),
      rest.length ? el("div", { class: "sm-cmp-traits" }, ...rest.map((t) => el("span", { class: "sm-cmp-chip", text: t }))) : null,
      !fresh.length && !rest.length ? el("span", { class: "sm-cmp-meta", text: "없음" }) : null);
  };
  // 클럽 경력: "레알 마드리드 ······ 2020 ~ 2021" (임대는 표시)
  const clubList = (d) => {
    const list = d.club_history?.length ? d.club_history : (d.clubs || []).map((club) => ({ club }));
    return list.length
      ? el("ul", { class: "sm-clubs" }, ...list.map((h) => el("li", {},
        el("span", { class: "nm", text: h.club }), h.loan ? el("em", { class: "loan", text: "임대" }) : null,
        el("span", { class: "dots", ariaHidden: "true" }), el("span", { class: "yr", text: h.years || "" }))))
      : el("p", { class: "stat", text: "클럽 경력 정보가 없어요." });
  };
  const priceText = (prices, g) => { const bp = prices?.[g] ?? prices?.[String(g)]; return bp ? `${formatBpClient(bp).replace(/ BP$/, "")} BP` : "시세 없음"; }; // 1만 미만은 이미 BP가 붙어 온다

  // 검색 목록에서 누른 카드 상세 (공식 선수 정보 창처럼): 왼쪽 프로필·강화/팀컬러·요약 6개·탭(특징·클럽 경력·메타·후기),
  // 오른쪽 세부 능력치. 적응도는 5 고정, 강화·팀컬러는 이 창 안에서만 바꾼다. "배치"로 지금 고른 자리에 넣는다
  // fromMain: openPlayerDetail로 연 창 (d를 받아 오고, 배치 버튼은 없다)
  async function openCardPreview(c, fromMain = null) {
    recordFeature("player_detail");
    let g = c.grade || previewGrade || 8, tc = 0, tab = "traits", d = fromMain;
    let metaData = null, metaLoading = false, metaLoaded = false;
    let reviewData = null, reviewLoading = false, reviewLoaded = false, reviewNeedLogin = false;
    let stopReviewOrb = null;
    const stopOrb = () => { stopReviewOrb?.(); stopReviewOrb = null; };
    detailDialog.addEventListener("close", stopOrb, { once: true });
    const seq = ++dialogSeq;
    const boost = () => (OVR_INCREASE[g] ?? 0) + 4 + tc;
    const where = targetName();
    const closeBtn = el("button", { type: "button", class: "sm-modal-close", text: "✕", ariaLabel: "닫기" });
    closeBtn.addEventListener("click", closeDetailDialog);
    const placeBtn = el("button", { type: "button", class: "sm-modal-place", text: `${where}에 배치` });
    placeBtn.addEventListener("click", () => { closeDetailDialog(); placeCardInTarget({ ...c, grade: g }, selectedTarget); });
    const line = (k, v) => el("div", { class: "sm-dt-line" }, el("span", { text: k }), v instanceof Node ? v : el("strong", { text: v ?? "-" }));
    const sel = (key, label, opts, val, set) => {
      const node = el("select", { class: "sm-act sm-cmp-sel", ariaLabel: label }, ...opts.map(([v, t]) => el("option", { value: v, text: t })));
      node.value = String(val);
      node.dataset.k = key;
      node.addEventListener("change", () => { set(Number(node.value)); render(); });
      return node;
    };
    const ensureMeta = async () => {
      if (metaLoading || metaLoaded) return;
      metaLoading = true;
      render();
      try {
        const pos = encodeURIComponent(c.main_position || d?.main_position || "");
        metaData = await api(`/api/squad-maker/card/${c.sp_id}/meta${pos ? `?position=${pos}` : ""}`);
      } catch {
        metaData = { trait_8: [], trait_11: [], ranker_stats: null, traits_note: "랭커 통계를 불러오지 못했어요." };
      } finally {
        metaLoading = false;
        metaLoaded = true;
      }
      if (!detailDialog.open || seq !== dialogSeq) return;
      render();
    };
    const ensureReviews = async () => {
      if (reviewLoading || reviewLoaded) return;
      if (!isLoggedIn()) {
        reviewNeedLogin = true;
        reviewLoaded = false;
        render();
        return;
      }
      reviewNeedLogin = false;
      reviewLoading = true;
      render();
      try {
        reviewData = await api(`/api/squad-maker/card/${c.sp_id}/reviews`, {
          headers: { ...adminHeader(), ...betaHeaders() },
        });
        reviewLoaded = true;
      } catch (err) {
        if (err?.status === 401) {
          reviewNeedLogin = true;
          reviewData = null;
        } else {
          reviewData = {
            lines: [],
            total: 0,
            source: `https://fifaonline4.inven.co.kr/dataninfo/player/?code=${c.sp_id}`,
            note: err?.message || "후기 요약을 불러오지 못했어요.",
          };
          reviewLoaded = true;
        }
      } finally {
        reviewLoading = false;
      }
      if (!detailDialog.open || seq !== dialogSeq) return;
      render();
    };
    const metaTraitCard = (t) => {
      const pctTxt = `${Math.round((Number(t.ratio) || 0) * 100)}%`;
      const iconWrap = el("span", { class: "sm-meta-trait-ic-wrap", ariaHidden: "true" });
      if (t.icon_url) {
        const img = el("img", { class: "sm-meta-trait-ic", src: t.icon_url, alt: "", loading: "lazy" });
        let triedFallback = false;
        img.addEventListener("error", () => {
          if (!triedFallback && t.fallback_icon_url) {
            triedFallback = true;
            img.src = t.fallback_icon_url;
          } else {
            img.remove();
            iconWrap.append(el("span", { class: "sm-meta-trait-fb", text: (t.name || "?").slice(0, 2) }));
          }
        });
        iconWrap.append(img);
      } else {
        iconWrap.append(el("span", { class: "sm-meta-trait-fb", text: (t.name || "?").slice(0, 2) }));
      }
      const card = el("div", { class: "sm-meta-trait-item" },
        iconWrap,
        el("span", { class: "sm-meta-trait-name", text: t.name || "-" }),
        el("span", { class: "sm-meta-trait-ratio", text: pctTxt }));
      const tipParts = [
        `${t.name} · ${pctTxt}${t.count ? ` (${Number(t.count).toLocaleString()}건)` : ""}`,
        t.desc || "",
      ].filter(Boolean).join(" — ");
      hover(card, tipParts, { showOnClick: false });
      return card;
    };
    const metaTabBody = () => {
      if (metaLoading || !metaLoaded) return el("div", { class: "sm-meta-loading" }, logoLoading());
      const t8 = (metaData?.trait_8 || []).filter((t) => Math.round((Number(t.ratio) || 0) * 100) > 3).slice(0, 4);
      const t11 = (metaData?.trait_11 || []).filter((t) => Math.round((Number(t.ratio) || 0) * 100) > 3).slice(0, 4);
      const rs = metaData?.ranker_stats || null;
      const traitSection = (title, items) => el("div", { class: "sm-meta-sec" },
        el("div", { class: "sm-meta-head" },
          el("strong", { class: "sm-meta-title", text: title })),
        items.length
          ? el("div", { class: "sm-meta-traits" }, ...items.map(metaTraitCard))
          : el("p", { class: "stat sm-meta-empty", text: metaData?.traits_note || "집계된 추천 특성이 없어요." }));
      const statsSection = el("div", { class: "sm-meta-sec" },
        el("div", { class: "sm-meta-head" },
          el("strong", { class: "sm-meta-title", text: "TOP 10,000 랭커 스탯" }),
          rs ? el("span", { class: "stat", text: `${rs.position} · ${rs.match_count}경기 평균` }) : null),
        rs?.metrics?.length
          ? el("div", { class: "sm-meta-stat-grid" },
            ...rs.metrics.map((m) => el("div", { class: "sm-meta-stat-tile" },
              el("span", { text: m.label }),
              el("strong", { text: m.value }))))
          : el("p", { class: "stat sm-meta-empty", text: "TOP 10,000 출전 기록이 아직 없어요." }));
      return el("div", { class: "sm-meta-wrap" },
        traitSection("8강 획득 특성", t8),
        traitSection("11강 획득 특성", t11),
        statsSection);
    };
    const renderHighlightedLine = (raw) => {
      const li = el("li");
      const text = String(raw || "");
      const re = /<pos>([^<]+)<\/pos>|<neg>([^<]+)<\/neg>|\*\*([^*]+)\*\*/g;
      const stripStray = (s) => s.replace(/<\/?(?:pos|neg)>/g, "");
      let last = 0;
      let m;
      while ((m = re.exec(text)) !== null) {
        if (m.index > last) li.append(document.createTextNode(stripStray(text.slice(last, m.index))));
        if (m[1] != null) li.append(el("mark", { class: "sm-review-hl is-pos", text: m[1] }));
        else if (m[2] != null) li.append(el("mark", { class: "sm-review-hl is-neg", text: m[2] }));
        else li.append(el("mark", { class: "sm-review-hl", text: m[3] }));
        last = re.lastIndex;
      }
      if (last < text.length) li.append(document.createTextNode(stripStray(text.slice(last))));
      return li;
    };
    const reviewTabBody = () => {
      if (reviewNeedLogin || !isLoggedIn()) {
        const loginBtn = el("button", { type: "button", class: "sm-review-login-btn", text: "로그인하기" });
        loginBtn.addEventListener("click", () => {
          closeDetailDialog();
          askReviewLogin?.();
        });
        const lockIcon = el("span", { class: "sm-review-lock-ic", ariaHidden: "true" });
        lockIcon.innerHTML = ICON('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>');
        return el("div", { class: "sm-review-lock" },
          lockIcon,
          el("strong", { text: "로그인 후 이용할 수 있어요" }),
          el("p", { class: "stat", text: "유저 후기 AI 요약은 로그인한 회원에게 제공돼요." }),
          loginBtn);
      }
      if (reviewLoading) {
        const orbCanvas = el("canvas", { class: "sm-review-orb", ariaHidden: "true" });
        stopReviewOrb = mountOrb(orbCanvas, "connecting", 32);
        return el("div", { class: "sm-review-loading" },
          orbCanvas,
          el("span", { class: "shimmer sm-review-loading-text", text: "유저 후기를 요약하고 있어요..." }));
      }
      const lines = reviewData?.lines || [];
      const head = el("div", { class: "sm-review-head" },
        el("span", { class: "stat", text: reviewData?.total ? `유저 후기 ${reviewData.total.toLocaleString()}건 AI 요약` : "유저 후기" }));
      return el("div", { class: "sm-review-wrap" },
        head,
        lines.length
          ? el("ul", { class: "sm-review-lines" }, ...lines.map(renderHighlightedLine))
          : el("p", { class: "stat sm-meta-empty", text: reviewData?.note || "등록된 유저 후기가 아직 없어요." }),
        lines.length ? el("p", { class: "stat sm-review-foot", text: "커뮤니티 후기 요약이라 패치·강화대에 따라 체감이 다를 수 있어요." }) : null);
    };
    const tabBody = () => {
      if (tab === "meta") return metaTabBody();
      if (tab === "reviews") return reviewTabBody();
      if (!d) return logoLoading();
      if (tab === "traits") {
        const sm = Number(d.skill_moves) || 0;
        return el("div", {},
          line("출생", d.birth?.replaceAll("-", ".")),
          line("개인기", el("span", { class: "sm-dt-stars", ariaLabel: `개인기 ${sm}`, text: "★".repeat(sm) + "☆".repeat(Math.max(0, 5 - sm)) })),
          line("명성", d.reputation),
          el("div", { class: "sm-dt-line tall" }, el("span", { text: "특성" }), traitView(d)),
          line("가격", priceText(d.prices || c.prices, g)));
      }
      return clubList(d);
    };
    function render() {
      stopOrb();
      const focusKey = document.activeElement?.dataset?.k;
      const pos = d?.positions || c.positions || {};
      const base = pos[c.main_position] ?? d?.base_ovr ?? c.base_ovr;
      const lf = Number(d?.left_foot ?? c.left_foot), rf = Number(d?.right_foot ?? c.right_foot);
      const meta = [d?.season_full || c.season, d?.nation].filter(Boolean).join(" · ");
      const body = [`급여 ${c.salary ?? "-"}`, d?.height && `${d.height}cm`, d?.weight && `${d.weight}kg`, d?.body_type, lf && rf && `L${lf}·R${rf}`].filter(Boolean).join(" · ");
      const tabs = [["traits", "특징"], ["clubs", "클럽 경력"], ["meta", "랭커 통계"], ["reviews", "후기"]];
      detailDialog.replaceChildren(
        el("div", { class: "sm-modal-head" }, el("div", { class: "sm-modal-title" }, el("strong", { text: "선수 정보" })), closeBtn),
        el("div", { class: "sm-dt-grid" },
          el("div", { class: "sm-dt-left" },
            el("div", { class: "sm-dt-top" },
              el("div", { class: "sm-dt-prof" },
                el("div", { class: "sm-modal-title" },
                  c.season_img ? el("img", { src: c.season_img, alt: c.season || "", class: "sm-ss-img" }) : null,
                  el("strong", { text: c.name })),
                el("div", { class: "sm-dt-ovr" }, el("span", { class: `sm-card-pos pos-${POS_LINE[(c.main_position || "").toUpperCase()] || "mf"}`, text: c.main_position || "-" }),
                  el("strong", { text: base != null ? String(Number(base) + boost()) : "-" })),
                meta ? el("span", { class: "sm-cmp-meta", text: meta }) : null,
                el("span", { class: "sm-cmp-meta", text: body })),
              el("div", { class: "sm-cmp-photo" }, photo({ ...c, grade: null }, { showSalary: false }))),
            el("div", { class: "sm-cmp-sels" },
              sel("g", "강화", gradeOptions.map(({ value, label }) => [value, label + "강"]), g, (v) => { g = v; }),
              sel("tc", "팀컬러", Array.from({ length: 10 }, (_, v) => [v, v ? `팀컬러 +${v}` : "팀컬러 -"]), tc, (v) => { tc = v; })),
            el("div", { class: "sm-cmp-sum" }, ...Object.entries(d?.summary || {}).map(([k, v]) => {
              const tv = Number(v) + boost();
              return el("div", {}, el("span", { text: k }), el("strong", { class: statTier(tv), text: String(tv) }));
            })),
            el("div", { class: "sm-modal-tabs sm-cmp-tabs", role: "tablist" }, ...tabs.map(([id, label]) => {
              const btn = el("button", { type: "button", role: "tab", ariaSelected: String(id === tab), class: "sm-tab-btn" + (id === tab ? " on" : ""), text: label });
              btn.addEventListener("click", () => {
                tab = id;
                render();
                detailDialog.querySelector(".sm-cmp-tabs .on")?.focus();
                if (id === "meta") ensureMeta();
                else if (id === "reviews") ensureReviews();
              });
              return btn;
            })),
            el("div", { class: "sm-dt-tab" }, tabBody())),
          el("div", { class: "sm-dt-right" },
            el("strong", { class: "sm-dt-h", text: "능력치" }),
            d ? (Object.keys(d.stats || {}).length
              ? el("div", {}, ...Object.entries(d.stats).map(([k, v]) => {
                const tv = Number(v) + boost();
                return el("div", { class: "sm-dt-line" }, el("span", { text: k }), el("strong", { class: statTier(tv), text: String(tv) }));
              }))
              : el("p", { class: "stat", text: "세부 능력치를 가져오지 못했어요." }))
              : logoLoading())),
        ...(fromMain ? [] : [el("div", { class: "sm-modal-foot" }, placeBtn)]),
      );
      if (focusKey) detailDialog.querySelector(`[data-k="${focusKey}"]`)?.focus();
    }
    render();
    detailDialog.className = "sm-detail-dialog is-wide";
    if (!detailDialog.open) detailDialog.showModal();
    if (fromMain) { closeBtn.focus(); return; }
    placeBtn.focus();
    try { d = await api(`/api/squad-maker/card/${c.sp_id}`); } catch { d = { summary: {}, stats: {}, prices: c.prices || {} }; }
    if (!detailDialog.open || seq !== dialogSeq) return;
    render();
  }

  // 메인 화면 선수 메뉴·경기장 선수 메뉴의 "상세": 이미 고른 선수라 배치 버튼 없이 연다
  async function openPlayerDetail(spId, grade) {
    const d = await api(`/api/squad-maker/card/${spId}`);
    openCardPreview({ ...d, grade: grade || d.grade }, d);
  }

  // 선수 비교 (공식 스쿼드메이커 비교 창처럼): 위에 두 선수 프로필·강화/적응도·6개 요약,
  // 아래 탭(능력치·특징·시세·클럽 경력). 같은 줄에서 높은 쪽에 ▲차이. 강화·팀컬러는 이 창 안에서만 바꾼다
  async function openCompareDialog(a, b) {
    recordFeature("player_detail");
    const sides = [a, b].map((c) => ({ c, g: c.grade || 8, tc: 0, d: null })); // 적응도는 5 고정, 팀컬러(tc)는 +0~+9
    let tab = "stats";
    const boostOf = (s) => (OVR_INCREASE[s.g] ?? 0) + 4 + s.tc;
    const ovrOf = (s) => {
      const pos = s.d?.positions || s.c.positions || {};
      const base = pos[s.c.main_position] ?? s.d?.base_ovr ?? s.c.base_ovr;
      return base != null ? Number(base) + boostOf(s) : null;
    };
    const tier = statTier;
    const up = (d) => (d > 0 ? el("em", { class: "sm-cmp-up", text: `▲${d}` }) : null);

    const profile = (s, i) => {
      const c = s.c, d = s.d || {};
      const lf = Number(d.left_foot ?? c.left_foot), rf = Number(d.right_foot ?? c.right_foot);
      const meta = [d.season_full || c.season, d.nation].filter(Boolean).join(" · ");
      const body = [`급여 ${c.salary ?? "-"}`, d.height && `${d.height}cm`, d.weight && `${d.weight}kg`, d.body_type, lf && rf && `L${lf}·R${rf}`].filter(Boolean).join(" · ");
      const sel = (key, label, opts, val) => {
        const node = el("select", { class: "sm-act sm-cmp-sel", ariaLabel: `${c.name} ${label}` },
          ...opts.map(([v, t]) => el("option", { value: v, text: t })));
        node.dataset.k = `${i}-${key}`;
        node.value = String(val);
        node.addEventListener("change", () => { s[key] = Number(node.value); render(); });
        return node;
      };
      return el("div", { class: "sm-cmp-prof" + (i ? " r" : "") },
        el("div", { class: "sm-modal-title" },
          c.season_img ? el("img", { src: c.season_img, alt: c.season || "", class: "sm-ss-img" }) : null,
          el("strong", { text: c.name }),
        ),
        el("span", { class: "sm-modal-pos", text: `${c.main_position || "-"} ${ovrOf(s) ?? "-"}` }),
        meta ? el("span", { class: "sm-cmp-meta", text: meta }) : null,
        el("span", { class: "sm-cmp-meta", text: body }),
        el("div", { class: "sm-cmp-sels" },
          sel("g", "강화", gradeOptions.map(({ value, label }) => [value, label + "강"]), s.g),
          sel("tc", "팀컬러", Array.from({ length: 10 }, (_, v) => [v, v ? `팀컬러 +${v}` : "팀컬러 -"]), s.tc),
        ),
      );
    };
    const summary = (s) => el("div", { class: "sm-cmp-sum" }, ...Object.entries(s.d?.summary || {}).map(([k, v]) => {
      const tv = Number(v) + boostOf(s);
      return el("div", {}, el("span", { text: k }), el("strong", { class: tier(tv), text: String(tv) }));
    }));

    // 같은 이름의 값을 한 줄에: [▲차이 왼쪽값] [이름] [오른쪽값 차이▲]
    const rows = (ma = {}, mb = {}, fmt = (v) => v, num = true) => [...new Set([...Object.keys(ma), ...Object.keys(mb)])].map((k) => {
      const l = ma[k], r = mb[k];
      const both = num && l != null && r != null;
      return el("div", { class: "sm-cmp-row" },
        el("span", { class: "l" }, both ? up(l - r) : null, el("b", { class: num && l != null ? tier(l) : "", text: l != null ? fmt(l) : "-" })),
        el("span", { class: "k", text: k }),
        el("span", { class: "r" }, el("b", { class: num && r != null ? tier(r) : "", text: r != null ? fmt(r) : "-" }), both ? up(r - l) : null),
      );
    });
    const boosted = (s) => Object.fromEntries(Object.entries(s.d?.stats || {}).map(([k, v]) => [k, Number(v) + boostOf(s)]));
    const bigOvr = (s, o) => {
      const v = ovrOf(s), w = ovrOf(o);
      return el("div", { class: "sm-cmp-big" },
        el("span", { text: s.c.main_position || "-" }),
        el("strong", { text: v ?? "-" }),
        v != null && w != null ? up(v - w) : null);
    };
    const tabBody = () => {
      const [L, R] = sides;
      if (!L.d || !R.d) return logoLoading();
      if (tab === "stats") {
        return el("div", { class: "sm-cmp-stats" }, bigOvr(L, R), el("div", { class: "sm-cmp-list" }, ...rows(boosted(L), boosted(R))), bigOvr(R, L));
      }
      if (tab === "traits") {
        const info = (s) => ({
          생년월일: s.d.birth?.replaceAll("-", "."),
          개인기: s.d.skill_moves ? "★".repeat(s.d.skill_moves) : null,
          평판: s.d.reputation,
        });
        const price = (s) => ({ 가격: priceText(s.d.prices || s.c.prices, s.g) });
        return el("div", { class: "sm-cmp-list" }, ...rows(info(L), info(R), (v) => v, false),
          el("div", { class: "sm-cmp-row tall" }, traitView(L.d), el("span", { class: "k", text: "특성" }), traitView(R.d)),
          ...rows(price(L), price(R), (v) => v, false));
      }
      return el("div", { class: "sm-cmp-two" }, clubList(L.d), clubList(R.d));
    };

    const closeBtn = el("button", { type: "button", class: "sm-modal-close", text: "✕", ariaLabel: "닫기" });
    closeBtn.addEventListener("click", closeDetailDialog);
    const tabs = [["stats", "능력치"], ["traits", "특징"], ["clubs", "클럽 경력"]];
    function render() {
      const focusKey = document.activeElement?.dataset?.k;
      const [L, R] = sides;
      detailDialog.replaceChildren(
        el("div", { class: "sm-modal-head" }, el("div", { class: "sm-modal-title" }, el("strong", { text: "선수 비교" })), closeBtn),
        el("div", { class: "sm-cmp-top" },
          profile(L, 0),
          el("div", { class: "sm-cmp-faces" },
            el("div", { class: "sm-cmp-photo" }, photo({ ...L.c, grade: null }, { showSalary: false })),
            el("span", { class: "sm-cmp-vs", text: "VS" }),
            el("div", { class: "sm-cmp-photo" }, photo({ ...R.c, grade: null }, { showSalary: false }))),
          profile(R, 1),
        ),
        el("div", { class: "sm-cmp-sums" }, summary(L), summary(R)),
        el("div", { class: "sm-modal-tabs sm-cmp-tabs", role: "tablist" }, ...tabs.map(([id, label]) => {
          const btn = el("button", { type: "button", role: "tab", ariaSelected: String(id === tab), class: "sm-tab-btn" + (id === tab ? " on" : ""), text: label });
          btn.addEventListener("click", () => { tab = id; render(); detailDialog.querySelector(".sm-cmp-tabs .on")?.focus(); });
          return btn;
        })),
        el("div", { class: "sm-modal-body" }, tabBody()),
      );
      if (focusKey) detailDialog.querySelector(`[data-k="${focusKey}"]`)?.focus();
    }
    render();
    detailDialog.className = "sm-detail-dialog is-compare";
    const seq = ++dialogSeq;
    if (!detailDialog.open) detailDialog.showModal();
    closeBtn.focus();
    const load = (c) => api(`/api/squad-maker/card/${c.sp_id}`).catch(() => ({}));
    const [da, db] = await Promise.all([load(a), load(b)]);
    if (!detailDialog.open || seq !== dialogSeq) return; // 그새 다른 창으로 바뀌었으면 그리지 않는다
    sides[0].d = da; sides[1].d = db;
    render();
  }

  // 시즌 변경: 같은 선수의 다른 시즌 카드 목록. 고르면 그 자리에 강화 단계 그대로 바꿔 넣는다
  async function openSeasonPicker(loc) {
    const slotObj = loc.type === "sub" ? state.subs[loc.index] : state.slots[loc.index];
    const p = slotObj?.player;
    if (!p) return;
    detailDialog.className = "sm-detail-dialog";
    const seq = ++dialogSeq;
    const closeBtn = el("button", { type: "button", class: "sm-modal-close", text: "✕", ariaLabel: "닫기" });
    closeBtn.addEventListener("click", closeDetailDialog);
    const body = el("div", { class: "sm-modal-body" }, logoLoading());
    detailDialog.replaceChildren(
      el("div", { class: "sm-modal-head" },
        el("div", { class: "sm-modal-title" }, el("strong", { text: `${p.name} 시즌 변경` })), closeBtn),
      body);
    if (!detailDialog.open) detailDialog.showModal();
    let list = [];
    try { list = (await api(`/api/squad-maker/card/${p.sp_id}`)).other_seasons || []; } catch {}
    if (!detailDialog.open || seq !== dialogSeq) return;
    if (!list.length) { body.replaceChildren(el("p", { class: "stat", text: "다른 시즌 카드가 없어요." })); return; }
    body.replaceChildren(el("div", { class: "sm-season-list" }, ...list.map((sc) => {
      const isCur = sc.sp_id === p.sp_id;
      const b = el("button", { type: "button", class: "sm-season-row" + (isCur ? " on" : "") },
        sc.season_img ? el("img", { src: sc.season_img, alt: sc.season || "", class: "sm-ss-img" }) : null,
        el("strong", { text: sc.season || "?" }),
        el("span", { text: sc.main_position || "-" }),
        el("span", { text: `OVR ${sc.ovr ?? "-"}` }),
        el("span", { text: sc.salary != null ? `급여 ${sc.salary}` : "-" }),
        el("span", { text: sc.price || (sc.ovr == null ? "선택 시 자동 조회" : "시세 없음") }));
      b.addEventListener("click", () => {
        if (!isCur) placeCardInTarget({ ...sc, grade: p.grade || sc.grade || 8 }, loc);
        closeDetailDialog();
      });
      return b;
    })));
  }

  // --- Right Panel DOM: Search + Adv Filters + Avatar FAB + Chat Overlay ---
  const searchForm = el("form", { class: "rec-search-bar" });
  searchForm.addEventListener("submit", (ev) => { ev.preventDefault(); clearTimeout(searchTimer); runSearch({ immediateLive: true }); });
  const advToggleBtn = el("button", { type: "button", class: "sm-adv-btn", ariaExpanded: "false" }, el("span", { text: "상세 필터" }), el("i", { class: "sm-adv-plus", ariaHidden: "true" }));
  const searchInput = el("input", {
    type: "search",
    class: "rec-input",
    autocomplete: "off",
    placeholder: "선수 이름을 검색하세요.",
    maxLength: 40,
    ariaLabel: "선수 이름 검색",
  });

  searchForm.append(searchInput, el("button", { type: "submit", class: "rec-submit", text: "검색" }));
  // 검색 필터 선택칸: 다른 화면과 같은 glideSelect. 기존 <select>처럼 .value와 "change" 이벤트로 쓴다
  const pickSel = (ariaLabel, options, value = "") => {
    const holder = el("div", { class: "sm-pick" });
    let g = null;
    holder.setOptions = (opts) => {
      const v = g ? g.value : value;
      g = glideSelect({ options: opts, value: opts.some((o) => o.value === v) ? v : opts[0].value, ariaLabel,
        onChange: () => holder.dispatchEvent(new Event("change")) });
      holder.replaceChildren(g);
    };
    Object.defineProperty(holder, "value", { get: () => g.value, set: (v) => { g.value = v; } });
    holder.setOptions(options);
    return holder;
  };
  const seasonSelect = pickSel("시즌 필터", [{ value: "", label: "시즌 전체" }]);
  const gradeSelect = pickSel("미리보기 강화 단계", Array.from({ length: 13 }, (_, i) => ({ value: String(i + 1), label: `+${i + 1}강` })), String(previewGrade));

  // Advanced Filters Drawer
  const teamColorInput = el("input", { type: "text", class: "sm-mini-input", placeholder: "클럽/국가/특성팀컬러 (예: 레알, 2002 대한민국)", maxLength: 35 });
  const minSalInput = el("input", { type: "number", class: "sm-mini-input", placeholder: "최소", min: 5, max: 40 });
  const maxSalInput = el("input", { type: "number", class: "sm-mini-input", placeholder: "최대", min: 5, max: 40 });
  const minOvrInput = el("input", { type: "number", class: "sm-mini-input", placeholder: "최소", min: 50, max: 160 });
  const maxOvrInput = el("input", { type: "number", class: "sm-mini-input", placeholder: "최대", min: 50, max: 160 });
  const weakFootSel = pickSel("약발", [{ value: "", label: "약발 전체" }, { value: "4", label: "약발 4↑" }, { value: "5", label: "양발 (5)" }]);
  const skillSel = pickSel("개인기", [{ value: "", label: "개인기 전체" }, { value: "4", label: "개인기 4★↑" }, { value: "5", label: "개인기 5★" }]);
  const bodySel = pickSel("체형", [{ value: "", label: "체형 전체" }, { value: "마름", label: "마름" }, { value: "보통", label: "보통" },
    { value: "건장", label: "건장" }, { value: "고유", label: "고유 체형" }]);
  const minHeightInput = el("input", { type: "number", class: "sm-mini-input", placeholder: "최소", min: 150, max: 215 });
  const maxHeightInput = el("input", { type: "number", class: "sm-mini-input", placeholder: "최대", min: 150, max: 215 });
  const traitSel = pickSel("신규특성", [{ value: "", label: "신규특성 전체" }]);
  const advResetBtn = el("button", { type: "button", class: "sm-act", text: "필터 초기화" });

  // 이름표 위, 입력 아래인 한 칸. 범위는 "최소 ~ 최대"
  const field = (label, ...controls) => el("label", { class: "sm-adv-field" }, el("span", { text: label }), ...controls);
  const range = (label, a, b) => field(label, el("span", { class: "sm-adv-range" }, a, el("em", { text: "~" }), b));
  const advPanel = el("div", { class: "sm-adv-panel", hidden: true },
    el("div", { class: "sm-adv-grid" },
      field("시즌", seasonSelect),
      field("미리보기 강화", gradeSelect),
      el("div", { class: "sm-adv-wide" }, field("팀컬러", teamColorInput)),
      range("급여", minSalInput, maxSalInput),
      range("OVR", minOvrInput, maxOvrInput),
      field("약발", weakFootSel),
      field("개인기", skillSel),
      field("체형", bodySel),
      field("신규특성", traitSel),
      range("키 (cm)", minHeightInput, maxHeightInput),
    ),
    el("div", { class: "sm-adv-foot" }, advResetBtn),
  );
  // 펼치면 목록에서 떠올라 따로 카드가 되고, + 가 × 로 돈다
  const advBox = el("div", { class: "sm-adv" }, advToggleBtn, advPanel);

  advToggleBtn.addEventListener("click", () => {
    advOpen = !advOpen;
    advPanel.hidden = !advOpen;
    advBox.classList.toggle("is-open", advOpen);
    advToggleBtn.setAttribute("aria-expanded", String(advOpen));
  });

  function countAdvFilters() {
    return [
      seasonSelect.value, teamColorInput.value.trim(),
      minSalInput.value.trim(), maxSalInput.value.trim(),
      minOvrInput.value.trim(), maxOvrInput.value.trim(),
      weakFootSel.value, skillSel.value, bodySel.value,
      minHeightInput.value.trim(), maxHeightInput.value.trim(), traitSel.value,
    ].filter(Boolean).length;
  }

  function syncAdvBadge() {
    const cnt = countAdvFilters();
    advBox.classList.toggle("has-filters", cnt > 0);
    advToggleBtn.firstChild.textContent = cnt ? `상세 필터 (${cnt})` : "상세 필터";
  }

  advResetBtn.addEventListener("click", () => {
    [teamColorInput, minSalInput, maxSalInput, minOvrInput, maxOvrInput, minHeightInput, maxHeightInput].forEach((i) => { i.value = ""; });
    [seasonSelect, weakFootSel, skillSel, bodySel, traitSel].forEach((s) => { s.value = ""; });
    syncAdvBadge();
    runSearch({ immediateLive: true });
  });

  const resultsStatus = el("div", { class: "sm-results-status" });
  const resultsList = el("div", { class: "sm-results-list" });
  // 포인터 아래 줄로 미끄러져 따라가는 하이라이트 하나
  const resultsHl = el("div", { class: "sm-results-hl", ariaHidden: "true" });
  resultsList.addEventListener("pointerover", (ev) => {
    const row = ev.target.closest?.(".sm-card-row");
    if (!row) return;
    resultsHl.style.transform = `translateY(${row.offsetTop}px)`;
    resultsHl.style.height = `${row.offsetHeight}px`;
    resultsHl.classList.add("on");
  });
  resultsList.addEventListener("pointerleave", () => resultsHl.classList.remove("on"));

  // 챗봇을 내리면 왼쪽 아래에 아바타 원이 남고, 누르면 그 아바타가 챗봇 위쪽 가운데로 올라가며 칸이 열린다
  const backToChatBtn = eyeTracker({ size: 58, shape: "Hex flat", eyeScale: 1.35, follow: 26, within: ".sm-right", label: "스쿼드 봇 열기" });
  backToChatBtn.classList.add("sm-ai-fab");
  // 원 둘레에 번개 테두리 (React Bits Electric Border 기본값, 색만 우리 accent). 1배 해상도, 처음 보인 10초만
  const fabAccent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#85ced1";
  let fabBolt = null; // 경량 모드(html[data-lite], 사이드바 스위치)에서는 번개를 만들지 않고, 켜는 순간 걷는다
  const syncBolt = () => {
    if (document.documentElement.hasAttribute("data-lite")) { fabBolt?.(); fabBolt = null; }
    else if (!fabBolt) fabBolt = electricBorder(backToChatBtn, { color: fabAccent, borderRadius: 42, maxPixelRatio: 1, duration: 10 });
  };
  syncBolt();
  window.addEventListener("fclm-lite", syncBolt);
  // 마우스를 올리면 노란 번개 (10초가 지나 꺼졌어도 올려 둔 동안은 다시 켠다)
  backToChatBtn.addEventListener("pointerenter", () => { fabBolt?.setColor("#f2cc60"); fabBolt?.setActive(true); });
  backToChatBtn.addEventListener("pointerleave", () => { fabBolt?.setColor(fabAccent); fabBolt?.setActive(false); });
  backToChatBtn.title = "스쿼드 봇 열기";
  const searchTitle = el("h3", { class: "sm-search-title", text: "선수 검색" });
  const searchControls = el("div", { class: "sm-search-controls" }, searchForm, advBox);
  const searchTabs = rubberSegment({
    items: [{ value: "search", label: "선수 검색" }, { value: "fav", label: "관심 선수" }],
    value: "search",
    ariaLabel: "선수 목록 종류",
    className: "sm-search-tabs",
    onChange: (v) => {
      favTab = v === "fav";
      searchControls.hidden = favTab;
      if (favTab) {
        renderFavTab();
        syncAccountStorage(true);
      }
      else if (searchResults.length) renderSearchResults(searchResults);
      else runSearch();
    },
  });

  const searchPane = el("div", { class: "sm-search-pane" },
    searchTitle,
    searchTabs,
    searchControls,
    resultsStatus,
    resultsList,
  );

  const headerEye = eyeTracker({
    size: 52,
    shape: "Hex flat",
    eyeScale: 1.35,
    follow: 26,
    within: ".sm-chat-overlay",
    label: "스쿼드메이커 AI",
  });
  headerEye.classList.add("sm-chat-avatar");
  const chatSessionTag = el("span", { class: "sm-chat-team-badge", hidden: true });
  const chatResetBtn = el("button", { type: "button", class: "sm-chat-hdr-icon", ariaLabel: "새 대화", title: "새 대화" });
  chatResetBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19.05 14.56A7.5 7.5 0 1 1 17.3 6.7L18.96 8.36"/><path d="M19.43 3.82v3.05c0 1.36-.59 1.95-1.95 1.95h-3.05"/></svg>`;
  const chatCloseBtn = el("button", { type: "button", class: "sm-chat-hdr-icon end", ariaLabel: "챗봇 내리기", title: "챗봇 내리기 (선수 직접 검색)" });
  chatCloseBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 9.32L13.38 13.94C12.41 14.91 11.59 14.91 10.62 13.94L6 9.32"/></svg>`;
  const resetYes = el("button", { type: "button", class: "sm-confirm-yes", text: "초기화" });
  const resetNo = el("button", { type: "button", class: "sm-confirm-no", text: "닫기" });
  const resetConfirm = el("div", { class: "sm-confirm", hidden: true },
    el("div", { class: "sm-confirm-box", role: "alertdialog", ariaLabel: "새 대화 확인" },
      el("p", { class: "sm-confirm-title", text: "정말 초기화할까요?" }),
      el("p", { class: "sm-confirm-desc", text: "지금까지의 대화가 모두 지워지고 새 대화가 시작돼요." }),
      el("div", { class: "sm-confirm-row" }, resetNo, resetYes)));

  const chatLogBox = el("div", { class: "sm-chat-log", ariaLive: "polite" });
  const scrollChatLog = ({ force = false } = {}) => {
    const gap = chatLogBox.scrollHeight - chatLogBox.scrollTop - chatLogBox.clientHeight;
    if (force || gap < 110) chatLogBox.scrollTop = chatLogBox.scrollHeight;
  };
  const streamer = mountStreamingChat(chatLogBox, { onScroll: scrollChatLog });
  refreshSquadCards = streamer.refreshCards;

  const gooRoot = el("div", { class: "goo" });
  const chatInput = el("input", {
    type: "text",
    class: "sm-chat-input",
    placeholder: "메시지 보내기",
    maxLength: 500,
    ariaLabel: "스쿼드 AI 요청",
  });
  const sendBtn = el("button", { type: "submit", class: "sm-send-btn", ariaLabel: "보내기", disabled: true });
  sendBtn.innerHTML = `<svg class="i-send" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5"/></svg><svg class="i-stop" viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor"/></svg>`;

  const compModeWrap = el("div", { class: "team-mode" });
  const compModePills = rubberSegment({
    items: [{ value: "official", label: "공식경기" }, { value: "manager", label: "감독모드" }],
    value: compTeamMode,
    ariaLabel: "불러올 팀 모드",
    onChange: (v) => { compTeamMode = v; },
  });
  compModeWrap.append(compModePills);
  syncModeControls = (mode) => {
    const resolved = mode === "manager" ? "manager" : "official";
    compTeamMode = resolved;
    compModePills.set(resolved);
  };
  const compPopInput = el("input", { type: "text", class: "sm-pop-input", placeholder: "구단주 닉네임", maxLength: 30, ariaLabel: "불러올 닉네임 또는 피드 ID" });
  const compPopOk = el("button", { type: "button", class: "sm-pop-ok", ariaLabel: "팀 불러오기" });
  compPopOk.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>`;
  const compPopHint = el("span", { class: "sm-pop-hint hint" });
  const compPop = el("div", { class: "sm-comp-pop", hidden: true },
    el("div", { class: "field" }, compPopInput, compModeWrap, compPopOk),
    compPopHint,
  );

  // "… 외 3명"의 "외 3명"만 살짝 흐리게 (칩·끄는 이름표)
  const withDimMore = (t) => { const m = /^(.*?)( 외 \d+명)$/.exec(t || ""); return m ? [m[1], el("span", { class: "chip-more", text: m[2] })] : [t]; };
  const smAttached = []; // 채팅 입력창에 드래그 첨부된 선수/빈 자리 (칩 최대 4개, 범위 선택 칩은 선수 여럿을 묶는다)
  const attachedChipsBox = el("span", { class: "player-chips", hidden: true }); // 메인 챗봇과 같은 칩 (입력창 안, 글 앞에 이어 붙는다)
  const renderedAttKeys = new Set();

  function renderAttachedChips() {
    attachedChipsBox.hidden = !smAttached.length;
    if (!smAttached.length) {
      attachedChipsBox.replaceChildren();
      chatInput.placeholder = "메시지 보내기";
      return;
    }
    chatInput.placeholder = "첨부한 선수·자리에 대해 물어보세요";
    const live = new Set(smAttached.map((x) => x._key));
    for (const k of [...renderedAttKeys]) if (!live.has(k)) renderedAttKeys.delete(k);
    const nodes = smAttached.map((item, idx) => {
      const text = item.label || item.chipText;
      const chip = el("span", { class: "player-chip", title: text },
        el("span", { class: "player-chip-name" }, ...withDimMore(text)),
        el("button", { type: "button", class: "player-off", ariaLabel: `${text} 떼기`, text: "✕",
          onclick: () => { smAttached.splice(idx, 1); renderAttachedChips(); chatInput.focus(); } }));
      if (!renderedAttKeys.has(item._key)) { chip.hidden = true; renderedAttKeys.add(item._key); chip._animateIn = true; }
      return chip;
    });
    attachedChipsBox.replaceChildren(...nodes);
    for (const chip of nodes) if (chip._animateIn) chipShow(chip, true);
  }

  function attachSmItem(raw) {
    if (!raw || !raw._key) return;
    const idx = smAttached.findIndex((x) => x._key === raw._key);
    if (idx >= 0) smAttached[idx] = raw;
    else {
      if (smAttached.length >= 4) smAttached.shift();
      smAttached.push(raw);
    }
    renderAttachedChips();
  }

  const shortName = (n) => (n || "?").trim().split(" ").pop(); // 칩·이름표엔 경기장처럼 성만 ("마이클 에시앙" → "에시앙")

  const buildAttachFromSlot = (slot, idx) => {
    const p = slot.player;
    if (!p) {
      return {
        _key: `slot:${idx}:${slot.slot}:empty`,
        slot: slot.slot,
        index: idx,
        is_sub: false,
        empty: true,
        label: `[${slot.slot}] 빈 자리`,
        chipText: "빈 자리",
      };
    }
    const cardLbl = [p.season, shortName(p.name), p.grade ? `+${p.grade}` : null].filter(Boolean).join(" ");
    return {
      _key: `sp:${p.sp_id}:slot:${idx}`,
      slot: slot.slot,
      index: idx,
      is_sub: false,
      empty: false,
      sp_id: p.sp_id,
      name: p.name,
      season: p.season || "",
      grade: p.grade || 8,
      salary: p.salary ?? null,
      ovr: p.final_ovr ?? p.ovr ?? null,
      price: p.price || null,
      label: `[${slot.slot}] ${cardLbl}`,
      chipText: cardLbl,
    };
  };

  const buildAttachFromSub = (sub, idx) => {
    const p = sub.player;
    const lbl = `후보${idx + 1}`;
    if (!p) {
      return {
        _key: `sub:${idx}:empty`,
        slot: lbl,
        index: idx,
        is_sub: true,
        empty: true,
        label: `${lbl} 빈 자리`,
        chipText: "빈 자리",
      };
    }
    const cardLbl = [p.season, shortName(p.name), p.grade ? `+${p.grade}` : null].filter(Boolean).join(" ");
    return {
      _key: `sp:${p.sp_id}:sub:${idx}`,
      slot: lbl,
      index: idx,
      is_sub: true,
      empty: false,
      sp_id: p.sp_id,
      name: p.name,
      season: p.season || "",
      grade: p.grade || 8,
      salary: p.salary ?? null,
      ovr: p.ovr ?? null,
      price: p.price || null,
      label: `[${lbl}] ${cardLbl}`,
      chipText: cardLbl,
    };
  };

  const buildAttachFromCard = (c) => {
    const gr = c.grade || previewGrade || 8;
    const pos = (c.main_position || "").toUpperCase();
    const cardLbl = [c.season, shortName(c.name), `+${gr}`].filter(Boolean).join(" ");
    return {
      _key: `search:${c.sp_id}:${gr}`,
      slot: pos,
      is_sub: false,
      empty: false,
      sp_id: c.sp_id,
      name: c.name,
      season: c.season || "",
      grade: gr,
      salary: c.salary ?? null,
      ovr: c.ovr ?? null,
      price: c.price || null,
      label: pos ? `[${pos}] ${cardLbl}` : cardLbl,
      chipText: cardLbl,
    };
  };

  const composerForm = el("form", { class: "sm-composer" },
    compPop,
    el("div", { class: "sm-composer-pill" }, gooRoot, el("span", { class: "sm-plus-gap", ariaHidden: "true" }),
      el("div", { class: "input-flow sm-input-flow" }, attachedChipsBox, chatInput), sendBtn),
  );

  const smCpPill = el("button", { type: "button", class: "cp-active-pill", title: "AI 맞춤 지침 수정하기" },
    el("span", { class: "cp-dot", ariaHidden: "true" }),
    el("span", { text: "맞춤 지침 적용 중" }),
  );
  smCpPill.addEventListener("click", () => window.dispatchEvent(new CustomEvent("fclm:open-account-prompt")));
  const smCpBar = el("div", { class: "cp-active-bar is-sm", hidden: !(window.__fclmCustomPrompt?.text && window.__fclmCustomPrompt?.squad_maker) }, smCpPill);
  const syncSmCpBar = (ev) => {
    const cp = ev?.detail || window.__fclmCustomPrompt;
    smCpBar.hidden = !(cp?.text && cp?.squad_maker);
  };
  window.addEventListener("fclm:custom-prompt", syncSmCpBar);

  const chatRing = el("span", { class: "sm-chat-avatar-ring" }, headerEye);
  const chatOverlay = el("div", { class: "sm-chat-overlay", hidden: true, ariaLabel: "스쿼드메이커 AI 채팅" },
    el("div", { class: "sm-chat-head" },
      chatResetBtn,
      el("div", { class: "sm-chat-identity" }, chatRing, el("span", { class: "sm-chat-name-pill", text: "스쿼드 봇" }), chatSessionTag),
      chatCloseBtn,
    ),
    chatLogBox,
    el("div", { class: "sm-chat-bottom" }, smCpBar, composerForm),
    resetConfirm,
  );

  const toastStack = el("div", { class: "sm-toasts", role: "log", ariaLabel: "최근 선수 배치" });
  let toastTimer = 0, lastPlacement = null;
  function scheduleToastDismiss() {
    clearTimeout(toastTimer);
    if (!toastStack.matches(":hover, :focus-within")) {
      toastTimer = setTimeout(() => toastStack.replaceChildren(), 4000);
    }
  }
  toastStack.addEventListener("pointerenter", () => clearTimeout(toastTimer));
  toastStack.addEventListener("pointerleave", scheduleToastDismiss);
  toastStack.addEventListener("focusin", () => clearTimeout(toastTimer));
  toastStack.addEventListener("focusout", () => queueMicrotask(scheduleToastDismiss));

  function showPlacementToast(name, position) {
    const close = el("button", { type: "button", class: "sm-toast-close", text: "✕", ariaLabel: "배치 알림 닫기" });
    const toast = el("div", { class: "sm-toast" },
      el("span", { class: "sm-toast-check", ariaHidden: "true", text: "✓" }),
      el("div", { class: "sm-toast-body" }, el("strong", { text: name }), el("span", { text: `${position} 배치 완료` })),
      close);
    close.onclick = () => {
      toast.remove();
      scheduleToastDismiss();
    };
    toastStack.prepend(toast);
    if (toastStack.childElementCount > 3) toastStack.lastElementChild.remove();
    scheduleToastDismiss();
  }

  const rightPane = el("section", { class: "sm-right sm-panel", ariaLabel: "선수 검색 및 스쿼드 AI" },
    searchPane, toastStack, chatOverlay, backToChatBtn,
  );
  // 챗봇이 닫혀 있는 동안 아바타 원 위에 말풍선으로 챗봇 위치를 알려준다 (챗봇을 한 번 열면 setChatOpen이 지운다)
  const chatHint = el("button", { type: "button", class: "sm-chat-hint", text: "AI에게 스쿼드 도움을 받아보세요" });
  chatHint.addEventListener("click", () => setChatOpen(true, { greet: true }));
  rightPane.append(chatHint);
  const layout = el("div", { class: "sm-layout" }, leftPane, rightPane);
  const picker = el("dialog", { class: "sm-picker", ariaLabel: "선수 선택" });
  const closePicker = el("button", { type: "button", class: "sm-modal-close", text: "✕", ariaLabel: "선수 검색 닫기" });
  closePicker.onclick = () => picker.close();
  const noticeText = el("span");
  const noticeUndo = el("button", { type: "button", text: "되돌리기" });
  noticeUndo.onclick = undoLast;
  const notice = el("div", { class: "sm-notice", role: "status", hidden: true }, noticeText, noticeUndo);
  let noticeTimer = 0;
  function showNotice(text, { undo = false, ms = 3200 } = {}) {
    noticeText.textContent = text;
    noticeUndo.hidden = !undo;
    notice.hidden = false;
    clearTimeout(noticeTimer);
    if (ms > 0) noticeTimer = setTimeout(() => { notice.hidden = true; }, ms);
  }
  container.replaceChildren(layout, picker, notice);

  function targetName() {
    const { type, index } = selectedTarget || defaultTarget;
    return type === "sub" ? `후보 ${index + 1}` : state.slots[index].slot;
  }

  function openPicker() {
    notice.hidden = true;
    searchTitle.textContent = `${targetName()} 선수 선택`;
    picker.ariaLabel = searchTitle.textContent;
    picker.showModal();
    history.pushState({ ...history.state, sheet: true }, ""); // 뒤로 가기가 메뉴를 떠나지 않고 이 창만 닫게
  }

  window.addEventListener("popstate", () => { if (!history.state?.sheet) picker.close(); });
  picker.addEventListener("close", () => {
    if (history.state?.sheet) history.back();
    if (advOpen) advToggleBtn.click();
    container.querySelector(".sm-slot.is-selected, .sm-sub-slot.is-selected")?.focus({ preventScroll: true });
  });

  function syncMobileLayout() {
    actionMenu.close();
    toastStack.replaceChildren();
    notice.hidden = true;
    if (mobile.matches) {
      actionMenu.setOptions(buildActionOptions());
      picker.append(closePicker, searchPane);
      headRow.insertBefore(backToChatBtn, subTabsBar);
    } else {
      picker.close();
      actionMenu.setOptions(buildActionOptions());
      searchTitle.textContent = "선수 검색";
      rightPane.prepend(searchPane);
      rightPane.append(backToChatBtn);
    }
  }
  syncMobileLayout();
  mobile.addEventListener("change", () => { closeDetailDialog(); syncMobileLayout(); renderSquadSide(); });

  // 인사: 점 세 개가 1초쯤 뜬 뒤 말이 풀려나온다
  const GREETING = "안녕하세요! 저는 구단주님의 스쿼드 진단, 선수 배치, 선수 평가 등 스쿼드에 관한 모든걸 도와드리는 스쿼드 봇이에요! 무엇을 도와드릴까요?";
  let greetTimer = 0, greeted = false;
  function greet() {
    greeted = true;
    clearTimeout(greetTimer);
    const reply = streamer.beginAiReply({ statusLabel: "생각 중" });
    greetTimer = setTimeout(() => { reply.pushDelta(GREETING); reply.finish(); }, 1000);
  }

  // 오른쪽 칸은 챗봇이 기본, 돋보기를 누르면 이름 직접 검색으로 바뀐다
  // 인사는 사용자가 챗봇을 직접 열 때만 (팀 가져오기·선수 첨부 등 다른 동작으로 열리면 그 대화로 바로 시작한다)
  function setChatOpen(open, { greet: sayHi = false } = {}) {
    if (chatOpen === open) return;
    chatOpen = open;
    if (open) chatHint.remove(); // 한 번 열면 새로고침·재방문 전까지 다시 안 띄운다
    recordFeature(open ? "squad_chat_panel" : "squad_search_panel");
    if (open) toastStack.replaceChildren();
    closeCompPop();
    gooMenu.close();
    chatAnims.forEach((a) => a.cancel());
    chatAnims = [];
    const fabR = backToChatBtn.getBoundingClientRect();
    if (open) {
      backToChatBtn.hidden = true;
      chatOverlay.hidden = false;
      if (!greeted) { if (sayHi) greet(); else greeted = true; } // 처음 열 때 인사 (다른 동작으로 먼저 열렸으면 나중에도 끼어들지 않는다)
      scrollChatLog({ force: true });
      if (mobile.matches) rightPane.scrollIntoView({ block: "nearest" });
      else if (fabR.width) animateChatFlip(true, fabR);
      chatInput.focus({ preventScroll: true });
    } else {
      if (!searchResults.length) runSearch();
      if (mobile.matches) {
        chatOverlay.hidden = true;
        backToChatBtn.hidden = false;
        backToChatBtn.focus();
        return;
      }
      const ringR = chatRing.getBoundingClientRect();
      const finish = () => { if (chatOpen) return; chatOverlay.hidden = true; backToChatBtn.hidden = false; searchInput.focus({ preventScroll: true }); };
      // 아바타가 내려갈 자리(왼쪽 아래 원)는 숨김을 풀어야 잴 수 있어 위치만 먼저 확보한다
      backToChatBtn.hidden = false; backToChatBtn.style.visibility = "hidden";
      const target = backToChatBtn.getBoundingClientRect();
      backToChatBtn.style.visibility = "";
      if (!ringR.width || !target.width || reducedMotion.matches) return finish();
      backToChatBtn.hidden = true;
      animateChatFlip(false, target).forEach((a) => a.finished.then(finish, () => {}));
    }
  }

  // 아바타 원(fab)과 챗봇 위쪽 가운데 아바타 사이를 오가며, 칸은 그 원에서 퍼져 나오고 접힌다
  let chatAnims = [];
  function animateChatFlip(open, fabR) {
    if (reducedMotion.matches) return [];
    const ov = chatOverlay.getBoundingClientRect(), ring = chatRing.getBoundingClientRect();
    const ox = fabR.left + fabR.width / 2 - ov.left, oy = fabR.top + fabR.height / 2 - ov.top;
    const dx = fabR.left + fabR.width / 2 - (ring.left + ring.width / 2), dy = fabR.top + fabR.height / 2 - (ring.top + ring.height / 2);
    const sc = fabR.width / ring.width;
    const reach = Math.hypot(Math.max(ox, ov.width - ox), Math.max(oy, ov.height - oy)) + 8;
    const clip = [`circle(${fabR.width / 2}px at ${ox}px ${oy}px)`, `circle(${reach}px at ${ox}px ${oy}px)`];
    const fly = [{ transform: `translate(${dx}px, ${dy}px) scale(${sc})` }, { transform: "none" }];
    const ease = open ? "cubic-bezier(.2, .9, .25, 1)" : "cubic-bezier(.5, 0, .75, .2)";
    const opt = { duration: open ? 460 : 340, easing: ease, fill: "both" };
    const dir = open ? 1 : -1;
    chatAnims = [
      chatOverlay.animate({ clipPath: dir > 0 ? clip : [...clip].reverse() }, opt),
      chatRing.animate(dir > 0 ? fly : [...fly].reverse(), opt),
    ];
    return chatAnims;
  }

  chatCloseBtn.addEventListener("click", () => setChatOpen(false));
  backToChatBtn.addEventListener("click", () => setChatOpen(true, { greet: true }));

  // --- Unified Pointer Drag: Free Pitch Move (Auto-Formation), Bench Swap, & Drag-to-Chat ---
  let smDragGhost = null;
  let suppressClickUntil = 0;
  let dragGhostTimer = 0;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

  function ensureSmDragGhost() {
    if (smDragGhost) return smDragGhost;
    smDragGhost = el("div", { class: "drag-player-ghost", ariaHidden: "true", hidden: true });
    document.body.append(smDragGhost);
    return smDragGhost;
  }

  const pointInRect = (cx, cy, r, pad = 0) => !!(
    r && r.width > 0 && cx >= r.left - pad && cx <= r.right + pad && cy >= r.top - pad && cy <= r.bottom + pad
  );

  // 메인 챗봇과 같은 드래그 표시: 칸을 어둡게 + 테두리, 가운데에 + 원 (점선 → 칸 위에서 실선)
  const dropHint = document.getElementById("chat-drop-hint");
  function setChatDropVisual(active, over) {
    if (dropHint) {
      const r = chatOverlay.getBoundingClientRect();
      if (active && chatOpen) { dropHint.style.left = `${r.left + r.width / 2}px`; dropHint.style.top = `${r.top + r.height / 2}px`; }
      dropHint.classList.toggle("on", !!(active && chatOpen));
      dropHint.classList.toggle("over", !!(active && chatOpen && over));
    }
    if (chatOpen) {
      chatOverlay.classList.toggle("is-drop-ready", active);
      chatOverlay.classList.toggle("is-drop-over", active && over);
      backToChatBtn.classList.remove("is-drop-ready", "is-drop-over");
    } else {
      backToChatBtn.classList.toggle("is-drop-ready", active);
      backToChatBtn.classList.toggle("is-drop-over", active && over);
      chatOverlay.classList.remove("is-drop-ready", "is-drop-over");
    }
  }

  function findHitInNodes(nodes, cx, cy, pad = 8) {
    let bestIdx = null;
    let bestDist = Infinity;
    nodes.forEach((n, idx) => {
      const r = n.getBoundingClientRect();
      if (!pointInRect(cx, cy, r, pad)) return;
      const d = Math.hypot(cx - (r.left + r.width / 2), cy - (r.top + r.height / 2));
      if (d < bestDist) { bestDist = d; bestIdx = idx; }
    });
    return bestIdx;
  }

  function renderGhostAt(ghost, attachItem, cx, cy, isOverChat) {
    if (ghost.hidden) {
      const lineCls = POS_LINE[attachItem.slot] || "mf";
      ghost.className = "drag-player-ghost";
      ghost.replaceChildren(
        attachItem.slot ? el("span", { class: `pos-${lineCls}`, text: attachItem.slot }) : null,
        ...withDimMore(attachItem.chipText || attachItem.label),
      );
      ghost.hidden = false;
    }
    ghost.classList.toggle("is-over", isOverChat);
    ghost.style.transform = reducedMotion.matches
      ? `translate3d(${cx}px, ${cy}px, 0) translate(-50%, -120%)`
      : `translate3d(${cx}px, ${cy}px, 0) translate(-50%, -120%) ${isOverChat ? "scale(1.04)" : "rotate(-2deg)"}`;
  }

  function hideDragGhostSoon(ghost, snapBack = false) {
    clearTimeout(dragGhostTimer);
    if (!ghost || ghost.hidden) return;
    if (snapBack) {
      ghost.classList.add("leaving");
      dragGhostTimer = setTimeout(() => {
        ghost.hidden = true;
        ghost.className = "drag-player-ghost";
        ghost.style.transform = "";
        ghost.replaceChildren();
      }, 140);
    } else {
      ghost.hidden = true;
      ghost.className = "drag-player-ghost";
      ghost.style.transform = "";
      ghost.replaceChildren();
    }
  }

  function wireStarterPointerDrag(node, i, origPx, origPy, badge) {
    const slot = state.slots[i];
    const isGk = slot.code === 0;
    const origLabel = slot.slot;
    const origLine = POS_LINE[origLabel] || "mf";
    const origOvr = slot.player ? (slot.player.final_ovr != null ? slot.player.final_ovr : slot.player.ovr) : null;

    node.addEventListener("pointerdown", (ev) => {
      if (!ev.isPrimary || (ev.pointerType === "mouse" && ev.button !== 0)) return;
      if (ev.target.closest(".sm-slot-rm, .sm-gr-btn, .sm-season-btn")) return;
      if (multiSel.has(i)) { startGroupDrag(ev); return; } // 범위로 고른 선수를 끌면 다 같이 움직인다

      const x0 = ev.clientX;
      const y0 = ev.clientY;
      const pointerId = ev.pointerId;
      const initRect = node.getBoundingClientRect();
      const grabDx = x0 - (initRect.left + initRect.width / 2);
      const grabDy = y0 - (initRect.top + initRect.height / 2);
      const attachItem = buildAttachFromSlot(slot, i);
      const otherOccupied = new Set(
        state.slots.filter((_, j) => j !== i).map((s) => String(s.slot || "").toLowerCase()),
      );
      const ghost = ensureSmDragGhost();
      let active = false;
      let overChat = false;
      let overSubIdx = null;
      let inPitch = true;
      let activeZone = null;
      let swapIdx = null;
      let finalNx = slot.x ?? pxToNexonX(origPx);
      let finalNy = slot.y ?? (100 - pyToNexonTop(origPy));

      const setBadgePreview = (slotName, ovrVal) => {
        if (!badge) return;
        const lc = POS_LINE[slotName] || "mf";
        const bEl = badge.querySelector("b");
        if (bEl) { bEl.className = `pos-${lc}`; bEl.textContent = slotName; }
        const ovrEl = node.querySelector(".sm-slot-ovr") || badge.querySelector("span"); // 가격을 보이는 중이면 OVR은 얼굴 옆 숫자다
        if (ovrEl && ovrVal != null) ovrEl.textContent = String(ovrVal);
      };

      const startDrag = () => {
        active = true;
        clearTimeout(dragGhostTimer);
        document.body.classList.add("is-dragging-player");
        setChatDropVisual(true, false);
      };

      const clearTransient = () => {
        node.classList.remove("is-free-dragging", "dragging-src");
        pitchBox.querySelectorAll(".sm-slot.is-swap-target").forEach((n) => n.classList.remove("is-swap-target"));
        subsBox.querySelectorAll(".sm-sub-slot.is-drag-over").forEach((n) => n.classList.remove("is-drag-over"));
        zoneHighlight.hidden = true;
        zoneHighlight.classList.remove("is-swap");
        setChatDropVisual(false, false);
        document.body.classList.remove("is-dragging-player");
      };

      const onMove = (me) => {
        if (me.pointerId !== pointerId) return;
        const cx = me.clientX;
        const cy = me.clientY;
        if (!active && Math.hypot(cx - x0, cy - y0) < 6) return;
        if (!active) startDrag();

        const chatTarget = chatOpen ? chatOverlay : backToChatBtn;
        overChat = pointInRect(cx, cy, chatTarget.getBoundingClientRect(), 12);
        const subNodes = [...subsBox.querySelectorAll(".sm-sub-slot")];
        overSubIdx = findHitInNodes(subNodes, cx, cy, 4);
        const pitchRect = pitchBox.getBoundingClientRect();
        inPitch = !overChat && overSubIdx == null && pointInRect(cx, cy, pitchRect, 10);

        subsBox.querySelectorAll(".sm-sub-slot").forEach((n, si) => n.classList.toggle("is-drag-over", si === overSubIdx));
        setChatDropVisual(true, overChat);

        if (inPitch && !isGk && pitchRect.width > 0 && pitchRect.height > 0) {
          hideDragGhostSoon(ghost, false);
          node.classList.remove("dragging-src");
          node.classList.add("is-free-dragging");

          const cardCx = cx - grabDx;
          const cardCy = cy - grabDy;
          const rawPx = ((cardCx - pitchRect.left) / pitchRect.width) * 100;
          const rawPy = ((cardCy - pitchRect.top) / pitchRect.height) * 100;
          const px = Math.max(nexonXToPx(4), Math.min(nexonXToPx(96), rawPx));
          const py = Math.max(nexonYToPy(100), Math.min(nexonYToPy(0), rawPy));
          node.style.left = `${px.toFixed(2)}%`;
          node.style.top = `${py.toFixed(2)}%`;

          finalNx = pxToNexonX(px);
          const nTop = pyToNexonTop(py);
          finalNy = 100 - nTop;

          activeZone = resolvePitchZone(finalNx, nTop, activeZone?.id || origLabel.toLowerCase(), otherOccupied);

          // 다른 선수 카드 박스 위거나, 같은 포지션 슬롯이 이미 있으면 자리만 유지한 채 선수만 교체
          const slotNodes = [...pitchBox.querySelectorAll(".sm-slot")];
          let directSwap = null;
          let minD = Infinity;
          slotNodes.forEach((otherEl, j) => {
            if (j === i || state.slots[j]?.code === 0) return;
            const r = otherEl.getBoundingClientRect();
            if (!pointInRect(cx, cy, r, 6) && !pointInRect(cardCx, cardCy, r, 4)) return;
            const d = Math.hypot(cardCx - (r.left + r.width / 2), cardCy - (r.top + r.height / 2));
            if (d < minD) { minD = d; directSwap = j; }
          });
          if (directSwap != null) {
            swapIdx = directSwap;
          } else if (activeZone) {
            const dupIdx = state.slots.findIndex((s, j) => j !== i && s.code !== 0 && s.slot === activeZone.slot);
            swapIdx = dupIdx >= 0 ? dupIdx : null;
          } else {
            swapIdx = null;
          }

          const targetSlot = swapIdx != null ? state.slots[swapIdx] : null;
          const displayZone = targetSlot
            ? (PITCH_ZONES.find((z) => z.slot === targetSlot.slot) || activeZone)
            : activeZone;

          slotNodes.forEach((otherEl, j) => otherEl.classList.toggle("is-swap-target", j === swapIdx));
          if (displayZone) {
            const zoneLabel = targetSlot ? targetSlot.slot : displayZone.slot;
            zoneHighlight.hidden = false;
            zoneHighlight.classList.toggle("is-swap", swapIdx != null);
            zoneHighlight.style.left = `${nexonXToPx(displayZone.left).toFixed(2)}%`;
            zoneHighlight.style.top = `${nexonTopToPy(displayZone.top).toFixed(2)}%`;
            zoneHighlight.style.width = `${(displayZone.width * 0.88).toFixed(2)}%`;
            zoneHighlight.style.height = `${(displayZone.height * 0.67).toFixed(2)}%`;
            zoneHighlight.textContent = swapIdx != null ? `${zoneLabel} 교체` : zoneLabel;
            const previewOvr = slot.player ? refreshPlayerStats(slot.player, zoneLabel).final_ovr : null;
            setBadgePreview(zoneLabel, previewOvr);
          }
        } else {
          // 피치 밖 / GK / 채팅방 또는 후보 위: 떠다니는 고스트로 전환
          node.style.left = `${origPx}%`;
          node.style.top = `${origPy}%`;
          node.classList.remove("is-free-dragging");
          node.classList.add("dragging-src");
          zoneHighlight.hidden = true;
          pitchBox.querySelectorAll(".sm-slot.is-swap-target").forEach((n) => n.classList.remove("is-swap-target"));
          setBadgePreview(origLabel, origOvr);
          activeZone = null;
          swapIdx = null;
          renderGhostAt(ghost, attachItem, cx, cy, overChat);
        }
      };

      const finish = (commitDrop) => {
        removeEventListener("pointermove", onMove);
        removeEventListener("pointerup", onUp);
        removeEventListener("pointercancel", onCancel);
        removeEventListener("keydown", onKey);
        removeEventListener("blur", onBlur);
        if (!active) return;
        suppressClickUntil = performance.now() + 260;
        clearTransient();

        if (!commitDrop) {
          hideDragGhostSoon(ghost, true);
          renderPitch();
          return;
        }
        if (overChat) {
          hideDragGhostSoon(ghost, true);
          attachSmItem(attachItem);
          renderPitch();
          if (!chatOpen) setChatOpen(true);
          setTimeout(() => chatInput.focus(), 40);
          return;
        }
        if (overSubIdx != null) {
          hideDragGhostSoon(ghost, false);
          swapTargets({ type: "starter", index: i }, { type: "sub", index: overSubIdx });
          return;
        }
        if (inPitch && !isGk && activeZone) {
          hideDragGhostSoon(ghost, false);
          if (swapIdx != null) {
            swapTargets({ type: "starter", index: i }, { type: "starter", index: swapIdx });
            return;
          }
          const nextSlots = state.slots.map((s) => ({ ...s, player: s.player ? { ...s.player } : null }));
          const curP = nextSlots[i].player;
          nextSlots[i] = {
            ...nextSlots[i],
            slot: activeZone.slot,
            code: activeZone.code,
            x: Math.round(finalNx * 10) / 10,
            y: Math.round(finalNy * 10) / 10,
            player: curP ? refreshPlayerStats(curP, activeZone.slot, activeZone.code, curP.grade) : null,
          };
          const nextFm = calcFormationFromSlots(nextSlots, state.formation);
          selectedTarget = { type: "starter", index: i };
          commitState({ ...state, formation: nextFm, slots: nextSlots });
          return;
        }
        hideDragGhostSoon(ghost, true);
        renderPitch();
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
  }

  function wireFloatingSourceDrag(elNode, attachItem, onDropToPitch, onDropToSub) {
    elNode.addEventListener("pointerdown", (ev) => {
      if (!ev.isPrimary || (ev.pointerType === "mouse" && ev.button !== 0)) return;
      if (picker.open || ev.target.closest(".sm-slot-rm, .sm-gr-btn, .sm-season-btn, .sm-card-grade, .sm-card-info-btn")) return;

      const x0 = ev.clientX;
      const y0 = ev.clientY;
      const pointerId = ev.pointerId;
      const ghost = ensureSmDragGhost();
      let active = false;
      let overChat = false;
      let overPitchIdx = null;
      let overSubIdx = null;

      const clearTransient = () => {
        elNode.classList.remove("dragging-src");
        pitchBox.querySelectorAll(".sm-slot.is-drag-over").forEach((n) => n.classList.remove("is-drag-over"));
        subsBox.querySelectorAll(".sm-sub-slot.is-drag-over").forEach((n) => n.classList.remove("is-drag-over"));
        setChatDropVisual(false, false);
        document.body.classList.remove("is-dragging-player");
      };

      const onMove = (me) => {
        if (me.pointerId !== pointerId) return;
        const cx = me.clientX;
        const cy = me.clientY;
        if (!active && Math.hypot(cx - x0, cy - y0) < 6) return;
        if (!active) {
          active = true;
          clearTimeout(dragGhostTimer);
          elNode.classList.add("dragging-src");
          document.body.classList.add("is-dragging-player");
          setChatDropVisual(true, false);
        }
        const chatTarget = chatOpen ? chatOverlay : backToChatBtn;
        overChat = pointInRect(cx, cy, chatTarget.getBoundingClientRect(), 12);
        const slotNodes = [...pitchBox.querySelectorAll(".sm-slot")];
        const subNodes = [...subsBox.querySelectorAll(".sm-sub-slot")];
        overPitchIdx = overChat ? null : findHitInNodes(slotNodes, cx, cy, 8);
        overSubIdx = overChat || overPitchIdx != null ? null : findHitInNodes(subNodes, cx, cy, 4);
        slotNodes.forEach((n, idx) => n.classList.toggle("is-drag-over", idx === overPitchIdx));
        subNodes.forEach((n, idx) => n.classList.toggle("is-drag-over", idx === overSubIdx));
        setChatDropVisual(true, overChat);
        renderGhostAt(ghost, attachItem, cx, cy, overChat);
      };

      const finish = (commitDrop) => {
        removeEventListener("pointermove", onMove);
        removeEventListener("pointerup", onUp);
        removeEventListener("pointercancel", onCancel);
        removeEventListener("keydown", onKey);
        removeEventListener("blur", onBlur);
        if (!active) return;
        suppressClickUntil = performance.now() + 260;
        clearTransient();
        hideDragGhostSoon(ghost, true);

        if (!commitDrop) return;
        if (overChat) {
          attachSmItem(attachItem);
          if (!chatOpen) setChatOpen(true);
          setTimeout(() => chatInput.focus(), 40);
        } else if (overPitchIdx != null) {
          onDropToPitch?.(overPitchIdx);
        } else if (overSubIdx != null) {
          onDropToSub?.(overSubIdx);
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
  }

  // --- Rendering Left Squad Side ---
  // 공식 스쿼드메이커 윗줄처럼 팀컬러 | 급여 | OVR | 가치를 한 줄로. 숫자는 바뀔 때 오도미터처럼 굴러간다
  const TC_GLYPH = {
    aff: '<path d="M6 21V4"/><path d="M6 4h11l-2.5 4L17 12H6"/>',
    enh: '<path d="M12 18V6"/><path d="m6.5 11.5 5.5-5.5 5.5 5.5"/><path d="M6 21h12"/>',
    rel: '<circle cx="9" cy="12" r="4.5"/><circle cx="15" cy="12" r="4.5"/>',
  };
  const tierOf = (g) => (g >= 11 ? "platinum" : g >= 8 ? "gold" : g >= 5 ? "silver" : "bronze");
  const sumVals = { sal: el("b", { class: "v" }), ovr: el("b", { class: "v" }), price: el("b", { class: "v" }) };
  const tcBox = el("div", { class: "sm-sum-tcs" });
  const sumCell = (k, body) => el("div", { class: "sm-sum-cell" }, el("span", { class: "k", text: k }), body);
  const tcCell = sumCell("팀컬러", tcBox);
  tcCell.classList.add("is-tc");
  summaryBox.append(tcCell, sumCell("급여", sumVals.sal), sumCell("OVR", sumVals.ovr), sumCell("스쿼드 가치", sumVals.price));

  function setOdo(node, text) {
    const was = node.dataset.v;
    if (was === text) return;
    node.dataset.v = text;
    const moving = was != null && /\d/.test(text) && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    node.replaceChildren(moving ? roll(text, was) : text);
  }

  function renderSummary() {
    const t = state.totals || {};
    const det = state.team_colors_detail || {};
    const tc = (kind, label, cur, near) => {
      const members = cur?.member_indices || near?.member_indices;
      let art = null;
      if (cur && kind === "aff") {
        const path = meta.team_color_icons?.[cur.kind === "nation" ? `${cur.name}(국가)` : cur.name];
        if (path) art = tcImg(path, "", (img) => img.replaceWith(el("span", { class: "sm-tc-initial", text: cur.name.slice(0, 1) })));
        else art = el("span", { class: "sm-tc-initial", text: cur.name.slice(0, 1) });
      } else if (cur && kind === "enh") {
        art = el("span", { class: `gr ${tierOf(cur.min_grade)}`, text: String(cur.min_grade) });
      }
      const b = el("button", {
        type: "button",
        class: "sm-tc-ic" + (cur ? " on" : ""),
        ariaLabel: cur ? `${label}팀컬러 ${cur.name} ${cur.count}명` : `${label}팀컬러 미적용`,
        title: cur ? `${label}팀컬러 · ${cur.name} (${cur.count}명)`
          : near ? `${label}팀컬러 · 근접 ${near.name} (${near.count}/${near.min_players})` : `${label}팀컬러 미적용`,
      });
      if (!art) b.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TC_GLYPH[kind]}</svg>`;
      else b.append(art);
      b.append(el("small", { text: cur ? String(cur.count) : "0" }));
      if (members?.length) {
        b.addEventListener("pointerenter", () => applyTcHighlight(members));
        b.addEventListener("pointerleave", () => applyTcHighlight([]));
      }
      b.addEventListener("click", () => setLeftTab("teamcolor"));
      return b;
    };
    tcBox.replaceChildren(
      tc("aff", "소속", det.affiliation?.current),
      tc("enh", "강화", det.enhance?.current),
      tc("rel", "특성", det.relation?.current, det.relation?.near?.[0]),
    );
    setOdo(sumVals.sal, `${t.total_salary || 0}/${t.salary_cap || SALARY_CAP}`);
    sumVals.sal.classList.toggle("is-over", !!t.over_salary);
    setOdo(sumVals.ovr, t.avg_ovr != null ? String(Math.round(t.avg_ovr)) : "–");
    setOdo(sumVals.price, (t.filled || t.subs_filled) ? (t.total_price_bp != null ? formatSquadBp(t.total_price_bp) : t.total_price) : "–");
  }

  function applyTcHighlight(indices) {
    tcHighlightIndices = new Set(indices || []);
    pitchBox.querySelectorAll(".sm-slot").forEach((n, idx) => {
      n.classList.toggle("is-tc-hl", tcHighlightIndices.has(idx));
    });
  }

  // 경기장 카드: 강화 배지를 누르면 강화 메뉴, 시즌 아이콘을 누르면 시즌 바꾸기, 올리면 오른쪽 위에 ✕
  function wireCardControls(node, loc, seasonIcon, removeLabel) {
    if (mobile.matches) return;
    const pw = node.querySelector(".pw");
    const gr = pw?.querySelector(".gr");
    if (gr) {
      gr.classList.add("sm-gr-btn");
      gr.role = "button";
      gr.tabIndex = 0;
      gr.title = "강화 바꾸기";
      const openIt = (ev) => { ev.stopPropagation(); openGradeMenu(gr, loc); };
      gr.addEventListener("click", openIt);
      gr.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); openIt(ev); } });
    }
    if (seasonIcon) {
      seasonIcon.classList.add("sm-season-btn");
      seasonIcon.title = "시즌 바꾸기";
      seasonIcon.addEventListener("click", (ev) => { ev.stopPropagation(); openSeasonPicker(loc); });
    }
    const rm = el("button", { type: "button", class: "sm-slot-rm", text: "✕", ariaLabel: removeLabel, title: "빼기" });
    rm.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (loc.type === "starter" && multiSel.has(loc.index)) removeMulti(); // 범위로 고른 선수면 같이 고른 선수 전부
      else setPlayerAt(loc, () => null);
    });
    pw?.append(rm);
  }

  // loc 자리의 선수를 fn(선수)로 바꾼다 (null이면 비움)
  function setPlayerAt(loc, fn) {
    swapSource = null;
    if (loc.type === "sub") {
      const nextSubs = state.subs.map((s) => ({ ...s }));
      nextSubs[loc.index] = { ...nextSubs[loc.index], player: fn(nextSubs[loc.index].player, null) };
      commitState({ ...state, subs: nextSubs });
    } else {
      const nextSlots = state.slots.map((s) => ({ ...s }));
      nextSlots[loc.index] = { ...nextSlots[loc.index], player: fn(nextSlots[loc.index].player, nextSlots[loc.index]) };
      commitState({ ...state, slots: nextSlots });
    }
  }

  function openGradeMenu(anchor, loc) {
    const cur = loc.type === "sub" ? state.subs[loc.index]?.player : state.slots[loc.index]?.player;
    if (!cur) return;
    openGradePicker(anchor, cur.grade || 8, (g) => changeGrade(loc, g));
  }

  function changeGrade(loc, g) {
    setPlayerAt(loc, (p, slot) => (
      slot ? refreshPlayerStats(p, slot.slot, slot.code, g)
        : refreshPlayerStats(p, (p.main_position || "ST").toUpperCase(), p.code ?? 25, g)
    ));
  }

  // 경기장·검색 목록이 같이 쓰는 강화 단계 선택 (+1~+13)
  function openGradePicker(anchor, grade, onPick) {
    const r = anchor.getBoundingClientRect();
    const menu = dynamicMenu({
      label: `+${grade}`,
      options: gradeOptions,
      value: grade,
      columns: 4,
      width: 200,
      floating: true,
      ariaLabel: "강화 단계",
      onChange: onPick,
    });
    menu.style.left = `${Math.max(8, Math.min(r.left - 4, innerWidth - 212))}px`;
    menu.style.top = `${Math.max(8, Math.min(r.top - 4, innerHeight - 220))}px`;
    (picker.open ? picker : document.body).append(menu);
  }

  let searchGk = false; // 지금 목록이 골키퍼만 보여 주는지
  const isGkTarget = () => { const t = selectedTarget || defaultTarget; return t.type === "starter" && state.slots[t.index]?.code === 0; };

  function selectSlot(clicked, player) {
    multiSel.clear();
    selectedTarget = clicked;
    renderPitch();
    renderSubs();
    updateTargetBadge();
    if (isGkTarget() !== searchGk) runSearch(); // GK 자리로 오가면 목록을 다시
    if (player) openSlotMenu(clicked, player);
    else if (mobile.matches) openPicker();
    else { setChatOpen(false); searchInput.focus({ preventScroll: true }); } // 빈 자리 +: 챗봇을 내리고 선수 검색으로
  }

  // 선수를 누르면 그 자리에서 Dynamic Menu: 챗봇에게 물어보기 · 상세 스탯 보기 · 변경하기
  // 변경하기를 고르면 같은 자리에서 한 번 더: 다른 선수 · 강화 단계 · 시즌
  function openSlotMenu(loc, p) {
    const node = (loc.type === "sub" ? subsBox.querySelectorAll(".sm-sub-slot") : pitchBox.querySelectorAll(".sm-slot"))[loc.index];
    const anchor = node?.querySelector(".pw") || node;
    if (!anchor) return;
    const float = (cfg) => {
      const r = anchor.getBoundingClientRect();
      const m = dynamicMenu({ ...cfg, width: 210, headH: 36, floating: true });
      m.style.left = `${Math.max(8, Math.min(r.left - 4, innerWidth - 218))}px`;
      m.style.top = `${Math.max(8, Math.min(r.top - 4, innerHeight - 170))}px`;
      document.body.append(m);
    };
    const name = (p.name || "?").trim().split(" ").pop();
    float({
      label: name,
      ariaLabel: `${p.name} 메뉴`,
      options: [
        { value: "ask", label: "챗봇에게 물어보기" },
        { value: "detail", label: "상세 스탯 보기" },
        { value: "change", label: "변경하기", hint: "›" },
      ],
      onChange: (k) => {
        if (k === "ask") {
          attachSmItem(loc.type === "sub" ? buildAttachFromSub(state.subs[loc.index], loc.index) : buildAttachFromSlot(state.slots[loc.index], loc.index));
          if (!chatOpen) setChatOpen(true);
          setTimeout(() => chatInput.focus(), 40);
        } else if (k === "detail") openPlayerDetail(p.sp_id, p.grade);
        else setTimeout(() => float({ // 메뉴가 닫힌 뒤 같은 자리에서 다시 열린다
          label: "변경하기",
          options: [
            { value: "player", label: "다른 선수로 변경하기" },
            { value: "grade", label: "강화 단계 변경하기", hint: `+${p.grade || 8}` },
            { value: "season", label: "시즌 변경하기" },
          ],
          onChange: (k2) => {
            if (k2 === "player") {
              if (mobile.matches) openPicker();
              else { setChatOpen(false); searchInput.focus({ preventScroll: true }); }
            } else if (k2 === "grade") setTimeout(() => openGradeMenu(anchor, loc), 120);
            else openSeasonPicker(loc);
          },
        }), 120);
      },
    });
  }

  // 서버가 OVR을 갱신하며 카드를 다시 그려도 같은 애니메이션을 이어간다.
  function markPlacement(node, type, index) {
    if (lastPlacement?.type !== type || lastPlacement.index !== index || reducedMotion.matches) return;
    const elapsed = performance.now() - lastPlacement.time;
    if (elapsed >= 500) return;
    node.classList.add("is-placed");
    node.style.setProperty("--sm-delay", `-${elapsed}ms`);
  }

  // --- 범위 선택: 경기장 빈 곳을 끌어 여러 선발을 고르고 한꺼번에 지우기·챗봇에 붙이기·강화·옮기기 ---
  const multiList = () => [...multiSel].sort((a, b) => a - b).filter((j) => state.slots[j]?.player);

  function removeMulti() {
    const nextSlots = state.slots.map((s, j) => (multiSel.has(j) ? { ...s, player: null } : { ...s }));
    swapSource = null;
    commitState({ ...state, slots: nextSlots });
  }

  // 여러 명을 한 칩으로: "[RDM] WG 에시앙 +8 외 2명". 보낼 때는 선수별로 풀어 보낸다
  function multiAttachItem() {
    const items = multiList().map((j) => buildAttachFromSlot(state.slots[j], j));
    if (!items.length) return null;
    const more = items.length > 1 ? ` 외 ${items.length - 1}명` : "";
    return { _key: `multi:${items.map((x) => x._key).join(",")}`, slot: items[0].slot, label: items[0].label + more, chipText: items[0].chipText + more, group: items };
  }

  function attachMulti() {
    const item = multiAttachItem();
    if (!item) return;
    attachSmItem(item);
    if (!chatOpen) setChatOpen(true);
    setTimeout(() => chatInput.focus(), 40);
  }

  function setMultiGrade(g) {
    const nextSlots = state.slots.map((s, j) => (multiSel.has(j) && s.player
      ? { ...s, player: refreshPlayerStats(s.player, s.slot, s.code, g) } : { ...s }));
    commitState({ ...state, slots: nextSlots }, { keepMulti: true });
  }

  function openMultiMenu(node) {
    const anchor = node.querySelector(".pw") || node;
    const r = anchor.getBoundingClientRect();
    const list = multiList();
    const grades = new Set(list.map((j) => state.slots[j].player.grade || 8));
    const m = dynamicMenu({
      label: `선수 ${list.length}명`, ariaLabel: `선택한 선수 ${list.length}명 메뉴`, width: 210, headH: 36, floating: true,
      options: [
        { value: "ask", label: "챗봇에게 물어보기" },
        list.length === 2 ? { value: "compare", label: "선수 비교" } : null, // 두 명이면 선수 검색과 같은 비교 창
        { value: "grade", label: "강화 단계 일괄 변경", hint: grades.size === 1 ? `+${[...grades][0]}` : "›" },
      ].filter(Boolean),
      onChange: (k) => {
        if (k === "ask") attachMulti();
        else if (k === "compare") openCompareDialog(state.slots[list[0]].player, state.slots[list[1]].player);
        else setTimeout(() => openGradePicker(anchor, grades.size === 1 ? [...grades][0] : 8, setMultiGrade), 120);
      },
    });
    m.style.left = `${Math.max(8, Math.min(r.left - 4, innerWidth - 218))}px`;
    m.style.top = `${Math.max(8, Math.min(r.top - 4, innerHeight - 170))}px`;
    document.body.append(m);
  }

  // 여러 명 옮기기 계획 (한 명 끌 때와 같은 규칙): 다른 선수 카드에 겹치거나, 놓인 구역 자리를 다른 선수가 쓰고 있으면 그 선수와 교체.
  // 나머지는 놓인 구역의 자리로, 같이 옮기는 선수끼리 자리가 겹치면 가까운 빈 구역으로. GK는 옮기지도 교체되지도 않는다.
  // movers: [{ j, to: [px, py], center?: [clientX, clientY] }] → [{ j, nx, nTop, swap, zone }]
  function planMulti(movers) {
    const moving = new Set(movers.map((m) => m.j));
    const claimed = new Set();
    const fixed = (k) => !moving.has(k) && state.slots[k].code !== 0 && !claimed.has(k);
    const nodes = [...pitchBox.querySelectorAll(".sm-slot")];
    const plan = movers.map((m) => {
      const nx = pxToNexonX(Math.max(nexonXToPx(4), Math.min(nexonXToPx(96), m.to[0])));
      const nTop = pyToNexonTop(Math.max(nexonYToPy(100), Math.min(nexonYToPy(0), m.to[1])));
      let swap = null;
      if (m.center) {
        let best = Infinity;
        nodes.forEach((n, k) => {
          if (!fixed(k)) return;
          const r = n.getBoundingClientRect();
          if (!pointInRect(m.center[0], m.center[1], r, 4)) return;
          const d = Math.hypot(m.center[0] - (r.left + r.width / 2), m.center[1] - (r.top + r.height / 2));
          if (d < best) { best = d; swap = k; }
        });
        if (swap != null) claimed.add(swap);
      }
      return { j: m.j, nx, nTop, swap, zone: null };
    });
    const occ = new Set(state.slots.map((sl) => sl.slot.toLowerCase()));
    for (const p of plan) { // 놓인 구역 자리를 다른 선수가 쓰고 있으면 그 선수와 교체
      if (p.swap != null) continue;
      p.zone = resolvePitchZone(p.nx, p.nTop, state.slots[p.j].slot.toLowerCase(), occ);
      const k = state.slots.findIndex((sl, kk) => fixed(kk) && sl.slot === p.zone.slot);
      if (k >= 0) { p.swap = k; claimed.add(k); }
    }
    const taken = new Set(state.slots.filter((_, k) => !plan.some((p) => p.j === k && p.swap == null)).map((sl) => sl.slot));
    for (const p of plan) {
      if (p.swap != null) { p.zone = null; continue; }
      if (taken.has(p.zone.slot)) {
        const dist = (z) => Math.hypot(p.nx - (z.left + z.width / 2), p.nTop - (z.top + z.height / 2));
        p.zone = OUTFIELD_ZONES.filter((z) => !taken.has(z.slot)).sort((a, b) => dist(a) - dist(b))[0] || p.zone;
      }
      taken.add(p.zone.slot);
    }
    return plan;
  }

  function applyMultiPlan(plan) {
    const nextSlots = state.slots.map((sl) => ({ ...sl, player: sl.player ? { ...sl.player } : null }));
    const put = (k, pl) => pl && refreshPlayerStats(pl, nextSlots[k].slot, nextSlots[k].code, pl.grade);
    const nextSel = new Set(multiSel);
    for (const p of plan) {
      if (p.swap != null) {
        const a = nextSlots[p.j].player;
        const b = nextSlots[p.swap].player;
        nextSlots[p.j].player = put(p.j, b);
        nextSlots[p.swap].player = put(p.swap, a);
        nextSel.delete(p.j);
        nextSel.add(p.swap); // 선택은 선수를 따라간다
      } else {
        nextSlots[p.j] = { ...nextSlots[p.j], slot: p.zone.slot, code: p.zone.code, x: Math.round(p.nx * 10) / 10, y: Math.round((100 - p.nTop) * 10) / 10 };
        nextSlots[p.j].player = put(p.j, nextSlots[p.j].player);
      }
    }
    commitState({ ...state, formation: calcFormationFromSlots(nextSlots, state.formation), slots: nextSlots }, { keepMulti: true });
    multiSel.clear();
    nextSel.forEach((k) => multiSel.add(k));
    renderPitch();
  }

  const multiMovers = () => multiList().filter((j) => state.slots[j].code !== 0);

  function startGroupDrag(ev) {
    const { clientX: x0, clientY: y0, pointerId } = ev;
    const rect = pitchBox.getBoundingClientRect();
    const nodes = [...pitchBox.querySelectorAll(".sm-slot")];
    const selNodes = multiList().map((j) => nodes[j]);
    const pillOf = (n) => { const b = n.querySelector(".sm-slot-pill b"); const o = n.querySelector(".sm-slot-pill span"); return { b, o, cls: b?.className, txt: b?.textContent, ovr: o?.textContent }; };
    const movers = multiMovers().map((j) => {
      const r = nodes[j].getBoundingClientRect();
      return { j, node: nodes[j], from: slotPos(state.slots[j]), style: [nodes[j].style.left, nodes[j].style.top], grab: [x0 - (r.left + r.width / 2), y0 - (r.top + r.height / 2)], pill: pillOf(nodes[j]), to: null, hl: null };
    });
    const ghost = ensureSmDragGhost();
    const groupItem = multiAttachItem();
    let active = false;
    let overChat = false;
    let inPitch = true;
    let plan = null;
    const setPill = (m, label) => {
      if (!m.pill.b) return;
      if (label == null) { m.pill.b.className = m.pill.cls; m.pill.b.textContent = m.pill.txt; if (m.pill.o) m.pill.o.textContent = m.pill.ovr; return; }
      m.pill.b.className = `pos-${POS_LINE[label] || "mf"}`;
      m.pill.b.textContent = label;
      const pl = state.slots[m.j].player;
      if (m.pill.o && pl && !showPrice) m.pill.o.textContent = String(refreshPlayerStats(pl, label).final_ovr);
    };
    const clearMarks = () => {
      nodes.forEach((n) => n.classList.remove("is-swap-target"));
      movers.forEach((m) => { if (m.hl) m.hl.hidden = true; });
    };
    const onMove = (me) => {
      if (me.pointerId !== pointerId) return;
      const cx = me.clientX;
      const cy = me.clientY;
      if (!active && Math.hypot(cx - x0, cy - y0) < 6) return;
      if (!active) { active = true; clearTimeout(dragGhostTimer); document.body.classList.add("is-dragging-player"); }
      overChat = pointInRect(cx, cy, (chatOpen ? chatOverlay : backToChatBtn).getBoundingClientRect(), 12);
      inPitch = !overChat && pointInRect(cx, cy, pitchBox.getBoundingClientRect(), 10);
      setChatDropVisual(true, overChat);
      if (!inPitch) { // 경기장 밖·챗봇 위: 한 명 끌 때처럼 제자리로 돌아가 흐려지고, 이름표 고스트가 따라온다
        plan = null;
        clearMarks();
        movers.forEach((m) => { m.node.classList.remove("is-free-dragging"); [m.node.style.left, m.node.style.top] = m.style; setPill(m, null); });
        selNodes.forEach((n) => n.classList.add("dragging-src"));
        if (groupItem) renderGhostAt(ghost, groupItem, cx, cy, overChat);
        return;
      }
      hideDragGhostSoon(ghost, false);
      selNodes.forEach((n) => n.classList.remove("dragging-src"));
      const dx = ((cx - x0) / rect.width) * 100;
      const dy = ((cy - y0) / rect.height) * 100;
      for (const m of movers) {
        m.to = [m.from[0] + dx, m.from[1] + dy];
        m.node.classList.add("is-free-dragging");
        m.node.style.left = `${Math.max(nexonXToPx(4), Math.min(nexonXToPx(96), m.to[0])).toFixed(2)}%`;
        m.node.style.top = `${Math.max(nexonYToPy(100), Math.min(nexonYToPy(0), m.to[1])).toFixed(2)}%`;
      }
      plan = planMulti(movers.map((m) => ({ j: m.j, to: m.to, center: [cx - m.grab[0], cy - m.grab[1]] })));
      clearMarks();
      plan.forEach((p, idx) => { // 자리 칸 표시 (교체면 노란색), 교체될 선수도 노란색
        const m = movers[idx];
        const target = p.swap != null ? state.slots[p.swap] : null;
        const zone = target ? (PITCH_ZONES.find((z) => z.slot === target.slot) || p.zone) : p.zone;
        if (target) nodes[p.swap].classList.add("is-swap-target");
        const label = target ? target.slot : zone.slot;
        setPill(m, label);
        if (!zone) return;
        if (!m.hl) { m.hl = el("div", { class: "sm-zone-hl" }); pitchBox.append(m.hl); }
        m.hl.hidden = false;
        m.hl.classList.toggle("is-swap", !!target);
        m.hl.style.left = `${nexonXToPx(zone.left).toFixed(2)}%`;
        m.hl.style.top = `${nexonTopToPy(zone.top).toFixed(2)}%`;
        m.hl.style.width = `${(zone.width * 0.88).toFixed(2)}%`;
        m.hl.style.height = `${(zone.height * 0.67).toFixed(2)}%`;
        m.hl.textContent = target ? `${label} 교체` : label;
      });
    };
    const finish = (commit) => {
      removeEventListener("pointermove", onMove);
      removeEventListener("pointerup", onUp);
      removeEventListener("pointercancel", onCancel);
      removeEventListener("keydown", onKey);
      if (!active) return;
      suppressClickUntil = performance.now() + 260;
      document.body.classList.remove("is-dragging-player");
      setChatDropVisual(false, false);
      clearMarks();
      movers.forEach((m) => m.hl?.remove());
      selNodes.forEach((n) => n.classList.remove("dragging-src"));
      if (commit && overChat) { hideDragGhostSoon(ghost, true); attachMulti(); renderPitch(); return; }
      if (commit && inPitch && plan?.length) { hideDragGhostSoon(ghost, false); applyMultiPlan(plan); return; }
      hideDragGhostSoon(ghost, true);
      renderPitch();
    };
    const onUp = (ue) => { if (ue.pointerId === pointerId) finish(true); };
    const onCancel = (ce) => { if (ce.pointerId === pointerId) finish(false); };
    const onKey = (ke) => { if (ke.key === "Escape") finish(false); };
    addEventListener("pointermove", onMove);
    addEventListener("pointerup", onUp);
    addEventListener("pointercancel", onCancel);
    addEventListener("keydown", onKey);
  }

  // 빈 곳에서 끌면 초록 점선 상자. 놓기 전엔 상자 안 선수가 살짝 커지고, 놓으면 그 선수들이 선택된다 (Ctrl/⌘: 더하기)
  pitchBox.addEventListener("pointerdown", (ev) => {
    if (mobile.matches || ev.pointerType !== "mouse" || ev.button !== 0 || ev.target.closest(".sm-slot")) return;
    ev.preventDefault();
    if (document.activeElement?.matches?.("input, textarea")) document.activeElement.blur(); // 키보드(Delete·⌘Z)가 경기장으로 오게
    const additive = ev.ctrlKey || ev.metaKey;
    const { clientX: x0, clientY: y0, pointerId } = ev;
    const rect = pitchBox.getBoundingClientRect();
    const box = el("div", { class: "sm-marquee", ariaHidden: "true" });
    const nodes = [...pitchBox.querySelectorAll(".sm-slot")];
    let hits = new Set();
    let active = false;
    const onMove = (me) => {
      if (me.pointerId !== pointerId) return;
      if (!active && Math.hypot(me.clientX - x0, me.clientY - y0) < 4) return;
      if (!active) { active = true; pitchBox.append(box); }
      const cx = Math.max(rect.left, Math.min(rect.right, me.clientX));
      const cy = Math.max(rect.top, Math.min(rect.bottom, me.clientY));
      const l = Math.min(x0, cx), t = Math.min(y0, cy), r = Math.max(x0, cx), b = Math.max(y0, cy);
      Object.assign(box.style, { left: `${l - rect.left}px`, top: `${t - rect.top}px`, width: `${r - l}px`, height: `${b - t}px` });
      hits = new Set();
      nodes.forEach((n, j) => {
        if (!state.slots[j]?.player) return;
        const pr = (n.querySelector(".pw") || n).getBoundingClientRect();
        const hit = pr.left < r && pr.right > l && pr.top < b && pr.bottom > t;
        if (hit) hits.add(j);
        n.classList.toggle("is-marquee-hit", hit);
      });
    };
    const finish = (commit) => {
      removeEventListener("pointermove", onMove);
      removeEventListener("pointerup", onUp);
      removeEventListener("pointercancel", onCancel);
      removeEventListener("keydown", onKey);
      box.remove();
      nodes.forEach((n) => n.classList.remove("is-marquee-hit"));
      if (!commit) return;
      if (!active) { // 빈 곳 클릭: 범위 선택을 푼다
        if (!additive && multiSel.size) { multiSel.clear(); renderPitch(); }
        return;
      }
      suppressClickUntil = performance.now() + 260;
      const next = new Set(hits);
      if (additive) {
        multiSel.forEach((j) => next.add(j));
        if (selectedTarget?.type === "starter" && state.slots[selectedTarget.index]?.player) next.add(selectedTarget.index);
      }
      multiSel.clear();
      if (next.size === 1) selectedTarget = { type: "starter", index: [...next][0] }; // 한 명이면 평소 선택과 같다
      else if (next.size) { next.forEach((j) => multiSel.add(j)); selectedTarget = null; }
      renderPitch();
      renderSubs();
      updateTargetBadge();
    };
    const onUp = (ue) => { if (ue.pointerId === pointerId) finish(true); };
    const onCancel = (ce) => { if (ce.pointerId === pointerId) finish(false); };
    const onKey = (ke) => { if (ke.key === "Escape") finish(false); };
    addEventListener("pointermove", onMove);
    addEventListener("pointerup", onUp);
    addEventListener("pointercancel", onCancel);
    addEventListener("keydown", onKey);
  });

  // 스쿼드 화면 키보드: Ctrl/⌘+Z 되돌리기, Delete로 고른 선수 빼기.
  // 범위 선택 중엔 방향키로 같이 옮기기(Shift: 크게), Esc로 풀기
  document.addEventListener("keydown", (ev) => {
    if (!pitchBox.offsetParent || ev.defaultPrevented) return;
    if (ev.target.closest?.("input, textarea, select, [contenteditable], [role=menu], [role=listbox], dialog")) return;
    if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey && ev.code === "KeyZ") {
      ev.preventDefault();
      undoLast();
      return;
    }
    if (ev.key === "Delete" || ev.key === "Backspace") {
      if (multiSel.size) { ev.preventDefault(); removeMulti(); return; }
      const t = selectedTarget;
      const has = t && (t.type === "sub" ? state.subs[t.index]?.player : state.slots[t.index]?.player);
      if (has) { ev.preventDefault(); setPlayerAt(t, () => null); }
      return;
    }
    if (!multiSel.size) return;
    if (ev.key === "Escape") { multiSel.clear(); renderPitch(); return; }
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[ev.key];
    if (!dir) return;
    ev.preventDefault();
    const step = ev.shiftKey ? 5 : 1; // 경기장 % 단위
    const movers = multiMovers();
    if (movers.length) applyMultiPlan(planMulti(movers.map((j) => { const [px, py] = slotPos(state.slots[j]); return { j, to: [px + dir[0] * step, py + dir[1] * step] }; })));
  });

  function slotPos(slot) {
    return (slot.x != null && slot.y != null)
      ? [nexonXToPx(slot.x), nexonYToPy(slot.y, slot.code === 0)]
      : (POS[slot.code] || [50, 50]);
  }

  function renderPitch() {
    zoneHighlight.hidden = true;
    zoneHighlight.classList.remove("is-swap");
    // 포메이션 변경 등으로 자리가 옮겨지면 같은 선수 카드가 예전 위치에서 새 위치로 미끄러지게 (FLIP)
    const oldPos = new Map();
    pitchBox.querySelectorAll(".sm-slot").forEach((n) => {
      const r = n.getBoundingClientRect();
      if (r.width) oldPos.set(n.dataset.flipKey, [r.left, r.top]);
      n.remove();
    });
    const active = selectedTarget || (mobile.matches ? defaultTarget : null);
    state.slots.forEach((slot, i) => {
      const isGk = slot.code === 0;
      const [px, py] = slotPos(slot);
      const p = slot.player;
      const lineCls = POS_LINE[slot.slot] || "mf";
      const isSelected = (active?.type === "starter" && active.index === i) || multiSel.has(i);
      const isSwapSrc = swapSource?.type === "starter" && swapSource.index === i;
      const cls = [
        "pp",
        "sm-slot",
        p ? "is-filled" : "is-empty",
        isSelected ? "is-selected" : "",
        isSwapSrc ? "is-swap-src" : "",
        aiUpdatedIndices.has(i) ? "is-ai-updated" : "",
        tcHighlightIndices.has(i) ? "is-tc-hl" : "",
      ].filter(Boolean).join(" ");

      const node = el("div", {
        class: cls,
        style: `left:${px}%;top:clamp(var(--sm-inset, 0px), ${py}%, 100% - var(--sm-inset, 0px))`,
        tabIndex: 0,
        role: "button",
        ariaLabel: p ? `${slot.slot} ${p.season || ""} ${p.name} ${p.grade}강` : `${slot.slot} 빈 자리`,
      });

      let badge = null;
      if (p) {
        const short = (p.name || "?").trim().split(" ").pop();
        const sIcon = p.season_img ? el("img", { src: p.season_img, alt: "", loading: "lazy", onerror() { this.remove(); } }) : null;
        const dispOvr = p.final_ovr != null ? p.final_ovr : p.ovr;
        const pillVal = showPrice ? formatManFloor(p.price_bp) : dispOvr;
        badge = el("span", { class: "sm-slot-pill" },
          el("b", { class: `pos-${lineCls}`, text: slot.slot }),
          pillVal != null ? el("span", { class: showPrice ? "sm-pill-long" : "", text: String(pillVal) }) : null,
          showPrice && pillVal !== "–" ? el("span", { class: "sm-pill-short", text: formatShortFloor(p.price_bp) }) : null,
        );
        const pw = photo(p, { showSalary: true });
        if (showPrice && dispOvr != null) pw.append(el("span", { class: "sm-slot-ovr", text: String(dispOvr) }));
        node.append(pw, el("div", { class: "nm" }, sIcon, short), badge);
        wireCardControls(node, { type: "starter", index: i }, sIcon, `${slot.slot} 비우기`);
        // 정보 말풍선은 OVR 표시에만 (사진에 올리면 ✕만 보이게)
        hover(badge, () => playerTip({ ...p, position: slot.code, ovr: dispOvr }, () => ""), { showOnClick: false });
      } else {
        const circle = el("div", { class: "sm-empty-circle" }, el("span", { class: "sm-empty-plus", text: "+" }));
        badge = el("span", { class: "sm-slot-pill is-empty" }, el("b", { class: `pos-${lineCls}`, text: slot.slot }));
        node.append(circle, badge);
      }

      if (p) markPlacement(node, "starter", i);
      if (p) wireStarterPointerDrag(node, i, px, py, badge); // 빈 자리는 옮기지 않는다

      node.addEventListener("click", () => {
        if (performance.now() < suppressClickUntil) return;
        const clicked = { type: "starter", index: i };
        if (multiSel.has(i)) { openMultiMenu(node); return; }
        if (swapSource) {
          if (swapSource.type === "starter" && swapSource.index === i) { swapSource = null; renderSquadSide(); }
          else swapTargets(swapSource, clicked);
          return;
        }
        selectSlot(clicked, p);
      });

      node.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); node.click(); }
      });

      node.dataset.flipKey = p ? `p:${p.sp_id}` : `e:${i}`;
      pitchBox.append(node);
    });
    if (!oldPos.size || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    pitchBox.querySelectorAll(".sm-slot").forEach((n) => {
      const from = oldPos.get(n.dataset.flipKey);
      if (!from) return;
      const r = n.getBoundingClientRect();
      const dx = from[0] - r.left, dy = from[1] - r.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
      n.animate({ translate: [`${dx}px ${dy}px`, "0 0"] }, { duration: 560, easing: "cubic-bezier(.22, 1.18, .36, 1)" });
    });
  }

  function renderSubs() {
    const filledSubs = state.subs.filter((s) => s.player).length;
    const scrollLeft = subsBox.firstElementChild?.scrollLeft || 0;
    const row = el("div", { class: "sm-subs-row" });

    state.subs.forEach((sub, i) => {
      const p = sub.player;
      const isSelected = selectedTarget?.type === "sub" && selectedTarget.index === i;
      const isSwapSrc = swapSource?.type === "sub" && swapSource.index === i;
      const cardCls = ["sm-sub-slot", p ? "is-filled" : "is-empty", isSelected ? "is-selected" : "", isSwapSrc ? "is-swap-src" : ""].filter(Boolean).join(" ");
      const slotEl = el("div", { class: cardCls, tabIndex: 0, role: "button", ariaLabel: p ? `후보 ${i + 1} ${p.name}` : `후보 ${i + 1} 빈 자리` });

      if (p) {
        slotEl.append(
          photo(p, { showSalary: false }),
          el("div", { class: "sm-sub-name", text: (p.name || "?").trim().split(" ").pop() }),
          el("div", { class: "sm-sub-meta", text: `${p.main_position || "SUB"} · ${p.ovr ?? "-"}` }),
        );
        wireCardControls(slotEl, { type: "sub", index: i }, null, `후보 ${i + 1} 비우기`);
      } else {
        slotEl.append(el("span", { class: "sm-sub-plus", text: "+" }), el("span", { class: "sm-sub-lbl", text: `후보 ${i + 1}` }));
      }

      wireFloatingSourceDrag(
        slotEl,
        buildAttachFromSub(sub, i),
        (pitchIdx) => swapTargets({ type: "sub", index: i }, { type: "starter", index: pitchIdx }),
        (subIdx) => { if (subIdx !== i) swapTargets({ type: "sub", index: i }, { type: "sub", index: subIdx }); },
      );

      slotEl.addEventListener("click", () => {
        if (performance.now() < suppressClickUntil) return;
        const clicked = { type: "sub", index: i };
        if (swapSource) {
          if (swapSource.type === "sub" && swapSource.index === i) { swapSource = null; renderSquadSide(); }
          else swapTargets(swapSource, clicked);
          return;
        }
        selectSlot(clicked, p);
      });

      slotEl.addEventListener("keydown", (ev) => {
        if (ev.target === slotEl && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); slotEl.click(); }
      });
      if (p) markPlacement(slotEl, "sub", i);
      row.append(slotEl);
    });

    benchLabel.textContent = `후보 선수 ${filledSubs}/${BENCH_COUNT}`;
    subsBox.replaceChildren(row);
    row.scrollLeft = scrollLeft;
  }

  function renderTeamColorsView() {
    const det = state.team_colors_detail;
    if (!det) {
      tcSubView.replaceChildren(el("p", { class: "stat", text: "선발 선수를 배치하면 소속·강화·특성 팀컬러가 계산돼요." }));
      return;
    }
    const aff = det.affiliation || { active: [], near: [], selected: null };
    const enh = det.enhance || { active: [] };
    const rel = det.relation || { active: [], near: [], selected: null };

    const iconOf = (it) => meta.team_color_icons?.[it.kind === "nation" ? `${it.name}(국가)` : it.name];
    const mark = (kind, it) => { // 팀 마크: 소속=엠블럼·국기, 강화=등급 배지, 특성=기본 그림
      if (kind === "enh") return el("span", { class: `gr sm-tc-mark-gr ${tierOf(it.min_grade)}`, text: String(it.min_grade) });
      const path = kind === "aff" ? iconOf(it) : null;
      if (path) return tcImg(path, "sm-tc-mark", (img) => img.replaceWith(el("span", { class: "sm-tc-mark sm-tc-initial", text: it.name.slice(0, 1) })));
      const g = el("span", { class: "sm-tc-mark sm-tc-glyph" });
      g.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TC_GLYPH[kind]}</svg>`;
      return g;
    };
    const effectLines = (it) => (it.effects && it.effects.length ? it.effects : (it.bonus ? [`전체 능력치 +${it.bonus}`] : []));
    // 위쪽 세 칸: 마크 · 이름 · 받는 능력치 (여러 개가 발동하면 아래에서 골라 바꾼다)
    const hero = (label, kind, cur, list, selectedName, onSelect, emptyText, applied = []) => {
      const box = el("div", { class: "sm-tc-box " + (kind === "aff" ? "sm-tc-main" : "sm-tc-side") }, el("h4", { text: label }));
      if (!cur) { box.append(el("p", { class: "sm-tc-empty", text: emptyText })); return box; }
      const next = cur.next_players ? `${cur.next_players}명이면 ${cur.next_bonus != null ? `전체 능력치 +${cur.next_bonus}` : "다음 단계"}` : "";
      box.append(
        el("div", { class: "sm-tc-hero" },
          mark(kind, cur),
          el("strong", { class: "sm-tc-name", text: cur.name }),
          el("span", { class: "sm-tc-count", text: cur.min_players ? `${cur.count}/${cur.min_players}명` : `${cur.count}명` }),
        ),
        el("ul", { class: "sm-tc-eff" }, ...effectLines(cur).map((t2) => el("li", { text: t2 }))),
      );
      if (next) box.append(el("p", { class: "sm-tc-next", text: next }));
      const others = applied.filter((a) => a.name !== cur.name); // 팀컬러는 선수마다 하나씩: 위 팀컬러 말고 다른 선수들이 받는 것
      if (others.length) box.append(el("p", { class: "sm-tc-next", text: `다른 선수: ${others.map((a) => `${a.name} ${a.players}명 (${effectLines(a).join(", ")})`).join(" · ")}` }));
      if (onSelect && list.length > 1) {
        box.append(el("div", { class: "sm-tc-alts" }, ...list.map((it) => {
          const b = el("button", { type: "button", class: "sm-tc-alt" + (it.name === selectedName ? " on" : ""), text: it.name, title: effectLines(it).join(" · ") });
          b.addEventListener("click", () => onSelect(it));
          return b;
        })));
      }
      return box;
    };
    // 근접한 팀컬러: 누르면 챗봇 입력창에 태그로 붙고 "어떻게 하면 만족시킬까?"를 물어볼 수 있다
    // 소속이 최고 단계(클럽·국가 11명, 시즌 8명)가 아니면 가장 가까운 소속 하나, 최고 단계 소속이 있으면 소속은 빼고 강화(5·8장 목표)·특성 중 가까운 3개
    const affFull = (aff.active || []).some((x) => !x.next_players);
    const affAll = affFull ? [] : [...(aff.active || []), ...(aff.near || [])].sort((x, y) => y.count - x.count);
    const nearItems = [];
    if (affAll.length) {
      const it = affAll[0];
      const need = it.next_players || 3;
      nearItems.push({ ...it, _k: "aff", min_players: need, need_more: need - it.count, effects: it.next_bonus ? [`${need}명이면 전체 능력치 +${it.next_bonus}`] : [] });
    } else {
      const cands = [];
      for (const [name, g] of [["백금 (11강+)", 11], ["금카 (8강+)", 8], ["은카 (5강+)", 5]]) {
        const cnt = state.slots.filter((sl) => sl.player && Number(sl.player.grade || 1) >= g).length;
        if (cnt === 0 || cnt >= 8) continue;
        const need = cnt >= 5 ? 8 : 5;
        cands.push({ _k: "enh", name, min_grade: g, count: cnt, min_players: need, need_more: need - cnt, effects: [`${need}명이면 전체 능력치 +${need === 8 ? (g === 11 ? 5 : g === 8 ? 4 : 3) : (g === 11 ? 3 : g === 8 ? 2 : 1)}`] });
      }
      for (const it of rel.near || []) cands.push({ ...it, _k: "rel" });
      cands.sort((x, y) => x.need_more - y.need_more || y.count - x.count);
      nearItems.push(...cands.slice(0, 3));
    }
    const nearBox = el("div", { class: "sm-tc-box sm-tc-side" }, el("h4", { text: "근접한 팀컬러" }));
    if (!nearItems.length) nearBox.append(el("p", { class: "sm-tc-empty", text: "조금만 더 채우면 발동하는 팀컬러가 아직 없어요." }));
    else {
      const list = el("div", { class: "sm-tc-near-list" });
      for (const it of nearItems) {
        const total = it.min_players;
        const eff = effectLines(it);
        const b = el("button", { type: "button", class: "sm-tc-near", title: `${it.name} — 챗봇에 붙이기` },
          mark(it._k, it),
          el("span", { class: "sm-tc-near-main" },
            el("strong", { text: it.name }),
            el("small", { text: `${it.count}/${total}명 · ${it.need_more || total - it.count}명 더 필요${eff.length ? ` · ${eff.join(", ")}` : (it.next_bonus ? ` · 전체 능력치 +${it.next_bonus}` : "")}` }),
          ),
        );
        b.addEventListener("click", () => attachNearTeamColor(it, total, eff));
        list.append(b);
      }
      nearBox.append(list, el("p", { class: "sm-tc-hint", text: "눌러서 챗봇에 붙이고 만족시키는 방법을 물어보세요." }));
    }

    tcSubView.replaceChildren(
      el("div", { class: "sm-tc-grid" },
        hero("소속 팀컬러", "aff", aff.current || (aff.active || [])[0], aff.active || [], aff.selected,
          null, "3명 이상 같은 클럽·국가·시즌 선수가 있으면 발동해요.", aff.applied),
        hero("강화 팀컬러", "enh", enh.current, enh.active || [], null, null, "5강 이상 선발 5명부터 강화 팀컬러가 적용돼요."),
        hero("특성 팀컬러", "rel", rel.current || (rel.active || [])[0], rel.active || [], rel.selected,
          (it) => commitState({ ...state, selected_rel: it.name }), "현재 선발에서 발동된 특성 팀컬러가 없어요.", rel.applied),
        nearBox,
      ),
    );
  }

  // 근접한 팀컬러를 챗봇 입력창에 태그로 붙인다 (선수 첨부와 같은 칩)
  function attachNearTeamColor(it, total, eff) {
    const members = (it.member_indices || []).map((i) => state.slots[i]?.player?.name).filter(Boolean);
    const lbl = `[근접한 팀케미] ${it.name}`;
    attachSmItem({
      _key: `tcnear:${it.name}`, label: lbl, chipText: lbl,
      tc_near: true, name: it.name, count: it.count, need_total: total, need_more: it.need_more || total - it.count,
      effects: eff, members,
    });
    if (!chatOpen) setChatOpen(true);
    if (!chatInput.value.trim()) chatInput.value = "을(를) 만족시키고 싶은데 어떻게 하는 게 좋을까?";
    chatInput.dispatchEvent(new Event("input"));
    chatInput.focus();
    chatInput.setSelectionRange(0, 0);
  }

  // --- Account-Synced Favs & Vault ---
  const storageNeedsLogin = () => Boolean(isLoginEnabled?.() && !getAuthUser?.());
  const userCacheKey = (kind) => {
    const u = getAuthUser?.();
    return u?.id ? `fclm-sm-${kind}-u-${u.id}` : null;
  };
  const compactFavCard = (c) => ({
    sp_id: c.sp_id, pid: c.pid, name: c.name, season: c.season, season_id: c.season_id,
    season_img: c.season_img || null, main_position: c.main_position, ovr: c.ovr, base_ovr: c.base_ovr,
    grade: c.grade || 8, salary: c.salary, prices: c.prices || {}, left_foot: c.left_foot,
    right_foot: c.right_foot, skill_moves: c.skill_moves, new_traits: c.new_traits || [],
    traits: c.traits || [], clubs: c.clubs || [], positions: c.positions || {},
    ...(c.added_at ? { added_at: Number(c.added_at) } : {}),
  });
  const compactVaultSnapshot = (snap) => {
    if (!snap) return null;
    const copy = JSON.parse(JSON.stringify(snap));
    delete copy.team_colors_detail;
    return copy;
  };
  const makeLockCard = (desc) => {
    const btn = el("button", { type: "button", class: "sm-review-login-btn", text: "로그인하기" });
    btn.addEventListener("click", () => askAccountLogin?.(desc));
    const icon = el("span", { class: "sm-review-lock-ic", ariaHidden: "true" });
    icon.innerHTML = ICON('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>');
    return el("div", { class: "sm-review-lock" }, icon, el("strong", { text: "로그인 후 이용할 수 있어요" }), el("p", { text: desc }), btn);
  };

  let vaultItems = [];
  const FAV_KEY = "sm-fav-cards";
  let favs = [];
  let accountStorageSynced = false;
  let accountSyncPromise = null;
  let lastSyncedAt = 0;
  let vaultWriteChain = Promise.resolve();
  let favWriteChain = Promise.resolve();

  function readLocalJson(key) {
    if (!key) return null;
    try {
      const parsed = JSON.parse(localStorage.getItem(key) || "null");
      return Array.isArray(parsed) ? parsed : null;
    } catch { return null; }
  }
  function writeLocalJson(key, items) {
    if (!key) return;
    try { localStorage.setItem(key, JSON.stringify(items)); } catch {}
  }

  const syncMetaKey = (kind) => {
    const base = userCacheKey(kind);
    return base ? `${base}-sync` : null;
  };
  function readSyncMeta(kind) {
    const key = syncMetaKey(kind);
    if (!key) return { dirty: false, deleted: {}, hasMeta: false };
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return { dirty: false, deleted: {}, hasMeta: false };
      const parsed = JSON.parse(raw);
      return {
        dirty: Boolean(parsed?.dirty),
        deleted: parsed?.deleted && typeof parsed.deleted === "object" ? parsed.deleted : {},
        hasMeta: true,
      };
    } catch {
      return { dirty: false, deleted: {}, hasMeta: false };
    }
  }
  function writeSyncMeta(kind, { dirty, deleted }) {
    const key = syncMetaKey(kind);
    if (!key) return;
    try { localStorage.setItem(key, JSON.stringify({ dirty: Boolean(dirty), deleted: deleted || {} })); } catch {}
  }

  const vaultKey = (it) => String(it?.id || "");
  const vaultTs = (it) => Number(it?.updated_at) || parseInt(String(it?.id || "").split("-")[0], 36) || 0;
  const favKey = (it) => String(it?.sp_id || "");
  const favTs = (it) => Number(it?.added_at) || 0;

  function collectionConfig(kind) {
    if (kind === "vault") {
      return {
        remoteKey: "sm_vault",
        legacyKey: VAULT_KEY,
        max: 20,
        keyOf: vaultKey,
        tsOf: vaultTs,
        getItems: () => vaultItems,
        setItems: (items) => { vaultItems = items; },
        normalize: (it) => ({ ...it, snapshot: compactVaultSnapshot(it.snapshot) }),
      };
    }
    return {
      remoteKey: "sm_favs",
      legacyKey: FAV_KEY,
      max: 60,
      keyOf: favKey,
      tsOf: favTs,
      getItems: () => favs,
      setItems: (items) => { favs = items; },
      normalize: compactFavCard,
    };
  }

  async function flushCollectionWrite(kind) {
    await waitAuthReady?.();
    if (storageNeedsLogin() || !isLoginEnabled?.() || !remoteUserData) return;
    const cfg = collectionConfig(kind);
    const cacheKey = userCacheKey(kind);
    const meta = readSyncMeta(kind);
    const remote = await remoteUserData.pull(cfg.remoteKey);
    let nextItems = cfg.getItems();
    let nextDeleted = meta.deleted;
    if (remote) {
      const merged = mergeSyncedCollection({
        remoteItems: remote.items,
        remoteDeleted: remote.deleted,
        remoteMissing: remote.missing,
        localItems: nextItems,
        localDeleted: meta.deleted,
        keyOf: cfg.keyOf,
        tsOf: cfg.tsOf,
        max: cfg.max,
        includeLocalExtras: true,
      });
      nextItems = merged.items.map(cfg.normalize).slice(0, cfg.max);
      nextDeleted = merged.deleted;
      cfg.setItems(nextItems);
      writeLocalJson(cacheKey, nextItems);
    }
    const ok = await remoteUserData.save(cfg.remoteKey, nextItems, { deleted: nextDeleted });
    if (ok) {
      writeSyncMeta(kind, { dirty: false, deleted: nextDeleted });
      accountStorageSynced = true;
      lastSyncedAt = Date.now();
    } else {
      writeSyncMeta(kind, { dirty: true, deleted: nextDeleted });
      showNotice("이 기기에 저장됐지만 계정 동기화에 실패했어요. 잠시 후 다시 확인해 주세요.", { ms: 3400 });
    }
    if (kind === "favs") {
      if (favTab) renderFavTab();
      resultsList.querySelectorAll(".sm-card-row").forEach((r) => r._syncFav?.());
    } else if (activeLeftTab === "vault") {
      renderVaultView();
    }
  }

  function enqueueCollectionWrite(kind) {
    if (kind === "vault") {
      vaultWriteChain = vaultWriteChain.then(() => flushCollectionWrite("vault")).catch(() => {});
    } else {
      favWriteChain = favWriteChain.then(() => flushCollectionWrite("favs")).catch(() => {});
    }
  }

  function persistFavs() {
    if (storageNeedsLogin()) return;
    const uKey = userCacheKey("favs");
    if (isLoginEnabled?.() && uKey && remoteUserData) {
      writeLocalJson(uKey, favs);
      const meta = readSyncMeta("favs");
      writeSyncMeta("favs", { dirty: true, deleted: meta.deleted });
      enqueueCollectionWrite("favs");
    } else if (!isLoginEnabled?.()) {
      writeLocalJson(FAV_KEY, favs);
    }
  }
  function persistVault() {
    if (storageNeedsLogin()) return;
    const uKey = userCacheKey("vault");
    if (isLoginEnabled?.() && uKey && remoteUserData) {
      writeLocalJson(uKey, vaultItems);
      const meta = readSyncMeta("vault");
      writeSyncMeta("vault", { dirty: true, deleted: meta.deleted });
      enqueueCollectionWrite("vault");
    } else if (!isLoginEnabled?.()) {
      writeLocalJson(VAULT_KEY, vaultItems);
    }
  }
  async function syncAccountStorage(force = false) {
    await waitAuthReady?.();
    if (storageNeedsLogin()) {
      favs = [];
      vaultItems = [];
      accountStorageSynced = false;
      if (favTab) renderFavTab();
      if (activeLeftTab === "vault") renderVaultView();
      return;
    }
    if (!isLoginEnabled?.() || !remoteUserData) {
      if (!accountStorageSynced) {
        vaultItems = readLocalJson(VAULT_KEY) || [];
        favs = readLocalJson(FAV_KEY) || [];
        accountStorageSynced = true;
        if (favTab) renderFavTab();
        if (activeLeftTab === "vault") renderVaultView();
        resultsList.querySelectorAll(".sm-card-row").forEach((r) => r._syncFav?.());
      }
      return;
    }
    if (!force && accountStorageSynced && (Date.now() - lastSyncedAt < 5000)) return;
    if (accountSyncPromise) return accountSyncPromise;

    const firstLoad = !accountStorageSynced;
    const favCache = userCacheKey("favs");
    const vaultCache = userCacheKey("vault");
    const cachedFavs = firstLoad ? readLocalJson(favCache) : null;
    const cachedVault = firstLoad ? readLocalJson(vaultCache) : null;
    if (cachedFavs) favs = cachedFavs;
    if (cachedVault) vaultItems = cachedVault;

    accountSyncPromise = (async () => {
      try {
        await Promise.all([vaultWriteChain, favWriteChain]);
        const [rFav, rVault] = await Promise.all([
          remoteUserData.pull("sm_favs"),
          remoteUserData.pull("sm_vault"),
        ]);
        let syncedOk = true;
        for (const [kind, remote] of [["favs", rFav], ["vault", rVault]]) {
          if (!remote) {
            syncedOk = false;
            continue;
          }
          const cfg = collectionConfig(kind);
          const cacheKey = userCacheKey(kind);
          const meta = readSyncMeta(kind);
          const legacy = readLocalJson(cfg.legacyKey);
          const includeLocalExtras = meta.dirty || !meta.hasMeta || Boolean(legacy?.length) || remote.missing;
          const localItems = [...(cfg.getItems() || []), ...(legacy || [])];
          const merged = mergeSyncedCollection({
            remoteItems: remote.items,
            remoteDeleted: remote.deleted,
            remoteMissing: remote.missing,
            localItems,
            localDeleted: meta.deleted,
            keyOf: cfg.keyOf,
            tsOf: cfg.tsOf,
            max: cfg.max,
            includeLocalExtras,
          });
          const nextItems = merged.items.map(cfg.normalize).slice(0, cfg.max);
          cfg.setItems(nextItems);
          writeLocalJson(cacheKey, nextItems);
          if (merged.changedRemote) {
            const ok = await remoteUserData.save(cfg.remoteKey, nextItems, { deleted: merged.deleted });
            if (ok) {
              writeSyncMeta(kind, { dirty: false, deleted: merged.deleted });
              if (legacy?.length) {
                try { localStorage.removeItem(cfg.legacyKey); } catch {}
              }
            } else {
              writeSyncMeta(kind, { dirty: true, deleted: merged.deleted });
              syncedOk = false;
            }
          } else {
            writeSyncMeta(kind, { dirty: false, deleted: merged.deleted });
          }
        }
        accountStorageSynced = syncedOk;
        lastSyncedAt = Date.now();
        if (favTab) renderFavTab();
        if (activeLeftTab === "vault") renderVaultView();
        resultsList.querySelectorAll(".sm-card-row").forEach((r) => r._syncFav?.());
      } finally {
        accountSyncPromise = null;
      }
    })();
    return accountSyncPromise;
  }

  function saveCurrentToVault() {
    if (storageNeedsLogin()) {
      askAccountLogin?.("스쿼드 보관함은 로그인하면 계정에 저장되어 모든 기기에서 이어 볼 수 있어요.");
      return false;
    }
    const now = Date.now();
    const entry = {
      id: `${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      updated_at: now,
      title: state.title || `스쿼드 ${state.formation}`,
      formation: state.formation,
      mode: state.mode,
      filled: state.totals?.filled || 0,
      subs_filled: state.totals?.subs_filled || 0,
      total_salary: state.totals?.total_salary || 0,
      avg_ovr: state.totals?.avg_ovr || null,
      total_price: state.totals?.total_price || "0 BP",
      saved_at: new Date(now).toLocaleString("ko-KR", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }),
      snapshot: compactVaultSnapshot(cloneState()),
    };
    vaultItems = [entry, ...vaultItems].slice(0, 20);
    persistVault();
    showNotice("보관함에 저장했어요.", { ms: 2200 });
    if (activeLeftTab === "vault") renderVaultView();
    return true;
  }

  function renderVaultView() {
    if (storageNeedsLogin()) {
      vaultSubView.replaceChildren(
        el("div", { class: "sm-vault-head" }, el("h4", { text: "내 보관함" })),
        makeLockCard("스쿼드 보관함은 계정에 저장되어 다른 기기에서도 그대로 볼 수 있어요."),
      );
      return;
    }
    const saveNowBtn = el("button", { type: "button", class: "sm-act sm-act-primary", text: "현재 스쿼드 보관함에 저장" });
    saveNowBtn.addEventListener("click", () => saveCurrentToVault());

    const rows = vaultItems.map((item) => {
      const loadBtn = el("button", { type: "button", class: "sm-ins-btn", text: "불러오기" });
      loadBtn.addEventListener("click", () => {
        selectedTarget = null;
        setLeftTab("squad"); // 경기장이 보인 뒤에 바꿔야 픽셀 교체가 제 크기로 재생된다
        applyRemoteState(item.snapshot, { highlightChanged: true });
      });
      const delBtn = el("button", { type: "button", class: "sm-ins-btn danger", text: "삭제" });
      delBtn.addEventListener("click", () => {
        const key = vaultKey(item);
        if (key && isLoginEnabled?.()) {
          const meta = readSyncMeta("vault");
          meta.deleted[key] = Date.now();
          writeSyncMeta("vault", { dirty: true, deleted: meta.deleted });
        }
        vaultItems = vaultItems.filter((x) => x.id !== item.id);
        persistVault();
        renderVaultView();
      });
      return el("div", { class: "sm-vault-row" },
        el("div", { class: "sm-vault-info" },
          el("strong", { text: item.title }),
          el("span", { text: `${item.formation} · ${item.filled}/11 (후보 ${item.subs_filled || 0}) · 급여 ${item.total_salary} · OVR ${item.avg_ovr ?? "-"} · ${item.saved_at}` }),
        ),
        el("div", { class: "sm-vault-acts" }, loadBtn, delBtn),
      );
    });

    vaultSubView.replaceChildren(
      el("div", { class: "sm-vault-head" }, el("h4", { text: `내 보관함 (${vaultItems.length}/20)` }), saveNowBtn),
      rows.length ? el("div", { class: "sm-vault-list" }, ...rows) : el("p", { class: "stat sm-vault-empty", text: "저장된 스쿼드가 없어요. 위 버튼으로 현재 스쿼드를 보관할 수 있어요." }),
    );
  }

  function updateTargetBadge() {
    // 경기장·후보석에서 자리를 골랐으면 그 자리를 검색창에 알려 준다
    searchInput.placeholder = selectedTarget ? `${targetName()}에 넣을 선수 이름을 검색하세요.` : "선수 이름을 검색하세요.";
    if (!smAttached.length) chatInput.placeholder = "메시지 보내기";
  }

  function renderSquadSide() {
    renderSummary();
    renderPitch();
    renderSubs();
    updateTargetBadge();
    if (activeLeftTab === "teamcolor") renderTeamColorsView();
    undoBtn.disabled = undoStack.length === 0;
    refreshSquadCards();
    syncMenus();
  }

  // --- Topbar Actions ---
  undoBtn.addEventListener("click", () => undoLast());

  async function sendCurrentSquadToMainChat() {
    const filled = state.totals?.filled || 0;
    if (!filled) {
      showNotice("경기장에 선수를 1명 이상 배치한 뒤 메인 챗봇으로 보낼 수 있어요.", { ms: 2800 });
      return;
    }
    showNotice("메인 챗봇으로 보내는 중…", { ms: 0 });
    const err = await sendToMainChat?.({
      title: state.title || "스쿼드메이커 스쿼드",
      formation: state.formation,
      mode: state.mode,
      team_color: state.team_colors_detail?.affiliation?.current?.name || null,
      slots: state.slots,
      totals: state.totals,
    });
    if (err) showNotice(err, { ms: 3400 });
    else notice.hidden = true;
  }

  let loadingPoster = false;
  async function saveSquadImage() {
    if (loadingPoster) return;
    const snapshot = cloneState();
    loadingPoster = true;
    let openSquadPoster;
    try {
      ({ openSquadPoster } = await import("/static/squad-poster.js"));
    } catch {
      exportBanner.hidden = false;
      exportBanner.replaceChildren(el("span", { class: "error", text: "포스터 편집기를 불러오지 못했어요. 다시 시도해 주세요." }));
      return;
    } finally {
      loadingPoster = false;
    }
    exportBanner.hidden = true;
    openSquadPoster({
      snapshot, el, traitIcons: TRAIT_ICON, lineOf: (slot) => POS_LINE[slot] || "mf", formatPrice: formatManFloor, formatValue: formatSquadBp,
      evaluate: () => api("/api/squad-maker/evaluate", {
        method: "POST", headers: { "Content-Type": "application/json", ...betaHeaders() },
        body: JSON.stringify({ ...snapshot, adap: 5 }),
      }),
      seasons: (id) => api(`/api/squad-maker/seasons/${id}`),
    });
  }

  // --- Shared @팀 / #피드 Import ---
  async function loadTeamIntoSquadMaker(rawInput, modeVal, { hintEl, onDone } = {}) {
    let text = rawInput.trim();
    if (!text) return;
    if (!text.startsWith("@") && !text.startsWith("#")) text = `@${text}`;
    const reqMode = text.startsWith("#") ? "official" : (modeVal === "manager" ? "manager" : "official");
    if (hintEl) { hintEl.className = "sm-pop-hint"; hintEl.textContent = "팀을 불러오는 중…"; }
    try {
      const res = await api("/api/team", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...betaHeaders() },
        body: JSON.stringify({
          nickname: text,
          session_id: smSessionId || null,
          mode: reqMode,
          surface: "squad_maker",
        }),
      });
      smSessionId = res.session_id || smSessionId;
      attachedTeam = res.mention || text;
      updateSessionTeamBadge();
      if (res.squad_state) {
        applyRemoteState(res.squad_state, { highlightChanged: true });
      }
      if (hintEl) hintEl.textContent = "";
      onDone?.(res);
      return "";
    } catch (err) {
      if (hintEl) { hintEl.className = "sm-pop-hint error"; hintEl.textContent = err.message || "팀을 찾지 못했어요."; }
      return err.message || "팀을 찾지 못했어요."; // 성공이면 "", 실패면 이유
    }
  }

  // 채팅 안의 팀 가져오기 카드 (설정 메뉴·모델의 show_team_import가 띄운다). 누르기 전엔 캔버스를 건드리지 않는다
  const IMPORT_KIND = {
    "@": { title: "스쿼드 불러오기", label: "구단주 닉네임", placeholder: "닉네임을 입력해 주세요" },
    "#": { title: "피드 스쿼드 불러오기", label: "스쿼드 피드 ID", placeholder: "피드 ID를 입력해 주세요" },
  };
  // 규칙 기반 답도 AI처럼: 점 세 개를 0.5초 띄운 뒤 말이 풀려나온다
  function botSay(text, wait = 500) {
    const reply = streamer.beginAiReply({ statusLabel: "생각 중" });
    return new Promise((done) => setTimeout(() => { reply.pushDelta(text); reply.finish(); done(); }, wait));
  }
  function addImportCard(mark = "@", { value = "", mode = null } = {}) {
    const kind = IMPORT_KIND[mark] || IMPORT_KIND["@"];
    let importMode = mode || state.mode;
    const input = el("input", { type: "text", class: "sm-ic-input", placeholder: kind.placeholder, maxLength: 30, value, id: `sm-ic-${Date.now()}` });
    const go = el("button", { type: "submit", class: "sm-ic-go", text: "스쿼드 불러오기", disabled: !value.trim() });
    const hint = el("span", { class: "sm-ic-error", role: "alert" });
    const title = el("strong", { text: kind.title });
    const icon = el("span", { class: "sm-ic-icon", ariaHidden: "true" }); // 접었을 때만 그라데이션 칸 안에
    icon.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><g transform="translate(0 -0.38)"><path d="M4.75 18.72C4.75 16.49 7.65 15 12 15C16.35 15 19.25 16.49 19.25 18.72V19.8C19.25 20.46 18.71 21 18.05 21H5.95C5.29 21 4.75 20.46 4.75 19.8Z"/><circle cx="12" cy="7.75" r="4"/></g></svg>';
    const chev = el("span", { class: "sm-xc-chev sm-ic-chev", ariaHidden: "true" });
    chev.style.transform = "rotate(180deg)"; // 펼친 채로 시작 (교체 카드처럼 펼치면 위를 향한다)
    chev.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
    const head = el("div", { class: "sm-ic-head", role: "button", tabIndex: 0, ariaExpanded: "true", ariaLabel: `${kind.title} 접기` },
      icon, title, chev);
    // 공식경기/감독모드: 늘 쓰는 rubberSegment (피드 ID는 모드가 없다)
    const tabs = mark === "@" ? rubberSegment({
      items: [{ value: "official", label: "공식경기" }, { value: "manager", label: "감독모드" }],
      value: importMode, ariaLabel: "불러올 팀 모드", onChange: (v) => { importMode = v; },
    }) : null;
    const body = el("div", { class: "sm-ic-body" }, tabs,
      el("label", { class: "sm-ic-label", htmlFor: input.id, text: kind.label }), input, hint, go);
    const card = el("form", { class: "sm-import-card" }, head, body);

    // 접기·펼치기: 교체 카드와 같은 스프링 (높이 p, 내용 등장 a는 펼칠 때 0.16초 늦게)
    const p = spring(1, 240, 21), a = spring(1, 260, 28);
    let raf = 0, last = 0, aTimer = 0;
    const closedH = () => head.offsetHeight + 24; // 위아래 여백 11 + 테두리 1 (접히면 머리 34px → 교체 카드 줄 높이)
    const render = () => {
      const q = Math.max(0, Math.min(1, p.x));
      head.style.setProperty("--g", (1 - q).toFixed(3)); // 접을수록 아이콘 칸이 자라난다 (높이를 재기 전에)
      card.style.height = `${(closedH() + p.x * (body.offsetHeight + 4)).toFixed(2)}px`;
      chev.style.transform = `rotate(${(180 * q).toFixed(1)}deg)`;
      body.style.opacity = Math.max(0, Math.min(1, a.x)).toFixed(3);
      body.style.transform = `translateY(${((1 - a.x) * 10).toFixed(2)}px)`;
    };
    const tick = (now) => {
      const dt = Math.min((now - (last || now)) / 1000, 1 / 30);
      last = now;
      for (let k = 0; k < 4; k++) { springStep(p, dt / 4); springStep(a, dt / 4); }
      render();
      if (springSettled(p) && springSettled(a)) { raf = 0; last = 0; if (p.t === 1) card.style.height = ""; } // 펼친 뒤엔 오류 문구만큼 자라게
      else raf = requestAnimationFrame(tick);
    };
    const setOpen = (open) => {
      clearTimeout(aTimer);
      p.t = open ? 1 : 0;
      if (open) aTimer = setTimeout(() => { a.t = 1; if (!raf) raf = requestAnimationFrame(tick); }, 160);
      else a.t = 0;
      body.inert = !open;
      card.classList.toggle("is-closed", !open);
      head.ariaExpanded = String(open);
      head.ariaLabel = `${title.textContent} ${open ? "접기" : "펼치기"}`;
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) { p.x = p.t; a.x = a.t = p.t; render(); if (open) card.style.height = ""; return; }
      if (!raf) raf = requestAnimationFrame(tick);
    };
    head.addEventListener("click", () => setOpen(p.t < .5));
    head.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); setOpen(p.t < .5); } });
    input.addEventListener("input", () => { go.disabled = !input.value.trim(); });
    card.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const val = input.value.trim().replace(/^[@#]/, "");
      if (!val || go.classList.contains("is-busy") || card.classList.contains("is-done")) return;
      recordFeature("squad_import_card");
      const before = state;
      go.classList.add("is-busy");
      go.textContent = "불러오는 중…";
      hint.textContent = "";
      let res = null;
      const err = await loadTeamIntoSquadMaker(mark + val, importMode, { onDone: (r) => { res = r; } });
      go.classList.remove("is-busy");
      go.textContent = "스쿼드 불러오기";
      if (err) { hint.textContent = err; input.focus(); return; }
      // 사라지지 않고 "완료"로 접혀 남는다 (펼치면 불러온 닉네임이 그대로, 다시 보낼 수는 없다)
      card.classList.add("is-done");
      title.textContent = `${kind.title} 완료`;
      go.textContent = "불러오기 완료";
      go.disabled = input.readOnly = true;
      if (tabs) tabs.inert = true;
      setOpen(false);
      const who = res?.mention || mark + val;
      const after = state;
      await botSay(`${who} 스쿼드를 캔버스에 올렸어요. 바꿀 자리나 조건을 말씀해 주세요.`);
      streamer.addStaticTurn({ changes: squadChanges(before, after), snapshot: after, onUndo: cardSync(after), fullTitle: `${who} 스쿼드` });
    });
    chatLogBox.append(card);
    scrollChatLog({ force: true });
    if (!mobile.matches) input.focus({ preventScroll: true });
  }

  function sharpenCanvas(ctx, w, h, amount = 0.32) {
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

  function encodeCanvasImage(img, cropNorm = null, maxSide = 1920) {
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
    sharpenCanvas(ctx, dw, dh, 0.24);
    let dataUrl = canvas.toDataURL("image/webp", 0.94);
    if (!dataUrl.startsWith("data:image/webp") || dataUrl.length > 2_600_000) {
      const pngUrl = canvas.toDataURL("image/png");
      dataUrl = pngUrl.length <= 2_600_000 ? pngUrl : canvas.toDataURL("image/jpeg", 0.9);
    }
    if (dataUrl.length > 2_800_000) dataUrl = canvas.toDataURL("image/jpeg", 0.8);
    return dataUrl;
  }

  // 스크린샷 복구 후 헷갈리는 시즌 확인 카드: 기존 선택 카드(.sm-choice-card) + 담백한 스테퍼 UI
  function addAmbiguousFixCard(ambiguous) {
    if (!Array.isArray(ambiguous) || !ambiguous.length) return;
    const multiStep = ambiguous.length > 1;
    let step = 0;

    const icon = el("span", { class: "sm-cc-icon", ariaHidden: "true" });
    icon.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5 9.5 17 19 7.5"/></svg>';
    const titleEl = el("strong", { text: "헷갈리는 시즌 확인" });
    const tagEl = el("span", { class: "sm-cc-tag", text: `${ambiguous.length}자리` });
    const subEl = el("span", { class: "sm-cc-sub" });
    const headCopy = el("span", { class: "sm-cc-head-copy" },
      el("span", { class: "sm-cc-title-row" }, titleEl, tagEl),
      subEl,
    );
    const chev = el("span", { class: "sm-xc-chev sm-cc-chev", ariaHidden: "true" });
    chev.style.transform = "rotate(180deg)";
    chev.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

    const head = el("button", {
      type: "button",
      class: "sm-cc-head",
      ariaExpanded: "true",
      ariaLabel: "헷갈리는 시즌 확인 접기",
    }, icon, headCopy, chev);

    const hintEl = el("p", { class: "sm-cc-hint", text: "가장 유력한 카드로 먼저 채웠어요. 다르면 눌러서 바꿔 주세요." });
    const groupsWrap = el("div", { class: "sm-cc-groups" });
    const groupEls = [];
    const allOptBtns = [];
    const pickedMap = new Map();

    for (let gi = 0; gi < ambiguous.length; gi++) {
      const amb = ambiguous[gi];
      const lineCls = POS_LINE[String(amb.slot || "").toUpperCase()] || "";
      const list = el("div", { class: "sm-cc-list" });
      let activeSpid = amb.chosen_spid;
      const groupBtns = [];
      const syncGroup = () => {
        for (const [spid, b] of groupBtns) {
          const on = spid === activeSpid;
          b.classList.toggle("is-picked", on);
          b.setAttribute("aria-pressed", String(on));
        }
      };
      const initialCand = (amb.candidates || []).find((c) => c.sp_id === activeSpid) || amb.candidates?.[0] || null;
      if (initialCand) pickedMap.set(amb.slot_index, { slot: amb.slot, cand: initialCand });

      for (const cand of amb.candidates || []) {
        const sImg = cand.season_img ? el("img", { class: "sm-cc-simg", src: cand.season_img, alt: cand.season || "" }) : null;
        const label = [cand.season || "", cand.name || ""].filter(Boolean).join(" ").trim() || cand.name || "";
        const priceVal = cand.price_text || cand.price || "";
        const textWrap = el("span", { class: "sm-cc-opt-text" }, el("span", { class: "sm-cc-label", text: label }));
        if (priceVal) textWrap.append(el("span", { class: "sm-cc-desc", text: priceVal }));
        const salEl = cand.salary != null && cand.salary !== ""
          ? el("span", { class: "sal sm-cc-sal", text: String(cand.salary), title: `급여 ${cand.salary}`, ariaLabel: `급여 ${cand.salary}` })
          : null;
        const checkWrap = el("span", { class: "sm-cc-check", ariaHidden: "true" });
        checkWrap.innerHTML = '<span class="sm-cc-radio-dot"></span>';
        const optBtn = el("button", { type: "button", class: "sm-cc-opt" }, sImg, textWrap);
        if (salEl) optBtn.append(salEl);
        optBtn.append(checkWrap);

        optBtn.addEventListener("click", async () => {
          if (card.classList.contains("is-done") || optBtn.disabled) return;
          recordFeature("squad_screenshot_pick");
          activeSpid = cand.sp_id;
          pickedMap.set(amb.slot_index, { slot: amb.slot, cand });
          syncGroup();
          if (cand.player) {
            placeCardInTarget({ ...cand.player, grade: cand.grade || cand.player.grade || 8 }, { type: "starter", index: amb.slot_index });
            return;
          }
          optBtn.disabled = true;
          try {
            const detail = await api(`/api/squad-maker/card/${cand.sp_id}`);
            placeCardInTarget({ ...(detail.card || detail), sp_id: cand.sp_id, grade: cand.grade || 8 }, { type: "starter", index: amb.slot_index });
          } catch {} finally { optBtn.disabled = false; }
        });

        groupBtns.push([cand.sp_id, optBtn]);
        allOptBtns.push(optBtn);
        list.append(optBtn);
      }
      syncGroup();
      const groupEl = el("div", { class: "sm-cc-group" },
        el("div", { class: "sm-cc-group-head" },
          el("span", { class: `sm-ss-slot-pill${lineCls ? ` pos-${lineCls}` : ""}`, text: amb.slot }),
          el("strong", { text: amb.extracted?.name || amb.candidates?.[0]?.name || "" }),
          multiStep ? el("span", { class: "sm-cc-step-count", text: `${gi + 1} / ${ambiguous.length}` }) : null),
        list);
      groupEls.push(groupEl);
      groupsWrap.append(groupEl);
    }

    let prevBtn = null;
    const go = el("button", { type: "submit", class: "sm-cc-go", text: multiStep ? "다음" : "확인 완료" });

    const goStep = (nextIdx) => {
      const clamped = Math.max(0, Math.min(ambiguous.length - 1, nextIdx));
      if (clamped === step && groupEls.some((g) => !g.hidden)) return;
      const dir = clamped >= step ? "is-enter-next" : "is-enter-prev";
      step = clamped;
      groupEls.forEach((g, i) => {
        const show = i === step;
        g.hidden = !show;
        g.classList.remove("is-enter-next", "is-enter-prev");
        if (show) {
          void g.offsetWidth;
          g.classList.add(dir);
        }
      });
      if (multiStep && prevBtn) prevBtn.disabled = step === 0;
      go.textContent = step < ambiguous.length - 1 ? "다음" : "확인 완료";
      if (p.t === 1) card.style.height = "";
    };

    if (multiStep) {
      prevBtn = el("button", { type: "button", class: "sm-cc-prev", text: "이전", disabled: true });
      prevBtn.addEventListener("click", () => goStep(step - 1));
      groupEls.forEach((g, i) => { g.hidden = i !== 0; });
    }

    const foot = el("div", { class: "sm-cc-foot" }, prevBtn, go);
    const body = el("div", { class: "sm-cc-body" }, hintEl, groupsWrap, foot);
    const card = el("form", { class: "sm-choice-card sm-ss-amb-choice" }, head, body);
    card.dataset.multi = "false";

    // 접기·펼치기: 선택 카드와 같은 스프링
    const p = spring(1, 240, 21), a = spring(1, 260, 28);
    let raf = 0, last = 0, aTimer = 0;
    const closedH = () => head.offsetHeight + 24;
    const render = () => {
      const q = Math.max(0, Math.min(1, p.x));
      head.style.setProperty("--g", (1 - q).toFixed(3));
      card.style.height = `${(closedH() + p.x * (body.offsetHeight + 4)).toFixed(2)}px`;
      chev.style.transform = `rotate(${(180 * q).toFixed(1)}deg)`;
      body.style.opacity = Math.max(0, Math.min(1, a.x)).toFixed(3);
      body.style.transform = `translateY(${((1 - a.x) * 10).toFixed(2)}px)`;
    };
    const tick = (now) => {
      const dt = Math.min((now - (last || now)) / 1000, 1 / 30);
      last = now;
      for (let k = 0; k < 4; k++) { springStep(p, dt / 4); springStep(a, dt / 4); }
      render();
      if (springSettled(p) && springSettled(a)) { raf = 0; last = 0; if (p.t === 1) card.style.height = ""; }
      else raf = requestAnimationFrame(tick);
    };
    const setOpen = (open) => {
      clearTimeout(aTimer);
      p.t = open ? 1 : 0;
      if (open) aTimer = setTimeout(() => { a.t = 1; if (!raf) raf = requestAnimationFrame(tick); }, 160);
      else a.t = 0;
      body.inert = !open;
      card.classList.toggle("is-closed", !open);
      head.ariaExpanded = String(open);
      head.ariaLabel = `${titleEl.textContent} ${open ? "접기" : "펼치기"}`;
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) { p.x = p.t; a.x = a.t = p.t; render(); if (open) card.style.height = ""; return; }
      if (!raf) raf = requestAnimationFrame(tick);
    };
    head.addEventListener("click", () => setOpen(p.t < .5));

    const summaryText = () => [...pickedMap.values()]
      .map(({ slot, cand }) => [slot, cand.season || "", cand.name || ""].filter(Boolean).join(" "))
      .join(" · ");

    const finalize = () => {
      activeChoiceCards.delete(finalize);
      if (card.classList.contains("is-done")) return;
      card.classList.add("is-done");
      titleEl.textContent = "시즌 확인 완료";
      subEl.textContent = summaryText();
      allOptBtns.forEach((b) => { b.disabled = true; });
      if (prevBtn) prevBtn.disabled = true;
      go.disabled = true;
      setOpen(false);
    };
    activeChoiceCards.add(finalize);

    card.addEventListener("submit", (ev) => {
      ev.preventDefault();
      if (card.classList.contains("is-done")) return;
      if (step < ambiguous.length - 1) goStep(step + 1);
      else finalize();
    });
    card.addEventListener("keydown", (ev) => {
      if (!multiStep || ev.isComposing || ev.altKey || ev.ctrlKey || ev.metaKey) return;
      if (ev.key === "ArrowLeft" || ev.key === "ArrowRight") {
        ev.preventDefault();
        goStep(step + (ev.key === "ArrowRight" ? 1 : -1));
      }
    });

    chatLogBox.append(card);
    scrollChatLog({ force: true });
  }

  function addScreenshotImportCard({ mode = null } = {}) {
    let importMode = mode || state.mode;
    let loadedImg = null;
    let cropNorm = null;
    let loadedFileMeta = { name: "", size: 0 };
    let busy = false;

    const title = el("strong", { text: "스크린샷으로 스쿼드 가져오기" });
    const icon = el("span", { class: "sm-ic-icon", ariaHidden: "true" });
    icon.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="1.8"/><path d="m21 16-5-5-4 4-2-2-7 7"/></svg>';
    const chev = el("span", { class: "sm-xc-chev sm-ic-chev", ariaHidden: "true" });
    chev.style.transform = "rotate(180deg)";
    chev.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
    const head = el("div", { class: "sm-ic-head", role: "button", tabIndex: 0, ariaExpanded: "true", ariaLabel: "스크린샷으로 스쿼드 가져오기 접기" },
      icon, title, chev);

    const tabs = rubberSegment({
      items: [{ value: "official", label: "공식경기" }, { value: "manager", label: "감독모드" }],
      value: importMode, ariaLabel: "불러올 팀 모드", onChange: (v) => { importMode = v; },
    });

    const dropMount = el("div", { class: "sm-ss-drop-mount" });
    const imgEl = el("img", { class: "sm-ss-img", alt: "업로드한 스쿼드 스크린샷", draggable: false });
    const cropBox = el("div", { class: "sm-ss-crop-box", hidden: true });
    const previewBox = el("div", { class: "sm-ss-preview" }, imgEl, cropBox);
    const clearCropBtn = el("button", { type: "button", class: "sm-ss-tool-btn", text: "선택 해제", hidden: true });
    const resetImgBtn = el("button", { type: "button", class: "sm-ss-tool-btn", text: "다른 이미지" });
    const toolsRow = el("div", { class: "sm-ss-tools" }, clearCropBtn, resetImgBtn);
    const tip = el("p", { class: "sm-ss-tip", text: "전체 화면 스샷은 선수들이 있는 경기장 영역만 드래그해 자르면 더 정확해요." });
    const previewWrap = el("div", { class: "sm-ss-preview-wrap", hidden: true }, previewBox, toolsRow, tip);
    const hint = el("span", { class: "sm-ic-error", role: "alert" });
    const go = el("button", { type: "submit", class: "sm-ic-go", text: "스쿼드 복구하기", hidden: true, disabled: true });
    const body = el("div", { class: "sm-ic-body" }, tabs, dropMount, previewWrap, hint, go);
    const card = el("form", { class: "sm-import-card sm-screenshot-card" }, head, body);

    const syncCrop = () => {
      const hasCrop = !!(cropNorm && cropNorm.w > 0.04 && cropNorm.h > 0.04);
      cropBox.hidden = !hasCrop;
      clearCropBtn.hidden = !hasCrop;
      if (hasCrop) {
        cropBox.style.left = `${(cropNorm.x * 100).toFixed(2)}%`;
        cropBox.style.top = `${(cropNorm.y * 100).toFixed(2)}%`;
        cropBox.style.width = `${(cropNorm.w * 100).toFixed(2)}%`;
        cropBox.style.height = `${(cropNorm.h * 100).toFixed(2)}%`;
      }
    };

    let fileDrop = null;
    const loadImageFile = (file) => {
      if (!file || !file.type.startsWith("image/")) {
        fileDrop?.reset();
        hint.textContent = "이미지 파일(JPEG·PNG·WEBP)만 올릴 수 있어요.";
        card.style.height = "";
        return;
      }
      loadedFileMeta = { name: file.name || "클립보드 이미지.png", size: file.size || 0 };
      hint.textContent = "";
      const reader = new FileReader();
      reader.onload = () => {
        const im = new Image();
        im.onload = () => {
          loadedImg = im;
          cropNorm = null;
          imgEl.src = im.src;
          dropMount.hidden = true;
          previewWrap.hidden = false;
          syncCrop();
          go.hidden = false;
          go.disabled = false;
          card.style.height = "";
          scrollChatLog({ force: true });
        };
        im.onerror = () => {
          fileDrop?.reset();
          hint.textContent = "이미지를 읽지 못했어요. 다른 파일로 시도해 주세요.";
          card.style.height = "";
        };
        im.src = String(reader.result || "");
      };
      reader.readAsDataURL(file);
    };

    fileDrop = mountFileDrop(dropMount, {
      idleTitle: "여기에 스크린샷을 놓아주세요",
      idleSub: "클릭 · 드래그 · Ctrl+V · JPG, PNG, WEBP",
      onFile: (file) => loadImageFile(file),
      onError: (msg) => {
        hint.textContent = msg;
        card.style.height = "";
      },
    });

    // Drag-to-crop inside previewBox
    let dragStart = null;
    const normPoint = (ev) => {
      const r = previewBox.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(1, (ev.clientX - r.left) / Math.max(1, r.width))),
        y: Math.max(0, Math.min(1, (ev.clientY - r.top) / Math.max(1, r.height))),
      };
    };
    previewBox.addEventListener("pointerdown", (ev) => {
      if (busy || card.classList.contains("is-done") || !loadedImg || ev.button !== 0) return;
      ev.preventDefault();
      previewBox.setPointerCapture?.(ev.pointerId);
      dragStart = normPoint(ev);
      cropNorm = { x: dragStart.x, y: dragStart.y, w: 0, h: 0 };
      syncCrop();
    });
    previewBox.addEventListener("pointermove", (ev) => {
      if (!dragStart) return;
      const cur = normPoint(ev);
      cropNorm = {
        x: Math.min(dragStart.x, cur.x),
        y: Math.min(dragStart.y, cur.y),
        w: Math.abs(cur.x - dragStart.x),
        h: Math.abs(cur.y - dragStart.y),
      };
      syncCrop();
    });
    const endDrag = () => {
      if (!dragStart) return;
      dragStart = null;
      if (!cropNorm || cropNorm.w <= 0.04 || cropNorm.h <= 0.04) cropNorm = null;
      syncCrop();
    };
    previewBox.addEventListener("pointerup", endDrag);
    previewBox.addEventListener("pointercancel", endDrag);

    clearCropBtn.addEventListener("click", () => { cropNorm = null; syncCrop(); });
    resetImgBtn.addEventListener("click", () => {
      if (busy || card.classList.contains("is-done")) return;
      loadedImg = null;
      cropNorm = null;
      loadedFileMeta = { name: "", size: 0 };
      fileDrop.reset();
      imgEl.removeAttribute("src");
      previewWrap.hidden = true;
      dropMount.hidden = false;
      syncCrop();
      go.hidden = true;
      go.disabled = true;
      hint.textContent = "";
      card.style.height = "";
    });

    const onPaste = (ev) => {
      if (!card.isConnected || card.classList.contains("is-done")) {
        window.removeEventListener("paste", onPaste);
        return;
      }
      if (busy) return;
      const items = ev.clipboardData?.items || [];
      for (const it of items) {
        if (it.type && it.type.startsWith("image/")) {
          const f = it.getAsFile();
          if (f) {
            ev.preventDefault();
            if (previewWrap.hidden) fileDrop.absorbFile(f, (file) => loadImageFile(file));
            else loadImageFile(f);
            break;
          }
        }
      }
    };
    window.addEventListener("paste", onPaste);

    const p = spring(1, 240, 21), a = spring(1, 260, 28);
    let raf = 0, last = 0, aTimer = 0;
    const closedH = () => head.offsetHeight + 24;
    const render = () => {
      const q = Math.max(0, Math.min(1, p.x));
      head.style.setProperty("--g", (1 - q).toFixed(3));
      card.style.height = `${(closedH() + p.x * (body.offsetHeight + 4)).toFixed(2)}px`;
      chev.style.transform = `rotate(${(180 * q).toFixed(1)}deg)`;
      body.style.opacity = Math.max(0, Math.min(1, a.x)).toFixed(3);
      body.style.transform = `translateY(${((1 - a.x) * 10).toFixed(2)}px)`;
    };
    const tick = (now) => {
      const dt = Math.min((now - (last || now)) / 1000, 1 / 30);
      last = now;
      for (let k = 0; k < 4; k++) { springStep(p, dt / 4); springStep(a, dt / 4); }
      render();
      if (springSettled(p) && springSettled(a)) { raf = 0; last = 0; if (p.t === 1) card.style.height = ""; }
      else raf = requestAnimationFrame(tick);
    };
    const setOpen = (open) => {
      clearTimeout(aTimer);
      p.t = open ? 1 : 0;
      if (open) aTimer = setTimeout(() => { a.t = 1; if (!raf) raf = requestAnimationFrame(tick); }, 160);
      else a.t = 0;
      body.inert = !open;
      card.classList.toggle("is-closed", !open);
      head.ariaExpanded = String(open);
      head.ariaLabel = `${title.textContent} ${open ? "접기" : "펼치기"}`;
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) { p.x = p.t; a.x = a.t = p.t; render(); if (open) card.style.height = ""; return; }
      if (!raf) raf = requestAnimationFrame(tick);
    };
    head.addEventListener("click", () => { if (!busy) setOpen(p.t < .5); });
    head.addEventListener("keydown", (ev) => { if ((ev.key === "Enter" || ev.key === " ") && !busy) { ev.preventDefault(); setOpen(p.t < .5); } });

    card.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      if (!loadedImg || busy || card.classList.contains("is-done")) return;
      recordFeature("squad_screenshot");
      const before = state;
      busy = true;
      hint.textContent = "";
      previewWrap.hidden = true;
      go.hidden = true;
      go.disabled = true;
      dropMount.hidden = false;
      card.style.height = "";
      fileDrop.startProgress(loadedFileMeta.name, loadedFileMeta.size);
      scrollChatLog({ force: true });
      try {
        const dataUrl = encodeCanvasImage(loadedImg, cropNorm, cropNorm ? 1400 : 1920);
        const res = await api("/api/squad-maker/import-screenshot", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...betaHeaders(), ...adminHeader() },
          body: JSON.stringify({ image: dataUrl, mode: importMode, session_id: smSessionId || null }),
        });
        recordFeature("squad_screenshot_ok");
        attachedTeam = null;
        updateSessionTeamBadge();
        applyRemoteState(res.squad_state, { highlightChanged: true });
        await fileDrop.complete({
          title: "복구 완료",
          sub: `${loadedFileMeta.name || "스크린샷"} · ${res.matched_count}명 인식`,
        });
        busy = false;
        card.classList.add("is-done");
        window.removeEventListener("paste", onPaste);
        title.textContent = "스크린샷 불러오기 완료";
        go.textContent = "불러오기 완료";
        if (tabs) tabs.inert = true;
        setOpen(false);
        const after = state;
        const missMsg = res.unmatched?.length ? ` (${res.unmatched.join(", ")}은 직접 배치해 주세요)` : "";
        await botSay(`${res.formation || state.formation} 스쿼드에서 ${res.matched_count}명을 캔버스에 복구했어요.${missMsg} 확인 후 바꿀 자리나 조건을 말씀해 주세요.`);
        streamer.addStaticTurn({ changes: squadChanges(before, after), snapshot: after, onUndo: cardSync(after), fullTitle: "스크린샷 스쿼드" });
        if (res.ambiguous?.length) addAmbiguousFixCard(res.ambiguous);
      } catch (err) {
        recordFeature("squad_screenshot_fail");
        busy = false;
        fileDrop.reset();
        dropMount.hidden = true;
        previewWrap.hidden = false;
        go.hidden = false;
        go.disabled = false;
        hint.textContent = err?.message || "이미지를 분석하지 못했어요.";
        card.style.height = "";
        if (err?.status === 401 && onAuthRequired) {
          onAuthRequired(err.message || "이미지로 스쿼드 불러오기는 로그인하면 쓸 수 있어요.");
        }
      }
    });

    chatLogBox.append(card);
    scrollChatLog({ force: true });
  }

  // 채팅 안의 선택 카드 (모델의 show_choice_card가 띄운다). 단일(택 1) · 복수 선택 + 기타 직접 입력 지원
  function addChoiceCard({ title = "선택해 주세요", choices = [], multi = false, placeholder = "" } = {}) {
    if (!Array.isArray(choices) || !choices.length) return;
    const picked = new Set();
    const inputId = `sm-cc-${Date.now()}-${++choiceCardSeq}`;

    const icon = el("span", { class: "sm-cc-icon", ariaHidden: "true" });
    icon.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5 9.5 17 19 7.5"/></svg>';
    const titleEl = el("strong", { text: title });
    const tagEl = el("span", { class: "sm-cc-tag", text: multi ? "복수 선택" : "1개 선택" });
    const subEl = el("span", { class: "sm-cc-sub" });
    const headCopy = el("span", { class: "sm-cc-head-copy" },
      el("span", { class: "sm-cc-title-row" }, titleEl, tagEl),
      subEl,
    );
    const chev = el("span", { class: "sm-xc-chev sm-cc-chev", ariaHidden: "true" });
    chev.style.transform = "rotate(180deg)";
    chev.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

    const head = el("button", {
      type: "button",
      class: "sm-cc-head",
      ariaExpanded: "true",
      ariaLabel: `${title} 접기`,
    }, icon, headCopy, chev);

    const list = el("div", { class: "sm-cc-list" });
    const optEls = [];
    const input = el("input", {
      type: "text",
      class: "sm-cc-input",
      id: inputId,
      maxLength: 80,
      autocomplete: "off",
      placeholder: placeholder || (multi ? "추가 요청이나 다른 선택을 직접 입력해요" : "원하는 내용을 직접 입력해요"),
    });
    const customWrap = el("div", { class: "sm-cc-custom-wrap" },
      el("label", { class: "sm-cc-custom-lbl", htmlFor: inputId, text: "기타 직접 입력" }),
      input,
    );
    const go = el("button", { type: "submit", class: "sm-cc-go", text: "선택 완료", disabled: true });
    const body = el("div", { class: "sm-cc-body" }, list, customWrap, go);
    const card = el("form", { class: "sm-choice-card" }, head, body);
    card.dataset.multi = String(Boolean(multi));

    const checkIcon = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5 9.5 17 19 7.5"/></svg>';
    const syncState = () => {
      const done = card.classList.contains("is-done");
      const customTrim = input.value.trim();
      const count = picked.size + (customTrim ? 1 : 0);
      optEls.forEach((b, i) => {
        const on = picked.has(i);
        b.classList.toggle("is-picked", on);
        b.setAttribute("aria-pressed", String(on));
      });
      go.textContent = multi && count > 1 ? `${count}개 선택 완료` : "선택 완료";
      go.disabled = done || count === 0;
    };

    choices.forEach((c, idx) => {
      const label = typeof c === "string" ? c : (c?.label || "");
      const desc = typeof c === "string" ? "" : (c?.desc || "");
      const metaVal = typeof c === "string" ? "" : (c?.meta || "");
      const textWrap = el("span", { class: "sm-cc-opt-text" }, el("span", { class: "sm-cc-label", text: label }));
      if (desc) textWrap.append(el("span", { class: "sm-cc-desc", text: desc }));
      const checkWrap = el("span", { class: "sm-cc-check", ariaHidden: "true" });
      checkWrap.innerHTML = multi ? checkIcon : '<span class="sm-cc-radio-dot"></span>';
      const optBtn = el("button", { type: "button", class: "sm-cc-opt" }, textWrap);
      if (metaVal) optBtn.append(el("span", { class: "sm-cc-meta", text: metaVal }));
      optBtn.append(checkWrap);
      optBtn.addEventListener("click", () => {
        if (card.classList.contains("is-done")) return;
        if (multi) {
          if (picked.has(idx)) picked.delete(idx);
          else picked.add(idx);
        } else {
          if (picked.has(idx)) {
            picked.clear();
          } else {
            picked.clear();
            picked.add(idx);
            input.value = "";
          }
        }
        syncState();
      });
      optEls.push(optBtn);
      list.append(optBtn);
    });

    input.addEventListener("input", () => {
      if (!multi && input.value.trim()) picked.clear();
      syncState();
    });

    // 접기·펼치기: 가져오기 카드와 같은 스프링
    const p = spring(1, 240, 21), a = spring(1, 260, 28);
    let raf = 0, last = 0, aTimer = 0;
    const closedH = () => head.offsetHeight + 24;
    const render = () => {
      const q = Math.max(0, Math.min(1, p.x));
      head.style.setProperty("--g", (1 - q).toFixed(3));
      card.style.height = `${(closedH() + p.x * (body.offsetHeight + 4)).toFixed(2)}px`;
      chev.style.transform = `rotate(${(180 * q).toFixed(1)}deg)`;
      body.style.opacity = Math.max(0, Math.min(1, a.x)).toFixed(3);
      body.style.transform = `translateY(${((1 - a.x) * 10).toFixed(2)}px)`;
    };
    const tick = (now) => {
      const dt = Math.min((now - (last || now)) / 1000, 1 / 30);
      last = now;
      for (let k = 0; k < 4; k++) { springStep(p, dt / 4); springStep(a, dt / 4); }
      render();
      if (springSettled(p) && springSettled(a)) { raf = 0; last = 0; if (p.t === 1) card.style.height = ""; }
      else raf = requestAnimationFrame(tick);
    };
    const setOpen = (open) => {
      clearTimeout(aTimer);
      p.t = open ? 1 : 0;
      if (open) aTimer = setTimeout(() => { a.t = 1; if (!raf) raf = requestAnimationFrame(tick); }, 160);
      else a.t = 0;
      body.inert = !open;
      card.classList.toggle("is-closed", !open);
      head.ariaExpanded = String(open);
      head.ariaLabel = `${titleEl.textContent} ${open ? "접기" : "펼치기"}`;
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) { p.x = p.t; a.x = a.t = p.t; render(); if (open) card.style.height = ""; return; }
      if (!raf) raf = requestAnimationFrame(tick);
    };

    head.addEventListener("click", () => setOpen(p.t < .5));

    const finalize = (nextTitle, nextSub) => {
      activeChoiceCards.delete(finalize);
      if (card.classList.contains("is-done")) return;
      card.classList.add("is-done");
      titleEl.textContent = nextTitle;
      subEl.textContent = nextSub;
      optEls.forEach((b) => { b.disabled = true; });
      input.disabled = true;
      go.disabled = true;
      setOpen(false);
    };
    activeChoiceCards.add(finalize);

    card.addEventListener("submit", (ev) => {
      ev.preventDefault();
      if (busy || card.classList.contains("is-done")) return;
      const chosenLabels = choices
        .filter((_, i) => picked.has(i))
        .map((c) => (typeof c === "string" ? c : c.label));
      const customTrim = input.value.trim();
      let answerText = "";
      if (multi) {
        if (chosenLabels.length && customTrim) answerText = `${chosenLabels.join(", ")} (추가: ${customTrim})`;
        else if (chosenLabels.length) answerText = chosenLabels.join(", ");
        else answerText = customTrim;
      } else {
        answerText = chosenLabels[0] || customTrim;
      }
      if (!answerText) return;
      finalize("선택 완료", answerText);
      submitAiMessage(answerText);
    });

    syncState();
    chatLogBox.append(card);
    scrollChatLog({ force: true });
  }

  // 설정의 가져오기: 사용자 말 → 봇 안내 → 카드 → 봇 설명 (모델을 부르지 않는 규칙 기반 대화)
  let askingImport = false;
  async function askImport(mark) {
    setChatOpen(true);
    if (askingImport) return;
    askingImport = true;
    const feed = mark === "#";
    const what = feed ? "피드 ID" : "구단주명";
    streamer.addUserBubble(feed ? "피드 ID로 스쿼드를 가져오고 싶어요" : "내 팀을 가져오고 싶어요");
    await botSay(`${what} 입력창 바로 열어드릴게요!`);
    const think = streamer.beginAiReply({ statusLabel: "생각 중" }); // 카드도 점 세 개 뒤에 (1.5초)
    await new Promise((r) => setTimeout(r, 1500));
    think.el.remove();
    addImportCard(mark);
    await botSay(`${what} 입력창 열어드렸어요. 입력해 주시면 ${feed ? "피드에 올라온" : "최근 경기에서 쓴"} 스쿼드를 캔버스에 올려요. 지금 캔버스는 바뀌지만 되돌릴 수 있어요.`, 1500);
    askingImport = false;
  }

  async function askScreenshotImport() {
    if (screenshotLocked()) return askScreenshotLogin?.(); // 비로그인: 로그인 창
    if (!isScreenshotEnabled()) return;
    setChatOpen(true);
    if (askingImport) return;
    askingImport = true;
    streamer.addUserBubble("스크린샷으로 스쿼드를 가져오고 싶어요");
    await botSay("스크린샷 업로드 카드 바로 열어드릴게요!");
    const think = streamer.beginAiReply({ statusLabel: "생각 중" }); // 카드도 점 세 개 뒤에 (1.5초)
    await new Promise((r) => setTimeout(r, 1500));
    think.el.remove();
    addScreenshotImportCard();
    await botSay("스크린샷 업로드 카드 열어드렸어요. 이미지를 올리거나 붙여넣고 필요하면 선수 영역만 드래그해 자른 뒤 복구하기를 눌러 주세요. 지금 캔버스는 바뀌지만 되돌릴 수 있어요.", 1500);
    askingImport = false;
  }

  async function importMySquad({ fromChat = false } = {}) {
    if (storageNeedsLogin()) {
      askAccountLogin?.("나의 스쿼드 가져오기는 로그인 후 마이페이지에 구단주명을 등록하면 쓸 수 있어요.");
      return;
    }
    const nick = await getMyCoachNickname?.();
    if (!nick) {
      openMyCoachSettings?.();
      return;
    }
    if (fromChat) {
      setChatOpen(true);
      streamer.addUserBubble("나의 스쿼드를 가져오고 싶어요");
      await botSay(`${nick}님의 스쿼드를 불러오는 중이에요…`, 350);
      const err = await loadTeamIntoSquadMaker(`@${nick}`, state.mode, {
        onDone: (res) => {
          streamer.addStaticTurn({
            aiText: `${res.mention || "@" + nick} 스쿼드(${res.formation || state.formation})를 캔버스에 불러왔어요. 바꿀 자리나 조건을 말씀해 주세요.`,
          });
        },
      });
      if (err) await botSay(err, 250);
      return;
    }
    showNotice(`${nick}님의 스쿼드를 불러오는 중…`, { ms: 0 });
    const err = await loadTeamIntoSquadMaker(`@${nick}`, state.mode, {
      onDone: (res) => {
        showNotice(`${res.mention || "@" + nick} 스쿼드를 불러왔어요.`, { undo: true, ms: 3400 });
      },
    });
    if (err) showNotice(err, { ms: 3800 });
  }

  function updateSessionTeamBadge() {
    if (attachedTeam) {
      chatSessionTag.hidden = false;
      chatSessionTag.textContent = attachedTeam;
    } else {
      chatSessionTag.hidden = true;
      chatSessionTag.textContent = "";
    }
  }

  function syncCompPop() {
    compPop.hidden = !compPopOpen;
    if (compPopOpen) {
      compPopHint.textContent = "";
      compPopInput.focus();
    }
  }

  function closeCompPop() {
    if (!compPopOpen) return;
    compPopOpen = false;
    syncCompPop();
  }

  // 메인 챗봇처럼 + 메뉴에서 @ / #를 고르면 그 종류의 불러오기 칸이 열린다
  function openCompPop(mark) {
    compMark = mark;
    compModeWrap.hidden = mark === "#";
    compPopInput.placeholder = mark === "#" ? "스쿼드 피드 ID" : "구단주 닉네임";
    compPopOpen = true;
    syncCompPop();
  }
  const buildGooActions = () => {
    // 메뉴는 + 위로 쌓이므로 배열의 뒤쪽 항목이 화면 위쪽에 보인다.
    const opts = [];
    if (isScreenshotEnabled() || screenshotLocked()) {
      opts.push({
        mark: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block;margin:auto"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="1.5"/><path d="m21 16-5-5-4 4-2-2-7 7"/></svg>',
        label: "스크린샷으로 스쿼드 가져오기",
        run: () => { closeCompPop(); askScreenshotImport(); },
      });
    }
    opts.push(
      { mark: "#", label: "스쿼드 피드 ID로 스쿼드 가져오기", run: () => { closeCompPop(); askImport("#"); } },
      { mark: "@", label: "구단주명으로 스쿼드 가져오기", run: () => { closeCompPop(); askImport("@"); } },
      { mark: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block;margin:auto"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>', label: "나의 스쿼드 가져오기", run: () => { closeCompPop(); importMySquad({ fromChat: true }); } },
    );
    return opts;
  };
  let gooMenu = mountGooMenu(gooRoot, buildGooActions());
  onScreenshotAccessChange?.(() => {
    importMenu.setOptions(buildImportOptions());
    gooMenu.destroy();
    gooMenu = mountGooMenu(gooRoot, buildGooActions());
  });

  compPopOk.addEventListener("click", () => {
    const val = compPopInput.value.trim();
    const full = val.startsWith("@") || val.startsWith("#") ? val : compMark + val;
    loadTeamIntoSquadMaker(full, compTeamMode, {
      hintEl: compPopHint,
      onDone: (res) => {
        closeCompPop();
        compPopInput.value = "";
        streamer.addStaticTurn({
          aiText: `${res.mention || full} 스쿼드(${res.formation || state.formation})를 왼쪽 캔버스에 불러왔어요. 바꿀 자리나 조건을 말씀해 주세요.`,
        });
      },
    });
  });
  compPopInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.isComposing) { ev.preventDefault(); compPopOk.click(); }
    if (ev.key === "Escape") closeCompPop();
  });

  document.addEventListener("pointerdown", (ev) => {
    if (compPopOpen && !compPop.contains(ev.target)) { closeCompPop(); }
  });

  // --- Player Search ---
  function buildSearchParams() {
    const qs = new URLSearchParams();
    if (searchInput.value.trim()) qs.set("q", searchInput.value.trim());
    if (seasonSelect.value) qs.set("season", seasonSelect.value);
    if (teamColorInput.value.trim()) qs.set("team_color", teamColorInput.value.trim());
    if (minSalInput.value.trim()) qs.set("min_salary", minSalInput.value.trim());
    if (maxSalInput.value.trim()) qs.set("max_salary", maxSalInput.value.trim());
    if (minOvrInput.value.trim()) qs.set("min_ovr", minOvrInput.value.trim());
    if (maxOvrInput.value.trim()) qs.set("max_ovr", maxOvrInput.value.trim());
    if (weakFootSel.value) qs.set("weak_foot", weakFootSel.value);
    if (skillSel.value) qs.set("skill_moves", skillSel.value);
    if (bodySel.value) qs.set("body_type", bodySel.value);
    if (minHeightInput.value.trim()) qs.set("min_height", minHeightInput.value.trim());
    if (maxHeightInput.value.trim()) qs.set("max_height", maxHeightInput.value.trim());
    if (traitSel.value) qs.set("trait", traitSel.value);
    // GK 자리를 골랐으면 골키퍼만 (필드 자리엔 골키퍼가 못 들어가니 목록은 그대로)
    searchGk = isGkTarget();
    if (searchGk) qs.set("position", "GK");
    qs.set("sort", "ovr");
    qs.set("grade", String(previewGrade));
    qs.set("limit", "30");
    return qs;
  }

  function hasActiveSearchFilter() {
    return Boolean(
      searchInput.value.trim()
      || countAdvFilters() > 0,
    );
  }

  function mergeLiveAndLocal(liveCards, localCards) {
    const localById = new Map(localCards.map((c) => [c.sp_id, c]));
    const mergeCard = (liveC, localC) => {
      if (!localC) return liveC;
      if (!liveC) return localC;
      return {
        ...localC,
        ...liveC,
        season_img: liveC.season_img || localC.season_img || null,
        left_foot: liveC.left_foot ?? localC.left_foot ?? null,
        right_foot: liveC.right_foot ?? localC.right_foot ?? null,
        skill_moves: liveC.skill_moves ?? localC.skill_moves ?? null,
        clubs: liveC.clubs?.length ? liveC.clubs : (localC.clubs || []),
        traits: liveC.traits?.length ? liveC.traits : (localC.traits || []),
        new_traits: liveC.new_traits?.length ? liveC.new_traits : (localC.new_traits || []),
        positions: Object.keys(liveC.positions || {}).length ? liveC.positions : (localC.positions || {}),
      };
    };

    const out = [];
    const seen = new Set();
    for (const dc of liveCards) {
      if (seen.has(dc.sp_id)) continue;
      seen.add(dc.sp_id);
      out.push(mergeCard(dc, localById.get(dc.sp_id)));
    }
    for (const lc of localCards) {
      if (seen.has(lc.sp_id)) continue;
      seen.add(lc.sp_id);
      out.push(lc);
    }
    out.sort((x, y) => (y.ovr ?? -1) - (x.ovr ?? -1)); // 데이터센터·DB 결과를 합친 뒤에도 OVR순
    return out.slice(0, 40);
  }

  function renderSearchResults(cards) {
    if (!cards.length) {
      resultsStatus.textContent = "";
      resultsList.replaceChildren(el("div", { class: "sm-empty-search", text: "조건에 맞는 선수가 없어요. 이름이나 필터를 바꿔 보세요." }));
      return;
    }
    resultsStatus.textContent = "";
    resultsList.replaceChildren(resultsHl, ...cards.map((c) => buildCardRow(c)));
    resultsHl.classList.remove("on");
  }

  // 입력한 글자와 맞는 부분만 진하게
  function markMatch(text, q) {
    const i = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
    if (i < 0) return [text];
    return [text.slice(0, i), el("mark", { class: "sm-hl", text: text.slice(i, i + q.length) }), text.slice(i + q.length)];
  }

  // 관심 선수: 로그인 시 계정(Supabase)에 동기화, 비로그인 시 로그인 안내 카드
  const isFav = (id) => favs.some((f) => f.sp_id === id);
  function toggleFav(c) {
    if (storageNeedsLogin()) {
      askAccountLogin?.("관심 선수는 로그인하면 계정에 저장되어 모든 기기에서 이어 볼 수 있어요.");
      return false;
    }
    const key = String(c.sp_id || "");
    const removing = isFav(c.sp_id);
    const now = Date.now();
    if (isLoginEnabled?.() && key) {
      const meta = readSyncMeta("favs");
      if (removing) meta.deleted[key] = now;
      else delete meta.deleted[key];
      writeSyncMeta("favs", { dirty: true, deleted: meta.deleted });
    }
    favs = removing
      ? favs.filter((f) => f.sp_id !== c.sp_id)
      : [compactFavCard({ ...c, added_at: now }), ...favs].slice(0, 60);
    persistFavs();
    return true;
  }
  let favTab = false;
  const favEmpty = () => el("div", { class: "sm-empty-search", text: "선수 옆 ☆를 눌러 관심 선수를 담아 보세요." });
  function favTabEmptyCheck() { if (!favs.length) resultsList.replaceChildren(favEmpty()); }
  function renderFavTab() {
    resultsStatus.textContent = "";
    if (storageNeedsLogin()) {
      resultsList.replaceChildren(makeLockCard("관심 선수는 계정에 저장되어 다른 기기에서도 그대로 볼 수 있어요."));
      return;
    }
    if (!favs.length) return resultsList.replaceChildren(favEmpty());
    resultsList.replaceChildren(resultsHl, ...favs.map((c) => buildCardRow({ ...c })));
    resultsHl.classList.remove("on");
  }
  // 비교 기준 카드: 데스크톱에서 행을 눌러 고르면 다른 행의 돋보기가 VS로 바뀐다
  let compareBase = null;
  function togglePick(c) {
    compareBase = compareBase?.sp_id === c.sp_id ? null : c;
    resultsList.querySelectorAll(".sm-card-row").forEach((r) => r._syncPick?.());
  }

  // 검색 결과는 행을 눌러 미리보고 강화와 배치는 별도 버튼으로 처리한다.
  function buildCardRow(c) {
    c.grade = c.grade || previewGrade || 8;
    const sIcon = c.season_img ? el("img", { class: "sm-ss-img", src: c.season_img, alt: c.season || "", loading: "lazy", onerror() { this.remove(); } }) : null;
    const lineCls = POS_LINE[(c.main_position || "").toUpperCase()] || "mf";
    const sal = el("span", { class: "sal sm-card-sal", text: c.salary != null && c.salary !== "" ? String(c.salary) : "-", title: `급여 ${c.salary ?? "-"}` });
    const thumb = el("div", { class: "sm-card-thumb" }, photo({ ...c, grade: null }, { showSalary: false }));
    const traitIcons = (c.new_traits || []).filter((t) => TRAIT_ICON[t]).map((t) =>
      el("img", { class: "sm-card-tr", src: `${TRAIT_IMG}${TRAIT_ICON[t]}.png`, alt: t, title: t, loading: "lazy", onerror() { this.remove(); } }));
    const lf = Number(c.left_foot), rf = Number(c.right_foot);
    const foot = lf && rf ? el("span", { class: "sm-card-foot" },
      el(lf > rf ? "b" : "span", { text: `L${lf}` }), "-", el(rf >= lf ? "b" : "span", { text: `R${rf}` })) : null;
    const ovrEl = el("span", { class: "sm-card-ovr" });
    const priceEl = el("span", { class: "sm-card-price" });
    const paint = () => {
      const g = c.grade;
      ovrEl.textContent = c.base_ovr != null ? String(Number(c.base_ovr) + (OVR_INCREASE[g] ?? 0)) : String(c.ovr ?? "-");
      const bp = c.prices?.[g] ?? c.prices?.[String(g)];
      const txt = bp ? formatBpClient(bp) : "시세 없음";
      priceEl.textContent = /BP$|없음/.test(txt) ? txt : `${txt} BP`;
    };
    paint();
    const gradeSel = el("button", { type: "button", class: "sm-card-grade", ariaLabel: `${c.name} 강화 단계`, title: "강화 바꾸기" });
    const paintGrade = () => {
      const g = c.grade;
      gradeSel.className = "sm-card-grade " + (g >= 11 ? "platinum" : g >= 8 ? "gold" : g >= 5 ? "silver" : g >= 2 ? "bronze" : "");
      gradeSel.textContent = String(g);
    };
    paintGrade();
    gradeSel.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openGradePicker(gradeSel, c.grade, (g) => { c.grade = g; paintGrade(); paint(); });
    });
    const infoBtn = el("button", { type: "button", class: "sm-card-info-btn", ariaLabel: `${c.name} 상세정보`, title: "상세정보" });
    infoBtn.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.25"/><path d="M12 11V16.5"/><circle cx="12" cy="7.75" r="1" fill="currentColor" stroke="none"/></svg>';
    infoBtn.addEventListener("click", (ev) => { ev.stopPropagation(); openCardPreview(c); });

    const place = () => placeCardInTarget(c, selectedTarget);
    const favBtn = el("button", { type: "button", class: "sm-card-fav", ariaLabel: `${c.name} 관심 선수` });
    const paintFav = () => {
      const on = isFav(c.sp_id);
      favBtn.classList.toggle("on", on);
      favBtn.ariaPressed = String(on);
      favBtn.textContent = on ? "★" : "☆";
      favBtn.title = on ? "관심 선수 해제" : "관심 선수로 담기";
    };
    paintFav();
    favBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (!toggleFav(c)) return;
      paintFav();
      if (favTab) { row.remove(); favTabEmptyCheck(); }
    });
    const SVG = (inner) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
    const detailBtn = el("button", { type: "button", class: "sm-card-act", ariaLabel: `${c.name} 상세정보`, title: "상세" });
    detailBtn.innerHTML = SVG('<circle cx="10.5" cy="10.5" r="7"/><path d="M15.6 15.6L20.5 20.5"/><path d="M7.5 10.5A3 3 0 0 1 10.5 7.5"/>').replace("<svg", '<svg class="ic-zoom"')
      + SVG('<path d="M19.67 17.17A9.25 9.25 0 1 0 17.44 19.48"/><path d="M6.4 8.8L8.6 15.2L10.8 8.8"/><path d="M17.6 9.6C16.9 8.9 15.9 8.6 15.2 8.7C14.1 8.8 13.4 9.5 13.5 10.4C13.6 11.2 14.3 11.6 15.4 12C16.6 12.4 17.6 12.9 17.6 13.9C17.6 14.8 16.7 15.4 15.6 15.4C14.7 15.4 13.9 15 13.3 14.3"/>').replace("<svg", '<svg class="ic-vs"');
    const isVs = () => compareBase && compareBase.sp_id !== c.sp_id;
    detailBtn.addEventListener("click", (ev) => { ev.stopPropagation(); if (isVs()) openCompareDialog(compareBase, c); else openCardPreview(c); });
    const placeBtn = el("button", { type: "button", class: "sm-card-act primary", ariaLabel: `${c.name} 배치`, title: "배치" });
    placeBtn.innerHTML = SVG('<circle cx="12" cy="12" r="9.25"/><path d="M12 8V16"/><path d="M8 12H16"/>');
    placeBtn.addEventListener("click", (ev) => { ev.stopPropagation(); place(); });

    // 영상처럼: [포지션·★] [사진] [시즌·이름 / 급여·OVR·강화·발·특성] [가격 ↔ 호버 버튼]
    const row = el("div", { class: "sm-card-row", tabIndex: 0 },
      el("div", { class: "sm-card-lead" }, el("span", { class: `sm-card-pos pos-${lineCls}`, text: c.main_position || "-" }), favBtn),
      thumb,
      el("div", { class: "sm-card-info" },
        el("div", { class: "sm-card-top" },
          sIcon,
          el("strong", {}, ...markMatch(c.name || "", searchInput.value.trim())),
          infoBtn,
        ),
        el("div", { class: "sm-card-meta" },
          sal, ovrEl, gradeSel, foot,
          el("div", { class: "sm-card-trs" }, ...traitIcons),
        ),
      ),
      el("div", { class: "sm-card-side" }, priceEl, el("div", { class: "sm-card-hover-acts" }, detailBtn, placeBtn)),
    );

    row._syncFav = paintFav;
    row._syncPick = () => {
      row.classList.toggle("is-picked", compareBase?.sp_id === c.sp_id);
      const vs = isVs();
      detailBtn.classList.toggle("vs", !!vs);
      detailBtn.title = vs ? "비교" : "상세";
      detailBtn.ariaLabel = vs ? `${compareBase.name}와 ${c.name} 비교` : `${c.name} 상세정보`;
    };
    row._syncPick();

    // 데스크톱: 행을 누르면 비교 기준으로 고르고(다시 누르면 해제), 배치는 호버 버튼의 +로만.
    // 호버가 없는 화면(모바일 선택창·터치)은 행을 누르면 배치
    const hoverUi = matchMedia("(min-width: 981px) and (hover: hover)");
    const onRow = () => (hoverUi.matches ? togglePick(c) : place());
    row.addEventListener("click", () => { if (performance.now() < suppressClickUntil) return; onRow(); });
    row.addEventListener("dblclick", (ev) => { // 넓은 화면: 한 번 클릭은 비교 선택, 더블클릭은 배치 (두 클릭의 선택 토글은 서로 상쇄된다)
      if (!hoverUi.matches || ev.target.closest("button, select")) return;
      place();
    });
    row.addEventListener("keydown", (ev) => { if (ev.target === row && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); onRow(); } });
    wireFloatingSourceDrag(
      row,
      buildAttachFromCard(c),
      (pitchIdx) => placeCardInTarget(c, { type: "starter", index: pitchIdx }),
      (subIdx) => placeCardInTarget(c, { type: "sub", index: subIdx }),
    );
    return row;
  }

  async function runSearch({ immediateLive = false } = {}) {
    if (favTab) return; // 관심 선수 탭을 보는 중엔 검색 결과로 덮지 않는다
    clearTimeout(liveTimer);
    syncAdvBadge();
    const seq = ++searchSeq;
    const qs = buildSearchParams();
    resultsStatus.textContent = "선수를 찾고 있어요…";
    if (!resultsList.querySelector(".sm-card-row")) { // 처음엔 글 대신 빈 행 모양으로
      resultsStatus.textContent = "";
      if (!resultsList.querySelector(".logo-loader")) resultsList.replaceChildren(...Array.from({ length: 6 }, () => el("i", { class: "sk sk-row", ariaHidden: "true" })));
    }
    let localCards = [];
    try {
      const data = await api(`/api/squad-maker/cards?${qs}`);
      if (seq !== searchSeq) return;
      localCards = data.cards || [];
      searchResults = localCards;
    } catch (err) {
      if (seq !== searchSeq) return;
      resultsList.replaceChildren();
      resultsStatus.textContent = err.message || "선수 검색에 실패했어요.";
      return;
    }

    const shouldAutoLive = hasActiveSearchFilter();
    if (shouldAutoLive) recordFeature("player_search");
    if (!shouldAutoLive) {
      renderSearchResults(localCards);
      return;
    }

    if (localCards.length) {
      renderSearchResults(localCards);
    } else {
      resultsStatus.textContent = "";
      resultsList.replaceChildren(logoLoading());
    }

    liveTimer = setTimeout(async () => {
      if (seq !== searchSeq) return;
      const liveQs = buildSearchParams();
      try {
        const liveData = await api(`/api/squad-maker/cards/live?${liveQs}`, { headers: betaHeaders() });
        if (seq !== searchSeq) return;
        const merged = mergeLiveAndLocal(liveData.cards || [], localCards);
        searchResults = merged;
        if (!merged.length) {
          renderSearchResults([]);
          return;
        }
        renderSearchResults(merged);
      } catch (err) {
        if (seq !== searchSeq) return;
        if (localCards.length) {
          renderSearchResults(localCards);
        } else {
          resultsList.replaceChildren(el("div", { class: "sm-empty-search", text: "잠시 뒤 다시 검색해 보세요." }));
          resultsStatus.textContent = err.message || "선수 검색에 실패했어요.";
        }
      }
    }, immediateLive ? 0 : 260);
  }

  const debouncedSearch = () => {
    clearTimeout(searchTimer);
    clearTimeout(liveTimer);
    searchTimer = setTimeout(() => runSearch({ immediateLive: false }), 180);
  };
  [searchInput, teamColorInput, minSalInput, maxSalInput, minOvrInput, maxOvrInput, minHeightInput, maxHeightInput].forEach((inp) => {
    inp.addEventListener("input", debouncedSearch);
    inp.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.isComposing) {
        ev.preventDefault();
        if (picker.open) inp.blur();
        clearTimeout(searchTimer);
        runSearch({ immediateLive: true });
      }
    });
  });
  [seasonSelect, weakFootSel, skillSel, bodySel, traitSel].forEach((sel) => sel.addEventListener("change", () => runSearch({ immediateLive: true })));
  gradeSelect.addEventListener("change", () => {
    previewGrade = Number(gradeSelect.value) || 8;
    runSearch({ immediateLive: true });
  });

  // --- Squad Maker AI Chat Submit ---
  function setChatBusy(on) {
    busy = on;
    sendBtn.classList.toggle("is-stop", on);
    sendBtn.disabled = !on && !chatInput.value.trim();
    sendBtn.setAttribute("aria-label", on ? "중지" : "보내기");
    headerEye.setWorking?.(on, "think");
  }

  chatInput.addEventListener("input", () => {
    if (!busy) sendBtn.disabled = !chatInput.value.trim();
    headerEye.peek?.(chatInput);
  });
  chatInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Backspace" && !chatInput.value && smAttached.length) {
      smAttached.pop();
      renderAttachedChips();
    }
  });

  chatResetBtn.addEventListener("click", () => { resetConfirm.hidden = false; resetYes.focus(); });
  resetNo.addEventListener("click", () => { resetConfirm.hidden = true; chatInput.focus(); });
  resetConfirm.addEventListener("pointerdown", (ev) => { if (ev.target === resetConfirm) resetConfirm.hidden = true; });
  resetConfirm.addEventListener("keydown", (ev) => { if (ev.key === "Escape") { ev.stopPropagation(); resetConfirm.hidden = true; } });
  resetYes.addEventListener("click", () => { resetConfirm.hidden = true; resetChat(); });
  function resetChat() {
    if (busy) streamerAbort?.abort();
    activeChoiceCards.clear();
    smSessionId = "";
    attachedTeam = null;
    smAttached.length = 0;
    renderAttachedChips();
    updateSessionTeamBadge();
    chatLogBox.replaceChildren();
    if (chatOpen) greet(); // 열린 채팅을 비우면 바로 인사, 닫혀 있으면 다음에 직접 열 때 인사한다
    else greeted = false;
  }

  // 화면 구경의 시범 대화: 서버에 묻지 않고, 받아 둔 답을 1초 뒤에 서버와 같은 형식으로 흘려보낸다
  function demoReply(signal) {
    const t = demoKeep.asked;
    const events = [
      { type: "tool", name: t.tool },
      ...(t.squad ? [{ type: "squad_update", squad: t.squad, summary: t.summary }] : []),
      ...t.a.match(/\S+\s*/g).map((text) => ({ type: "delta", text })),
      { type: "done" },
    ];
    let wait = 0; // 다음 줄을 보낼 때까지 (ms)
    return new Response(new ReadableStream({
      async pull(out) {
        signal.throwIfAborted();
        await new Promise((ok, no) => { setTimeout(ok, wait); signal.addEventListener("abort", () => no(signal.reason), { once: true }); });
        const ev = events.shift();
        if (!ev) return out.close();
        wait = ev.type === "tool" ? 1000 : ev.type === "delta" ? 30 : 0;
        out.enqueue(new TextEncoder().encode(JSON.stringify(ev) + "\n"));
      },
    }, { highWaterMark: 0 }));
  }

  async function submitAiMessage(textOverride = null) {
    const msg = (textOverride ?? chatInput.value).trim();
    if (!msg || busy) return;
    dismissActiveChoiceCards();
    if (textOverride == null) chatInput.value = "";
    closeCompPop();
    if (!chatOpen) setChatOpen(true);

    const attachedPayload = smAttached.flatMap((x) => x.group || [x]).map(({ _key, label, chipText, ...rest }) => rest);
    const attachedTags = smAttached.map((item) => item.label);
    const sentAttached = smAttached.slice();
    // 답을 못 받은 질문은 첨부째 입력창에 되돌려 둔다 (그새 새로 쓰고 있으면 그대로 둔다)
    const restoreQuestion = () => {
      if (chatInput.value) return;
      chatInput.value = msg;
      if (!smAttached.length && sentAttached.length) {
        smAttached.push(...sentAttached);
        renderAttachedChips();
      }
    };
    const offerRetry = () => {
      restoreQuestion();
      const btn = el("button", { type: "button", text: "다시 시도" });
      const row = el("div", { class: "rate feed" }, btn);
      btn.addEventListener("click", () => {
        if (busy) return;
        row.remove();
        if (chatInput.value === msg) chatInput.value = "";
        if (!smAttached.length) smAttached.push(...sentAttached);
        submitAiMessage(msg);
      });
      chatLogBox.append(row);
      scrollChatLog({ force: true });
    };
    if (smAttached.length) {
      smAttached.length = 0;
      renderAttachedChips();
    }

    streamer.addUserBubble(msg, attachedTags);
    let reply = streamer.beginAiReply({ statusLabel: "생각 중" });
    setChatBusy(true);
    streamerAbort = new AbortController();

    const appliedSummaries = [];
    const importCards = []; // show_team_import: 답이 끝난 뒤 말풍선 아래에 띄운다
    const choiceCards = []; // show_choice_card: 답이 끝난 뒤 말풍선 아래에 띄운다
    const beforeState = state;
    let undoAvailable = false;
    let latestSquadSnap = null;
    let answered = false; // done까지 받았는가 (서버가 끝까지 답했을 때만 온다)
    const onDone = (ev) => {
      answered = true;
      if (latestSquadSnap || appliedSummaries.length) addChangeCard(reply, beforeState, latestSquadSnap, appliedSummaries, undoAvailable);
      reply.finish();
      if (ev.error) { offerRetry(); headerEye.sad?.(); } else headerEye.smile?.();
    };

    try {
      recordFeature("squad_chat");
      const res = demoKeep ? demoReply(streamerAbort.signal) : await fetch("/api/squad-maker/chat", {
        method: "POST",
        signal: streamerAbort.signal,
        headers: { "Content-Type": "application/json", ...betaHeaders() },
        body: JSON.stringify({
          message: msg,
          session_id: smSessionId || null,
          mode: state.mode,
          selected_players: attachedPayload,
          squad: {
            title: state.title,
            formation: state.formation,
            mode: state.mode,
            adap: state.adap,
            selected_aff: state.selected_aff,
            selected_rel: state.selected_rel,
            team_tactics: state.team_tactics,
            slots: state.slots,
            subs: state.subs,
          },
        }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        const err = new Error(typeof d.detail === "string" ? d.detail : "잠시 문제가 생겼어요.");
        err.status = res.status;
        throw err;
      }

      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let lineBuf = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        lineBuf += dec.decode(value, { stream: true });
        const lines = lineBuf.split("\n");
        lineBuf = lines.pop() || "";
        for (const line of lines) {
          if (!line.trim()) continue;
          let ev;
          try { ev = JSON.parse(line); } catch { continue; }
          if (ev.type === "start") {
            smSessionId = ev.session_id || smSessionId;
          } else if (ev.type === "status" && ev.text) {
            reply.setStatus(ev.text);
            headerEye.setWorking?.(true, "think");
          } else if (ev.type === "tool") {
            const labelMap = {
              edit_squad_maker: "스쿼드 수정 중",
              get_previous_squad_context: "이전 조건 확인 중",
              recommend_squad: "초안 짜는 중",
              check_squad: "스쿼드 검토 중",
              recommend_players: "선수 찾는 중",
              squad_candidates: "후보 고르는 중",
              diagnose_team: "스쿼드 진단 중",
              get_card_reviews: "체감·후기 확인 중",
              query_squads: "스탯·기록 조회 중",
              get_formation_overview: "포메이션 메타 확인 중",
              get_team_color_overview: "팀컬러 메타 확인 중",
              get_player_detail: "카드 정보 확인 중",
              search_players: "선수 검색 중",
              get_team_color_info: "팀컬러 확인 중",
              get_ranker_squad: "랭커 스쿼드 확인 중",
              resolve_terms: "용어 확인 중",
              get_site_guide: "사이트 안내 확인 중",
              show_team_import: "가져오기 준비 중",
              show_choice_card: "선택지 정리 중",
            };
            reply.setStatus(labelMap[ev.name] || "처리 중");
            // 짜고 고치는 일은 노트북, 찾고 확인하는 일은 돋보기
            const making = ["edit_squad_maker", "recommend_squad", "check_squad", "diagnose_team", "show_team_import", "show_choice_card"].includes(ev.name);
            headerEye.setWorking?.(true, making ? "laptop" : "search");
          } else if (ev.type === "squad_update" && ev.squad) {
            recordFeature("squad_ai_apply");
            applyRemoteState(ev.squad, { highlightChanged: true });
            latestSquadSnap = ev.squad;
            undoAvailable = true;
            if (Array.isArray(ev.summary)) appliedSummaries.push(...ev.summary);
            attachedTeam = null;
            updateSessionTeamBadge();
          } else if (ev.type === "team_import") {
            importCards.push(ev);
          } else if (ev.type === "choice_card") {
            choiceCards.push(ev);
          } else if (ev.type === "bubble_end") {
            reply.finish();
            reply = streamer.beginAiReply({ statusLabel: "진행 중" });
            reply.el.classList.add("continuation");
          } else if (ev.type === "reset") {
            reply.reset();
          } else if (ev.type === "delta") {
            reply.pushDelta(ev.text);
            headerEye.setWorking?.(true, "laptop");
          } else if (ev.type === "done") {
            onDone(ev);
            attachedTeam = null;
            updateSessionTeamBadge();
          }
        }
      }
      if (lineBuf.trim()) {
        try {
          const ev = JSON.parse(lineBuf);
          if (ev.type === "team_import") importCards.push(ev);
          if (ev.type === "choice_card") choiceCards.push(ev);
          if (ev.type === "delta") reply.pushDelta(ev.text);
          if (ev.type === "done") onDone(ev);
        } catch {}
      }
      if (!answered) throw new Error("답이 끝나기 전에 연결이 끊김");
    } catch (err) {
      if (err.name === "AbortError") reply.fail("요청을 멈췄어요.");
      else if (err.status === 401 && onAuthRequired) {
        reply.fail(err.message || "로그인하면 계속 쓸 수 있어요.");
        restoreQuestion();
        onAuthRequired(err.message || "로그인하면 계속 쓸 수 있어요.");
      } else {
        // 서버가 거절한 이유(err.status가 있음)는 그대로, 그 밖에는 브라우저의 영어 오류 대신 안내문
        reply.fail(err.status ? err.message : "연결이 끊겨 답을 받지 못했어요. 잠깐 뒤에 다시 물어봐 주세요.");
        if (latestSquadSnap) addChangeCard(reply, beforeState, latestSquadSnap, appliedSummaries, undoAvailable); // 이미 바뀐 캔버스는 되돌릴 수 있게
        if (err.status >= 400 && err.status < 500) restoreQuestion(); else offerRetry(); // 횟수 제한 같은 거절은 다시 보내도 같다
        headerEye.sad?.();
      }
    } finally {
      streamerAbort = null;
      setChatBusy(false);
      for (const c of importCards) addImportCard(c.mark, { value: c.value, mode: c.mode });
      for (const c of choiceCards) addChoiceCard(c);
    }
  }

  composerForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    if (busy) { streamerAbort?.abort(); return; }
    submitAiMessage();
  });

  // --- Initial Meta Load + Render ---
  async function ensureMeta() {
    if (metaPromise) return metaPromise;
    metaPromise = api("/api/squad-maker/meta")
      .then((d) => {
        meta = d || meta;
        fmMenu.setOptions(fmOptions());
        syncMenus();
        seasonSelect.setOptions([{ value: "", label: "시즌 전체" }, ...(meta.seasons || []).map((s) => ({ value: s.code, label: s.code }))]);
        traitSel.setOptions([{ value: "", label: "신규특성 전체" }, ...(meta.new_traits || []).map((t) => ({ value: t, label: t }))]);
        const tpls = meta.formations?.[state.formation];
        const needsTemplate = state.slots.some((s) => s.x == null || s.y == null || !s.slot);
        if (tpls && state.slots.length === tpls.length && needsTemplate) {
          state = recomputeClientTotals({
            ...state,
            slots: tpls.map((tpl, i) => {
              const p = state.slots[i]?.player;
              return { ...tpl, player: p ? { ...p, position: tpl.code, code: tpl.code, slot: tpl.slot } : null };
            }),
          });
          renderSquadSide();
        }
        if ((state.totals?.filled || 0) > 0) scheduleServerEval(10);
      })
      .catch(() => {});
    return metaPromise;
  }

  renderSquadSide();

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !container.hidden) syncAccountStorage(false);
  });

  return {
    // 메인 화면 선수 메뉴의 "선수 상세": 스쿼드메이커 선수 정보 창을 그대로 연다
    openPlayerDetail,
    onAuthReady() {
      accountStorageSynced = false;
      lastSyncedAt = 0;
      return syncAccountStorage(true);
    },
    // 화면 구경(tour.js)의 시범: 랭커 스쿼드에서 공격수 한 자리를 비워 두고 실제 기능을 그대로 쓴다. 저장은 하지 않고, 끝나면 쓰던 스쿼드로 돌아간다
    // 화면 구경(tour.js)의 시범. 저장하지 않고, stop()이 쓰던 스쿼드와 대화를 되돌린다
    demo: {
      // 받아 둔 대화(turns)를 n번까지 마친 모습으로 (이미 그 모습이면 그대로 둔다). open: 챗봇을 열지 닫을지
      async start(turns, n, open = chatOpen) {
        if (!demoKeep) {
          if (busy) streamerAbort?.abort();
          demoKeep = { state: cloneState(), undo: [...undoStack], attached: [...smAttached], draft: chatInput.value, chatOpen, greeted, attachedTeam, choices: [...activeChoiceCards], log: [...chatLogBox.childNodes], done: -1 };
          activeChoiceCards.clear();
        }
        const keep = demoKeep;
        await ensureMeta();
        if (demoKeep !== keep) return; // 불러오는 사이에 시범이 끝났다
        if (keep.done !== n) {
          streamerAbort?.abort();
          clearTimeout(greetTimer);
          keep.done = n;
          smAttached.length = 0;
          renderAttachedChips();
          chatInput.value = "";
          attachedTeam = null;
          updateSessionTeamBadge();
          chatLogBox.replaceChildren();
          greeted = n > 0;
          showState({ ...keep.state, title: "시범 스쿼드", mode: "official", formation: "4-2-2-2", selected_aff: null, selected_rel: null, team_colors_detail: null, slots: emptySlots("4-2-2-2"), subs: emptySubs() });
          const past = turns.slice(0, n);
          for (const t of past) streamer.addStaticTurn({ userText: t.q, aiText: t.a });
          const last = past.findLast((t) => t.squad);
          if (last) { applyRemoteState(last.squad, { highlightChanged: false }); clearTimeout(evalTimer); } // 다시 계산하면 답에 적힌 금액과 달라질 수 있다
        }
        setChatOpen(open);
      },
      async ask(turn) { // 입력창에 친 질문을 보낸다
        const keep = demoKeep, n = keep.done;
        keep.asked = turn;
        const mark = keep.done = n + .5; // 답하는 중 (도중에 그만두면 start()가 처음부터 다시 맞춘다)
        await submitAiMessage();
        if (keep.done === mark) keep.done = n + 1;
      },
      empty(i) { // i번 자리를 비우고, 그 자리에 쓸 수 있는 급여를 돌려준다
        const room = state.totals.salary_cap - state.totals.total_salary + (state.slots[i].player?.salary || 0);
        showState({ ...state, slots: state.slots.map((s, k) => (k === i ? { ...s, player: null } : s)) });
        return room;
      },
      stop() {
        if (!demoKeep) return;
        const keep = demoKeep;
        document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); // 떠 있는 선수 메뉴는 바깥을 누르면 닫힌다
        streamerAbort?.abort();
        clearTimeout(greetTimer);
        setChatOpen(keep.chatOpen);
        greeted = keep.greeted;
        chatLogBox.replaceChildren(...keep.log);
        scrollChatLog({ force: true });
        activeChoiceCards.clear();
        keep.choices.forEach((c) => activeChoiceCards.add(c));
        attachedTeam = keep.attachedTeam;
        updateSessionTeamBadge();
        smAttached.splice(0, smAttached.length, ...keep.attached);
        renderAttachedChips();
        chatInput.value = keep.draft;
        chatInput.dispatchEvent(new Event("input", { bubbles: true }));
        selectedTarget = null;
        undoStack.splice(0, undoStack.length, ...keep.undo);
        demoKeep = null;
        showState(keep.state);
      },
    },
    onShow() {
      ensureMeta();
      syncAccountStorage(true);
      renderSquadSide();
      if (!chatOpen && !searchResults.length) runSearch();
    },
    // 랭킹·전적검색에서 "스쿼드메이커로 보내기": @구단주 불러오기와 같은 길. 성공이면 "", 실패면 이유
    async importTeam(nickname, mode) {
      await ensureMeta();
      greeted = true; // 불러온 안내가 첫 대화가 된다 (나중에 챗봇을 열어도 인사가 그 뒤에 붙지 않게)
      return loadTeamIntoSquadMaker(`@${nickname}`, mode, {
        onDone: (res) => {
          if (!res.squad_state) throw new Error("불러올 스쿼드 데이터가 없어요.");
          streamer.addStaticTurn({
            aiText: `${res.mention || "@" + nickname} 스쿼드(${res.formation || state.formation})를 불러왔어요. 바꿀 자리나 조건을 말씀해 주세요.`,
          });
        },
      });
    },
    // 메인 챗봇 추천 스쿼드 패널의 "스쿼드메이커로 보내기": 그 11명을 놓인 자리 그대로 캔버스에 (후보석은 비운다)
    async applyExternalView(view) {
      await ensureMeta();
      const slots = view.players.map((p, i) => {
        const slot = String(p.position || "").toUpperCase();
        return { index: i, slot, code: p.code, x: p.x, y: p.y, player: { ...p, name: p.player, position: p.code, code: p.code, slot } };
      });
      multiSel.clear();
      swapSource = null;
      selectedTarget = null;
      commitState({
        ...state,
        title: view.title || state.title,
        mode: view.mode === "manager" ? "manager" : "official",
        formation: calcFormationFromSlots(slots, view.formation || state.formation),
        selected_aff: null,
        selected_rel: null,
        team_colors_detail: null,
        slots,
        subs: emptySubs(),
      });
      titleInput.value = state.title || "스쿼드메이커";
      syncModeControls(state.mode);
    },
  };
}
