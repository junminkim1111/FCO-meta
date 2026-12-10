// Efficiency view (효율: 강화 효율 TOP + 시뮬레이터 / 상점 효율).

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
    tab: "upgrade", // "upgrade" | "shop"
    upgSub: "top",  // "top" | "sim"
    saleType: "pc", // "pc" | "home" | "use"
    topClass: true,
    coupon: 40,     // 0 | 30 | 40 | 50
    grade: 7,
    sort: "return_rate",
    minPrice: 1_000_000,
    simCard: null,
    simGrade: 7,
    simGauge: 5,
    overrides: { material: null, current: null, success: null },
    shopCategory: "fc",
    shopMetric: "expected",
    shopPerCurrency: true,
    shopQuery: "",
    upgSeq: 0,
    shopSeq: 0,
  };

  const tabSeg = el("div", { class: "seg", role: "radiogroup", ariaLabel: "효율 메뉴" });
  const tabBtns = [
    ["upgrade", "강화 효율"],
    ["shop", "상점 효율"],
  ].map(([val, label]) => {
    const b = el("button", { type: "button", text: label, role: "radio" });
    b.addEventListener("click", () => setTab(val));
    return b;
  });
  tabSeg.append(...tabBtns);

  const head = el("div", { class: "tools-head" },
    el("div", { class: "rec-title-wrap" },
      el("h2", { text: "효율 분석" }),
      el("span", { class: "stat", text: "강화 기대값·회수율 · 상점 상품 분포" })),
    tabSeg);

  const upgPane = el("div", { class: "eff-pane" });
  const shopPane = el("div", { class: "eff-pane", hidden: true });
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

  function renderFeeBar() {
    const { feePct } = sellMult();
    const saleSeg = el("div", { class: "seg" },
      ...[["pc", "PC방"], ["home", "집"], ["use", "실사용"]].map(([v, lbl]) => {
        const b = el("button", { type: "button", class: state.saleType === v ? "on" : "", text: lbl });
        b.addEventListener("click", () => {
          state.saleType = v;
          renderFeeBar();
          if (state.upgSub === "top") loadUpgradeTop(); else renderSimulator();
        });
        return b;
      }));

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

    const cpSel = el("select", { class: "rk-sort", ariaLabel: "수수료 쿠폰", disabled: state.saleType === "use" },
      ...[0, 30, 40, 50].map((v) => el("option", { value: String(v), text: v === 0 ? "쿠폰 없음" : `쿠폰 ${v}%` })));
    cpSel.value = String(state.coupon);
    cpSel.addEventListener("change", () => {
      state.coupon = Number(cpSel.value);
      renderFeeBar();
      if (state.upgSub === "top") loadUpgradeTop(); else renderSimulator();
    });

    feeBar.replaceChildren(
      el("div", { class: "eff-fee-controls" }, saleSeg, topBtn, cpSel),
      el("span", { class: "fee-rate-chip", text: `적용 수수료 ${feePct.toFixed(1)}%` }));
  }

  function renderUpgSubBar() {
    const seg = el("div", { class: "seg" },
      ...[["top", "단계별 효율 순위"], ["sim", "선수별 시뮬레이터"]].map(([v, lbl]) => {
        const b = el("button", { type: "button", class: state.upgSub === v ? "on" : "", text: lbl });
        b.addEventListener("click", () => setUpgSub(v));
        return b;
      }));
    upgSubBar.replaceChildren(seg);
  }

  function setUpgSub(next) {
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

    const sortSel = el("select", { class: "rk-sort", ariaLabel: "정렬 기준" },
      el("option", { value: "return_rate", text: "회수율 높은순" }),
      el("option", { value: "profit", text: "기대 수익 높은순" }));
    sortSel.value = state.sort;
    sortSel.addEventListener("change", () => { state.sort = sortSel.value; loadUpgradeTop(); });

    const minSel = el("select", { class: "rk-sort", ariaLabel: "최소 현재가" },
      el("option", { value: "0", text: "전체 가격" }),
      el("option", { value: "1000000", text: "100만 이상" }),
      el("option", { value: "100000000", text: "1억 이상" }),
      el("option", { value: "1000000000", text: "10억 이상" }),
      el("option", { value: "10000000000", text: "100억 이상" }));
    minSel.value = String(state.minPrice);
    minSel.addEventListener("change", () => { state.minPrice = Number(minSel.value); loadUpgradeTop(); });

    const listEl = el("div", { class: "eff-list-box" }, el("p", { class: "stat", text: "강화 기대값을 계산하는 중…" }));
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
  const simBody = el("div", { class: "eff-sim-body" }, el("p", { class: "stat", text: "선수를 불러오는 중…" }));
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
    const actualRate = baseRate * (state.simGauge / 5);
    const succNet = succPrice * mult;

    const breakDist = c.break_dist[String(g)] || { "1": 1 };
    let failEv = 0;
    const breakEntries = Object.entries(breakDist).map(([rk, prob]) => {
      const rp = Number(c.prices[rk] || 0);
      failEv += rp * Number(prob);
      return { grade: Number(rk), prob: Number(prob), price: rp };
    });

    const totalCost = currPrice + matCost;
    const expectedRecovery = actualRate * succNet + (1 - actualRate) * failEv;
    const expectedProfit = expectedRecovery - totalCost;
    const retRate = totalCost > 0 ? expectedRecovery / totalCost : 0;
    const isGain = expectedProfit >= 0;

    const cardHead = el("div", { class: "tr-player-card" },
      photo({ sp_id: c.spid, pid: c.pid, name: c.name, grade: g }),
      el("div", { class: "tr-p-meta" },
        el("div", { class: "tr-p-name" },
          c.season_img ? el("img", { src: c.season_img, alt: c.season_code || "", class: "pick-ss", onerror() { this.remove(); } }) : null,
          el("strong", { text: c.name })),
        el("div", { class: "stat", text: `${c.main_position || "-"} · ${g}강 OVR ${matInfo.eff_ovr || c.base_ovr}` })),
      el("span", { class: "eff-prob-badge", text: `성공 ${(actualRate * 100).toFixed(2)}%` }));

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
    const gaugeLabel = el("strong", { text: `${state.simGauge.toFixed(1)} 칸 (${Math.round((state.simGauge / 5) * 100)}%)` });
    gaugeRange.addEventListener("input", () => {
      state.simGauge = Number(gaugeRange.value);
      renderSimulator();
    });

    const hero = el("div", { class: `eff-sim-hero ${isGain ? "gain" : "loss"}` },
      el("div", {},
        el("span", { class: "k", text: "1회 기대 손익" }),
        el("strong", { class: "v", text: (isGain ? "+" : "") + formatBpShort(expectedProfit) + " BP" })),
      el("div", { class: "right" },
        el("span", { class: "k", text: "회수율" }),
        el("strong", { class: "v", text: `${retRate.toFixed(2)}배` })));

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
    simDrop.hidden = true;
    simBody.replaceChildren(el("p", { class: "stat", text: "강화 시세 정보를 불러오는 중…" }));
    try {
      state.simCard = await api(`/api/efficiency/upgrade/card/${spid}`);
      renderSimulator();
    } catch (e) {
      simBody.replaceChildren(el("p", { class: "error", text: e.message }));
    }
  }

  async function initSimulator() {
    if (state.simCard) return;
    try {
      const res = await api("/api/cards/search?limit=1");
      const first = res.cards?.[0];
      if (first) loadSimCard(first.spid);
      else simBody.replaceChildren(el("p", { class: "stat", text: "DB에 강화 시세 데이터가 아직 없어요." }));
    } catch (e) {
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
  // 2. 상점 효율 (기댓값 · 중간값 · 상위 10% · 하위 10%)
  // =========================================================================
  const shopControls = el("div", { class: "shop-controls" });
  const shopList = el("div", { class: "shop-list" });
  shopPane.replaceChildren(shopControls, shopList);

  function renderShopControls() {
    const catSeg = el("div", { class: "seg" },
      ...[["fc", "FC 아이템"], ["mileage", "마일리지"], ["special", "스페셜 상점"]].map(([v, lbl]) => {
        const b = el("button", { type: "button", class: state.shopCategory === v ? "on" : "", text: lbl });
        b.addEventListener("click", () => { state.shopCategory = v; loadShop(); });
        return b;
      }));

    const metricTabs = el("div", { class: "rk-tiers shop-metrics", role: "group", ariaLabel: "상점 효율 정렬 지표" },
      ...[["expected", "기댓값 순"], ["median", "중간값 순"], ["top10", "상위 10% 순"], ["bottom10", "하위 10% 순"]].map(([v, lbl]) => {
        const b = el("button", { type: "button", class: state.shopMetric === v ? "on" : "", text: lbl });
        b.addEventListener("click", () => { state.shopMetric = v; loadShop(); });
        return b;
      }));

    const unitBtn = el("button", {
      type: "button",
      class: state.shopPerCurrency ? "eff-pill on" : "eff-pill",
      text: state.shopPerCurrency ? "재화 1당 BP 효율" : "총 기대 BP 기준",
    });
    unitBtn.addEventListener("click", () => {
      state.shopPerCurrency = !state.shopPerCurrency;
      loadShop();
    });

    const qIn = el("input", {
      type: "search", class: "rk-search", placeholder: "상품명 검색…", value: state.shopQuery, ariaLabel: "상품명 검색",
    });
    let st = 0;
    qIn.addEventListener("input", () => {
      clearTimeout(st);
      st = setTimeout(() => { state.shopQuery = qIn.value.trim(); loadShop(); }, 250);
    });

    shopControls.replaceChildren(
      el("div", { class: "eff-filter-row" }, catSeg, unitBtn),
      metricTabs,
      qIn);
  }

  async function loadShop() {
    renderShopControls();
    const seq = ++state.shopSeq;
    shopList.replaceChildren(el("p", { class: "stat", text: "상점 효율 데이터를 불러오는 중…" }));
    try {
      const q = new URLSearchParams({
        category: state.shopCategory,
        metric: state.shopMetric,
        per_currency: String(state.shopPerCurrency),
      });
      if (state.shopQuery) q.set("q", state.shopQuery);
      const d = await api("/api/efficiency/shop?" + q.toString());
      if (seq !== state.shopSeq) return;

      const prods = d.products || [];
      if (!prods.length) {
        shopList.replaceChildren(el("div", { class: "shop-empty" },
          el("strong", { text: "상점 상품·확률 데이터 동기화 대기 중" }),
          el("p", { class: "stat", text: d.note || "조건에 맞는 상품이 없어요." }),
          el("div", { class: "shop-empty-chips" },
            el("span", { class: "match-chip", text: "기댓값 분포 엔진 준비 완료" }),
            el("span", { class: "match-chip", text: "중간값 · 상위 10% · 하위 10% 정렬 지원" }))));
        return;
      }

      const metricLabels = { expected: "기댓값", median: "중간값", top10: "상위 10%", bottom10: "하위 10%" };
      const rows = prods.map((p, idx) => {
        const keyBp = `${state.shopMetric}_bp`;
        const keyEff = `${state.shopMetric}_eff`;
        const mainText = state.shopPerCurrency && p[keyEff] != null
          ? `${p[keyEff].toLocaleString()} BP / ${p.currency}`
          : `${p[state.shopMetric]} BP`;

        const comps = (p.components || []).map((c) => el("div", { class: "shop-comp-row" },
          el("span", { text: `${c.name} × ${c.qty}` }),
          el("span", { class: "stat", text: c.total_expected })));

        return el("details", { class: "shop-row" },
          el("summary", {},
            el("span", { class: "rk-num", text: String(idx + 1) }),
            el("div", { class: "shop-name-wrap" },
              el("strong", { text: p.name }),
              el("span", { class: "stat", text: `${p.price.toLocaleString()} ${p.currency} · ${metricLabels[state.shopMetric]} ${p[state.shopMetric]}` })),
            el("div", { class: "shop-val-col" },
              el("strong", { class: "shop-main-val", text: mainText }),
              el("span", { class: "stat", text: `중간 ${p.median} · 상10 ${p.top10} · 하10 ${p.bottom10}` }))),
          comps.length ? el("div", { class: "shop-comp-list" }, ...comps) : null);
      });
      shopList.replaceChildren(...rows);
    } catch (e) {
      if (seq !== state.shopSeq) return;
      shopList.replaceChildren(el("p", { class: "error", text: e.message }));
    }
  }

  function setTab(next) {
    state.tab = next;
    tabBtns.forEach((b, i) => {
      const val = i === 0 ? "upgrade" : "shop";
      const on = val === state.tab;
      b.classList.toggle("on", on);
      b.setAttribute("aria-checked", String(on));
    });
    upgPane.hidden = state.tab !== "upgrade";
    shopPane.hidden = state.tab !== "shop";
    if (state.tab === "upgrade") {
      renderFeeBar();
      setUpgSub(state.upgSub);
    } else {
      loadShop();
    }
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
    },
    setTab,
  };
}
