// Convenience calculators view (편의 기능: 수수료 계산기 / 집중훈련 계산기).

const BASE_FEE_PCT = 40n;
const MAX_CAP_BP = 100_000_000_000_000_000_000n; // 1해
const UNIT_LABELS = ["해", "경", "조", "억", "만", "천", "백", ""];
const UNIT_SIZES = [10n ** 20n, 10n ** 16n, 10n ** 12n, 10n ** 8n, 10n ** 4n, 1000n, 100n, 1n];

function formatKoreanBp(val) {
  let rem = typeof val === "bigint" ? val : BigInt(Math.max(0, Math.trunc(Number(val) || 0)));
  if (rem <= 0n) return "0 BP";
  const parts = [];
  for (let i = 0; i < UNIT_LABELS.length; i++) {
    const unit = UNIT_SIZES[i];
    if (rem >= unit) {
      const q = rem / unit;
      rem %= unit;
      parts.push(`${q.toLocaleString()}${UNIT_LABELS[i]}`);
    }
  }
  return `${parts.join(" ")} BP`;
}

function formatCommaBp(val) {
  const n = typeof val === "bigint" ? val : BigInt(Math.max(0, Math.trunc(Number(val) || 0)));
  return n.toLocaleString() + " BP";
}

function parseDigitsBigInt(raw) {
  const clean = String(raw || "").replace(/\D/g, "");
  if (!clean) return 0n;
  const v = BigInt(clean);
  return v >= MAX_CAP_BP ? MAX_CAP_BP - 1n : v;
}

const POS_LIST = ["ST", "CF", "RW", "LW", "CAM", "CM", "RM", "LM", "CDM", "RB", "LB", "RWB", "LWB", "CB", "SW", "GK"];
const FEEL_PRIORITIES = {
  FW: ["속력", "가속력", "드리블", "볼 컨트롤", "민첩성", "골 결정력", "위치 선정", "밸런스", "몸싸움"],
  MF: ["속력", "가속력", "짧은 패스", "시야", "드리블", "볼 컨트롤", "스태미너", "민첩성", "가로채기"],
  DF: ["속력", "가속력", "대인 수비", "태클", "가로채기", "몸싸움", "슬라이딩 태클", "스태미너", "반응 속도"],
  GK: ["GK 반응속도", "GK 다이빙", "GK 핸들링", "GK 위치 선정", "반응 속도", "GK 킥"],
};
const POS_GROUP = {
  ST: "FW", CF: "FW", RW: "FW", LW: "FW",
  CAM: "MF", CM: "MF", RM: "MF", LM: "MF", CDM: "MF",
  RB: "DF", LB: "DF", RWB: "DF", LWB: "DF", CB: "DF", SW: "DF",
  GK: "GK",
};

