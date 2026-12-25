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
    simWant: null, // 고른(불러오는 중인) 카드. 늦게 온 다른 카드의 응답은 버린다
    simGrade: 7,
    simGauge: 5,
    overrides: { material: null, current: null, success: null },
    shopCategory: "fc",
    shopQuery: "",
    upgSeq: 0,
    shopSeq: 0,
  };

  const tabSeg = rubberSegment({
    ariaLabel: "효율 메뉴",
    value: state.tab,
    items: [{ value: "upgrade", label: "강화 효율" }, { value: "shop", label: "상점 효율" }],
    onChange: (v) => setTab(v),
  });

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
  // 2. 상점 효율 (기댓값 · 중간값 · 상위 10% · 하위 10%)
  // =========================================================================
  const shopControls = el("div", { class: "shop-controls" });
  const shopList = el("div", { class: "shop-list" });
  shopPane.replaceChildren(shopControls, shopList);

  function trackShop() {
    recordFeature(state.shopCategory + "_open");
  }
  const catSeg = rubberSegment({
    ariaLabel: "상점 분류",
    value: state.shopCategory,
    items: [{ value: "fc", label: "FC 아이템" }, { value: "mileage", label: "마일리지" }, { value: "special", label: "스페셜 상점" }],
    onChange: (v) => { if (v !== state.shopCategory) { state.shopCategory = v; trackShop(); loadShop(); } },
  });

  // 검색칸은 한 번만 만든다 (목록을 부를 때마다 새로 만들면 입력하던 글자와 포커스를 잃는다)
  const shopSearchIn = el("input", {
    type: "search", class: "rk-search", placeholder: "상품명 검색…", ariaLabel: "상품명 검색",
  });
  let shopTimer = 0;
  shopSearchIn.addEventListener("input", () => {
    clearTimeout(shopTimer);
    shopTimer = setTimeout(() => { state.shopQuery = shopSearchIn.value.trim(); if (state.shopQuery) recordFeature("shop_search"); loadShop(); }, 250);
  });
  shopControls.replaceChildren(
    el("div", { class: "eff-filter-row" }, catSeg, el("span", { class: "stat", text: "평균 BP / 재화 1 높은 순" })),
    shopSearchIn);

  async function loadShop() {
    catSeg.set(state.shopCategory);
    const seq = ++state.shopSeq;
    shopList.replaceChildren(el("div", { class: "rec-loading" }, el("div", { class: "logo-loader", role: "status", ariaLabel: "불러오는 중" })));
    try {
      const q = new URLSearchParams({ category: state.shopCategory }); // 기본 정렬 = 평균(expected) BP/재화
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
            el("span", { class: "match-chip", text: "중간값 · 상위 10% · 하위 10% 정렬 지원" }),
            d.prob_url ? el("a", { class: "match-chip shop-link-chip", href: d.prob_url, target: "_blank", rel: "noopener noreferrer", text: "넥슨 공식 확률표 ↗" }) : null)));
        return;
      }

      const exactCount = (d.exact_count || 0) + (d.partial_count || 0);
      const pendingCount = d.pending_count || 0;
      const syncDate = d.updated_at ? String(d.updated_at).slice(0, 10) : "-";
      const metaSummary = pendingCount === 0
        ? `웹상점 동기화 ${syncDate} · 공식 확률 반영 ${exactCount}개`
        : `웹상점 동기화 ${syncDate} · 계산 가능 ${exactCount}개 · 확률표 대기 ${pendingCount}개`;
      const metaBar = el("div", { class: "shop-meta-bar" },
        el("span", { class: "stat", text: metaSummary }),
        d.prob_url ? el("a", { class: "shop-meta-link", href: d.prob_url, target: "_blank", rel: "noopener noreferrer", text: "넥슨 공식 확률표 ↗" }) : null);

      const badgeFor = (cov, prod) => {
        if (cov === "partial") {
          const text = (prod?.unresolved_count || 0) === 0 ? "비BP 포함" : "일부 확률 반영";
          return el("span", { class: "shop-badge partial", text });
        }
        if (cov === "pending_prob") return el("span", { class: "shop-badge pending", text: "확률표 필요" });
        if (cov === "non_bp") return el("span", { class: "shop-badge non-bp", text: "비BP 상품" });
        return null;
      };

      const compStatusText = (c) => {
        if (c.status === "exact") return c.total_expected;
        if (c.status === "partial") return `${c.total_expected} (비BP 제외)`;
        if (c.status === "no_price_data") return "시세 없음";
        if (c.status === "non_bp") return "비BP";
        return "확률표 필요";
      };

      const riskLabels = { stable: "안정형", balanced: "균형형", gamble: "도박형" };
      // 막대: 0 ~ 평균의 2배. 평균은 늘 가운데라, 막대 모양만으로 상품끼리 분포를 비교할 수 있다.
      const num = (v) => Math.round(v).toLocaleString();
      const pos = (v, mean) => `${Math.min(100, Math.max(0, (v / (2 * mean)) * 100)).toFixed(1)}%`;
      const distBar = (p) => {
        const mean = Number(p.expected_eff);
        const lo = Number(p.bottom10_eff), mid = Number(p.median_eff), hi = Number(p.top10_eff);
        const per = `BP/${p.currency}`;
        return el("div", { class: "shop-dist" },
          el("span", { class: `shop-risk ${p.risk}`, text: riskLabels[p.risk] }),
          el("div", { class: "shop-bar", role: "img",
            ariaLabel: `하위 10% ${num(lo)}, 중간값 ${num(mid)}, 평균 ${num(mean)}, 상위 10% ${num(hi)} ${per}` },
            el("span", { class: `shop-bar-range ${p.risk}`, style: `left:${pos(lo, mean)};width:calc(${pos(hi, mean)} - ${pos(lo, mean)})` }),
            el("span", { class: "shop-bar-mean", title: "평균" }),
            el("span", { class: "shop-bar-median", style: `left:${pos(mid, mean)}`, title: "중간값" })),
          el("span", { class: "stat shop-dist-nums", text: `하위10% ${num(lo)} · 중간 ${num(mid)} · 상위10% ${num(hi)}` }));
      };

      const rows = prods.map((p, idx) => {
        const cov = p.coverage || "exact";
        const hasDist = (cov === "exact" || cov === "partial") && p.risk;
        const middle = hasDist
          ? distBar(p)
          : el("span", { class: "stat", text: cov === "non_bp" ? "비BP 상품 (시뮬·이벤트 재화)" : "확률표가 없어 계산 못 함 · 구성품 보기 ▾" });
        const valCol = hasDist
          ? el("div", { class: "shop-val-col" },
              el("strong", { class: "shop-main-val", text: num(Number(p.expected_eff)) }),
              el("span", { class: "stat", text: `평균 BP/${p.currency}` }))
          : el("div", { class: "shop-val-col" }, el("strong", { class: "shop-main-val muted", text: "-" }));

        const subSummary = `${p.price.toLocaleString()} ${p.currency}` + (p.limit ? ` · ${p.limit}` : "");

        const comps = (p.components || []).map((c) => el("div", { class: "shop-comp-block" },
          el("div", { class: "shop-comp-row" },
            el("span", { text: `${c.name} × ${c.qty}` }),
            el("span", { class: c.status === "exact" ? "stat" : "shop-comp-warn", text: compStatusText(c) })),
          c.sub_items?.length
            ? el("div", { class: "shop-sub-items" }, ...c.sub_items.map((si) => el("span", { text: `· ${si}` })))
            : null));

        const links = (p.url || d.prob_url)
          ? el("div", { class: "shop-links" },
              p.url ? el("a", { href: p.url, onclick: () => recordFeature("shop_external"), target: "_blank", rel: "noopener noreferrer", text: "웹상점 보기 ↗" }) : null,
              d.prob_url && cov !== "exact" && cov !== "non_bp"
                ? el("a", { href: d.prob_url, target: "_blank", rel: "noopener noreferrer", text: "공식 확률 확인 ↗" })
                : null)
          : null;

        return el("details", { class: `shop-row cov-${cov}`, ontoggle(e) { if (e.currentTarget.open) recordFeature("shop_product"); } },
          el("summary", {},
            el("span", { class: "rk-num", text: String(idx + 1) }),
            el("div", { class: "shop-lead" },
              p.image ? el("img", { src: p.image, alt: "", class: "shop-thumb", loading: "lazy", onerror() { this.remove(); } }) : null,
              el("div", { class: "shop-name-wrap" },
                el("div", { class: "shop-title-line" },
                  el("strong", { text: p.name }),
                  badgeFor(cov, p)),
                el("span", { class: "stat", text: subSummary }))),
            middle,
            valCol),
          (comps.length || links) ? el("div", { class: "shop-comp-list" }, ...comps, links) : null);
      });
      shopList.replaceChildren(metaBar, ...rows);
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
      if (state.tab === "shop") trackShop(); else recordFeature(state.upgSub === "sim" ? "simulator" : "upgrade");
    },
    setTab,
  };
}
