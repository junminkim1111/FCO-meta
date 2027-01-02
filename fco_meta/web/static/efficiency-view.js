import { recordFeature } from "/static/feature-usage.js";
// Efficiency view (효율: 강화 효율 TOP + 시뮬레이터 / 상점 효율).
import { rubberSegment } from "/static/rubber-segment.js";
import { glideSelect } from "/static/glide-select.js";
import { moneyField } from "/static/tools-view.js";

function formatBpShort(val) {
  const neg = val < 0;
  let v = Math.abs(Math.round(val));
  if (!v) return "0";
  const units = [["조", 1e12], ["억", 1e8], ["만", 1e4]];
  const parts = [];
  for (const [u, size] of units) {
    if (v >= size) {
      parts.push(`${Math.floor(v / size).toLocaleString()}${u}`);
      v %= size;
      if (parts.length >= 2) break;
    }
  }
  if (!parts.length) parts.push(v.toLocaleString());
  return (neg ? "-" : "") + parts.join(" ");
}

export function mountEfficiencyView(container, deps) {
  const { api, el, photo } = deps;

  const state = {
    tab: "shop",    // "shop" | "upgrade"
    upgSub: "top",  // "top" | "sim"
    saleType: "pc", // "pc" | "home" | "use"
    topClass: true,
    coupon: 40,     // 0 | 30 | 40 | 50
    grade: 7,
    sort: "return_rate",
    minPrice: 1_000_000,
    simCard: null,
    simWant: null, // 고른(불러오는 중인) 카드. 늦게 온 다른 카드의 응답은 버린다
    simGrade: 7,
    simGauge: 5,
    overrides: { material: null, current: null, success: null },
    shopCategory: "fc",
    shopQuery: "",
    shopMetric: "expected",
    shopPerCurrency: true,
    shopPriceSort: "", // "" | "price_desc" | "price_asc"
    shopRisk: "all",
    shopHasSpecial: false,
    shopSpecialId: null,
    shopBudget: 10_000,
    shopBudgetByCat: { fc: 10_000, mileage: 100_000, special: 10_000 },
    shopStyle: "expected",
    shopProducts: [],
    shopMeta: null,
    shopRec: null,
    shopRecIds: new Set(),
    shopSelected: null,
    shopItemStack: [],
    shopListScrollY: 0,
    shopDetailScrollY: 0,
    upgSeq: 0,
    shopSeq: 0,
    shopRecSeq: 0,
    shopItemSeq: 0,
  };
  const shopItemCache = new Map();

  const tabSeg = rubberSegment({
    ariaLabel: "효율 메뉴",
    value: state.tab,
    items: [{ value: "shop", label: "상점 효율" }, { value: "upgrade", label: "강화 효율" }],
    onChange: (v) => { setTab(v); syncRoute({ replace: true }); },
  });

  // 지금 화면을 주소에 남긴다. 탭·분류는 바꿔 쓰고(뒤로 가기가 탭을 되짚지 않게), 상세로 들어갈 때만 한 단계 쌓는다
  const shopRoute = (item = state.shopSelected?.id, part = state.shopItemStack.at(-1)) => ({
    shop: state.shopCategory === "fc" ? "" : state.shopCategory,
    item: item == null ? "" : String(item),
    part: part ? part.item_id || part.name : "",
  });
  const currentRoute = () => (state.tab === "upgrade" ? { tab: "upgrade", sub: state.upgSub === "sim" ? "sim" : "" } : shopRoute());
  let quiet = false; // 주소대로 여는 동안은 중간 단계를 쌓지 않는다
  const syncRoute = (opts) => { if (!quiet) deps.setRoute(currentRoute(), opts); };

  const head = el("div", { class: "tools-head" },
    el("div", { class: "rec-title-wrap" },
      el("h2", { text: "효율 분석" })),
    tabSeg);

  const upgPane = el("div", { class: "eff-pane", hidden: true });
  const shopPane = el("div", { class: "eff-pane" });
  container.replaceChildren(head, upgPane, shopPane);

  // =========================================================================
  // 1. 강화 효율 (TOP 순위 + 개별 시뮬레이터)
  // =========================================================================
  const feeBar = el("div", { class: "eff-fee-bar" });
  const upgSubBar = el("div", { class: "eff-sub-bar" });
  const upgTopWrap = el("div", { class: "eff-top-wrap" });
  const upgSimWrap = el("div", { class: "eff-sim-wrap", hidden: true });
  upgPane.replaceChildren(feeBar, upgSubBar, upgTopWrap, upgSimWrap);

  function sellMult() {
    if (state.saleType === "use") return { mult: 1.0, feePct: 0.0 };
    const disc = Math.min(100, (state.saleType === "pc" ? 30 : 0) + (state.topClass ? 20 : 0) + state.coupon);
    const feePct = Math.round(40 * (100 - disc)) / 100;
    return { mult: 1 - feePct / 100, feePct };
  }

  // 판매 방식 전환은 한 번만 만들어 다시 그릴 때도 같은 요소를 쓴다(알약이 움직이던 중에 끊기지 않게).
  const saleSeg = rubberSegment({
    ariaLabel: "판매 방식",
    value: state.saleType,
    items: [{ value: "pc", label: "PC방" }, { value: "home", label: "집" }, { value: "use", label: "실사용" }],
    onChange: (v) => { state.saleType = v; recalcUpgrade(); },
  });
  const topBtn = el("button", { type: "button", class: "eff-pill", text: "TOP CLASS 20%" });
  topBtn.addEventListener("click", () => { state.topClass = !state.topClass; recalcUpgrade(); });
  const cpSel = glideSelect({
    ariaLabel: "수수료 쿠폰", value: String(state.coupon),
    options: [0, 30, 40, 50].map((v) => ({ value: String(v), label: v === 0 ? "쿠폰 없음" : `쿠폰 ${v}%` })),
    onChange: (v) => { state.coupon = Number(v); recalcUpgrade(); },
  });
  const feeChip = el("span", { class: "fee-rate-chip" });
  feeBar.replaceChildren(el("div", { class: "eff-fee-controls" }, saleSeg, topBtn, cpSel), feeChip);

  function recalcUpgrade() {
    renderFeeBar();
    if (state.upgSub === "top") loadUpgradeTop(); else renderSimulator();
  }

  function renderFeeBar() {
    const { feePct } = sellMult();
    saleSeg.set(state.saleType);

    const use = state.saleType === "use";
    topBtn.classList.toggle("on", state.topClass);
    topBtn.ariaPressed = String(state.topClass);
    topBtn.disabled = use;
    cpSel.querySelector("button").disabled = use;
    feeChip.textContent = `적용 수수료 ${feePct.toFixed(1)}%`;
  }

  const upgSubSeg = rubberSegment({
    ariaLabel: "강화 효율 보기",
    className: "is-sub",
    value: state.upgSub,
    items: [{ value: "top", label: "단계별 효율 순위" }, { value: "sim", label: "선수별 시뮬레이터" }],
    onChange: (v) => { setUpgSub(v); syncRoute({ replace: true }); },
  });

  function renderUpgSubBar() {
    upgSubSeg.set(state.upgSub);
    upgSubBar.replaceChildren(upgSubSeg);
  }

  function setUpgSub(next) {
    if (next !== state.upgSub) recordFeature(next === "sim" ? "simulator" : "upgrade");
    state.upgSub = next;
    renderUpgSubBar();
    upgTopWrap.hidden = next !== "top";
    upgSimWrap.hidden = next !== "sim";
    if (next === "top") loadUpgradeTop();
    else initSimulator();
  }

  // 강화 단계 버튼: 누른 버튼이 새로 만들어지지 않게 한 번만 만들고 set()으로 켜진 칸만 옮긴다
  const stepBar = (onPick) => {
    const btns = Array.from({ length: 12 }, (_, i) => {
      const b = el("button", { type: "button", text: `${i + 1}→${i + 2}` });
      b.addEventListener("click", () => onPick(i + 1));
      return b;
    });
    const bar = el("div", { class: "eff-steps", role: "group", ariaLabel: "강화 단계" }, ...btns);
    bar.set = (g) => btns.forEach((b, i) => {
      b.classList.toggle("on", i + 1 === g);
      b.ariaPressed = String(i + 1 === g);
    });
    return bar;
  };

  const upgSteps = stepBar((g) => { state.grade = g; loadUpgradeTop(); });
  const upgSortSel = glideSelect({
    ariaLabel: "정렬 기준", align: "right", value: state.sort,
    options: [{ value: "return_rate", label: "회수율 높은순" }, { value: "profit", label: "기대 수익 높은순" }],
    onChange: (v) => { state.sort = v; loadUpgradeTop(); },
  });
  const upgMinSel = glideSelect({
    ariaLabel: "최소 현재가", value: String(state.minPrice),
    options: [["0", "전체 가격"], ["1000000", "100만 이상"], ["100000000", "1억 이상"], ["1000000000", "10억 이상"], ["10000000000", "100억 이상"]]
      .map(([value, label]) => ({ value, label })),
    onChange: (v) => { state.minPrice = Number(v); loadUpgradeTop(); },
  });
  const upgList = el("div", { class: "eff-list-box" }, el("div", { class: "rec-loading" }, el("div", { class: "logo-loader", role: "status", ariaLabel: "불러오는 중" })));
  upgTopWrap.replaceChildren(
    upgSteps,
    el("div", { class: "eff-filter-row" },
      el("span", { class: "stat", text: "재료 5장 풀게이지 · 복구 기댓값 반영" }),
      el("div", { class: "eff-selects" }, upgMinSel, upgSortSel)),
    upgList);

  async function loadUpgradeTop() {
    const seq = ++state.upgSeq;
    upgSteps.set(state.grade);
    upgList.ariaBusy = "true"; // 새 목록이 올 때까지 지금 목록을 둔다. 늦어지면 CSS가 흐리게 한다
    try {
      const q = new URLSearchParams({
        grade: String(state.grade),
        sale_type: state.saleType,
        top_class: String(state.topClass),
        coupon: String(state.coupon),
        sort: state.sort,
        min_price: String(state.minPrice),
        limit: "30",
      });
      const d = await api("/api/efficiency/upgrade?" + q.toString());
      if (seq !== state.upgSeq || state.upgSub !== "top") return;

      const items = d.items || [];
      if (!items.length) {
        upgList.replaceChildren(el("p", { class: "stat", text: "이 조건에 맞는 선수가 없어요. 최소 현재가를 낮추거나 다른 단계를 골라 보세요." }));
        return;
      }

      const maxRet = Math.max(1.25, ...items.map((it) => it.return_rate));
      const rows = items.map((it, idx) => {
        const gain = it.expected_profit_bp >= 0;
        const row = el("button", { type: "button", class: "eff-rank-row" },
          el("span", { class: "rk-num", text: String(idx + 1) }),
          photo({ sp_id: it.spid, pid: it.pid, name: it.name, grade: it.from_grade }),
          el("div", { class: "eff-r-info" },
            el("div", { class: "eff-r-name" },
              it.season_img ? el("img", { src: it.season_img, alt: it.season_code || "", class: "pick-ss", onerror() { this.remove(); } }) : null,
              el("strong", { text: it.name }),
              el("span", { class: "stat", text: `${it.main_position || "-"} · OVR ${it.ovr}` })),
            el("div", { class: "stat eff-r-sub", text: `${formatBpShort(it.current_price_bp)} → ${formatBpShort(it.success_price_bp)} · 재료 ${formatBpShort(it.material_cost_bp)}` })),
          el("div", { class: "eff-r-metrics" },
            el("span", { class: gain ? "eff-ev pos" : "eff-ev neg", text: (gain ? "+" : "") + formatBpShort(it.expected_profit_bp) }),
            el("div", { class: "eff-meter-wrap" },
              el("div", { class: "eff-meter" },
                el("span", { class: "eff-meter-fill", style: `width:${Math.min(100, (it.return_rate / maxRet) * 100)}%` }),
                el("span", { class: "eff-meter-one", style: `left:${(1 / maxRet) * 100}%`, title: "손익분기 (1.00)" })),
              el("strong", { class: it.return_rate >= 1 ? "ret pos" : "ret", text: `${it.return_rate.toFixed(2)}배` }))));
        row.addEventListener("click", () => {
          state.simGrade = it.from_grade;
          state.overrides = { material: null, current: null, success: null };
          setUpgSub("sim");
          syncRoute();
          loadSimCard(it.spid);
        });
        return row;
      });
      upgList.replaceChildren(...rows);
    } catch (e) {
      if (seq !== state.upgSeq) return;
      upgList.replaceChildren(el("p", { class: "error", text: e.message }));
    } finally {
      if (seq === state.upgSeq) upgList.ariaBusy = "false";
    }
  }

  // --- Per-player interactive simulator ---
  const simSearchIn = el("input", {
    type: "search",
    class: "rec-input",
    placeholder: "강화할 선수 검색…",
    ariaLabel: "강화 시뮬레이터 선수 검색",
    autocomplete: "off",
  });
  const simDrop = el("div", { class: "tr-dropdown", hidden: true });
  const simBody = el("div", { class: "eff-sim-body" }, el("div", { class: "rec-loading" }, el("div", { class: "logo-loader", role: "status", ariaLabel: "불러오는 중" })));
  upgSimWrap.replaceChildren(el("div", { class: "tr-search-wrap" }, simSearchIn, simDrop), simBody);

  const simSteps = stepBar((g) => {
    state.simGrade = g;
    state.overrides = { material: null, current: null, success: null };
    renderSimulator();
  });

  function renderSimulator() {
    const c = state.simCard;
    if (!c) return;
    const g = state.simGrade;
    const matInfo = c.materials[String(g)] || {};
    const autoCurr = Number(c.prices[String(g)] || 0);
    const autoSucc = Number(c.prices[String(g + 1)] || 0);
    const autoMat = Number(matInfo.cost_5_bp || 0);

    const { mult, feePct } = sellMult();
    const baseRate = Number(c.success_rates[String(g)] || 0);

    const breakDist = c.break_dist[String(g)] || { "1": 1 };
    let failEv = 0;
    const breakEntries = Object.entries(breakDist).map(([rk, prob]) => {
      const rp = Number(c.prices[rk] || 0);
      failEv += rp * Number(prob);
      return { grade: Number(rk), prob: Number(prob), price: rp };
    });

    const probBadge = el("span", { class: "eff-prob-badge" });
    const cardHead = el("div", { class: "tr-player-card" },
      photo({ sp_id: c.spid, pid: c.pid, name: c.name, grade: g }),
      el("div", { class: "tr-p-meta" },
        el("div", { class: "tr-p-name" },
          c.season_img ? el("img", { src: c.season_img, alt: c.season_code || "", class: "pick-ss", onerror() { this.remove(); } }) : null,
          el("strong", { text: c.name })),
        el("div", { class: "stat", text: `${c.main_position || "-"} · ${g}강 OVR ${matInfo.eff_ovr || c.base_ovr}` })),
      probBadge);

    simSteps.set(g);
    const focused = simSteps.contains(document.activeElement) ? document.activeElement : null; // 다시 붙이면 포커스가 풀린다

    const gaugeRange = el("input", {
      type: "range", min: "1", max: "5", step: "0.5", value: String(state.simGauge), ariaLabel: "강화 부스트 게이지",
    });
    const gaugeLabel = el("strong");
    const hero = el("div");
    const breakdown = el("dl", { class: "eff-sim-rows" });
    // 게이지·직접 넣은 시세에 따라 바뀌는 곳만 다시 쓴다 (통째로 다시 그리면 끌고 있던 슬라이더나 쓰던 칸이 새로 만들어져 손에서 놓친다)
    const paint = () => {
      const currPrice = state.overrides.current ?? autoCurr;
      const matCost = state.overrides.material ?? autoMat;
      const succNet = (state.overrides.success ?? autoSucc) * mult;
      const totalCost = currPrice + matCost;
      const actualRate = baseRate * (state.simGauge / 5);
      const expectedRecovery = actualRate * succNet + (1 - actualRate) * failEv;
      const expectedProfit = expectedRecovery - totalCost;
      const retRate = totalCost > 0 ? expectedRecovery / totalCost : 0;
      const isGain = expectedProfit >= 0;
      probBadge.textContent = `성공 ${(actualRate * 100).toFixed(2)}%`;
      gaugeLabel.textContent = `${state.simGauge.toFixed(1)} 칸 (${Math.round((state.simGauge / 5) * 100)}%)`;
      hero.className = `eff-sim-hero ${isGain ? "gain" : "loss"}`;
      hero.replaceChildren(
        el("div", {},
          el("span", { class: "k", text: "1회 기대 손익" }),
          el("strong", { class: "v", text: (isGain ? "+" : "") + formatBpShort(expectedProfit) + " BP" })),
        el("div", { class: "right" },
          el("span", { class: "k", text: "회수율" }),
          el("strong", { class: "v", text: `${retRate.toFixed(2)}배` })));
      breakdown.replaceChildren(
        el("div", {}, el("dt", { text: `재료값 (OVR ${matInfo.eff_ovr || "-"} × 5)` }), el("dd", { class: "neg", text: `- ${formatBpShort(matCost)} BP` })),
        el("div", {}, el("dt", { text: `성공 시 (+${g + 1}강 · 수수료 ${feePct.toFixed(1)}% 제외)` }), el("dd", { class: succNet >= currPrice ? "pos" : "neg", text: `${succNet >= currPrice ? "+" : ""}${formatBpShort(succNet - currPrice)} BP` })),
        el("div", {}, el("dt", { text: "실패 시 기대 복구" }), el("dd", { class: "neg", text: `${formatBpShort(failEv - currPrice)} BP` })));
    };
    paint();
    gaugeRange.addEventListener("input", () => {
      state.simGauge = Number(gaugeRange.value);
      paint();
    });

    const breakChips = el("div", { class: "eff-break-chips" },
      ...breakEntries.map((b) => el("span", { class: "match-chip" },
        el("span", { class: "mk", text: `${b.grade}강` }),
        el("strong", { text: `${Math.round(b.prob * 100)}%` }))));

    const resets = [];
    const mkOverride = (label, key, autoVal) => {
      const auto = Math.round(autoVal);
      const field = moneyField(el, {
        value: Math.round(state.overrides[key] ?? auto), cls: "eff-ov-in", ariaLabel: label, placeholder: `원래 시세 ${formatBpShort(auto)}`,
        onValue: (bp) => { state.overrides[key] = bp === null ? null : Number(bp); paint(); },
      });
      resets.push(() => field.set(auto));
      return el("label", {}, el("span", { text: `${label} (BP)` }), field.input, field.hint);
    };

    const resetOv = el("button", { type: "button", class: "tr-act-btn ghost", text: "원래 시세로 되돌리기" });
    resetOv.addEventListener("click", () => {
      state.overrides = { material: null, current: null, success: null };
      resets.forEach((reset) => reset());
      paint();
    });

    const overridesBox = el("details", { class: "tr-other-details" },
      el("summary", { text: "시세 직접 수정 (재료값 · 현재가 · 성공가)" }),
      el("div", { class: "eff-overrides" },
        mkOverride("현재 등급가", "current", autoCurr),
        mkOverride("성공 등급가", "success", autoSucc),
        mkOverride("재료 5장 합계", "material", autoMat),
        resetOv));

    simBody.replaceChildren(
      cardHead,
      simSteps,
      el("div", { class: "eff-gauge-row" }, el("span", { class: "stat", text: "강화 부스트 게이지" }), gaugeRange, gaugeLabel),
      hero,
      breakdown,
      breakChips,
      overridesBox);
    focused?.focus({ preventScroll: true });
  }

  async function loadSimCard(spid) {
    state.simWant = spid;
    simDrop.hidden = true;
    simBody.replaceChildren(el("div", { class: "rec-loading" }, el("div", { class: "logo-loader", role: "status", ariaLabel: "불러오는 중" })));
    try {
      const card = await api(`/api/efficiency/upgrade/card/${spid}`);
      if (state.simWant !== spid) return;
      state.simCard = card;
      renderSimulator();
    } catch (e) {
      if (state.simWant !== spid) return;
      state.simWant = null;
      simBody.replaceChildren(el("p", { class: "error", text: e.message }));
    }
  }

  async function initSimulator() {
    if (state.simCard || state.simWant) return;
    try {
      const res = await api("/api/cards/search?limit=1");
      if (state.simWant) return; // 기다리는 사이 사용자가 선수를 골랐다
      const first = res.cards?.[0];
      if (first) loadSimCard(first.spid);
      else simBody.replaceChildren(el("p", { class: "stat", text: "강화 시세를 아직 준비하고 있어요." }));
    } catch (e) {
      if (state.simWant) return;
      simBody.replaceChildren(el("p", { class: "error", text: e.message }));
    }
  }

  let simTimer = 0;
  simSearchIn.addEventListener("input", () => {
    clearTimeout(simTimer);
    const q = simSearchIn.value.trim();
    if (!q) { simDrop.hidden = true; return; }
    simTimer = setTimeout(async () => {
      try {
        const res = await api(`/api/cards/search?limit=10&q=${encodeURIComponent(q)}`);
        const cards = res.cards || [];
        if (!cards.length) {
          simDrop.replaceChildren(el("p", { class: "stat", style: "padding:8px 10px", text: "검색 결과가 없어요." }));
        } else {
          simDrop.replaceChildren(...cards.map((c) => {
            const b = el("button", { type: "button", class: "tr-drop-item" },
              c.season_img ? el("img", { src: c.season_img, alt: "", class: "pick-ss", onerror() { this.remove(); } }) : null,
              el("span", { class: "tr-drop-name", text: c.name }),
              el("span", { class: "stat", text: `OVR ${c.ovr ?? "-"}` }));
            b.addEventListener("click", () => {
              simSearchIn.value = c.name;
              state.overrides = { material: null, current: null, success: null };
              loadSimCard(c.spid);
            });
            return b;
          }));
        }
        simDrop.hidden = false;
      } catch {
        simDrop.hidden = true;
      }
    }, 220);
  });
  document.addEventListener("pointerdown", (ev) => {
    if (!ev.target.closest(".eff-sim-wrap .tr-search-wrap")) simDrop.hidden = true;
  });

  // =========================================================================
  // 2. 상점 효율 (기댓값 · 중간값 · 상위 10% · 하위 10% · 예산별 추천 · 챗봇 연동)
  // =========================================================================
  const RISK_LABELS = { stable: "안정형", balanced: "균형형", gamble: "도박형" };
  const KIND_LABELS = { package: "패키지", pack: "선수팩", box: "상자", bp: "BP" };
  const COMP_KINDS = { rank_pack: "pack", player_pack: "pack", player_table: "pack", box: "box", bundle: "box", bp: "bp", bp_range: "bp", fixed_dist: "bp" };
  // 상품 종류: 덤으로 주는 코인은 빼고, BP 카드가 먼저면 BP, 여러 가지가 들었으면 패키지, 하나면 그것의 종류
  const shopKind = (p) => {
    const main = (p.components || []).filter((c) => c.status !== "non_bp"), kind = COMP_KINDS[main[0]?.kind];
    return main.length > 1 && kind !== "bp" ? "package" : kind;
  };
  const num = (v) => Math.round(Number(v) || 0).toLocaleString();
  const curLabelOf = (cat = state.shopCategory) => (cat === "mileage" ? "MP" : "FC");
  const isWonCurrency = (cur) => /^(krw|won|cash|원|캐시)$/i.test(String(cur || "").trim());
  const formatPrice = (price, cur) => {
    const p = Number(price || 0).toLocaleString();
    return isWonCurrency(cur) ? `${p}원` : `${p} ${cur}`;
  };
  // 1억 이상은 '7.45억'처럼 소수 둘째 자리까지, 1만 이상은 '4,645만'처럼 만 단위까지
  const bpDecimal = (v) => (v >= 99995000 ? `${(v / 1e8).toLocaleString(undefined, { maximumFractionDigits: 2 })}억`
    : v >= 1e4 ? `${num(v / 1e4)}만` : formatBpShort(v));
  const coin = (cur) => el("span", { class: `shop-coin ${cur.toLowerCase()}`, role: "img", ariaLabel: cur });
  const bpCoin = () => coin("BP");
  const effCoin = () => el("span", { class: "shop-coin eff", ariaHidden: "true" });
  // 목록 가격: FC·MP 글자 대신 웹상점 동전 그림
  const priceNodes = (price, cur) => (cur === "FC" || cur === "MP"
    ? [Number(price || 0).toLocaleString(), coin(cur)]
    : [formatPrice(price, cur)]);
  // 효율 점수: FC는 1FC당 BP ÷ 1,000, MP는 1MP당 BP 그대로
  const effScore = (eff, cur) => (cur === "MP" ? num(eff) : (Number(eff || 0) / 1000).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
  const sortOptionValue = () => state.shopPriceSort || (state.shopPerCurrency ? `${state.shopMetric}_eff` : "expected_bp");
  const shortDate = (iso) => (iso ? String(iso).slice(5, 10).replace("-", ".") : "");
  const shortPeriod = (period) => {
    if (!period) return "";
    const parts = String(period).split("~");
    if (parts.length === 2) {
      const end = parts[1].trim().match(/(\d{2}\.\d{2})/);
      return end ? `${end[1]}까지` : "";
    }
    return String(period).trim();
  };
  const riskBadge = (p) => (p.risk && ["exact", "partial"].includes(p.coverage || "exact")
    ? el("span", { class: `shop-risk ${p.risk}`, text: RISK_LABELS[p.risk] || p.risk })
    : el("span", { class: `shop-badge ${p.coverage === "pending_prob" ? "pending" : "non-bp"}`, text: p.coverage === "pending_prob" ? "확률 준비 중" : "BP 아님" }));
  // 구성품 한 줄: 왼쪽에 넥슨 상자·팩 그림, 오른쪽에 이름과 값. 그림이 있는 목록에서 그림이 없는 줄은 BP면 동전, 아니면 자리만 비워 이름 줄을 맞춘다
  const compBody = (row, rows, ...body) => [
    row.image ? el("img", { class: "shop-comp-img", src: row.image, alt: "", loading: "lazy", onerror() { this.style.visibility = "hidden"; } })
      : rows.some((r) => r.image) ? el("span", { class: "shop-comp-noimg" }, ["bp", "bp_range", "fixed_dist"].includes(row.kind) ? bpCoin() : null) : null,
    el("div", { class: "shop-comp-main" }, ...body)];
  const gradeTier = (g) => (g >= 11 ? "platinum" : g >= 8 ? "gold" : g >= 5 ? "silver" : g >= 2 ? "bronze" : "");
  const gradeChip = (g) => (g ? el("span", { class: `gr ${gradeTier(g)}`.trim(), text: String(g), ariaLabel: `${g}강` }) : null);
  function fmtProb(p) {
    const pct = (Number(p) || 0) * 100;
    if (pct <= 0) return "0%";
    if (pct >= 0.01) return `${pct.toFixed(2)}%`;
    if (pct >= 0.0001) return `${pct.toFixed(4)}%`;
    const s = pct.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
    return s === "0" ? `${pct.toFixed(8).replace(/0+$/, "").replace(/\.$/, "")}%` : `${s}%`;
  }
  const shortLabel = (s, n = 16) => {
    const t = String(s || "").trim();
    return t.length > n ? `${t.slice(0, n)}…` : t;
  };

  const shopListWrap = el("div", { class: "shop-list-wrap" });
  const shopDetailWrap = el("div", { class: "shop-detail-page", hidden: true });
  const shopControls = el("div", { class: "shop-controls" });
  // 예산별 추천받기: 열면 제목이 사라지고 그 자리에 문장이 올라온다. 접는 화살표만 남는다
  const recToggle = el("button", { type: "button", class: "shop-rec-toggle", ariaExpanded: "false", onclick: () => openRec(!recOpen()) }, el("strong", { text: "예산별 추천받기" }));
  const shopRecCard = el("div", { class: "shop-rec-card" });
  const recOpen = () => shopRecCard.classList.contains("is-open");
  const openRec = (on) => { shopRecCard.classList.toggle("is-open", on); recToggle.ariaExpanded = String(on); };
  const shopFilterBar = el("div", { class: "shop-filter-bar" });
  const shopMetaFoot = el("div", { class: "shop-meta-inline" });
  const shopList = el("div", { class: "shop-list" });
  shopListWrap.replaceChildren(shopControls, shopRecCard, shopFilterBar, shopList, shopMetaFoot);
  shopPane.replaceChildren(shopListWrap, shopDetailWrap);

  function trackShop() {
    recordFeature(state.shopCategory + "_open");
  }

  const catSegSlot = el("div", { class: "shop-cat-slot" });
  let catSeg = null;
  let catSegHasSpecial = null;
  function ensureCatSeg(hasSpecial) {
    const showSpecial = Boolean(hasSpecial || state.shopCategory === "special");
    if (catSeg && catSegHasSpecial === showSpecial) {
      catSeg.set(state.shopCategory);
      return;
    }
    catSegHasSpecial = showSpecial;
    const items = [
      { value: "fc", label: "FC 아이템" },
      { value: "mileage", label: "마일리지" },
      ...(showSpecial ? [{ value: "special", label: "스페셜 상점" }] : []),
    ];
    catSeg = rubberSegment({
      ariaLabel: "상점 분류",
      className: "is-sub",
      value: state.shopCategory,
      items,
      onChange: (v) => {
        if (v === state.shopCategory) return;
        closeShopProduct({ restoreScroll: false });
        state.shopBudgetByCat[state.shopCategory] = state.shopBudget;
        state.shopCategory = v;
        state.shopBudget = state.shopBudgetByCat[v] ?? (v === "mileage" ? 100_000 : 10_000);
        state.shopRisk = "all";
        clearRec();
        syncRecControls();
        trackShop();
        loadShop();
        syncRoute({ replace: true });
      },
    });
    catSegSlot.replaceChildren(catSeg);
  }

  // 정렬 선택칸은 한 번만 만든다
  const sortSel = glideSelect({
    ariaLabel: "상점 정렬 기준",
    align: "right",
    value: sortOptionValue(),
    options: [
      { value: "expected_eff", label: "효율 점수 순" },
      { value: "bottom10_eff", label: "저점순 (하위 10%)" },
      { value: "top10_eff", label: "고점순 (상위 10%)" },
      { value: "expected_bp", label: "총 기대 BP 순" },
      { value: "price_desc", label: "높은 가격순" },
      { value: "price_asc", label: "낮은 가격순" },
    ],
    onChange: (v) => {
      state.shopPriceSort = v.startsWith("price_") ? v : "";
      if (state.shopPriceSort) { renderShopList(); return; } // 가격순은 받아 둔 목록을 화면에서 정렬한다
      if (v === "expected_bp") {
        state.shopMetric = "expected";
        state.shopPerCurrency = false;
      } else {
        state.shopMetric = v.replace(/_eff$/, "");
        state.shopPerCurrency = true;
      }
      loadShop();
    },
  });

  const riskSel = glideSelect({
    ariaLabel: "상품 유형",
    value: state.shopRisk,
    options: Object.entries({ all: "전체 유형", ...RISK_LABELS, ...KIND_LABELS }).map(([value, label]) => ({ value, label })),
    onChange: (v) => { state.shopRisk = v; renderShopList(); },
  });

  ensureCatSeg(false);
  shopControls.replaceChildren(catSegSlot);
  shopFilterBar.replaceChildren(riskSel, sortSel);

  // --- 예산별 추천받기: 문장형 입력 → 추천 버튼 → 결과 상자 ---
  const styleSel = glideSelect({
    ariaLabel: "추구하는 결과",
    value: state.shopStyle,
    options: [
      { value: "stable", label: "저점" },
      { value: "expected", label: "평균" },
      { value: "gamble", label: "고점" },
    ],
    onChange: (v) => {
      if (v === state.shopStyle) return;
      state.shopStyle = v;
      styleSel.dataset.style = v;
      clearRec();
    },
  });

  const budgetIn = el("input", { type: "text", inputMode: "numeric", autocomplete: "off", maxLength: 10, placeholder: "0", class: "shop-budget-in" });
  const readBudget = () => Number(budgetIn.value.replace(/\D/g, ""));
  const fitBudget = () => { // 문장 속 글자처럼 숫자만큼만 넓다. 문장 크기도 그 길이에 맞춘다 (--len)
    const len = Math.max(2, budgetIn.value.replace(/,/g, "").length) + (budgetIn.value.match(/,/g)?.length || 0) * 0.45 + 0.3;
    budgetIn.style.width = `${len}ch`; shopRecCard.style.setProperty("--len", len);
  };
  const showBudget = (v) => { budgetIn.value = v ? v.toLocaleString() : ""; fitBudget(); };
  const budgetUnit = el("span");
  const recBody = el("div", { class: "shop-rec-body", ariaLive: "polite" });

  // 결과가 떠 있는 동안(조건이 그대로인 동안) 추천 버튼은 초기화 버튼이 된다
  const goBtn = el("button", { type: "submit", class: "shop-rec-go", text: "추천받기" });
  const setGo = (done) => {
    goBtn.type = done ? "button" : "submit"; // 금액칸에서 Enter는 초기화가 아니라 다시 추천
    goBtn.textContent = done ? "초기화" : "추천받기";
    goBtn.classList.toggle("reset", done);
  };
  goBtn.addEventListener("click", (e) => {
    if (goBtn.type !== "button") return;
    e.preventDefault();
    if (e.detail > 1) return; // 추천받기를 두 번 눌러도 막 나온 결과가 지워지지 않게
    resetRec();
  });
  function resetRec() {
    state.shopStyle = "expected";
    state.shopBudget = state.shopCategory === "mileage" ? 100_000 : 10_000;
    state.shopBudgetByCat[state.shopCategory] = state.shopBudget;
    clearRec();
    syncRecControls();
  }

  // 조건이 바뀌면 앞 조건의 결과를 지운다 (계산 중이던 응답도 버린다)
  function clearRec() {
    state.shopRecSeq++;
    state.shopRec = null;
    state.shopRecIds = new Set();
    recBody.replaceChildren();
    setGo(false);
  }
  budgetIn.addEventListener("input", () => { fitBudget(); clearRec(); });
  budgetIn.addEventListener("blur", () => showBudget(readBudget()));

  const recForm = el("form", { class: "shop-rec-panel", noValidate: true },
    el("div", { class: "shop-rec-line" },
      el("label", { class: "shop-rec-line" }, el("span", { text: "저는" }), budgetIn, budgetUnit),
      el("span", { class: "shop-rec-line" }, styleSel, el("span", { text: "을 추구해요." }))),
    goBtn,
    recBody);
  recForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const budget = Math.min(10_000_000, readBudget());
    if (!(budget >= 1)) { budgetIn.focus(); return; }
    state.shopBudget = budget;
    state.shopBudgetByCat[state.shopCategory] = budget;
    showBudget(budget);
    recordFeature("shop_recommend");
    loadShopRecommend();
  });

  function syncRecControls() {
    const cur = curLabelOf();
    budgetUnit.replaceChildren(coin(cur), "를 가지고 있고");
    budgetIn.ariaLabel = `보유 ${cur}`;
    showBudget(state.shopBudget);
    styleSel.value = state.shopStyle;
    styleSel.dataset.style = state.shopStyle;
    budgetIn.dataset.cur = cur;
  }

  shopRecCard.replaceChildren(recToggle, el("div", { class: "shop-rec-fold" }, el("div", {}, recForm)));
  syncRecControls();

  function closeShopProduct({ restoreScroll = true } = {}) {
    if (!state.shopSelected && !state.shopItemStack.length && shopDetailWrap.hidden) return;
    state.shopItemSeq++;
    state.shopItemStack = [];
    state.shopSelected = null;
    shopDetailWrap.classList.remove("shop-item-page");
    shopDetailWrap.hidden = true;
    shopListWrap.hidden = false;
    if (restoreScroll) {
      const y = state.shopListScrollY;
      state.shopRow?.focus({ preventScroll: true });
      requestAnimationFrame(() => window.scrollTo({ top: y, behavior: "auto" }));
    }
  }

  function openShopProduct(prod) {
    if (!prod) return;
    if (!shopListWrap.hidden) state.shopListScrollY = window.scrollY || 0;
    const row = shopList.contains(document.activeElement) ? document.activeElement : null; // 줄에서 열었으면 초점을 뒤로가기로, 돌아오면 그 줄로
    state.shopRow = row;
    state.shopItemSeq++;
    state.shopItemStack = [];
    state.shopSelected = prod;
    shopDetailWrap.classList.remove("shop-item-page");
    shopListWrap.hidden = true;
    shopDetailWrap.hidden = false;
    renderShopDetail(prod);
    if (row) shopDetailWrap.querySelector(".shop-back").focus({ preventScroll: true });
    syncRoute();
    recordFeature("shop_product");
    const rect = container.getBoundingClientRect();
    if (rect.top < 0) {
      container.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    }
  }

  // 화면의 뒤로 버튼. 기록으로 돌아가면 applyRoute가 마저 닫는다
  function backFromDetail() {
    if (deps.goUp(shopRoute(state.shopItemStack.length ? state.shopSelected?.id : null, state.shopItemStack.at(-2)))) return;
    popShopItem();
    syncRoute({ replace: true });
  }

  function showShopRoute(item, part) {
    quiet = true;
    if (item !== String(state.shopSelected?.id ?? "")) {
      const found = item && state.shopProducts.find((p) => String(p.id) === item);
      if (found) openShopProduct(found); else closeShopProduct();
    }
    const keyOf = (e) => e.item_id || e.name;
    if (state.shopItemStack.some((e) => keyOf(e) === part) || !part) {
      while (state.shopItemStack.length && keyOf(state.shopItemStack.at(-1)) !== part) popShopItem();
      if (!item && !part) closeShopProduct();
    } else openShopItem(/^\d+$/.test(part) ? { item_id: part } : { name: part });
    quiet = false;
    syncRoute({ replace: true }); // 내려간 상품이면 주소도 목록으로
  }

  function scrollToContainerTop() {
    const rect = container.getBoundingClientRect();
    if (rect.top < 0) {
      container.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    }
  }

  function popShopItem() {
    state.shopItemSeq++;
    if (!state.shopItemStack.length) {
      closeShopProduct();
      return;
    }
    state.shopItemStack.pop();
    if (state.shopItemStack.length) {
      const prev = state.shopItemStack[state.shopItemStack.length - 1];
      shopDetailWrap.classList.add("shop-item-page");
      renderShopItemDetail(prev.data, { loading: !prev.data });
      const y = prev.scrollY || 0;
      requestAnimationFrame(() => window.scrollTo({ top: y, behavior: "auto" }));
    } else if (state.shopSelected) {
      shopDetailWrap.classList.remove("shop-item-page");
      renderShopDetail(state.shopSelected);
      const y = state.shopDetailScrollY || 0;
      requestAnimationFrame(() => window.scrollTo({ top: y, behavior: "auto" }));
    } else {
      closeShopProduct({ restoreScroll: false });
      const y = state.shopDetailScrollY || 0;
      requestAnimationFrame(() => window.scrollTo({ top: y, behavior: "auto" }));
    }
  }

  async function fetchShopItem(sid, sname) {
    const cacheKey = `${sid || ""}\0${sname || ""}`;
    if (shopItemCache.has(cacheKey)) return shopItemCache.get(cacheKey);
    const q = new URLSearchParams();
    if (sid) q.set("item_id", sid);
    if (sname) q.set("name", sname);
    const data = await api("/api/efficiency/shop/item?" + q.toString());
    if (shopItemCache.size >= 40) shopItemCache.delete(shopItemCache.keys().next().value);
    shopItemCache.set(cacheKey, data);
    return data;
  }

  async function openShopItem({ item_id = null, name = null } = {}) {
    const sid = item_id != null && String(item_id).trim() ? String(item_id).trim() : null;
    const sname = name != null && String(name).trim() ? String(name).trim() : null;
    if (!sid && !sname) return;
    if (!state.shopItemStack.length) {
      state.shopDetailScrollY = window.scrollY || 0;
    } else {
      state.shopItemStack[state.shopItemStack.length - 1].scrollY = window.scrollY || 0;
    }
    const cacheKey = `${sid || ""}\0${sname || ""}`;
    const cached = shopItemCache.get(cacheKey);
    const entry = { key: cacheKey, item_id: sid, name: sname || sid, data: cached || null, scrollY: 0 };
    state.shopItemStack.push(entry);
    syncRoute();
    shopDetailWrap.classList.add("shop-item-page");
    shopListWrap.hidden = true;
    shopDetailWrap.hidden = false;
    recordFeature("shop_item");
    if (cached) {
      renderShopItemDetail(cached);
      scrollToContainerTop();
      return;
    }
    const seq = ++state.shopItemSeq;
    renderShopItemDetail({ name: entry.name }, { loading: true });
    scrollToContainerTop();
    try {
      const data = await fetchShopItem(sid, sname);
      if (seq !== state.shopItemSeq) return;
      entry.data = data;
      entry.name = data.name || entry.name;
      renderShopItemDetail(data);
    } catch (e) {
      if (seq !== state.shopItemSeq) return;
      renderShopItemDetail({ name: entry.name }, { error: e.message || "구성품 정보를 불러오지 못했어요." });
    }
  }

  function focusProductRow(prodId) {
    if (prodId == null) return;
    const found = (state.shopProducts || []).find((p) => p.id != null && String(p.id) === String(prodId));
    if (found) openShopProduct(found);
  }

  // 분포 막대 눈금: 0 ~ 평균의 2배라 평균이 늘 한가운데다
  const pos = (v, mean) => `${Math.min(100, Math.max(0, (v / (2 * Math.max(1, mean))) * 100)).toFixed(1)}%`;

  // 기댓값이 0부터 굴러 올라간다 (React Bits Count Up 참고). 다 오른 뒤에만 화면 낭독기가 읽는다
  function countUp(node, to) {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { node.textContent = bpDecimal(to); return; }
    const t0 = performance.now();
    recBody.ariaBusy = "true";
    const tick = (now) => {
      const t = Math.min(1, Math.max(0, now - t0) / 700);
      node.textContent = bpDecimal(to * (1 - (1 - t) ** 4));
      if (t < 1 && node.isConnected) requestAnimationFrame(tick);
      else recBody.ariaBusy = "false";
    };
    node.textContent = bpDecimal(0);
    requestAnimationFrame(tick);
  }

  const backIcon = (to, onclick) => el("button", { type: "button", class: "shop-back", ariaLabel: `뒤로가기: ${to}`, title: to, onclick,
    innerHTML: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>' });
  // 상세 맨 위: 칸 없이 왼쪽에 그림, 오른쪽에 이름과 [이름, 값…] 사실들
  const detailHead = (image, imgClass, title, facts) => el("div", { class: "shop-detail-head" },
    image ? el("img", { src: image, alt: "", class: imgClass, onerror() { this.remove(); } }) : null,
    el("div", {},
      el("h3", { class: "shop-detail-title" }, ...title),
      el("dl", { class: "shop-facts" }, ...facts.filter(Boolean).map(([k, ...v]) => el("div", {}, el("dt", { text: k }), el("dd", {}, ...v))))));

  function distBlock(d, median = null) {
    const [lo, hi] = [d.bottom10_bp, d.top10_bp].map((v) => pos(v, d.expected_bp));
    const bpNum = el("span");
    countUp(bpNum, d.expected_bp);
    return el("div", { class: "shop-rec-dist" },
      el("span", { class: "k", text: "기댓값" }),
      el("strong", { class: "shop-rec-ev" }, bpNum, bpCoin()),
      el("div", { class: "shop-bar", ariaHidden: "true" },
        el("span", { class: "shop-bar-range", style: `left:${lo};width:calc(${hi} - ${lo})` }),
        el("i", { class: "shop-rec-dot" })),
      el("div", { class: "shop-rec-ends" },
        ...[["하위 10%라면", d.bottom10_bp], ...(median == null ? [] : [["중간값", median]]), ["상위 10%라면", d.top10_bp]].map(([k, v]) =>
          el("span", {}, el("span", { class: "k", text: k }), el("strong", {}, bpDecimal(v), bpCoin())))));
  }

  function renderShopRecommend(rec) {
    state.shopRec = rec;
    setGo(true);
    state.shopRecIds = new Set((rec?.picks || []).filter((pk) => pk.id != null).map((pk) => String(pk.id)));
    if (!rec || !rec.picks?.length) {
      recBody.replaceChildren(el("p", { class: "stat shop-rec-empty", text: rec?.note || "추천 가능한 상품이 아직 없어요." }));
      return;
    }

    const cur = rec.currency || curLabelOf();
    const productOf = (pk) => (state.shopProducts || []).find((p) => String(p.id) === String(pk.id));
    const rows = rec.picks.map((pk) => {
      const image = productOf(pk)?.image;
      const row = el("button", { type: "button", class: "shop-rec-pick" },
        image ? el("img", { src: image, alt: "", loading: "lazy", onerror() { this.style.visibility = "hidden"; } }) : el("span"),
        el("span", { class: "pk-name", text: pk.name }),
        el("span", { class: "pk-qty", text: `${pk.qty}개` }),
        el("span", { class: "pk-price" }, ...priceNodes(pk.total_price, pk.currency)),
        el("strong", { class: "pk-bp" }, bpDecimal(pk.total_expected_bp), bpCoin()));
      row.addEventListener("click", () => focusProductRow(pk.id));
      return row;
    });

    recBody.replaceChildren(el("div", { class: "shop-rec-result" },
      el("div", { class: "shop-rec-sum" },
        el("span", {}, el("span", { class: "k", text: "예상 사용" }), el("strong", {}, ...priceNodes(rec.total_cost, cur))),
        el("span", {}, el("span", { class: "k", text: "효율 점수" }), el("strong", {}, effScore(rec.expected_eff, cur), effCoin()))),
      ...rows,
      distBlock(rec)),
      ...(rec.picks.some((pk) => canOpen(productOf(pk))) ? [el("button", { type: "button", class: "shop-rec-go", text: "추천 상품 까보기", onclick() {
        startUnbox(this, {
          title: `${rec.budget.toLocaleString()} ${cur} 추천 조합`, expected: rec.expected_bp, brief: true, onDone: () => recordFeature("shop_sim"),
          // 상품 하나를 구성품 묶음으로 보고, 산 개수만큼 한꺼번에 깐다
          rows: rec.picks.map((pk) => ({ name: pk.name, qty: pk.qty, status: pk.coverage, drillable: true, item: { category_kind: "bundle", components: (productOf(pk)?.components || []).map((c) => ({ ...c, bp: c.total_expected_bp })) } })),
        });
      } })] : []),
      ...(rec.note ? [el("p", { class: "stat shop-rec-note", text: rec.note })] : []));
  }

  async function loadShopRecommend() {
    const seq = ++state.shopRecSeq;
    const budget = Math.max(1, Math.round(Number(state.shopBudget) || 1));
    recBody.replaceChildren(el("div", { class: "rec-loading" }, el("div", { class: "logo-loader", role: "status", ariaLabel: "추천 조합 계산 중" })));
    setGo(false);
    try {
      const q = new URLSearchParams({
        budget: String(budget),
        category: state.shopCategory,
        style: state.shopStyle,
      });
      const rec = await api("/api/efficiency/shop/recommend?" + q.toString());
      if (seq !== state.shopRecSeq) return;
      renderShopRecommend(rec);
    } catch (e) {
      if (seq !== state.shopRecSeq) return;
      recBody.replaceChildren(el("p", { class: "error shop-rec-empty", text: e.message }));
    }
  }

  function renderShopFilterBar() {
    const d = state.shopMeta;
    const dateTxt = shortDate(d?.updated_at);
    shopMetaFoot.replaceChildren(...[
      dateTxt ? el("span", { class: "stat", text: `${dateTxt} 기준` }) : null,
      d?.prob_url ? el("a", { class: "shop-meta-link", href: d.prob_url, target: "_blank", rel: "noopener noreferrer", text: "확률표 ↗" }) : null,
    ].filter(Boolean));

    riskSel.value = state.shopRisk;
  }

  // 스페셜 상점 표의 상품 칸: 그림과 이름
  const spItemCell = (image, ...name) => el("td", { class: "col-item" },
    el("div", { class: "shop-cell-item" },
      image ? el("img", { src: image, alt: "", class: "shop-comp-img", loading: "lazy", onerror() { this.style.visibility = "hidden"; } }) : null,
      el("div", { class: "shop-name-inline" }, ...name)));

  let spSeg = null;
  let spSegKey = "";
  let spWrap = null;
  let spBody = null;
  let spMetaLinkSlot = null;

  function renderSpecialShopBody(shops) {
    const active = shops.find((s) => s.id === state.shopSpecialId) || shops[0];
    if (!active || !spBody) return;
    state.shopSpecialId = active.id;

    const tickets = active.tickets || [];
    const [, endMonth, endDay] = String(active.exchange_end || "").split("-").map(Number);
    spMetaLinkSlot.replaceChildren(
      ...(tickets.length ? [] : [el("span", { class: "stat", text: `참여권 판매는 끝났어요.${endDay ? ` 남은 ${active.exchange_unit} 교환은 ${endMonth}월 ${endDay}일까지예요.` : ""}` })]),
      active.url
        ? el("a", { class: "shop-meta-link", href: active.url, target: "_blank", rel: "noopener noreferrer", text: `${active.event_name} ↗` })
        : el("span", { class: "stat", text: active.event_name }),
    );

    const ticketRows = tickets.map((tk) => {
      const hasDist = ["exact", "partial"].includes(tk.coverage) && tk.risk;
      const lim = String(tk.limit || "").match(/(계정|월|주|일)\s*(\d+회)/);
      const limTxt = lim ? (lim[1] === "계정" ? ` · 계정당 ${lim[2]}` : ` · ${lim[1]} ${lim[2]}`) : "";
      const synthId = `sp:${active.id}:${tk.id}`;
      const synthProd = (state.shopProducts || []).find((p) => String(p.id) === synthId);
      const tr = el("tr", {
        class: `shop-row cov-${tk.coverage || "exact"}${synthProd ? "" : " is-static"}`,
        ...(synthProd ? { tabIndex: 0, role: "button", ariaLabel: `${tk.name} 상세 보기` } : {}),
      },
        spItemCell(active.image,
          el("strong", { class: "shop-row-name", text: tk.name }), " ",
          riskBadge(tk),
          tk.best_eff ? " " : null,
          tk.best_eff ? el("span", { class: "shop-in-rec", text: "최고 효율" }) : null,
          limTxt ? el("span", { class: "stat shop-sp-lim", text: limTxt }) : null,
          el("span", { class: "shop-price-inline" }, ...priceNodes(tk.price, tk.currency))),
        el("td", { class: "col-price" }, ...priceNodes(tk.price, tk.currency)),
        el("td", { class: "col-bp" }, hasDist ? el("strong", { class: "shop-main-val" }, bpDecimal(tk.expected_bp), bpCoin()) : el("span", { class: "shop-main-val muted", text: "-" })),
        hasDist
          ? el("td", { class: "col-eff" }, el("span", { class: "shop-eff-num", text: effScore(tk.expected_eff, tk.currency) }), effCoin())
          : el("td", { class: "col-eff" }, el("span", { class: "shop-main-val muted", text: "-" })));
      if (synthProd) {
        tr.addEventListener("click", () => openShopProduct(synthProd));
        tr.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openShopProduct(synthProd); }
        });
      }
      return tr;
    });

    const ticketTable = el("div", { class: "shop-table-wrap" },
      el("table", { class: "shop-table" },
        el("thead", {},
          el("tr", {},
            el("th", { scope: "col", class: "col-item", text: "상품" }),
            el("th", { scope: "col", class: "col-price", text: "가격" }),
            el("th", { scope: "col", class: "col-bp", text: "기댓값" }),
            el("th", { scope: "col", class: "col-eff", text: "효율 점수" }))),
        el("tbody", {}, ...ticketRows)));

    const bonusTxt = active.bonus_expected_bp > 0
      ? `1회 기댓값 ${bpDecimal(active.unit_expected_bp)} (기본 ${bpDecimal(active.base_expected_bp)} + 보너스 ${bpDecimal(active.bonus_expected_bp)} · 선택 등급은 최고 기댓값 기준)`
      : `1회 기댓값 ${bpDecimal(active.unit_expected_bp)} · 선택 등급은 최고 기댓값 기준`;
    const ticketSec = tickets.length
      ? el("div", { class: "shop-sp-sec" }, ticketTable, el("p", { class: "stat shop-sp-note", text: bonusTxt }))
      : null;

    const tierRows = [];
    for (const t of active.tiers || []) {
      const gCls = `shop-sp-grade g-${String(t.grade || "").toLowerCase()}`;
      const tierPct = `${((Number(t.prob) || 0) * 100).toFixed(1)}%`;
      const opts = t.options || [];
      opts.forEach((opt, idx) => {
        const isCont = idx > 0;
        const subTxt = t.mode === "split" && opts.length > 1 && opt.slots ? `${opt.slots}칸` : tierPct;
        const bpNode = opt.status === "non_bp"
          ? el("span", { class: "shop-main-val muted", text: "BP 아님" })
          : opt.status === "prob_needed"
            ? el("span", { class: "shop-main-val muted", text: "확률 준비 중" })
            : el("strong", { class: "shop-main-val" }, bpDecimal(opt.expected_bp), bpCoin());
        const tr = el("tr", {
          class: `shop-row${opt.drillable ? "" : " is-static"}${isCont ? " is-cont" : ""}`,
          ...(opt.drillable ? { tabIndex: 0, role: "button", ariaLabel: `${opt.name} 상세 보기` } : {}),
        },
          el("td", { class: "col-grade" },
            isCont && t.mode === "choice"
              ? el("div", { class: "shop-sp-grade-cell" }, el("span", { class: "stat", text: "택 1" }))
              : el("div", { class: "shop-sp-grade-cell" },
                  el("span", { class: gCls, text: t.grade }),
                  el("span", { class: "stat", text: subTxt }))),
          spItemCell(opt.image,
            el("strong", { class: "shop-row-name", text: opt.name }),
            opt.recommended ? " " : null,
            opt.recommended ? el("span", { class: "shop-in-rec", text: "추천" }) : null,
            t.mode === "choice" && !opt.recommended ? el("span", { class: "stat shop-sp-lim", text: " · 선택" }) : null),
          el("td", { class: "col-bp" }, bpNode));
        if (opt.drillable) {
          tr.addEventListener("click", () => openShopItem({ item_id: opt.item_id, name: opt.item_name }));
          tr.addEventListener("keydown", (e) => {
            if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openShopItem({ item_id: opt.item_id, name: opt.item_name }); }
          });
        }
        tierRows.push(tr);
      });
    }
    const tierSec = tierRows.length
      ? el("div", { class: "shop-sp-sec" },
          el("div", { class: "shop-sp-sec-head" },
            el("h4", { text: "등급별 보상" }),
            el("span", { class: "stat", text: `${active.board_size}칸 기준` })),
          el("div", { class: "shop-table-wrap" },
            el("table", { class: "shop-table shop-sp-tier-table" },
              el("thead", {},
                el("tr", {},
                  el("th", { scope: "col", class: "col-grade", text: "등급" }),
                  el("th", { scope: "col", class: "col-item", text: "보상" }),
                  el("th", { scope: "col", class: "col-bp", text: "기댓값" }))),
              el("tbody", {}, ...tierRows))))
      : null;

    const exchanges = active.exchanges || [];
    const unit = active.exchange_unit || "코인";
    const exRows = exchanges.map((ex) => {
      const hasVal = ex.status !== "non_bp" && ex.status !== "prob_needed" && ex.expected_bp > 0;
      const bpNode = ex.status === "non_bp"
        ? el("span", { class: "shop-main-val muted", text: "BP 아님" })
        : ex.status === "prob_needed"
          ? el("span", { class: "shop-main-val muted", text: "-" })
          : el("strong", { class: "shop-main-val" }, bpDecimal(ex.expected_bp), bpCoin());
      const effNode = hasVal
        ? el("td", { class: "col-eff" }, el("span", { class: "shop-eff-num", text: bpDecimal(ex.bp_per_coin) }), bpCoin())
        : el("td", { class: "col-eff" }, el("span", { class: "shop-main-val muted", text: "-" }));
      const tr = el("tr", {
        class: `shop-row${ex.drillable ? "" : " is-static"}`,
        ...(ex.drillable ? { tabIndex: 0, role: "button", ariaLabel: `${ex.name} 상세 보기` } : {}),
      },
        spItemCell(ex.image,
          el("strong", { class: "shop-row-name", text: ex.name }),
          ex.best ? " " : null,
          ex.best ? el("span", { class: "shop-in-rec", text: "최고 효율" }) : null,
          ex.limit ? el("span", { class: "stat shop-sp-lim", text: ` · ${ex.limit}` }) : null,
          el("span", { class: "shop-price-inline", text: `${ex.cost}${unit}` })),
        el("td", { class: "col-price", text: `${ex.cost}${unit}` }),
        el("td", { class: "col-bp" }, bpNode),
        effNode);
      if (ex.drillable) {
        tr.addEventListener("click", () => openShopItem({ item_id: ex.item_id, name: ex.item_name }));
        tr.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openShopItem({ item_id: ex.item_id, name: ex.item_name }); }
        });
      }
      return tr;
    });
    const exSec = exRows.length
      ? el("div", { class: "shop-sp-sec" },
          el("div", { class: "shop-sp-sec-head" },
            el("h4", { text: active.exchange_label || "코인 교환소" }),
            el("span", { class: "stat", text: `${unit}당 효율 순` })),
          el("div", { class: "shop-table-wrap" },
            el("table", { class: "shop-table shop-sp-ex-table", style: `--sp-unit: "${unit}당 "` },
              el("thead", {},
                el("tr", {},
                  el("th", { scope: "col", class: "col-item", text: "보상" }),
                  el("th", { scope: "col", class: "col-price", text: unit }),
                  el("th", { scope: "col", class: "col-bp", text: "기댓값" }),
                  el("th", { scope: "col", class: "col-eff", text: `${unit}당` }))),
              el("tbody", {}, ...exRows))))
      : null;

    spBody.replaceChildren(...[ticketSec, tierSec, exSec].filter(Boolean));
  }

  function renderSpecialShopView(shops) {
    shopFilterBar.hidden = true;
    const active = shops.find((s) => s.id === state.shopSpecialId) || shops[0];
    if (!active) return;
    state.shopSpecialId = active.id;

    const segKey = shops.map((s) => `${s.id}:${s.tab_label}`).join("|");
    if (!spWrap || spSegKey !== segKey) {
      spSegKey = segKey;
      spSeg = shops.length > 1
        ? rubberSegment({
            ariaLabel: "스페셜 게임 종류",
            value: state.shopSpecialId,
            items: shops.map((s) => ({ value: s.id, label: s.tab_label })),
            onChange: (v) => {
              if (state.shopSpecialId === v) return;
              state.shopSpecialId = v;
              renderSpecialShopBody(state.shopMeta?.special_shops || shops);
            },
          })
        : null;
      spMetaLinkSlot = el("div", { class: "shop-sp-meta" });
      spBody = el("div", { class: "shop-sp-body" });
      spWrap = el("div", { class: "shop-sp-wrap" },
        el("div", { class: "shop-sp-bar" }, spSeg, spMetaLinkSlot),
        spBody);
    } else if (spSeg) {
      spSeg.set(state.shopSpecialId);
    }

    renderSpecialShopBody(shops);
    if (shopList.firstElementChild !== spWrap) shopList.replaceChildren(spWrap);
  }

  function renderShopList() {
    const d = state.shopMeta;
    const allProds = state.shopProducts || [];
    renderShopFilterBar();

    shopRecCard.hidden = state.shopCategory === "special" && !allProds.length; // 판매가 끝나 교환소만 남았으면 추천할 상품이 없다
    if (state.shopCategory === "special" && d?.special_shops?.length) {
      renderSpecialShopView(d.special_shops);
      return;
    }
    shopFilterBar.hidden = false;

    if (!allProds.length) {
      shopList.replaceChildren(el("div", { class: "shop-empty" },
        el("strong", { text: "상점 정보를 준비하고 있어요" }),
        el("p", { class: "stat", text: d?.note || "조건에 맞는 상품이 없어요." })));
      return;
    }

    let prods = state.shopRisk === "all"
      ? allProds
      : allProds.filter((p) => p.risk === state.shopRisk || shopKind(p) === state.shopRisk);
    const priceDir = { price_desc: -1, price_asc: 1 }[state.shopPriceSort];
    if (priceDir) prods = [...prods].sort((a, b) => priceDir * (Number(a.price || 0) - Number(b.price || 0)));

    if (!prods.length) {
      shopList.replaceChildren(el("p", { class: "stat shop-rec-empty", text: `'${RISK_LABELS[state.shopRisk] || KIND_LABELS[state.shopRisk]}' 유형 상품이 없어요.` }));
      return;
    }

    const rows = prods.map((p) => {
      const cov = p.coverage || "exact";
      const hasDist = (cov === "exact" || cov === "partial") && p.risk;
      const bpCell = hasDist
        ? el("td", { class: "col-bp" }, el("strong", { class: "shop-main-val" }, bpDecimal(p.expected_bp), bpCoin()))
        : el("td", { class: "col-bp" }, el("span", { class: "shop-main-val muted", text: "-" }));

      const effCell = hasDist
        ? el("td", { class: "col-eff" }, el("span", { class: "shop-eff-num", text: effScore(p.expected_eff, p.currency) }), effCoin())
        : el("td", { class: "col-eff" }, el("span", { class: "shop-main-val muted", text: "-" }));

      const tr = el("tr", {
        class: `shop-row cov-${cov}`,
        "data-product-id": p.id != null ? String(p.id) : "",
        tabIndex: 0,
        role: "button",
        ariaLabel: `${p.name} 상세 보기`,
      },
        el("td", { class: "col-item" },
          el("div", { class: "shop-cell-item" },
            p.image ? el("img", { src: p.image, alt: "", class: "shop-thumb", loading: "lazy", onerror() { this.remove(); } }) : null,
            el("div", { class: "shop-name-inline" },
              el("strong", { class: "shop-row-name", text: p.name }), " ",
              riskBadge(p), cov === "partial" ? el("span", { class: "shop-badge partial", text: "일부만 계산", title: "값을 모르는 구성품은 빼고 계산했어요." }) : null,
              el("span", { class: "shop-price-inline" }, ...priceNodes(p.price, p.currency))))),
        el("td", { class: "col-price" }, ...priceNodes(p.price, p.currency)),
        bpCell,
        effCell);
      tr.addEventListener("click", () => openShopProduct(p));
      tr.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openShopProduct(p);
        }
      });
      return tr;
    });

    const table = el("table", { class: "shop-table" },
      el("thead", {},
        el("tr", {},
          el("th", { scope: "col", class: "col-item", text: "상품" }),
          el("th", { scope: "col", class: "col-price", text: "가격" }),
          el("th", { scope: "col", class: "col-bp", text: "기댓값" }),
          el("th", { scope: "col", class: "col-eff", text: "효율 점수" }))),
      el("tbody", {}, ...rows));
    shopList.replaceChildren(el("div", { class: "shop-table-wrap" }, table));
  }

  function renderShopDetail(p) {
    const cov = p.coverage || "exact";
    const hasDist = (cov === "exact" || cov === "partial") && p.risk;
    const inRec = p.id != null && state.shopRecIds.has(String(p.id));
    const probUrl = state.shopMeta?.prob_url || null;

    const limit = String(p.limit || "").match(/(계정|월|주|일)\s*(\d+회)/);
    const until = shortPeriod(p.period);
    const head = detailHead(p.image, "shop-detail-thumb", [p.name, inRec ? " " : null, inRec ? el("span", { class: "shop-in-rec", text: "추천" }) : null], [
      [hasDist ? "성향" : "상태", riskBadge(p)],
      ["가격", ...priceNodes(p.price, p.currency)],
      hasDist ? ["효율 점수", effScore(p.expected_eff, p.currency), effCoin()] : null,
      limit ? ["구매 제한", limit[1] === "계정" ? `계정당 ${limit[2]}` : `${limit[1]} ${limit[2]}`] : null,
      until ? ["판매 기간", until] : null,
    ]);

    const hero = hasDist ? el("section", { class: "shop-detail-section shop-rec-result" }, distBlock(p, p.median_bp)) : null;

    const compAmount = (c) => (c.status === "exact" || c.status === "partial"
      ? el("strong", {}, bpDecimal(c.total_expected_bp), bpCoin(), c.status === "partial" ? " (일부)" : null)
      : el("span", { class: "stat", text: { no_price_data: "시세 없음", non_bp: "BP 아님" }[c.status] || "확률 준비 중" }));

    const compsList = p.components || [];
    const compsSection = el("section", { class: "shop-detail-section" },
      el("h4", { text: `구성품 (${compsList.length}종)` }),
      compsList.length
        ? el("div", { class: "shop-detail-comps" },
            ...compsList.map((c) => {
              const subList = c.sub_items || [];
              if (c.drillable) {
                const btn = el("button", { type: "button", class: "shop-detail-comp is-clickable" }, ...compBody(c, compsList,
                  el("div", { class: "shop-comp-row" },
                    el("span", { class: "shop-comp-name", text: `${c.name} ×${c.qty}` }),
                    el("span", { class: "shop-comp-val-wrap" }, compAmount(c), el("span", { class: "shop-comp-chev", ariaHidden: "true", text: "›" }))),
                  c.qty > 1 && c.status === "exact"
                    ? el("div", { class: "stat shop-comp-unit", text: `개당 ${bpDecimal(c.unit_expected_bp)}` })
                    : subList.length
                      ? el("div", { class: "stat shop-comp-unit", text: `안에 든 것 ${subList.length}종 · 눌러서 확률 보기` })
                      : null));
                btn.addEventListener("click", () => openShopItem({ item_id: c.item_id, name: c.name }));
                return btn;
              }
              const subNode = subList.length >= 4
                ? el("details", { class: "shop-sub-fold" },
                    el("summary", { text: `안에 든 것 ${subList.length}종 보기` }),
                    el("div", { class: "shop-sub-items" }, ...subList.map((si) => el("span", { text: `· ${si}` }))))
                : subList.length
                  ? el("div", { class: "shop-sub-items" }, ...subList.map((si) => el("span", { text: `· ${si}` })))
                  : null;
              return el("div", { class: "shop-detail-comp" }, ...compBody(c, compsList,
                el("div", { class: "shop-comp-row" },
                  el("span", { class: "shop-comp-name", text: `${c.name} ×${c.qty}` }),
                  compAmount(c)),
                c.qty > 1 && c.status === "exact"
                  ? el("div", { class: "stat shop-comp-unit", text: `개당 ${bpDecimal(c.unit_expected_bp)}` })
                  : null,
                subNode));
            }))
        : el("p", { class: "stat", text: "등록된 구성품 정보가 없어요." }));

    const statusNote = cov === "partial"
      ? ((p.unresolved_count || 0) === 0
        ? "BP로 바꿀 수 없는 구성품은 빼고 계산했어요."
        : `확률이 아직 안 나온 구성품 ${p.unresolved_count}종은 빼고 계산했어요.`)
      : cov === "pending_prob"
        ? "확률이 아직 안 나와서 기대 BP를 계산할 수 없어요."
        : cov === "non_bp"
          ? "이벤트 재화처럼 BP로 바꿀 수 없는 상품이에요."
          : null;

    const manualCurrencies = Array.isArray(p.manual_currencies) ? p.manual_currencies : [];
    const manualNote = manualCurrencies.length
      ? `이벤트 재화 1개 값: ${manualCurrencies.map((m) => `${m.name} ${m.bp_text}${m.note ? ` · ${m.note}` : ""}`).join(", ")}`
      : null;

    const foot = el("div", { class: "shop-detail-foot" },
      statusNote ? el("p", { class: "stat shop-detail-status", text: statusNote }) : null,
      manualNote ? el("p", { class: "stat shop-detail-status", text: manualNote }) : null,
      el("div", { class: "shop-links" },
        p.url ? el("a", { href: p.url, onclick: () => recordFeature("shop_external"), target: "_blank", rel: "noopener noreferrer", text: "웹상점 ↗" }) : null,
        probUrl ? el("a", { href: probUrl, target: "_blank", rel: "noopener noreferrer", text: "공식 확률표 ↗" }) : null));

    shopDetailWrap.replaceChildren(...[el("div", { class: "shop-detail-top" }, backIcon("목록", backFromDetail)), head, hero, createSimulatorSection(p), compsSection, foot].filter(Boolean));
  }

  // 시뮬레이터 뽑기: 확률표대로 하나씩. tierOf는 연출 등급
  // 선수 카드는 상위 10% 무지개·상위 1% 번개, 상자는 1등 상품만 번개, BP 카드는 비싼 결과부터 합쳐 10%까지 금빛(적어도 가장 비싼 하나)
  function makeDraw(item) {
    const isCardPack = item.category_kind === "card_pack";
    const pool = isCardPack
      ? (item.players || []).filter((pl) => pl.p > 0)
      : (item.outcomes || []).filter((o) => o.prob > 0);
    const chance = (entry) => Number(isCardPack ? entry.p : entry.prob) || 0;
    const cum = [];
    let acc = 0;
    for (const entry of pool) {
      acc += chance(entry);
      cum.push(acc);
    }
    const pickOne = () => {
      const r = Math.random() * cum[cum.length - 1];
      let lo = 0;
      let hi = cum.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cum[mid] < r) lo = mid + 1;
        else hi = mid;
      }
      return { idx: lo, entry: pool[lo] };
    };
    const dear = [...pool].sort((a, b) => b.bp - a.bp);
    let sum = 0;
    let tierOf;
    if (isCardPack) {
      const boltCut = dear.find((pl) => (sum += pl.p) >= acc * .01)?.bp ?? Infinity;
      const top10 = Number(item.top10_bp) || 0;
      tierOf = (pl) => (pl.bp >= boltCut ? "bolt" : pl.bp >= top10 ? "rainbow" : null);
    } else if (item.category_kind === "box") {
      tierOf = (o) => (o.bp === dear[0].bp ? "bolt" : null);
    } else {
      const gold = new Set(dear.filter((o, i) => (sum += chance(o)) <= acc * .1 || i === 0));
      tierOf = (o) => (gold.has(o) ? "gold" : null);
    }
    // 같은 개수를 열었을 때 합이 이만큼 이상 나올 확률: 내 합을 잘게(종류가 적으면 20만, 많으면 2만, 여러 장이면 5천 칸) 나눠 모든 경우를 더한다. 내 합을 넘은 것은 맨 끝 칸에 모은다
    const topShare = (entries) => {
      const bp = (entry) => Number(entry.bp) || 0, sum = entries.reduce((t, entry) => t + bp(entry), 0);
      if (!sum) return 1;
      const cells = pool.length <= 50 ? 200000 : entries.length <= 3 ? 20000 : 5000, at = (entry) => Math.round(bp(entry) / sum * cells), mine = cells - Math.ceil(entries.length / 2); // 반올림 차이만큼 낮춰 같은 합을 놓치지 않는다
      const odds = new Map(); // 같은 칸에 드는 것끼리 합쳐 둔다
      for (const o of pool) { const k = Math.min(mine, at(o)); odds.set(k, (odds.get(k) || 0) + chance(o) / acc); }
      let dist = new Float64Array(mine + 1); dist[0] = 1;
      for (const _ of entries) {
        const next = new Float64Array(mine + 1);
        dist.forEach((p, v) => { if (p) for (const [k, q] of odds) next[Math.min(mine, v + k)] += p * q; });
        dist = next;
      }
      return dist[mine];
    };
    const rankOf = ({ bp }) => 1 + pool.filter((o) => o.bp > bp).length; // 기댓값순으로 몇 등인지
    return { pool, pickOne, tierOf, topShare, pick: (n) => Array.from({ length: n }, pickOne).map((p) => ({ ...p, tier: tierOf(p.entry), rank: rankOf(p.entry) })) };
  }

  const openCards = async (item, n, extra) => {
    const { openCardPack } = await import("/static/card-pack.js"), { pick, topShare } = makeDraw(item);
    openCardPack({ el, n, seasonImgs: item.season_imgs || {}, expected: Number(item.expected_bp) || 0, formatBp: bpDecimal, bpCoin, pick, rank: topShare, ...extra });
  };

  const canOpen = (p) => (p?.components || []).some((c) => c.drillable && ["exact", "partial"].includes(c.status));
  // 처음부터 끝까지 까보기 (unbox.js). 구성품 정보를 받아 오는 동안 버튼을 잠근다
  const startUnbox = async (btn, opts) => {
    const text = (btn.dataset.text ||= btn.textContent);
    btn.disabled = true; btn.textContent = "준비하는 중";
    try {
      await (await import("/static/unbox.js")).openUnbox({ el, makeDraw, formatBp: bpDecimal, bpCoin, gradeChip, ...opts, load: async (c) => {
        const item = c.item || await fetchShopItem(c.item_id, c.name);
        if (!btn.getClientRects().length) throw new Error("화면을 떠남"); // 받는 사이에 다른 화면으로 갔으면 창을 띄우지 않는다
        return item;
      } });
      btn.textContent = text;
      document.querySelector("dialog.cpk")?.addEventListener("close", () => btn.focus({ preventScroll: true })); // 잠근 버튼에는 초점이 저절로 돌아오지 않는다
    } catch { btn.textContent = "다시 시도"; }
    btn.disabled = false;
  };

  // 1개 개봉: 상자와 패키지(와 묶음)는 처음부터 끝까지 이어서 까고 영수증을 낸다 (unbox.js). 10개 개봉은 상자·팩·BP 카드에만
  function createSimulatorSection(item) {
    const isCardPack = item.category_kind === "card_pack";
    const seasonImgs = item.season_imgs || {};
    const { pool, tierOf, topShare, pick } = makeDraw(item);
    const isBox = item.category_kind === "box", isSlot = item.category_kind === "bp_pack", isKit = !isCardPack && !isBox && !isSlot; // isKit: 패키지와 묶음
    if (isKit ? !canOpen(item) : pool.length < 2) return null;

    const expectedUnit = Number(item.expected_bp) || 0;
    const jackpotCut = isCardPack ? Number(item.top10_bp) || 0 : Math.max(Number(item.top10_bp) || 0, expectedUnit * 1.5);
    const tiled = isBox && pool.some((o) => o.image); // 상자: 결과를 그림 옆에 이름·기댓값으로
    const stageFile = isCardPack ? "card-pack" : isSlot ? "bp-slot" : "unbox";
    import(`/static/${stageFile}.js`).catch(() => {}); // 누르기 전에 미리 받아 둔다
    let shelved = 0; // 최근 카드 줄에 반영한 개봉 수
    const sim = { opens: 0, totalBp: 0, bestBp: 0, bestName: "", history: [], counts: new Map() };

    const kpiOpens = el("strong", { text: "0회" });
    const kpiTotal = el("strong", { text: "0" });
    const kpiAvg = el("strong", { text: "-" });
    const kpiAvgSub = el("span", { class: "shop-sim-delta" });
    const kpiBest = el("strong", { text: "-" });
    const latestEl = isCardPack ? el("ul", { class: "shop-sim-shelf", ariaLabel: "최근에 나온 카드" }) : el("div", { class: `shop-sim-latest${tiled ? " is-tiles" : ""}` });
    const logSummary = el("summary", { text: "누적 결과 (0회)" });
    const logCountsEl = el("div", { class: "shop-sim-counts" });
    const logListEl = el("div", { class: "shop-sim-log-list" });
    const logBox = el("details", { class: "shop-sim-log", hidden: true }, logSummary, logCountsEl, logListEl);

    const renderPullRow = (entry, isJackpot, clickable = false, tile = false) => {
      const bp = Number(entry.bp) || 0;
      const cls = `shop-sim-pull${isJackpot ? " is-jackpot" : ""}${clickable ? " is-clickable" : ""}`;
      const left = isCardPack
        ? el("span", { class: "shop-sim-pull-name" },
            seasonImgs[entry.sc] ? el("img", { src: seasonImgs[entry.sc], alt: entry.sc || "", class: "pick-ss", onerror() { this.remove(); } }) : null,
            gradeChip(entry.g),
            el("span", { class: "shop-sim-nm", text: entry.name }),
            entry.ovr != null ? el("span", { class: "stat", text: String(entry.ovr) }) : null)
        : el("span", { class: "shop-sim-pull-name" },
            el("span", { class: "shop-sim-nm", text: entry.qty && entry.qty !== 1 ? `${entry.name} ×${entry.qty}` : entry.name }));
      const right = entry.status === "non_bp"
        ? el("span", { class: "stat", text: "BP 아님" })
        : el("strong", { class: "shop-sim-pull-bp" }, bpDecimal(bp), bpCoin(), clickable ? el("span", { class: "shop-comp-chev", ariaHidden: "true", text: "›" }) : null);
      const body = tile ? compBody(entry, pool, left, right) : [left, right];
      if (clickable) {
        const b = el("button", { type: "button", class: cls }, ...body);
        b.addEventListener("click", () => openShopItem({ item_id: entry.item_id, name: entry.name }));
        return b;
      }
      return el("div", { class: cls }, ...body);
    };

    const updateView = (batch) => {
      kpiOpens.textContent = `${sim.opens.toLocaleString()}회`;
      kpiTotal.replaceChildren(...(sim.opens ? [bpDecimal(sim.totalBp), bpCoin()] : ["0"]));
      if (sim.opens > 0) {
        const avg = sim.totalBp / sim.opens;
        kpiAvg.replaceChildren(bpDecimal(avg), bpCoin());
        if (expectedUnit > 0) {
          const pct = ((avg - expectedUnit) / expectedUnit) * 100;
          kpiAvgSub.textContent = `평균 대비 ${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`;
          kpiAvgSub.className = `shop-sim-delta ${pct >= 0 ? "pos" : "neg"}`;
        } else {
          kpiAvgSub.textContent = "";
        }
        kpiBest.replaceChildren(bpDecimal(sim.bestBp), bpCoin());
        kpiBest.title = sim.bestName;
      } else {
        kpiAvg.textContent = "-";
        kpiAvgSub.textContent = "";
        kpiAvgSub.className = "shop-sim-delta";
        kpiBest.textContent = "-";
        kpiBest.title = "";
      }

      if (isCardPack) {
        latestEl.hidden = !shelved; // 최근 카드 줄은 카드깡 창을 닫을 때 세운다
      } else if (batch.length) {
        latestEl.replaceChildren(...batch.map((entry) => {
          const bp = Number(entry.bp) || 0;
          const isJackpot = jackpotCut > 0 && bp >= jackpotCut;
          const canClick = !isCardPack && Boolean(entry.drillable);
          return renderPullRow(entry, isJackpot, canClick, tiled);
        }));
      } else {
        latestEl.replaceChildren(el("p", { class: "stat shop-sim-empty", text: "버튼을 눌러 개봉 결과를 확인해 보세요." }));
      }

      logBox.hidden = sim.opens === 0;
      logSummary.textContent = `누적 결과 (최근 ${sim.history.length}회 / 총 ${sim.opens.toLocaleString()}회)`;
      if (!isCardPack && sim.counts.size) {
        const ordered = [...sim.counts.entries()].sort((a, b) => b[1] - a[1]);
        logCountsEl.replaceChildren(...ordered.map(([idx, cnt]) => {
          const o = pool[idx];
          const pct = sim.opens > 0 ? (cnt / sim.opens) * 100 : 0;
          return el("div", { class: "shop-sim-count-row" },
            el("span", { class: "shop-sim-count-name", text: o.qty && o.qty !== 1 ? `${o.name} ×${o.qty}` : o.name }),
            el("span", { class: "shop-sim-count-val", text: `${cnt}회 (${pct.toFixed(1)}%)` }));
        }));
      } else {
        logCountsEl.replaceChildren();
      }
      logListEl.replaceChildren(...sim.history.map((entry) => {
        const bp = Number(entry.bp) || 0;
        return renderPullRow(entry, jackpotCut > 0 && bp >= jackpotCut, false);
      }));
    };

    const record = (pulls) => {
      const batch = [];
      for (const { idx, entry } of pulls) {
        const bp = Number(entry.bp) || 0;
        sim.opens += 1;
        sim.totalBp += bp;
        if (bp >= sim.bestBp) {
          sim.bestBp = bp;
          sim.bestName = entry.name || "";
        }
        if (!isKit) sim.counts.set(idx, (sim.counts.get(idx) || 0) + 1);
        sim.history.unshift(entry);
        batch.push(entry);
      }
      if (sim.history.length > 50) sim.history.length = 50;
      recordFeature("shop_sim");
      updateView(batch);
    };
    const unbox = () => startUnbox(btn1, {
      title: item.category_kind ? null : item.name, expected: expectedUnit,
      rows: item.category_kind ? [{ item, name: item.name, status: item.status, drillable: true }] : item.components, // 상자·묶음은 그것 하나, 패키지는 구성품들
      // 끝까지 깐 것만, 실제로 얻은 BP로 남긴다. first: 상자에서 처음 나온 것
      onDone: (total, first) => record([isKit ? { entry: { name: `${sim.opens + 1}회차`, bp: total } } : { idx: pool.indexOf(first), entry: { ...first, bp: total } }]),
    });
    const open = async (n) => {
      if (isCardPack) {
        const { standCards } = await import("/static/card-pack.js");
        openCards(item, n, {
          commit: record,
          onClose() {
            if (sim.opens === shelved) return;
            latestEl.hidden = false;
            standCards({ el, host: latestEl, cards: sim.history.slice(0, 10).reverse().map((entry) => ({ entry, tier: tierOf(entry) })), fresh: sim.opens - shelved, seasonImgs, formatBp: bpDecimal });
            shelved = sim.opens;
          },
        });
        return;
      }
      const common = { el, n, pick, commit: record, formatBp: bpDecimal, bpCoin };
      if (isSlot) { (await import("/static/bp-slot.js")).openBpSlot({ ...common, expected: expectedUnit }); return; }
      (await import("/static/capsule.js")).openCapsules({
        ...common, topShare,
        // 선수팩이 나오면 이어서 깐다 (이 상자의 누적 결과에는 넣지 않는다)
        packOf: (entry) => (entry.drillable && ["rank_pack", "player_pack", "player_table"].includes(entry.kind)
          ? async () => openCards(await fetchShopItem(null, entry.name), entry.qty || 1) : null),
      });
    };

    const btn1 = el("button", { type: "button", class: "shop-sim-btn primary", text: "1개 개봉" });
    const btn10 = el("button", { type: "button", class: "shop-sim-btn", text: "10개 개봉" });
    const btnReset = el("button", { type: "button", class: "shop-sim-btn ghost", ariaLabel: "초기화", title: "초기화", innerHTML: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>' });
    btn1.addEventListener("click", () => (isBox || isKit ? unbox() : open(1)));
    btn10.addEventListener("click", () => open(10));
    btnReset.addEventListener("click", () => {
      sim.opens = shelved = 0;
      sim.totalBp = 0;
      sim.bestBp = 0;
      sim.bestName = "";
      sim.history = [];
      sim.counts.clear();
      updateView([]);
    });

    updateView([]);
    const specQtyNote = isCardPack && item.meta?.spec_qty > 1 ? ` · 1장 기준` : "";
    return el("section", { class: "shop-detail-section shop-sim-sec" },
      el("div", { class: "shop-sim-head" },
        el("h4", { text: `개봉 시뮬레이터${specQtyNote}` }),
        el("div", { class: "shop-sim-actions" }, btn1, isKit ? null : btn10, btnReset)),
      el("div", { class: "shop-sim-kpis" },
        el("div", {}, el("span", { class: "k", text: "개봉" }), kpiOpens),
        el("div", {}, el("span", { class: "k", text: "총 획득" }), kpiTotal),
        el("div", {}, el("span", { class: "k", text: "회당 평균" }), kpiAvg, kpiAvgSub),
        el("div", {}, el("span", { class: "k", text: "가장 비싼 획득" }), kpiBest)),
      latestEl,
      logBox);
  }

  function createPriceBucketsSection(item) {
    const buckets = item.price_buckets || [];
    if (buckets.length < 2) return null;
    const maxProb = Math.max(...buckets.map((b) => Number(b.prob) || 0), 1e-12);
    return el("section", { class: "shop-detail-section shop-pdist-sec" },
      el("h4", { text: "가격대별 확률" }),
      el("div", { class: "shop-pdist-list" },
        ...buckets.map((b) => {
          const w = Math.max(1.5, ((Number(b.prob) || 0) / maxProb) * 100);
          return el("div", { class: "shop-pdist-row" },
            el("span", { class: "shop-pdist-label", text: b.label }),
            el("div", { class: "shop-pdist-track", ariaHidden: "true" },
              el("span", { class: "shop-pdist-fill", style: `width:${w.toFixed(1)}%` })),
            el("span", { class: "shop-pdist-val" },
              el("strong", { text: fmtProb(b.prob) }),
              el("span", { class: "stat", text: `${b.count}명` })));
        })));
  }

  function createPlayerPoolSection(item) {
    const allPlayers = item.players || [];
    const seasonImgs = item.season_imgs || {};
    const seasons = item.meta?.seasons || [];
    let query = "";
    let selSeason = "all";
    let sortMode = "price"; // "price" | "prob"
    let shown = 50;

    const searchIn = el("input", {
      type: "search",
      class: "shop-pool-search",
      placeholder: "선수 이름 검색…",
      ariaLabel: "선수 이름 검색",
      autocomplete: "off",
    });
    const seasonWrap = el("div", { class: "shop-pool-seasons" });
    const sortWrap = el("div", { class: "shop-pool-sorts", role: "group", ariaLabel: "정렬 기준" });
    const tbody = el("tbody");
    const moreBtn = el("button", { type: "button", class: "shop-pool-more", hidden: true });
    const emptyMsg = el("p", { class: "stat shop-pool-empty", text: "조건에 맞는 선수가 없어요.", hidden: true });
    const countSpan = el("span", { class: "stat shop-pool-count" });

    const renderSortPills = () => {
      sortWrap.replaceChildren(...[["price", "가격순"], ["prob", "확률순"]].map(([k, label]) => {
        const b = el("button", { type: "button", class: sortMode === k ? "eff-pill on" : "eff-pill", text: label });
        b.addEventListener("click", () => {
          if (sortMode === k) return;
          sortMode = k;
          shown = 50;
          renderSortPills();
          paintRows();
        });
        return b;
      }));
    };

    const renderSeasonControls = () => {
      if (seasons.length >= 2 && seasons.length <= 6) {
        seasonWrap.replaceChildren(...["all", ...seasons].map((sc) => {
          const b = el("button", {
            type: "button",
            class: selSeason === sc ? "eff-pill on" : "eff-pill",
            text: sc === "all" ? "전체" : sc,
          });
          b.addEventListener("click", () => {
            selSeason = sc;
            shown = 50;
            renderSeasonControls();
            paintRows();
          });
          return b;
        }));
      } else if (seasons.length > 6) {
        const sel = glideSelect({
          ariaLabel: "시즌 필터",
          value: selSeason,
          options: [{ value: "all", label: `전체 시즌 (${seasons.length})` }, ...seasons.map((sc) => ({ value: sc, label: sc }))],
          onChange: (v) => {
            selSeason = v;
            shown = 50;
            paintRows();
          },
        });
        seasonWrap.replaceChildren(sel);
      } else {
        seasonWrap.replaceChildren();
      }
    };

    const paintRows = () => {
      const qLower = query.trim().toLowerCase();
      let list = allPlayers.filter((pl) => {
        if (selSeason !== "all" && pl.sc !== selSeason) return false;
        if (qLower && !String(pl.name || "").toLowerCase().includes(qLower)) return false;
        return true;
      });
      if (sortMode === "prob") {
        list = [...list].sort((a, b) => (b.p - a.p) || (b.bp - a.bp) || (a.r - b.r));
      } else {
        list = [...list].sort((a, b) => (b.bp - a.bp) || (b.p - a.p) || (a.r - b.r));
      }
      countSpan.textContent = `${list.length.toLocaleString()}명`;
      emptyMsg.hidden = list.length > 0;
      const slice = list.slice(0, shown);
      tbody.replaceChildren(...slice.map((pl) => el("tr", {},
        el("td", { class: "col-rk", text: String(pl.r) }),
        el("td", { class: "col-pl" },
          el("div", { class: "shop-pl-cell" },
            seasonImgs[pl.sc] ? el("img", { src: seasonImgs[pl.sc], alt: pl.sc || "", class: "pick-ss", loading: "lazy", onerror() { this.remove(); } }) : null,
            el("span", { class: "shop-pl-name", text: pl.name }),
            pl.pos ? el("span", { class: "stat shop-pl-pos", text: pl.pos }) : null)),
        el("td", { class: "col-gr" }, gradeChip(pl.g)),
        el("td", { class: "col-ovr", text: pl.ovr != null ? String(pl.ovr) : "-" }),
        el("td", { class: "col-prob", text: fmtProb(pl.p) }),
        el("td", { class: "col-bp" }, bpDecimal(pl.bp), bpCoin()))));
      const rem = list.length - slice.length;
      if (rem > 0) {
        moreBtn.hidden = false;
        moreBtn.textContent = `더 보기 (남은 ${rem.toLocaleString()}명)`;
      } else {
        moreBtn.hidden = true;
      }
    };

    searchIn.addEventListener("input", () => {
      query = searchIn.value;
      shown = 50;
      paintRows();
    });
    moreBtn.addEventListener("click", () => {
      shown += 100;
      paintRows();
    });

    renderSortPills();
    renderSeasonControls();
    paintRows();

    const table = el("table", { class: "shop-item-players" },
      el("thead", {},
        el("tr", {},
          el("th", { scope: "col", class: "col-rk", text: "순위" }),
          el("th", { scope: "col", class: "col-pl", text: "선수" }),
          el("th", { scope: "col", class: "col-gr", text: "강화" }),
          el("th", { scope: "col", class: "col-ovr", text: "OVR" }),
          el("th", { scope: "col", class: "col-prob", text: "확률" }),
          el("th", { scope: "col", class: "col-bp", text: "시세" }))),
      tbody);

    return el("section", { class: "shop-detail-section shop-pool-sec" },
      el("div", { class: "shop-pool-head" },
        el("h4", { text: "등장 선수" }),
        countSpan),
      el("div", { class: "shop-pool-controls" },
        searchIn,
        seasonWrap,
        sortWrap),
      el("div", { class: "shop-table-wrap" }, table),
      emptyMsg,
      moreBtn);
  }

  function createOutcomesSection(item) {
    const isBundle = item.category_kind === "bundle";
    const rows = (isBundle ? item.components : item.outcomes) || [];
    const title = isBundle
      ? `확정 구성품 (${rows.length}종)`
      : item.category_kind === "bp_pack"
        ? `당첨 구간 (${rows.length}개)`
        : `구성품 확률 (${rows.length}종)`;

    const renderRow = (o) => {
      const qtyTxt = o.qty && o.qty !== 1 ? ` ×${o.qty}` : "";
      const nameTxt = `${o.name}${qtyTxt}`;
      const bpNode = o.status === "non_bp"
        ? el("span", { class: "stat", text: "BP 아님" })
        : o.status === "prob_needed"
          ? el("span", { class: "stat", text: "확률 준비 중" })
          : el("strong", {}, bpDecimal(o.bp), bpCoin());
      const probTxt = isBundle ? "확정" : fmtProb(o.prob);
      const subBits = [];
      if (o.bp_range && o.bp_range.length === 2) subBits.push(`${bpDecimal(o.bp_range[0])} ~ ${bpDecimal(o.bp_range[1])}`);
      if (o.qty > 1 && o.unit_bp > 0 && o.status === "exact") subBits.push(`개당 ${bpDecimal(o.unit_bp)}`);
      if (o.bonus_bp > 0) subBits.push(`보너스 +${bpDecimal(o.bonus_bp)}`);
      if (o.note) subBits.push(o.note);
      const subNode = subBits.length ? el("div", { class: "stat shop-comp-unit", text: subBits.join(" · ") }) : null;

      if (o.drillable) {
        const b = el("button", { type: "button", class: "shop-detail-comp is-clickable" }, ...compBody(o, rows,
          el("div", { class: "shop-comp-row" },
            el("span", { class: "shop-comp-name", text: nameTxt }),
            el("span", { class: "shop-comp-val-wrap" },
              el("span", { class: "shop-out-prob", text: probTxt }),
              bpNode,
              el("span", { class: "shop-comp-chev", ariaHidden: "true", text: "›" }))),
          subNode));
        b.addEventListener("click", () => openShopItem({ item_id: o.item_id, name: o.name }));
        return b;
      }
      return el("div", { class: "shop-detail-comp" }, ...compBody(o, rows,
        el("div", { class: "shop-comp-row" },
          el("span", { class: "shop-comp-name", text: nameTxt }),
          el("span", { class: "shop-comp-val-wrap" },
            el("span", { class: "shop-out-prob", text: probTxt }),
            bpNode)),
        subNode));
    };

    return el("section", { class: "shop-detail-section" },
      el("h4", { text: title }),
      rows.length
        ? el("div", { class: "shop-detail-comps" }, ...rows.map(renderRow))
        : el("p", { class: "stat", text: "등록된 확률 정보가 없어요." }));
  }

  function renderShopItemDetail(item, { loading = false, error = null } = {}) {
    const stackLen = state.shopItemStack.length;
    const prevName = stackLen >= 2
      ? state.shopItemStack[stackLen - 2].name
      : (state.shopSelected ? "상품 상세" : (state.shopCategory === "special" ? "스페셜 상점" : "목록"));
    let crumb = null;
    if (stackLen >= 2) {
      const rootLabel = state.shopSelected ? "상품" : (state.shopCategory === "special" ? "스페셜 상점" : "목록");
      const parts = [rootLabel, ...state.shopItemStack.map((s) => shortLabel(s.name, 14))];
      crumb = el("div", { class: "shop-item-crumb" },
        ...parts.flatMap((txt, idx) => (idx === 0
          ? [el("span", { text: txt })]
          : [el("span", { class: "sep", ariaHidden: "true", text: "›" }), el("span", { class: idx === parts.length - 1 ? "cur" : "", text: txt })])));
    }
    const topBar = el("div", { class: "shop-detail-top" }, crumb, backIcon(prevName, backFromDetail));

    if (loading) {
      shopDetailWrap.replaceChildren(topBar, el("div", { class: "shop-detail-section" }, el("div", { class: "rec-loading" }, el("div", { class: "logo-loader", role: "status", ariaLabel: "구성품 정보 불러오는 중" }))));
      return;
    }
    if (error) {
      shopDetailWrap.replaceChildren(topBar, el("div", { class: "shop-detail-section" }, el("p", { class: "error", text: error })));
      return;
    }

    const cov = ["exact", "partial"].includes(item.status)
      ? item.status
      : item.status === "non_bp"
        ? "non_bp"
        : "pending_prob";
    const hasDist = (cov === "exact" || cov === "partial") && item.expected_bp > 0;

    const metaParts = [];
    if (item.category_kind === "card_pack") {
      const plCount = (item.players || []).length;
      const m = item.meta || {};
      metaParts.push(`총 ${plCount.toLocaleString()}명`);
      if (m.seasons?.length) metaParts.push(m.seasons.length <= 5 ? m.seasons.join(", ") : `${m.seasons.length}개 시즌`);
      if (m.grades?.length) metaParts.push(m.grades.map((g) => `${g}강`).join("/"));
      if (m.ovr_min != null) metaParts.push(`OVR ${m.ovr_min}+`);
      if (m.equal_prob) metaParts.push("균등 확률");
      if (m.spec_qty > 1) metaParts.push(`팩당 ${m.spec_qty}장`);
    } else if (item.category_kind === "bp_pack") {
      metaParts.push(`${(item.outcomes || []).length}개 구간`);
    } else if (item.category_kind === "box") {
      metaParts.push(`${(item.outcomes || []).length}종 중 1종 획득`);
    } else if (item.category_kind === "bundle") {
      metaParts.push(`${(item.components || []).length}종 확정 획득`);
    }

    const head = detailHead(item.image, "shop-comp-img", [item.name], [
      [hasDist ? "성향" : "상태", riskBadge({ ...item, coverage: cov })],
      metaParts.length ? ["구성", metaParts.join(" · ")] : null,
    ]);
    const hero = hasDist ? el("section", { class: "shop-detail-section shop-rec-result" }, distBlock(item, item.median_bp)) : null;

    const simSec = item.simulatable || item.category_kind === "bundle" ? createSimulatorSection(item) : null;
    const pdistSec = item.category_kind === "card_pack" ? createPriceBucketsSection(item) : null;
    const bodySec = item.category_kind === "card_pack"
      ? ((item.players || []).length
          ? createPlayerPoolSection(item)
          : el("section", { class: "shop-detail-section" }, el("p", { class: "stat", text: "이 카드팩은 아직 시세가 부족해요." })))
      : (item.category_kind === "box" || item.category_kind === "bp_pack" || item.category_kind === "bundle")
        ? createOutcomesSection(item)
        : el("section", { class: "shop-detail-section" }, el("p", { class: "stat", text: "확률이나 BP 값을 알 수 없는 항목이에요." }));

    const manualCurrencies = Array.isArray(item.manual_currencies) ? item.manual_currencies : [];
    const manualNote = manualCurrencies.length
      ? `이벤트 재화 1개 값: ${manualCurrencies.map((m) => `${m.name} ${m.bp_text}${m.note ? ` · ${m.note}` : ""}`).join(", ")}`
      : null;
    const probUrl = item.prob_url || state.shopMeta?.prob_url || null;
    const foot = el("div", { class: "shop-detail-foot" },
      manualNote ? el("p", { class: "stat shop-detail-status", text: manualNote }) : null,
      probUrl ? el("div", { class: "shop-links" }, el("a", { href: probUrl, target: "_blank", rel: "noopener noreferrer", text: "공식 확률표 ↗" })) : null);

    shopDetailWrap.replaceChildren(...[topBar, head, hero, simSec, pdistSec, bodySec, foot].filter(Boolean));
  }

  async function loadShop() {
    ensureCatSeg(state.shopHasSpecial);
    sortSel.value = sortOptionValue();
    const seq = ++state.shopSeq;
    shopList.replaceChildren(el("div", { class: "rec-loading" }, el("div", { class: "logo-loader", role: "status", ariaLabel: "불러오는 중" })));
    try {
      const q = new URLSearchParams({
        category: state.shopCategory,
        metric: state.shopMetric,
        per_currency: String(state.shopPerCurrency),
      });
      if (state.shopQuery) q.set("q", state.shopQuery);
      const d = await api("/api/efficiency/shop?" + q.toString());
      if (seq !== state.shopSeq) return;
      shopItemCache.clear();
      state.shopHasSpecial = Boolean(d.has_special);
      ensureCatSeg(state.shopHasSpecial);
      state.shopMeta = d;
      state.shopProducts = d.products || [];
      renderShopList();
      const want = state.shopWant;
      state.shopWant = null;
      if (want) showShopRoute(want.item, want.part);
      if (state.shopSelected) {
        const refreshed = state.shopProducts.find((p) => p.id != null && String(p.id) === String(state.shopSelected.id));
        if (refreshed) {
          state.shopSelected = refreshed;
          if (!state.shopItemStack.length) renderShopDetail(refreshed);
        } else {
          closeShopProduct({ restoreScroll: false });
        }
      }
    } catch (e) {
      if (seq !== state.shopSeq) return;
      shopList.replaceChildren(el("p", { class: "error", text: e.message }));
    }
  }

  function setTab(next) {
    if (state.tab !== next) {
      if (next === "shop") trackShop(); else recordFeature(state.upgSub === "sim" ? "simulator" : "upgrade");
    }
    state.tab = next;
    tabSeg.set(state.tab);
    upgPane.hidden = state.tab !== "upgrade";
    shopPane.hidden = state.tab !== "shop";
    if (state.tab === "upgrade") {
      closeShopProduct({ restoreScroll: false });
      renderFeeBar();
      setUpgSub(state.upgSub);
    } else {
      syncRecControls();
      loadShop();
    }
  }

  function setShopState({ category, budget, style, risk } = {}) {
    if (category && ["fc", "mileage", "special"].includes(category)) {
      if (category !== state.shopCategory) {
        state.shopBudgetByCat[state.shopCategory] = state.shopBudget;
        state.shopCategory = category;
        clearRec();
        if (budget == null) {
          state.shopBudget = state.shopBudgetByCat[category] ?? (category === "mileage" ? 100_000 : 10_000);
        }
      }
    }
    if (budget != null && Number.isFinite(Number(budget)) && Number(budget) >= 1) {
      state.shopBudget = Math.min(10_000_000, Math.round(Number(budget)));
      state.shopBudgetByCat[state.shopCategory] = state.shopBudget;
      openRec(true);
    }
    if (style && ["expected", "stable", "gamble"].includes(style)) {
      state.shopStyle = style;
      state.shopMetric = style === "stable" ? "bottom10" : style === "gamble" ? "top10" : "expected";
      state.shopPerCurrency = true;
      state.shopPriceSort = "";
    }
    if (risk && ["all", "stable", "balanced", "gamble"].includes(risk)) {
      state.shopRisk = risk;
    }
    state.tab = "shop";
    tabSeg.set("shop");
    upgPane.hidden = true;
    shopPane.hidden = false;
    closeShopProduct({ restoreScroll: false });
    initialized = true;
    ensureCatSeg(state.shopHasSpecial);
    syncRecControls();
    trackShop();
    loadShop();
    if (recOpen()) loadShopRecommend();
    syncRoute({ replace: true });
  }

  // 주소(?tab=upgrade&sub=sim, ?shop=mileage&item=상품&part=구성품)대로 연다
  function applyRoute(q) {
    const first = !initialized;
    initialized = true;
    if (q.get("tab") === "upgrade") {
      const sub = q.get("sub") === "sim" ? "sim" : "top";
      if (first || state.tab !== "upgrade") { state.upgSub = sub; setTab("upgrade"); } else if (sub !== state.upgSub) setUpgSub(sub);
      return;
    }
    const shop = ["mileage", "special"].includes(q.get("shop")) ? q.get("shop") : "fc", item = q.get("item") || "", part = q.get("part") || "";
    if (!first && state.tab === "shop" && shop === state.shopCategory && !state.shopWant) { showShopRoute(item, part); return; }
    state.shopWant = { item, part };
    if (shop !== state.shopCategory) setShopState({ category: shop }); else setTab("shop");
  }

  function getViewContext() {
    if (state.tab === "shop") {
      const topItem = state.shopItemStack.length ? state.shopItemStack[state.shopItemStack.length - 1] : null;
      return {
        sub_tab: "shop",
        shop_category: state.shopCategory,
        shop_budget: state.shopBudget,
        shop_style: state.shopStyle,
        ...(state.shopSelected ? { selected: String(state.shopSelected.name || "").slice(0, 60) } : {}),
        ...(topItem ? { selected_item: String(topItem.name || "").slice(0, 60) } : {}),
      };
    }
    return { sub_tab: "upgrade" };
  }

  renderFeeBar();
  renderUpgSubBar();

  let initialized = false;
  return {
    onShow() {
      if (!initialized) {
        initialized = true;
        setTab(state.tab);
      }
      if (state.tab === "shop") trackShop(); else recordFeature(state.upgSub === "sim" ? "simulator" : "upgrade");
    },
    setTab: (v) => { setTab(v); syncRoute({ replace: true }); },
    setShopState,
    applyRoute,
    getViewContext,
    // 둘러보기(tour.js)의 시범. reset: 처음 모습의 상점 목록으로, row: 까볼 수 있는 상품 중 맨 윗줄
    demo: {
      reset() {
        openRec(false);
        resetRec();
        if (state.tab === "shop" && state.shopCategory === "fc" && state.shopRisk === "all" && sortOptionValue() === "expected_eff") closeShopProduct({ restoreScroll: false });
        else setShopState({ category: "fc", style: "expected", risk: "all" });
      },
      row: () => [...shopList.querySelectorAll(".shop-row")].filter((tr) => canOpen(state.shopProducts.find((p) => String(p.id) === tr.dataset.productId))).slice(0, 1),
    },
  };
}