export function mountToolsView(container, deps) {
  const { api, el, photo, IMG } = deps;

  let activeTab = "fee"; // "fee" | "training"
  let rowSeq = 1;

  // --- Shared header + tab switcher ---
  const tabSeg = el("div", { class: "seg", role: "radiogroup", ariaLabel: "편의 기능 선택" });
  const tabBtns = [
    ["fee", "수수료 계산기"],
    ["training", "집중훈련 계산기"],
  ].map(([val, label]) => {
    const b = el("button", { type: "button", text: label, role: "radio" });
    b.addEventListener("click", () => setTab(val));
    return b;
  });
  tabSeg.append(...tabBtns);

  const head = el("div", { class: "tools-head" },
    el("div", { class: "rec-title-wrap" },
      el("h2", { text: "편의 기능" }),
      el("span", { class: "stat", text: "이적시장 수수료 · 집중훈련 OVR 계산" })),
    tabSeg);

  const feePane = el("div", { class: "tools-pane" });
  const trainPane = el("div", { class: "tools-pane", hidden: true });
  container.replaceChildren(head, feePane, trainPane);

  // =========================================================================
  // 1. 이적시장 수수료 계산기
  // =========================================================================
  const feeState = {
    pcRoom: false,
    topClass: false,
    batchCoupon: 0, // 0, 10, 20, 30, 40, 50
    rows: [{ id: rowSeq++, price: 0n, qty: 1, coupon: 0, maxDiscount: 0n }],
  };

  function calcFee() {
    const baseDiscPct = BigInt((feeState.pcRoom ? 30 : 0) + (feeState.topClass ? 20 : 0));
    let gross = 0n;
    let baseFee = 0n;
    let commonDisc = 0n;
    let couponDisc = 0n;

    for (const r of feeState.rows) {
      const price = r.price > 0n ? r.price : 0n;
      const qty = BigInt(Math.max(1, Math.min(100, r.qty || 1)));
      const rowTotal = price * qty;
      const rowBase = (rowTotal * BASE_FEE_PCT) / 100n;
      const rowCommon = (rowBase * baseDiscPct) / 100n;

      const cp = Math.max(0, Math.min(100, r.coupon || 0));
      const effCp = BigInt(cp >= 1 ? Math.max(0, Math.min(cp, 100 - Number(baseDiscPct))) : 0);
      let rowCoupon = (rowBase * effCp) / 100n;
      const cap = r.maxDiscount > 0n ? r.maxDiscount * qty : 0n;
      if (cap > 0n && rowCoupon > cap) rowCoupon = cap;

      gross += rowTotal;
      baseFee += rowBase;
      commonDisc += rowCommon;
      couponDisc += rowCoupon;
    }
    const finalFee = baseFee - commonDisc - couponDisc;
    const net = gross - finalFee;
    const effRatePct = gross > 0n ? Number((finalFee * 10000n) / gross) / 100 : 40 * (100 - Number(baseDiscPct)) / 100;
    return { gross, baseFee, commonDisc, couponDisc, finalFee, net, effRatePct, baseDiscPct: Number(baseDiscPct) };
  }

  const feeResultEl = el("div", { class: "fee-result" });
  const feeRowsEl = el("div", { class: "fee-rows" });
  const feeDiscountsEl = el("div", { class: "fee-discounts" });

  function renderFeeResult() {
    const res = calcFee();
    feeResultEl.replaceChildren(
      el("div", { class: "fee-hero" },
        el("div", { class: "fee-hero-top" },
          el("span", { class: "k", text: "최종 수령 금액" }),
          el("span", { class: "fee-rate-chip", text: `실질 수수료율 ${res.effRatePct.toFixed(1)}%` })),
        el("strong", { class: "fee-hero-val", text: formatKoreanBp(res.net) }),
        el("span", { class: "stat", text: formatCommaBp(res.net) })),
      el("div", { class: "fee-breakdown" },
        el("div", { class: "fee-b-row" }, el("span", { text: "판매 예정 합계" }), el("strong", { text: formatKoreanBp(res.gross) })),
        el("div", { class: "fee-b-row" }, el("span", { text: "기본 수수료 (40%)" }), el("span", { class: "neg", text: res.baseFee > 0n ? `- ${formatKoreanBp(res.baseFee)}` : "0 BP" })),
        el("div", { class: "fee-b-row" }, el("span", { text: `기본 할인 (${res.baseDiscPct}%)` }), el("span", { class: "pos", text: res.commonDisc > 0n ? `+ ${formatKoreanBp(res.commonDisc)}` : "0 BP" })),
        el("div", { class: "fee-b-row" }, el("span", { text: "쿠폰 추가 할인" }), el("span", { class: "pos", text: res.couponDisc > 0n ? `+ ${formatKoreanBp(res.couponDisc)}` : "0 BP" })),
        el("div", { class: "fee-b-row total" }, el("span", { text: "최종 수수료" }), el("strong", { class: "neg", text: res.finalFee > 0n ? `- ${formatKoreanBp(res.finalFee)}` : "0 BP" }))));
  }

  function renderFeeDiscounts() {
    const mkToggle = (label, on, toggleFn) => {
      const btn = el("button", { type: "button", class: on ? "fee-tog on" : "fee-tog", ariaPressed: String(on) },
        el("span", { class: "fee-tog-t" }, el("strong", { text: label })),
        el("span", { class: "fee-switch", ariaHidden: "true" }, el("i")));
      btn.addEventListener("click", toggleFn);
      return btn;
    };

    const couponPresets = el("div", { class: "rk-tiers fee-cp-presets" },
      ...[0, 10, 20, 30, 40, 50].map((v) => {
        const b = el("button", { type: "button", class: feeState.batchCoupon === v ? "on" : "", text: v === 0 ? "쿠폰 없음" : `${v}%` });
        b.addEventListener("click", () => {
          feeState.batchCoupon = v;
          feeState.rows.forEach((r) => { r.coupon = v; });
          renderFeeDiscounts();
          renderFeeRows();
          renderFeeResult();
        });
        return b;
      }));

    feeDiscountsEl.replaceChildren(
      el("div", { class: "fee-tog-grid" },
        mkToggle("프리미엄 PC방", feeState.pcRoom, () => {
          feeState.pcRoom = !feeState.pcRoom;
          renderFeeDiscounts();
          renderFeeResult();
        }),
        mkToggle("TOP CLASS", feeState.topClass, () => {
          feeState.topClass = !feeState.topClass;
          renderFeeDiscounts();
          renderFeeResult();
        })),
      el("div", { class: "fee-batch-wrap" },
        el("span", { class: "stat", text: "일괄 쿠폰 적용" }),
        couponPresets));
  }

  function renderFeeRows() {
    const cards = feeState.rows.map((r, idx) => {
      const priceInput = el("input", {
        type: "text",
        inputMode: "numeric",
        class: "fee-price-in",
        placeholder: "판매 금액 (BP)",
        value: r.price > 0n ? r.price.toLocaleString() : "",
        ariaLabel: `선수 ${idx + 1} 판매 금액`,
      });
      const priceHint = el("span", { class: "stat fee-hint", text: r.price > 0n ? formatKoreanBp(r.price) : "예: 100억 → 10000000000 또는 아래 단위 버튼" });

      priceInput.addEventListener("input", () => {
        r.price = parseDigitsBigInt(priceInput.value);
        priceHint.textContent = r.price > 0n ? formatKoreanBp(r.price) : "예: 100억 → 아래 +100억 버튼 활용";
        renderFeeResult();
      });
      priceInput.addEventListener("blur", () => {
        priceInput.value = r.price > 0n ? r.price.toLocaleString() : "";
      });

      const quickUnits = el("div", { class: "fee-units" },
        ...[
          ["+1000만", 10_000_000n],
          ["+1억", 100_000_000n],
          ["+10억", 1_000_000_000n],
          ["+100억", 10_000_000_000n],
        ].map(([lbl, add]) => {
          const b = el("button", { type: "button", text: lbl });
          b.addEventListener("click", () => {
            const next = r.price + add;
            r.price = next < MAX_CAP_BP ? next : MAX_CAP_BP - 1n;
            priceInput.value = r.price.toLocaleString();
            priceHint.textContent = formatKoreanBp(r.price);
            renderFeeResult();
          });
          return b;
        }),
        (() => {
          const clr = el("button", { type: "button", class: "clr", text: "비우기" });
          clr.addEventListener("click", () => {
            r.price = 0n;
            priceInput.value = "";
            priceHint.textContent = "판매 금액을 입력하세요";
            renderFeeResult();
          });
          return clr;
        })());

      const qtyIn = el("input", {
        type: "number", min: 1, max: 100, class: "fee-sm-in", value: String(r.qty), ariaLabel: "수량",
      });
      qtyIn.addEventListener("input", () => {
        r.qty = Math.max(1, Math.min(100, parseInt(qtyIn.value, 10) || 1));
        renderFeeResult();
      });

      const cpIn = el("input", {
        type: "number", min: 0, max: 100, class: "fee-sm-in", value: String(r.coupon), ariaLabel: "쿠폰 할인 %",
      });
      cpIn.addEventListener("input", () => {
        r.coupon = Math.max(0, Math.min(100, parseInt(cpIn.value, 10) || 0));
        renderFeeResult();
      });

      const capIn = el("input", {
        type: "text", inputMode: "numeric", class: "fee-cap-in", placeholder: "무제한",
        value: r.maxDiscount > 0n ? r.maxDiscount.toLocaleString() : "", ariaLabel: "최대 할인 한도 BP",
      });
      capIn.addEventListener("input", () => {
        r.maxDiscount = parseDigitsBigInt(capIn.value);
        renderFeeResult();
      });

      const delBtn = el("button", {
        type: "button", class: "fee-del", text: "✕", ariaLabel: "항목 삭제", disabled: feeState.rows.length <= 1,
      });
      delBtn.addEventListener("click", () => {
        if (feeState.rows.length <= 1) return;
        feeState.rows.splice(idx, 1);
        renderFeeRows();
        renderFeeResult();
      });

      return el("div", { class: "fee-row" },
        el("div", { class: "fee-row-top" },
          el("span", { class: "fee-idx", text: `판매 항목 ${idx + 1}` }),
          delBtn),
        el("div", { class: "fee-price-box" }, priceInput, priceHint),
        quickUnits,
        el("div", { class: "fee-row-opts" },
          el("label", {}, el("span", { text: "수량" }), qtyIn),
          el("label", {}, el("span", { text: "쿠폰(%)" }), cpIn),
          el("label", { class: "wide" }, el("span", { text: "최대 할인 한도(BP)" }), capIn)));
    });

    const addBtn = el("button", { type: "button", class: "fee-add-btn", text: "+ 판매 선수 추가" });
    addBtn.addEventListener("click", () => {
      feeState.rows.push({ id: rowSeq++, price: 0n, qty: 1, coupon: feeState.batchCoupon, maxDiscount: 0n });
      renderFeeRows();
      renderFeeResult();
    });

    feeRowsEl.replaceChildren(...cards, addBtn);
  }

  feePane.replaceChildren(
        feeRowsEl,
    feeDiscountsEl,
    feeResultEl);
  renderFeeRows();
  renderFeeDiscounts();
  renderFeeResult();

  // =========================================================================
  // 2. 집중훈련 (집훈) 계산기
  // =========================================================================
  const trState = {
    card: null,
    pos: "ST",
    grade: 5,
    adapt: 5,
    tcBonus: 0,
    deltas: {}, // statName -> 0 | 1 | 2
    searchResults: [],
    popularCards: [],
  };

  const trSearchIn = el("input", {
    type: "search",
    class: "rec-input",
    placeholder: "선수 이름 검색 (예: 굴리트, 음바페, 호날두)",
    ariaLabel: "집중훈련 선수 검색",
    autocomplete: "off",
  });
  const trDropdown = el("div", { class: "tr-dropdown", hidden: true });
  const trPopularWrap = el("div", { class: "tr-popular" });
  const trWorkWrap = el("div", { class: "tr-work" }, el("p", { class: "stat", text: "선수 데이터를 불러오는 중…" }));

  trainPane.replaceChildren(
    el("div", { class: "tr-search-wrap" }, trSearchIn, trDropdown),
    trPopularWrap,
    trWorkWrap);

  function computeOvrState() {
    const c = trState.card;
    if (!c) return null;
    const weights = c.weights[trState.pos] || c.weights.ST || {};
    const adaptBonus = Math.max(0, trState.adapt - 1);
    const gradeInc = Number(c.ovr_increase[String(trState.grade)] || 0);
    const baseBonus = gradeInc + adaptBonus + trState.tcBonus;

    let baseWeighted = 0;
    let trainedWeighted = 0;
    let used = 0;
    for (const v of Object.values(trState.deltas)) used += v || 0;
    for (const [stat, w] of Object.entries(weights)) {
      const val = Number(c.stats[stat] || 0);
      baseWeighted += val * w;
      trainedWeighted += (val + (trState.deltas[stat] || 0)) * w;
    }
    const baseOvr = Math.floor(baseWeighted / 100) + baseBonus;
    const curOvr = Math.floor(trainedWeighted / 100) + baseBonus;
    const maxPts = trState.grade >= 11 ? 12 : 10;
    const pointsToNext = 100 - (trainedWeighted % 100);
    return { weights, baseBonus, baseOvr, curOvr, baseWeighted, trainedWeighted, used, maxPts, pointsToNext };
  }

  function applyOvrPlusOne() {
    const calc = computeOvrState();
    if (!calc) return;
    const need = calc.pointsToNext;
    const remBudget = calc.maxPts - calc.used;
    if (remBudget <= 0) return;

    // Candidate single-point increments (+1 or +2 weighted contribution) from remaining room on weighted stats
    const cands = [];
    for (const [stat, w] of Object.entries(calc.weights)) {
      const curD = trState.deltas[stat] || 0;
      for (let step = curD; step < 2; step++) cands.push({ stat, w });
    }
    cands.sort((a, b) => b.w - a.w);
    if (cands.slice(0, remBudget).reduce((s, x) => s + x.w, 0) < need) return; // cannot reach next OVR

    // Bounded search for minimum points `k` in 1..remBudget reaching >= need
    for (let targetK = 1; targetK <= remBudget; targetK++) {
      let bestPick = null;
      const dfs = (idx, leftK, gained, picked) => {
        if (bestPick) return;
        if (leftK === 0) {
          if (gained >= need) bestPick = [...picked];
          return;
        }
        if (idx >= cands.length || cands.length - idx < leftK) return;
        // upper bound pruning
        let ub = gained;
        for (let i = 0; i < leftK; i++) ub += cands[idx + i].w;
        if (ub < need) return;

        picked.push(cands[idx].stat);
        dfs(idx + 1, leftK - 1, gained + cands[idx].w, picked);
        picked.pop();
        if (!bestPick) dfs(idx + 1, leftK, gained, picked);
      };
      dfs(0, targetK, 0, []);
      if (bestPick) {
        for (const s of bestPick) trState.deltas[s] = (trState.deltas[s] || 0) + 1;
        renderTrainingBody();
        return;
      }
    }
  }

  function applyMaxOvr() {
    trState.deltas = {};
    const calc = computeOvrState();
    if (!calc) return;
    const sorted = Object.entries(calc.weights).sort((a, b) => b[1] - a[1]);
    let left = calc.maxPts;
    for (const [stat] of sorted) {
      if (left <= 0) break;
      const add = Math.min(2, left);
      trState.deltas[stat] = add;
      left -= add;
    }
    renderTrainingBody();
  }

  function applyFeelRec() {
    trState.deltas = {};
    const calc = computeOvrState();
    if (!calc) return;
    const grp = POS_GROUP[trState.pos] || "MF";
    const list = FEEL_PRIORITIES[grp] || FEEL_PRIORITIES.MF;
    let left = calc.maxPts;
    for (const stat of list) {
      if (left <= 0) break;
      if (!(stat in trState.card.stats)) continue;
      const add = Math.min(2, left);
      trState.deltas[stat] = add;
      left -= add;
    }
    renderTrainingBody();
  }

  function renderTrainingBody() {
    const c = trState.card;
    if (!c) return;
    const calc = computeOvrState();
    const foot = c.left_foot && c.right_foot ? (c.left_foot === 5 && c.right_foot === 5 ? "양발" : `L${c.left_foot}·R${c.right_foot}`) : "";
    const traitsText = (c.traits || []).slice(0, 3).join(", ");

    const heroDelta = calc.curOvr - calc.baseOvr;
    const progressPct = Math.max(0, Math.min(100, 100 - calc.pointsToNext));

    const playerCard = el("div", { class: "tr-player-card" },
      photo({ sp_id: c.spid, pid: c.pid, name: c.name, grade: trState.grade }),
      el("div", { class: "tr-p-meta" },
        el("div", { class: "tr-p-name" },
          c.season_img ? el("img", { src: c.season_img, alt: c.season_code || "", class: "pick-ss", onerror() { this.remove(); } }) : null,
          el("strong", { text: c.name }),
          el("span", { class: "stat", text: `급여 ${c.salary ?? "-"}` })),
        el("div", { class: "stat", text: [c.height ? `${c.height}cm` : null, c.body_type, foot, c.skill_moves ? `★${c.skill_moves}` : null, traitsText].filter(Boolean).join(" · ") })),
      el("div", { class: "tr-ovr-pill" },
        el("span", { class: "pos", text: trState.pos }),
        el("strong", { text: String(calc.curOvr) }),
        heroDelta > 0 ? el("span", { class: "tr-ovr-up", text: `+${heroDelta}` }) : null));

    const posSel = el("select", { class: "rk-sort", ariaLabel: "포지션" },
      ...POS_LIST.map((p) => {
        const natural = c.positions?.[p];
        return el("option", { value: p, text: natural ? `${p} (기본 ${natural})` : p });
      }));
    posSel.value = trState.pos;
    posSel.addEventListener("change", () => {
      trState.pos = posSel.value;
      trState.deltas = {};
      renderTrainingBody();
    });

    const gradeSel = el("select", { class: "rk-sort", ariaLabel: "강화 등급" },
      ...Array.from({ length: 13 }, (_, i) => i + 1).map((g) => el("option", { value: String(g), text: `${g}강 (+${c.ovr_increase[String(g)] || 0})` })));
    gradeSel.value = String(trState.grade);
    gradeSel.addEventListener("change", () => {
      trState.grade = Number(gradeSel.value);
      // Trim excess points if dropping from 11+ -> <=10
      const cap = trState.grade >= 11 ? 12 : 10;
      let total = 0;
      for (const k of Object.keys(trState.deltas)) {
        const allow = Math.max(0, Math.min(trState.deltas[k] || 0, cap - total));
        trState.deltas[k] = allow;
        total += allow;
      }
      renderTrainingBody();
    });

    const adaptSeg = el("div", { class: "seg tr-adapt" },
      ...[1, 5].map((a) => {
        const b = el("button", { type: "button", class: trState.adapt === a ? "on" : "", text: `적응 +${a}` });
        b.addEventListener("click", () => { trState.adapt = a; renderTrainingBody(); });
        return b;
      }));

    const tcSel = el("select", { class: "rk-sort", ariaLabel: "팀컬러 보너스" },
      ...Array.from({ length: 13 }, (_, i) => el("option", { value: String(i), text: i === 0 ? "팀컬러 +0" : `팀컬러 +${i}` })));
    tcSel.value = String(trState.tcBonus);
    tcSel.addEventListener("change", () => { trState.tcBonus = Number(tcSel.value); renderTrainingBody(); });

    const controls = el("div", { class: "tr-controls" }, posSel, gradeSel, adaptSeg, tcSel);

    const statusBar = el("div", { class: "tr-status" },
      el("div", { class: "tr-status-row" },
        el("span", {}, el("strong", { text: `${calc.curOvr + 1}` }), ` 상승까지 `, el("strong", { text: `${calc.pointsToNext}` }), " 포인트"),
        el("span", { class: "stat", text: `집훈 사용 ${calc.used} / ${calc.maxPts}` })),
      el("div", { class: "tr-progress" }, el("span", { style: `width:${progressPct}%` })));

    const remBudget = calc.maxPts - calc.used;
    const remWeightedCap = Object.entries(calc.weights)
      .flatMap(([stat, w]) => Array.from({ length: Math.max(0, 2 - (trState.deltas[stat] || 0)) }, () => w))
      .sort((a, b) => b - a)
      .slice(0, remBudget)
      .reduce((s, w) => s + w, 0);
    const canReachNext = remBudget > 0 && remWeightedCap >= calc.pointsToNext;
    const nextBtn = el("button", {
      type: "button",
      class: "tr-act-btn primary",
      text: "오버롤 +1 추천",
      disabled: !canReachNext,
      title: canReachNext ? "최소 포인트로 다음 OVR 달성" : "남은 포인트로 다음 OVR에 도달할 수 없어요",
    });
    nextBtn.addEventListener("click", applyOvrPlusOne);
    const maxBtn = el("button", { type: "button", class: "tr-act-btn", text: "오버롤 최대" });
    maxBtn.addEventListener("click", applyMaxOvr);
    const feelBtn = el("button", { type: "button", class: "tr-act-btn", text: "체감 추천" });
    feelBtn.addEventListener("click", applyFeelRec);
    const resetBtn = el("button", { type: "button", class: "tr-act-btn ghost", text: "초기화" });
    resetBtn.addEventListener("click", () => { trState.deltas = {}; renderTrainingBody(); });

    const actions = el("div", { class: "tr-actions" }, nextBtn, maxBtn, feelBtn, resetBtn);

    const mkStatRow = (stat, weight) => {
      const d = trState.deltas[stat] || 0;
      const val = Number(c.stats[stat] || 0) + calc.baseBonus + d;
      const minus = el("button", { type: "button", class: "tr-step", text: "−", disabled: d <= 0, ariaLabel: `${stat} 감소` });
      const plus = el("button", { type: "button", class: "tr-step", text: "+", disabled: d >= 2 || remBudget <= 0, ariaLabel: `${stat} 증가` });
      minus.addEventListener("click", () => {
        if (d > 0) { trState.deltas[stat] = d - 1; renderTrainingBody(); }
      });
      plus.addEventListener("click", () => {
        if (d < 2 && remBudget > 0) { trState.deltas[stat] = d + 1; renderTrainingBody(); }
      });
      return el("div", { class: d > 0 ? "tr-stat-row boosted" : "tr-stat-row" },
        el("span", { class: "tr-s-name", text: stat }),
        weight > 0 ? el("span", { class: "tr-s-w", text: `${weight}%` }) : el("span", { class: "tr-s-w zero", text: "-" }),
        el("strong", { class: "tr-s-val", text: String(val) }, d > 0 ? el("small", { text: ` (+${d})` }) : null),
        el("div", { class: "tr-stepper" }, minus, el("span", { class: "tr-d", text: d ? `+${d}` : "0" }), plus));
    };

    const weightedEntries = Object.entries(calc.weights).sort((a, b) => b[1] - a[1]);
    const weightedSet = new Set(weightedEntries.map(([s]) => s));
    const otherStats = (c.stat_order || Object.keys(c.stats)).filter((s) => !weightedSet.has(s) && s in c.stats);

    const mainTable = el("div", { class: "tr-stat-table" },
      ...weightedEntries.map(([s, w]) => mkStatRow(s, w)));

    const otherDetails = el("details", { class: "tr-other-details" },
      el("summary", { text: `기타 능력치 (${otherStats.length}개 · 오버롤 가중치 없음)` }),
      el("div", { class: "tr-stat-table" }, ...otherStats.map((s) => mkStatRow(s, 0))));

    trWorkWrap.replaceChildren(
      playerCard,
      controls,
      statusBar,
      actions,
      el("h3", { class: "tr-sec-title", text: `${trState.pos} 오버롤 반영 능력치` }),
      mainTable,
      otherDetails);
  }

  async function selectTrainingCard(spid) {
    trDropdown.hidden = true;
    trWorkWrap.replaceChildren(el("p", { class: "stat", text: "선수 능력치를 불러오는 중…" }));
    try {
      const info = await api(`/api/card/${spid}/training`);
      trState.card = info;
      trState.pos = info.main_position || "ST";
      trState.deltas = {};
      renderTrainingBody();
    } catch (e) {
      trWorkWrap.replaceChildren(el("p", { class: "error", text: e.message }));
    }
  }

  let trTimer = 0;
  async function runCardSearch(q) {
    try {
      const res = await api(`/api/cards/search?require_detail=true&limit=12&q=${encodeURIComponent(q)}`);
      const cards = res.cards || [];
      trState.searchResults = cards;
      if (!cards.length) {
        trDropdown.replaceChildren(el("p", { class: "stat", style: "padding:8px 10px", text: "검색 결과가 없어요." }));
      } else {
        trDropdown.replaceChildren(...cards.map((c) => {
          const item = el("button", { type: "button", class: "tr-drop-item" },
            c.season_img ? el("img", { src: c.season_img, alt: c.season_code || "", class: "pick-ss", onerror() { this.remove(); } }) : null,
            el("span", { class: "tr-drop-name", text: c.name }),
            el("span", { class: "stat", text: `${c.main_position || "-"} · OVR ${c.ovr ?? "-"}` }));
          item.addEventListener("click", () => {
            trSearchIn.value = c.name;
            selectTrainingCard(c.spid);
          });
          return item;
        }));
      }
      trDropdown.hidden = false;
    } catch {
      trDropdown.hidden = true;
    }
  }

  trSearchIn.addEventListener("input", () => {
    clearTimeout(trTimer);
    const q = trSearchIn.value.trim();
    if (!q) { trDropdown.hidden = true; return; }
    trTimer = setTimeout(() => runCardSearch(q), 220);
  });
  trSearchIn.addEventListener("focus", () => {
    if (trSearchIn.value.trim() && trDropdown.childElementCount) trDropdown.hidden = false;
  });
  document.addEventListener("pointerdown", (ev) => {
    if (!ev.target.closest(".tr-search-wrap")) trDropdown.hidden = true;
  });

  async function initTraining() {
    if (trState.popularCards.length) return;
    try {
      const res = await api("/api/cards/search?require_detail=true&limit=6");
      trState.popularCards = res.cards || [];
      if (trState.popularCards.length) {
        trPopularWrap.replaceChildren(
          el("span", { class: "stat", text: "빠른 선택:" }),
          ...trState.popularCards.map((c) => {
            const b = el("button", { type: "button", class: "tr-pop-chip" },
              c.season_img ? el("img", { src: c.season_img, alt: "", class: "pick-ss", onerror() { this.remove(); } }) : null,
              el("span", { text: c.name }));
            b.addEventListener("click", () => selectTrainingCard(c.spid));
            return b;
          }));
        if (!trState.card) selectTrainingCard(trState.popularCards[0].spid);
      } else {
        trWorkWrap.replaceChildren(el("p", { class: "stat", text: "DB에 집중훈련 가능한 선수 상세 데이터가 아직 없어요." }));
      }
    } catch (e) {
      trWorkWrap.replaceChildren(el("p", { class: "error", text: e.message }));
    }
  }

  function setTab(next) {
    activeTab = next;
    tabBtns.forEach((b, i) => {
      const val = i === 0 ? "fee" : "training";
      const on = val === activeTab;
      b.classList.toggle("on", on);
      b.setAttribute("aria-checked", String(on));
    });
    feePane.hidden = activeTab !== "fee";
    trainPane.hidden = activeTab !== "training";
    if (activeTab === "training") initTraining();
  }

  setTab("fee");

  return {
    onShow() {
      if (activeTab === "training") initTraining();
    },
    setTab,
  };
}
