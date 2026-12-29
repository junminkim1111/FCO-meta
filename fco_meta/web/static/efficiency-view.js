import { recordFeature } from "/static/feature-usage.js";
// Efficiency view (효율: 강화 효율 TOP + 시뮬레이터 / 상점 효율).
import { rubberSegment } from "/static/rubber-segment.js";
import { glideSelect } from "/static/glide-select.js";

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
  const { api, el, photo, askShopChat } = deps;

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
    shopRisk: "all",
    shopHasSpecial: false,
    shopBudget: 10_000,
    shopBudgetByCat: { fc: 10_000, mileage: 100_000, special: 10_000 },
    shopStyle: "expected",
    shopProducts: [],
    shopMeta: null,
    shopRec: null,
    shopRecIds: new Set(),
    shopRecLoadedKey: null,
    shopSelected: null,
    shopListScrollY: 0,
    upgSeq: 0,
    shopSeq: 0,
    shopRecSeq: 0,
  };

  const tabSeg = rubberSegment({
    ariaLabel: "효율 메뉴",
    value: state.tab,
    items: [{ value: "shop", label: "상점 효율" }, { value: "upgrade", label: "강화 효율" }],
    onChange: (v) => setTab(v),
  });

  const head = el("div", { class: "tools-head" },
    el("div", { class: "rec-title-wrap" },
      el("h2", { text: "효율 분석" }),
      el("span", { class: "stat", text: "상점 상품 분포 · 강화 기대값·회수율" })),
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
    onChange: (v) => {
      state.saleType = v;
      renderFeeBar();
      if (state.upgSub === "top") loadUpgradeTop(); else renderSimulator();
    },
  });

  function renderFeeBar() {
    const { feePct } = sellMult();
    saleSeg.set(state.saleType);

    const topBtn = el("button", {
      type: "button",
      class: state.topClass ? "eff-pill on" : "eff-pill",
      text: "TOP CLASS 20%",
      disabled: state.saleType === "use",
    });
    topBtn.addEventListener("click", () => {
      state.topClass = !state.topClass;
      renderFeeBar();
      if (state.upgSub === "top") loadUpgradeTop(); else renderSimulator();
    });

    const cpSel = glideSelect({
      ariaLabel: "수수료 쿠폰", disabled: state.saleType === "use", value: String(state.coupon),
      options: [0, 30, 40, 50].map((v) => ({ value: String(v), label: v === 0 ? "쿠폰 없음" : `쿠폰 ${v}%` })),
      onChange: (v) => {
        state.coupon = Number(v);
        renderFeeBar();
        if (state.upgSub === "top") loadUpgradeTop(); else renderSimulator();
      },
    });

    feeBar.replaceChildren(
      el("div", { class: "eff-fee-controls" }, saleSeg, topBtn, cpSel),
      el("span", { class: "fee-rate-chip", text: `적용 수수료 ${feePct.toFixed(1)}%` }));
  }

  const upgSubSeg = rubberSegment({
    ariaLabel: "강화 효율 보기",
    value: state.upgSub,
    items: [{ value: "top", label: "단계별 효율 순위" }, { value: "sim", label: "선수별 시뮬레이터" }],
    onChange: (v) => setUpgSub(v),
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

  async function loadUpgradeTop() {
    const seq = ++state.upgSeq;
    const stepPills = el("div", { class: "eff-steps", role: "group", ariaLabel: "강화 단계" },
      ...Array.from({ length: 12 }, (_, i) => i + 1).map((g) => {
        const b = el("button", { type: "button", class: state.grade === g ? "on" : "", text: `${g}→${g + 1}` });
        b.addEventListener("click", () => { state.grade = g; loadUpgradeTop(); });
        return b;
      }));

    const sortSel = glideSelect({
      ariaLabel: "정렬 기준", align: "right", value: state.sort,
      options: [{ value: "return_rate", label: "회수율 높은순" }, { value: "profit", label: "기대 수익 높은순" }],
      onChange: (v) => { state.sort = v; loadUpgradeTop(); },
    });

    const minSel = glideSelect({
      ariaLabel: "최소 현재가", value: String(state.minPrice),
      options: [["0", "전체 가격"], ["1000000", "100만 이상"], ["100000000", "1억 이상"], ["1000000000", "10억 이상"], ["10000000000", "100억 이상"]]
        .map(([value, label]) => ({ value, label })),
      onChange: (v) => { state.minPrice = Number(v); loadUpgradeTop(); },
    });

    const listEl = el("div", { class: "eff-list-box" }, el("div", { class: "rec-loading" }, el("div", { class: "logo-loader", role: "status", ariaLabel: "불러오는 중" })));
    upgTopWrap.replaceChildren(
      stepPills,
      el("div", { class: "eff-filter-row" },
        el("span", { class: "stat", text: "재료 5장 풀게이지 · 복구 기대값 반영" }),
        el("div", { class: "eff-selects" }, minSel, sortSel)),
      listEl);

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
        listEl.replaceChildren(el("p", { class: "stat", text: "이 조건에 해당하는 강화 시세 데이터가 없어요." }));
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
          loadSimCard(it.spid);
        });
        return row;
      });
      listEl.replaceChildren(...rows);
    } catch (e) {
      if (seq !== state.upgSeq) return;
      listEl.replaceChildren(el("p", { class: "error", text: e.message }));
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

  function renderSimulator() {
    const c = state.simCard;
    if (!c) return;
    const g = state.simGrade;
    const matInfo = c.materials[String(g)] || {};
    const autoCurr = Number(c.prices[String(g)] || 0);
    const autoSucc = Number(c.prices[String(g + 1)] || 0);
    const autoMat = Number(matInfo.cost_5_bp || 0);

    const currPrice = state.overrides.current ?? autoCurr;
    const succPrice = state.overrides.success ?? autoSucc;
    const matCost = state.overrides.material ?? autoMat;

    const { mult, feePct } = sellMult();
    const baseRate = Number(c.success_rates[String(g)] || 0);
    const succNet = succPrice * mult;

    const breakDist = c.break_dist[String(g)] || { "1": 1 };
    let failEv = 0;
    const breakEntries = Object.entries(breakDist).map(([rk, prob]) => {
      const rp = Number(c.prices[rk] || 0);
      failEv += rp * Number(prob);
      return { grade: Number(rk), prob: Number(prob), price: rp };
    });

    const totalCost = currPrice + matCost;
    const probBadge = el("span", { class: "eff-prob-badge" });
    const cardHead = el("div", { class: "tr-player-card" },
      photo({ sp_id: c.spid, pid: c.pid, name: c.name, grade: g }),
      el("div", { class: "tr-p-meta" },
        el("div", { class: "tr-p-name" },
          c.season_img ? el("img", { src: c.season_img, alt: c.season_code || "", class: "pick-ss", onerror() { this.remove(); } }) : null,
          el("strong", { text: c.name })),
        el("div", { class: "stat", text: `${c.main_position || "-"} · ${g}강 OVR ${matInfo.eff_ovr || c.base_ovr}` })),
      probBadge);

    const stepRow = el("div", { class: "eff-steps" },
      ...Array.from({ length: 12 }, (_, i) => i + 1).map((step) => {
        const b = el("button", { type: "button", class: g === step ? "on" : "", text: `${step}→${step + 1}` });
        b.addEventListener("click", () => {
          state.simGrade = step;
          state.overrides = { material: null, current: null, success: null };
          renderSimulator();
        });
        return b;
      }));

    const gaugeRange = el("input", {
      type: "range", min: "1", max: "5", step: "0.5", value: String(state.simGauge), ariaLabel: "강화 부스트 게이지",
    });
    const gaugeLabel = el("strong");
    const hero = el("div");
    // 게이지에 따라 바뀌는 곳만 다시 쓴다 (통째로 다시 그리면 끌고 있던 슬라이더가 새로 만들어져 손에서 놓친다)
    const paintGauge = () => {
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
    };
    paintGauge();
    gaugeRange.addEventListener("input", () => {
      state.simGauge = Number(gaugeRange.value);
      paintGauge();
    });

    const breakdown = el("dl", { class: "eff-sim-rows" },
      el("div", {}, el("dt", { text: `재료값 (OVR ${matInfo.eff_ovr || "-"} × 5)` }), el("dd", { class: "neg", text: `- ${formatBpShort(matCost)} BP` })),
      el("div", {}, el("dt", { text: `성공 시 (+${g + 1}강 · 수수료 ${feePct.toFixed(1)}% 제외)` }), el("dd", { class: succNet >= currPrice ? "pos" : "neg", text: `${succNet >= currPrice ? "+" : ""}${formatBpShort(succNet - currPrice)} BP` })),
      el("div", {}, el("dt", { text: "실패 시 기대 복구" }), el("dd", { class: "neg", text: `${formatBpShort(failEv - currPrice)} BP` })));

    const breakChips = el("div", { class: "eff-break-chips" },
      ...breakEntries.map((b) => el("span", { class: "match-chip" },
        el("span", { class: "mk", text: `${b.grade}강` }),
        el("strong", { text: `${Math.round(b.prob * 100)}%` }))));

    const mkOverride = (label, key, autoVal) => {
      const inp = el("input", {
        type: "number", min: 0, class: "eff-ov-in", value: String(Math.round(state.overrides[key] ?? autoVal)), ariaLabel: label,
      });
      inp.addEventListener("change", () => {
        const v = Number(inp.value);
        state.overrides[key] = Number.isFinite(v) && v >= 0 ? v : null;
        renderSimulator();
      });
      return el("label", {}, el("span", { text: `${label} (BP)` }), inp);
    };

    const resetOv = el("button", { type: "button", class: "tr-act-btn ghost", text: "DB 시세로 초기화" });
    resetOv.addEventListener("click", () => {
      state.overrides = { material: null, current: null, success: null };
      renderSimulator();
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
      stepRow,
      el("div", { class: "eff-gauge-row" }, el("span", { class: "stat", text: "강화 부스트 게이지" }), gaugeRange, gaugeLabel),
      hero,
      breakdown,
      breakChips,
      overridesBox);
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
      else simBody.replaceChildren(el("p", { class: "stat", text: "DB에 강화 시세 데이터가 아직 없어요." }));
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
  const STYLE_LABELS = { expected: "평균 효율 최고", stable: "안정형 우선", gamble: "대박형 우선" };
  const BUDGET_PRESETS = {
    fc: [[10000, "1만"], [30000, "3만"], [50000, "5만"]],
    mileage: [[10000, "1만"], [100000, "10만"], [200000, "20만"]],
    special: [[10000, "1만"], [30000, "3만"], [50000, "5만"]],
  };
  const num = (v) => Math.round(Number(v) || 0).toLocaleString();
  const curLabelOf = (cat = state.shopCategory) => (cat === "mileage" ? "MP" : "FC");
  const isWonCurrency = (cur) => /^(krw|won|cash|원|캐시)$/i.test(String(cur || "").trim());
  const formatPrice = (price, cur) => {
    const p = Number(price || 0).toLocaleString();
    return isWonCurrency(cur) ? `${p}원` : `${p} ${cur}`;
  };
  const effUnit = (cur) => (isWonCurrency(cur) ? "BP/won" : `BP/${cur}`);
  const recKey = () => `${state.shopCategory}:${state.shopBudget}:${state.shopStyle}`;
  const sortOptionValue = () => (state.shopPerCurrency ? `${state.shopMetric}_eff` : "expected_bp");
  const shortDate = (iso) => (iso ? String(iso).slice(5, 10).replace("-", ".") : "");
  const shortPeriod = (period) => {
    if (!period) return "";
    const parts = String(period).split("~");
    if (parts.length === 2) {
      const end = parts[1].trim().match(/(\d{2}\.\d{2})/);
      if (end) return `~${end[1]}`;
    }
    return String(period).trim();
  };

  const shopListWrap = el("div", { class: "shop-list-wrap" });
  const shopDetailWrap = el("div", { class: "shop-detail-page", hidden: true });
  const shopControls = el("div", { class: "shop-controls" });
  const shopRecCard = el("details", { class: "shop-rec-card", ariaLabel: "예산별 추천 조합" });
  const shopFilterBar = el("div", { class: "shop-filter-bar" });
  const shopList = el("div", { class: "shop-list" });
  shopListWrap.replaceChildren(shopControls, shopRecCard, shopFilterBar, shopList);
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
      value: state.shopCategory,
      items,
      onChange: (v) => {
        if (v === state.shopCategory) return;
        closeShopProduct({ restoreScroll: false });
        state.shopBudgetByCat[state.shopCategory] = state.shopBudget;
        state.shopCategory = v;
        state.shopBudget = state.shopBudgetByCat[v] ?? (v === "mileage" ? 100_000 : 10_000);
        state.shopRisk = "all";
        state.shopRecLoadedKey = null;
        state.shopRec = null;
        state.shopRecIds = new Set();
        syncRecControls();
        trackShop();
        loadShop();
        if (shopRecCard.open) loadShopRecommend();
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
      { value: "expected_eff", label: "평균 BP/재화 순" },
      { value: "bottom10_eff", label: "안정순 (하위10%)" },
      { value: "median_eff", label: "중간값 순" },
      { value: "top10_eff", label: "대박순 (상위10%)" },
      { value: "expected_bp", label: "총 기대 BP 순" },
    ],
    onChange: (v) => {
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

  ensureCatSeg(false);
  shopControls.replaceChildren(el("div", { class: "eff-filter-row" }, catSegSlot, sortSel));

  // --- 슬림 예산 추천 바 (1줄 입력·성향 + 1줄 요약·챗봇 + 추천 칩) ---
  const styleSeg = rubberSegment({
    ariaLabel: "추천 성향",
    value: state.shopStyle,
    items: [
      { value: "expected", label: "평균" },
      { value: "stable", label: "안정" },
      { value: "gamble", label: "대박" },
    ],
    onChange: (v) => {
      if (v === state.shopStyle) return;
      state.shopStyle = v;
      loadShopRecommend();
    },
  });

  const budgetIn = el("input", {
    type: "number",
    min: "1",
    max: "10000000",
    step: "100",
    class: "shop-budget-in",
    value: String(state.shopBudget),
    ariaLabel: "보유 재화 예산",
    placeholder: "보유 FC 입력",
  });
  const budgetUnit = el("span", { class: "shop-budget-unit", text: curLabelOf() });
  const presetWrap = el("div", { class: "shop-rec-presets", role: "group", ariaLabel: "예산 프리셋" });
  const recBody = el("div", { class: "shop-rec-body" });

  let recTimer = 0;
  const commitBudget = (raw, { immediate = false } = {}) => {
    const parsed = Math.round(Number(raw));
    if (!Number.isFinite(parsed) || parsed < 1) return;
    const clamped = Math.min(10_000_000, parsed);
    state.shopBudget = clamped;
    state.shopBudgetByCat[state.shopCategory] = clamped;
    clearTimeout(recTimer);
    if (immediate) {
      recordFeature("shop_recommend");
      loadShopRecommend();
    } else {
      recTimer = setTimeout(() => {
        recordFeature("shop_recommend");
        loadShopRecommend();
      }, 280);
    }
  };
  budgetIn.addEventListener("input", () => commitBudget(budgetIn.value));
  budgetIn.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitBudget(budgetIn.value, { immediate: true });
    }
  });

  function renderPresets() {
    const cur = curLabelOf();
    const list = BUDGET_PRESETS[state.shopCategory] || BUDGET_PRESETS.fc;
    presetWrap.replaceChildren(...list.map(([val, lbl]) => {
      const b = el("button", {
        type: "button",
        class: state.shopBudget === val ? "shop-preset on" : "shop-preset",
        text: lbl,
      });
      b.addEventListener("click", () => {
        state.shopBudget = val;
        state.shopBudgetByCat[state.shopCategory] = val;
        budgetIn.value = String(val);
        renderPresets();
        recordFeature("shop_recommend");
        loadShopRecommend();
      });
      return b;
    }));
  }

  const recHintEl = el("span", { class: "stat" });
  const recSummaryEl = el("summary", { class: "shop-rec-toggle" },
    el("span", { class: "shop-rec-toggle-text" },
      el("strong", { text: "예산별 추천 조합" }),
      recHintEl));

  function syncRecControls() {
    const cur = curLabelOf();
    recHintEl.textContent = `보유 ${cur}별 최적 패키지 추천`;
    budgetUnit.textContent = cur;
    budgetIn.ariaLabel = `보유 ${cur} 예산`;
    budgetIn.placeholder = `보유 ${cur} 입력`;
    budgetIn.value = String(state.shopBudget);
    styleSeg.set(state.shopStyle);
    renderPresets();
  }

  const recPanel = el("div", { class: "shop-rec-panel" },
    el("div", { class: "shop-rec-top" },
      el("div", { class: "shop-rec-input-group" },
        el("label", { class: "shop-budget-field" }, budgetIn, budgetUnit),
        presetWrap),
      styleSeg),
    recBody);
  shopRecCard.replaceChildren(recSummaryEl, recPanel);
  shopRecCard.addEventListener("toggle", () => {
    if (shopRecCard.open && state.shopRecLoadedKey !== recKey()) {
      loadShopRecommend();
    }
  });
  syncRecControls();

  function closeShopProduct({ restoreScroll = true } = {}) {
    if (!state.shopSelected && shopDetailWrap.hidden) return;
    state.shopSelected = null;
    shopDetailWrap.hidden = true;
    shopListWrap.hidden = false;
    if (restoreScroll) {
      const y = state.shopListScrollY;
      requestAnimationFrame(() => window.scrollTo({ top: y, behavior: "auto" }));
    }
  }

  function openShopProduct(prod) {
    if (!prod) return;
    if (!shopListWrap.hidden) state.shopListScrollY = window.scrollY || 0;
    state.shopSelected = prod;
    shopListWrap.hidden = true;
    shopDetailWrap.hidden = false;
    renderShopDetail(prod);
    recordFeature("shop_product");
    const rect = container.getBoundingClientRect();
    if (rect.top < 0) {
      container.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    }
  }

  function focusProductRow(prodId) {
    if (prodId == null) return;
    const found = (state.shopProducts || []).find((p) => p.id != null && String(p.id) === String(prodId));
    if (found) openShopProduct(found);
  }

  function renderShopRecommend(rec) {
    state.shopRec = rec;
    state.shopRecIds = new Set((rec?.picks || []).filter((pk) => pk.id != null).map((pk) => String(pk.id)));
    renderPresets();
    if (!rec || !rec.picks?.length) {
      recBody.replaceChildren(el("p", { class: "stat shop-rec-empty", text: rec?.note || "추천 가능한 상품이 아직 없어요." }));
      return;
    }

    const cur = rec.currency || curLabelOf();
    const summaryText = el("div", { class: "shop-rec-nums" },
      el("strong", { class: "v", text: `평균 ${formatBpShort(rec.expected_bp)} BP` }),
      el("span", { class: "stat", text: `${num(rec.expected_eff)} ${effUnit(cur)} · ${formatPrice(rec.total_cost, cur)}` }),
      rec.leftover > 0 ? el("span", { class: "shop-rec-left", text: `잔여 ${num(rec.leftover)}` }) : null);

    const chatBtn = askShopChat
      ? el("button", {
          type: "button",
          class: "shop-rec-chat-btn",
          text: "챗봇에 물어보기",
          onclick: () => askShopChat({
            category: state.shopCategory,
            budget: state.shopBudget,
            style: state.shopStyle,
            prompt: `${state.shopBudget.toLocaleString()} ${cur} 예산으로 ${STYLE_LABELS[state.shopStyle] || "평균 효율 최고"} 기준으로 상점 패키지 추천 이유랑 안정형/도박형 대안 비교해 줘.`,
          }),
        })
      : null;

    const summaryRow = el("div", { class: "shop-rec-summary" }, summaryText, chatBtn);

    const picksWrap = el("div", { class: "shop-rec-picks" },
      ...rec.picks.map((pk) => {
        const chip = el("button", { type: "button", class: "shop-rec-pick" },
          el("span", { class: "pk-name", text: `${pk.name} ×${pk.qty}` }),
          el("span", { class: "pk-meta", text: formatPrice(pk.total_price, pk.currency) }));
        chip.addEventListener("click", () => focusProductRow(pk.id));
        return chip;
      }));

    recBody.replaceChildren(
      ...[
        summaryRow,
        picksWrap,
        rec.note ? el("p", { class: "stat shop-rec-note", text: rec.note }) : null,
      ].filter(Boolean));
  }

  async function loadShopRecommend() {
    const seq = ++state.shopRecSeq;
    const budget = Math.max(1, Math.round(Number(state.shopBudget) || 1));
    const reqKey = recKey();
    recBody.replaceChildren(el("p", { class: "stat shop-rec-empty", text: "최적 조합을 계산하고 있어요…" }));
    try {
      const q = new URLSearchParams({
        budget: String(budget),
        category: state.shopCategory,
        style: state.shopStyle,
      });
      const rec = await api("/api/efficiency/shop/recommend?" + q.toString());
      if (seq !== state.shopRecSeq) return;
      state.shopRecLoadedKey = reqKey;
      renderShopRecommend(rec);
    } catch (e) {
      if (seq !== state.shopRecSeq) return;
      recBody.replaceChildren(el("p", { class: "error shop-rec-empty", text: e.message }));
    }
  }

  function renderShopFilterBar() {
    const items = [
      ["all", "전체"],
      ["stable", "안정형"],
      ["balanced", "균형형"],
      ["gamble", "도박형"],
    ];
    const d = state.shopMeta;
    const dateTxt = shortDate(d?.updated_at);
    const metaRight = el("div", { class: "shop-meta-inline" },
      dateTxt ? el("span", { class: "stat", text: `${dateTxt} 기준` }) : null,
      d?.prob_url ? el("a", { class: "shop-meta-link", href: d.prob_url, target: "_blank", rel: "noopener noreferrer", text: "확률표 ↗" }) : null);

    shopFilterBar.replaceChildren(
      el("div", { class: "shop-risk-filters", role: "group", ariaLabel: "상품 유형 필터" },
        ...items.map(([key, label]) => {
          const b = el("button", {
            type: "button",
            class: state.shopRisk === key ? "eff-pill on" : "eff-pill",
            text: label,
          });
          b.addEventListener("click", () => {
            state.shopRisk = key;
            renderShopList();
          });
          return b;
        })),
      metaRight);
  }

  function renderShopList() {
    const d = state.shopMeta;
    const allProds = state.shopProducts || [];
    renderShopFilterBar();

    if (!allProds.length) {
      shopList.replaceChildren(el("div", { class: "shop-empty" },
        el("strong", { text: "상점 데이터 동기화 대기 중" }),
        el("p", { class: "stat", text: d?.note || "조건에 맞는 상품이 없어요." })));
      return;
    }

    const prods = state.shopRisk === "all"
      ? allProds
      : allProds.filter((p) => p.risk === state.shopRisk);

    if (!prods.length) {
      shopList.replaceChildren(el("p", { class: "stat shop-rec-empty", text: `'${RISK_LABELS[state.shopRisk] || state.shopRisk}' 유형 상품이 없어요.` }));
      return;
    }

    const rows = prods.map((p) => {
      const cov = p.coverage || "exact";
      const hasDist = (cov === "exact" || cov === "partial") && p.risk;
      const statusPill = hasDist
        ? el("span", { class: `shop-risk ${p.risk}`, text: RISK_LABELS[p.risk] || p.risk })
        : el("span", { class: `shop-badge ${cov === "pending_prob" ? "pending" : "non-bp"}`, text: cov === "pending_prob" ? "확률 대기" : "비BP" });

      const bpCell = hasDist
        ? el("td", { class: "col-bp" }, el("strong", { class: "shop-main-val", text: formatBpShort(p.expected_bp) }))
        : el("td", { class: "col-bp" }, el("span", { class: "shop-main-val muted", text: "-" }));

      const effCell = hasDist
        ? el("td", { class: "col-eff" },
            el("div", { class: "shop-cell-eff" },
              el("span", { class: "shop-eff-num", text: num(p.expected_eff) }),
              el("span", { class: "shop-eff-unit", text: effUnit(p.currency) })))
        : el("td", { class: "col-eff" }, el("span", { class: "shop-main-val muted", text: "-" }));

      const tr = el("tr", {
        class: `shop-row cov-${cov}`,
        "data-product-id": p.id != null ? String(p.id) : "",
        tabindex: "0",
        role: "button",
        ariaLabel: `${p.name} 상세 보기`,
      },
        el("td", { class: "col-item" },
          el("div", { class: "shop-cell-item" },
            p.image ? el("img", { src: p.image, alt: "", class: "shop-thumb", loading: "lazy", onerror() { this.remove(); } }) : null,
            el("div", { class: "shop-name-inline" },
              el("strong", { class: "shop-row-name", text: p.name }), " ",
              statusPill,
              el("span", { class: "shop-price-inline", text: formatPrice(p.price, p.currency) })))),
        el("td", { class: "col-price", text: formatPrice(p.price, p.currency) }),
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
          el("th", { scope: "col", class: "col-bp", text: "기댓값 (BP)" }),
          el("th", { scope: "col", class: "col-eff", text: "효율" }))),
      el("tbody", {}, ...rows));
    shopList.replaceChildren(el("div", { class: "shop-table-wrap" }, table));
  }

  function renderShopDetail(p) {
    const cov = p.coverage || "exact";
    const hasDist = (cov === "exact" || cov === "partial") && p.risk;
    const inRec = p.id != null && state.shopRecIds.has(String(p.id));
    const probUrl = state.shopMeta?.prob_url || null;

    const backBtn = el("button", { type: "button", class: "rec-back", text: "← 목록" });
    backBtn.addEventListener("click", () => closeShopProduct());

    const askBtn = askShopChat
      ? el("button", {
          type: "button",
          class: "shop-rec-chat-btn",
          text: "챗봇에 물어보기",
          onclick: () => askShopChat({
            category: state.shopCategory,
            budget: state.shopBudget,
            style: state.shopStyle,
            selected: p.name.slice(0, 60),
            prompt: `${p.name} (${formatPrice(p.price, p.currency)}) 기대 BP·효율이랑 안정형/도박형 성격, 살 만한지 분석해 줘.`,
          }),
        })
      : null;

    const topBar = el("div", { class: "shop-detail-top" }, backBtn, askBtn);

    const metaParts = [formatPrice(p.price, p.currency)];
    if (p.limit) metaParts.push(p.limit);
    const sp = shortPeriod(p.period);
    if (sp) metaParts.push(sp);

    const heroHeadline = hasDist
      ? el("div", { class: "shop-detail-headline" },
          el("div", { class: "shop-detail-main-nums" },
            el("strong", { class: "shop-detail-bp", text: `평균 ${formatBpShort(p.expected_bp)} BP` }),
            el("span", { class: "shop-eff-val", text: `${num(p.expected_eff)} ${effUnit(p.currency)}` })),
          el("div", { class: "shop-detail-type" },
            el("span", { class: `shop-risk ${p.risk}`, text: RISK_LABELS[p.risk] || p.risk }),
            p.floor_ratio != null ? el("span", { class: "stat", text: `하위10% = 평균의 ${Math.round(p.floor_ratio * 100)}%` }) : null))
      : null;

    const hero = el("section", { class: "shop-detail-hero" },
      el("div", { class: "shop-detail-hero-head" },
        p.image ? el("img", { src: p.image, alt: "", class: "shop-detail-thumb", onerror() { this.remove(); } }) : null,
        el("div", { class: "shop-detail-title-wrap" },
          el("div", { class: "shop-title-line" },
            el("h3", { class: "shop-detail-title", text: p.name }),
            inRec ? el("span", { class: "shop-in-rec", text: "추천" }) : null),
          el("p", { class: "stat shop-detail-meta", text: metaParts.join(" · ") }))),
      heroHeadline);

    const pos = (v, mean) => `${Math.min(100, Math.max(0, (v / (2 * Math.max(1, mean))) * 100)).toFixed(1)}%`;
    const distSection = hasDist
      ? el("section", { class: "shop-detail-section" },
          el("h4", { text: "기대 BP 분포" }),
          el("div", {
            class: "shop-bar",
            role: "img",
            ariaLabel: `하위 10% ${formatBpShort(p.bottom10_bp)} BP, 중간값 ${formatBpShort(p.median_bp)} BP, 평균 ${formatBpShort(p.expected_bp)} BP, 상위 10% ${formatBpShort(p.top10_bp)} BP`,
          },
            el("span", { class: `shop-bar-range ${p.risk}`, style: `left:${pos(Number(p.bottom10_bp), Number(p.expected_bp))};width:calc(${pos(Number(p.top10_bp), Number(p.expected_bp))} - ${pos(Number(p.bottom10_bp), Number(p.expected_bp))})` }),
            el("span", { class: "shop-bar-mean", title: "평균" }),
            el("span", { class: "shop-bar-median", style: `left:${pos(Number(p.median_bp), Number(p.expected_bp))}`, title: "중간값" })),
          el("div", { class: "shop-detail-grid" },
            ...[
              ["하위 10%", p.bottom10_bp, p.bottom10_eff],
              ["중간값", p.median_bp, p.median_eff],
              ["평균", p.expected_bp, p.expected_eff],
              ["상위 10%", p.top10_bp, p.top10_eff],
            ].map(([label, bp, eff]) => el("div", { class: "shop-detail-cell" },
              el("span", { class: "k", text: label }),
              el("strong", { class: "v", text: `${formatBpShort(bp)} BP` }),
              el("span", { class: "s", text: `${num(eff)} ${effUnit(p.currency)}` })))),
          p.max_purchases && p.max_purchases > 1
            ? el("p", {
                class: "stat shop-max-note",
                text: `최대 ${p.max_purchases}회 (${formatPrice(p.price * p.max_purchases, p.currency)}) 구매 시 평균 약 ${formatBpShort(p.expected_bp * p.max_purchases)} BP`,
              })
            : null)
      : null;

    const compStatusLabel = (c) => {
      if (c.status === "exact") return c.total_expected;
      if (c.status === "partial") return `${c.total_expected} (일부)`;
      if (c.status === "no_price_data") return "시세 없음";
      if (c.status === "non_bp") return "비BP";
      return "확률 대기";
    };

    const compsList = p.components || [];
    const compsSection = el("section", { class: "shop-detail-section" },
      el("h4", { text: `구성품 (${compsList.length}종)` }),
      compsList.length
        ? el("div", { class: "shop-detail-comps" },
            ...compsList.map((c) => {
              const share = p.expected_bp > 0 && c.total_expected_bp > 0
                ? `${Math.round((c.total_expected_bp / p.expected_bp) * 100)}%`
                : null;
              const subList = c.sub_items || [];
              const subNode = subList.length >= 4
                ? el("details", { class: "shop-sub-fold" },
                    el("summary", { text: `세부 구성품 ${subList.length}종 보기` }),
                    el("div", { class: "shop-sub-items" }, ...subList.map((si) => el("span", { text: `· ${si}` }))))
                : subList.length
                  ? el("div", { class: "shop-sub-items" }, ...subList.map((si) => el("span", { text: `· ${si}` })))
                  : null;
              return el("div", { class: "shop-detail-comp" },
                el("div", { class: "shop-comp-row" },
                  el("strong", { text: `${c.name} ×${c.qty}` }),
                  el("div", { class: "shop-comp-right" },
                    share ? el("span", { class: "shop-comp-share", text: share }) : null,
                    el("span", { class: c.status === "exact" ? "stat" : "shop-comp-warn", text: compStatusLabel(c) }))),
                c.qty > 1 && c.status === "exact"
                  ? el("span", { class: "stat shop-comp-unit", text: `개당 ${c.unit_expected}` })
                  : null,
                subNode);
            }))
        : el("p", { class: "stat", text: "등록된 구성품 정보가 없어요." }));

    const statusNote = cov === "partial"
      ? ((p.unresolved_count || 0) === 0
        ? "비BP 구성품은 BP 계산에서 제외됐어요."
        : `확률표 미반영 구성품(${p.unresolved_count}종)을 제외한 수치예요.`)
      : cov === "pending_prob"
        ? "확률표 미반영으로 기대 BP를 계산할 수 없어요."
        : cov === "non_bp"
          ? "BP로 환산되지 않는 이벤트·시뮬레이션 재화 상품이에요."
          : null;

    const foot = el("div", { class: "shop-detail-foot" },
      statusNote ? el("p", { class: "stat shop-detail-status", text: statusNote }) : null,
      el("div", { class: "shop-links" },
        p.url ? el("a", { href: p.url, onclick: () => recordFeature("shop_external"), target: "_blank", rel: "noopener noreferrer", text: "웹상점 ↗" }) : null,
        probUrl ? el("a", { href: probUrl, target: "_blank", rel: "noopener noreferrer", text: "공식 확률표 ↗" }) : null));

    shopDetailWrap.replaceChildren(...[topBar, hero, distSection, compsSection, foot].filter(Boolean));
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
      state.shopHasSpecial = Boolean(d.has_special);
      ensureCatSeg(state.shopHasSpecial);
      state.shopMeta = d;
      state.shopProducts = d.products || [];
      renderShopList();
      if (state.shopSelected) {
        const refreshed = state.shopProducts.find((p) => p.id != null && String(p.id) === String(state.shopSelected.id));
        if (refreshed) {
          state.shopSelected = refreshed;
          renderShopDetail(refreshed);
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
      if (shopRecCard.open) loadShopRecommend();
    }
  }

  function setShopState({ category, budget, style, risk } = {}) {
    if (category && ["fc", "mileage", "special"].includes(category)) {
      if (category !== state.shopCategory) {
        state.shopBudgetByCat[state.shopCategory] = state.shopBudget;
        state.shopCategory = category;
        state.shopRecLoadedKey = null;
        state.shopRec = null;
        state.shopRecIds = new Set();
        if (budget == null) {
          state.shopBudget = state.shopBudgetByCat[category] ?? (category === "mileage" ? 100_000 : 10_000);
        }
      }
    }
    if (budget != null && Number.isFinite(Number(budget)) && Number(budget) >= 1) {
      state.shopBudget = Math.min(10_000_000, Math.round(Number(budget)));
      state.shopBudgetByCat[state.shopCategory] = state.shopBudget;
      state.shopRecLoadedKey = null;
      shopRecCard.open = true;
    }
    if (style && ["expected", "stable", "gamble"].includes(style)) {
      state.shopStyle = style;
      state.shopMetric = style === "stable" ? "bottom10" : style === "gamble" ? "top10" : "expected";
      state.shopPerCurrency = true;
      state.shopRecLoadedKey = null;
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
    if (shopRecCard.open) loadShopRecommend();
  }

  function getViewContext() {
    if (state.tab === "shop") {
      return {
        sub_tab: "shop",
        shop_category: state.shopCategory,
        shop_budget: state.shopBudget,
        shop_style: state.shopStyle,
        ...(state.shopSelected ? { selected: String(state.shopSelected.name || "").slice(0, 60) } : {}),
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
    setTab,
    setShopState,
    getViewContext,
  };
}
