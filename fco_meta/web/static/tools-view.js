import { recordFeature } from "/static/feature-usage.js";
// Convenience calculators view (편의 기능: 수수료 계산기 / 집중훈련 계산기).
import { rubberSegment } from "/static/rubber-segment.js";
import { glideSelect } from "/static/glide-select.js";

const BASE_FEE_PCT = 40n;
const PERKS_KEY = "fclm-fee-perks";
const MAX_CAP_BP = 10n ** 15n; // 1000조. 금액 칸에 넣을 수 있는 가장 큰 값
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

// "1조 2,345억 6,000만", "1.5억", "3억 5천만" 같은 한글 단위 입력(또는 숫자만)을 BP로 바꾼다
function parseKoreanBp(raw) {
  const text = String(raw || "").replace(/[^\d.해경조억만천백십]/g, "");
  const SMALL = { 천: 1000n, 백: 100n, 십: 10n };
  let total = 0n, above = 1n; // above: 바로 앞에 나온 큰 단위
  for (const [, body, unit] of text.matchAll(/([\d.천백십]*)([해경조억만]|$)/g)) {
    let size = unit ? UNIT_SIZES[UNIT_LABELS.indexOf(unit)] : 1n;
    if (!unit && above > 10000n && /[천백십]$/.test(body)) size = above / 10000n; // "10억 5천" = 10억 5천만
    for (const [, num = "1", digit, alone] of body.matchAll(/([\d.]+)([천백십]?)|([천백십])/g)) {
      const [int, frac = ""] = num.split(".");
      const scale = size * (SMALL[digit || alone] || 1n);
      total += BigInt(int || "0") * scale + (BigInt(frac || "0") * scale) / 10n ** BigInt(frac.length);
    }
    above = size;
  }
  return total > MAX_CAP_BP ? MAX_CAP_BP : total;
}

const fmtPrice = (n) => formatKoreanBp(n).replace(/ BP$/, "");
// "얼마 받아요"의 금액: BP 글자 대신 상점 효율과 같은 동전. 줄이 바뀌어도 동전만 떨어지지 않게 마지막 단위와 묶는다
const bpNodes = (el, n) => {
  const words = fmtPrice(n).split(" ");
  const last = el("span", { class: "bp-last" }, words.pop(), el("span", { class: "shop-coin bp", role: "img", ariaLabel: "BP" }));
  return [...words.map((w) => `${w} `), last];
};

// 금액을 넣는 칸은 모두 이걸 쓴다: "2억 3300만"도 숫자만도 읽고, 못 읽으면 아래에 알려 준다. onValue는 BP(BigInt), 빈 칸·못 읽은 글이면 null
export function moneyField(el, { value, cls, ariaLabel, placeholder = "예: 1억 2000만 또는 120000000", onValue }) {
  const hint = el("span", { class: "stat fee-hint", ariaLive: "polite" });
  const input = el("input", { type: "text", class: cls, placeholder, ariaLabel, autocomplete: "off" });
  const read = () => (/[\d천백십]/.test(input.value) ? parseKoreanBp(input.value) : null);
  const paint = () => {
    const bp = read();
    const bad = bp === null && !!input.value.trim();
    const full = bp === MAX_CAP_BP;
    if (full) input.value = fmtPrice(bp); // 더 쳐도 칸이 길어지지 않는다
    input.ariaInvalid = String(bad);
    hint.classList.toggle("bad", bad || full);
    hint.textContent = full ? "1,000조까지만 계산할 수 있어요" : bad ? "금액을 읽지 못했어요. 1억 2000만처럼 적어 주세요." : bp && !/[해경조억만천백십]/.test(input.value) ? formatKoreanBp(bp) : ""; // 숫자만 치면 얼마인지 읽어 준다
  };
  const set = (bp) => { input.value = bp > 0 ? fmtPrice(bp) : ""; paint(); };
  input.addEventListener("input", () => { paint(); onValue(read()); });
  input.addEventListener("blur", () => { if (read() !== null) set(read()); }); // 못 읽은 글은 고칠 수 있게 그대로 둔다
  set(value);
  return { input, hint, set };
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

  // --- Shared header + tab switcher ---
  const tabSeg = rubberSegment({
    ariaLabel: "편의 기능 선택",
    value: activeTab,
    items: [{ value: "fee", label: "수수료 계산기" }, { value: "training", label: "집중훈련 계산기" }],
    onChange: (v) => setTab(v),
  });

  const head = el("div", { class: "tools-head" },
    el("div", { class: "rec-title-wrap" },
      el("h2", { text: "편의 기능" })),
    tabSeg);

  const feePane = el("div", { class: "tools-pane" });
  const trainPane = el("div", { class: "tools-pane", hidden: true });
  container.replaceChildren(head, feePane, trainPane);

  // =========================================================================
  // 1. 이적시장 수수료 계산기
  // =========================================================================
  let saved = null; // TOP CLASS·PC방은 잘 바뀌지 않아 이 기기에 기억해 둔다
  try { saved = JSON.parse(localStorage.getItem(PERKS_KEY)); } catch {}
  const feeState = {
    pcRoom: saved?.pcRoom === true,
    topClass: saved?.topClass === true,
    rows: [{ price: 0n, qty: 1, couponOn: false, coupon: 40 }], // 쿠폰은 쓸 때만 켠다. 켜면 강화 효율의 기본값과 같은 40%부터
  };

  function calcFee() {
    const baseDiscPct = BigInt((feeState.pcRoom ? 30 : 0) + (feeState.topClass ? 20 : 0));
    let gross = 0n;
    let baseFee = 0n;
    let commonDisc = 0n;
    let couponDisc = 0n;

    for (const r of feeState.rows) {
      const price = r.price > 0n ? r.price : 0n;
      const qty = BigInt(r.qty);
      const rowTotal = price * qty;
      const rowBase = (rowTotal * BASE_FEE_PCT) / 100n;
      const rowCommon = (rowBase * baseDiscPct) / 100n;

      const effCp = r.couponOn ? Math.min(r.coupon, 100 - Number(baseDiscPct)) : 0;
      const rowCoupon = (rowBase * BigInt(effCp)) / 100n;

      gross += rowTotal;
      baseFee += rowBase;
      commonDisc += rowCommon;
      couponDisc += rowCoupon;
      r.net = rowTotal - rowBase + rowCommon + rowCoupon;
    }
    const finalFee = baseFee - commonDisc - couponDisc;
    const net = gross - finalFee;
    const effRatePct = gross > 0n ? Number((finalFee * 10000n) / gross) / 100 : 40 * (100 - Number(baseDiscPct)) / 100;
    return { gross, baseFee, commonDisc, couponDisc, finalFee, net, effRatePct, baseDiscPct: Number(baseDiscPct) };
  }

  // 결과: 받는 돈을 문장으로 한 번만. 수수료가 어떻게 빠졌는지는 '내역 보기'로 접어 둔다
  const outWho = el("span", { class: "fee-name" });
  const outVal = el("strong", { class: "fee-total" });
  const outTail = el("span");
  const outFee = el("span");
  const outRows = el("div", { class: "fee-breakdown" });
  const outEl = el("div", { class: "fee-out" },
    outWho,
    el("p", { class: "fee-say" }, outVal, outTail),
    el("details", { class: "fee-detail" },
      el("summary", {}, outFee, el("span", { class: "fee-detail-more" })),
      outRows));

  // 금액을 치기 시작하면 수량·할인·받는 돈을 펼친다. 금액을 지우고 다시 쳐도 접지는 않는다
  function openFeeCard() {
    const from = feeCard.offsetHeight;
    feeCard.classList.remove("is-start");
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    feeCard.animate([{ height: `${from}px`, overflow: "clip" }, { height: `${feeCard.offsetHeight}px`, overflow: "clip" }], { duration: 350, easing: "cubic-bezier(.23, 1, .32, 1)" });
  }

  function renderFeeResult() {
    const res = calcFee();
    const rate = Number(res.effRatePct.toFixed(1));
    feeState.rows.forEach((r) => r.paint(100 - res.baseDiscPct));
    outVal.replaceChildren(...(res.gross > 0n ? bpNodes(el, res.net) : []));
    outTail.textContent = res.gross > 0n ? " 받아요" : "최종 금액";
    outEl.classList.toggle("is-empty", res.gross === 0n);
    outFee.textContent = res.gross > 0n ? `수수료 ${formatKoreanBp(res.finalFee)} (${rate}%)` : `수수료율 ${rate}%`;
    const line = (label, sign, bp, cls = "") => el("div", {}, el("span", { text: label }),
      el("span", { class: bp > 0n ? cls : "", text: `${bp > 0n ? sign : ""}${formatKoreanBp(bp)}` }));
    outRows.replaceChildren(
      line("판매 금액", "", res.gross),
      line("기본 수수료 (40%)", "- ", res.baseFee, "neg"),
      line(`TOP CLASS·PC방 할인 (${res.baseDiscPct}%)`, "+ ", res.commonDisc, "pos"),
      line("쿠폰 할인", "+ ", res.couponDisc, "pos"));
    if (res.gross > 0n && feeCard.classList.contains("is-start")) openFeeCard();
  }

  const lineName = (label, note) => el("span", { class: "fee-name" }, el("span", { text: label }), note);

  // 줄 전체를 누르는 스위치. .note는 알릴 일이 있을 때만 쓰는 작은 글씨
  const switchLine = (label, on, onToggle) => {
    const note = el("small");
    const btn = el("button", { type: "button", class: "fee-line fee-tog" },
      lineName(label, note),
      el("span", { class: "fee-switch", ariaHidden: "true" }, el("i")));
    const paint = () => { btn.classList.toggle("on", on); btn.ariaPressed = String(on); };
    btn.addEventListener("click", () => { on = !on; paint(); onToggle(on); renderFeeResult(); });
    paint();
    btn.note = note;
    return btn;
  };
  const perks = [["TOP CLASS 20%", "topClass"], ["프리미엄 PC방 30%", "pcRoom"]].map(([label, key]) => {
    const line = switchLine(label, feeState[key], (on) => {
      feeState[key] = on;
      try { localStorage.setItem(PERKS_KEY, JSON.stringify({ pcRoom: feeState.pcRoom, topClass: feeState.topClass })); } catch {}
    });
    line.prepend(el("span", { class: `fee-perk ${key}`, ariaHidden: "true" }));
    return line;
  });

  // −/+로 바꾸고 직접 칠 수도 있는 숫자 줄 (수량·쿠폰). 친 값은 step에 맞춰 반올림한다
  function stepField({ label, who, value, min, max, step, unit = "", over, onValue }) {
    const input = el("input", { type: "text", inputMode: "numeric", class: "fee-sm-in", ariaLabel: `${who} ${label}` });
    const note = el("small", { ariaLive: "polite" });
    const mkBtn = (text, d, name) => {
      const b = el("button", { type: "button", class: "tr-step", text, ariaLabel: `${who} ${label} ${name}` });
      b.addEventListener("click", () => { set(value + d); onValue(value); });
      return b;
    };
    const minus = mkBtn("−", -step, "줄이기");
    const plus = mkBtn("+", step, "늘리기");
    const set = (n, typed) => {
      const tooBig = n > max;
      value = Math.max(min, Math.min(max, Math.round((n || 0) / step) * step));
      if (!typed) input.value = value + unit;
      else if (tooBig) input.value = String(max); // 그 밖에는 치는 중인 글자를 그대로 둔다
      note.classList.toggle("bad", tooBig);
      note.textContent = tooBig ? over : "";
      minus.disabled = value <= min;
      plus.disabled = value >= max;
    };
    let fresh = false; // 방금 들어온 칸: 치는 동안은 %를 떼고, 바로 새 값을 치게 전체를 고른다 (누르면 커서가 놓여 선택이 풀리므로 click에서 한 번 더)
    input.addEventListener("focus", () => { fresh = true; input.value = String(value); input.select(); });
    input.addEventListener("click", () => { if (fresh) input.select(); fresh = false; });
    input.addEventListener("input", () => { set(parseInt(input.value.replace(/\D/g, ""), 10), true); onValue(value); });
    input.addEventListener("blur", () => { input.value = value + unit; });
    set(value);
    return el("div", { class: "fee-line" }, lineName(label, note), el("div", { class: "fee-qty" }, minus, input, plus));
  }

  const addBtn = el("button", { type: "button", class: "fee-add-btn", text: "+ 다른 선수도 함께 계산" });
  addBtn.addEventListener("click", () => {
    feeState.rows.push({ ...feeState.rows.at(-1), price: 0n, qty: 1 }); // 쿠폰은 바로 위 선수 것을 이어받는다
    renderFee();
    [...feePane.querySelectorAll(".fee-price-in")].at(-1).focus();
  });
  const feeCard = el("div", { class: "fee-card is-start" }); // is-start: 판매 금액 칸만 보인다
  feePane.append(feeCard);

  // 금액 → 수량·할인 → 받는 돈 순서. 여러 명이면 선수별로 묶고 맨 아래에 합계를 둔다
  function renderFee() {
    const many = feeState.rows.length > 1;
    const groups = feeState.rows.map((r, idx) => {
      const who = `선수 ${idx + 1}`;
      const price = moneyField(el, {
        value: r.price, cls: "fee-price-in", ariaLabel: `${who} 판매 금액`,
        onValue: (bp) => { r.price = bp ?? 0n; renderFeeResult(); },
      });
      const qty = stepField({
        label: "수량", who, value: r.qty, min: 1, max: 100, step: 1, over: "100개까지만 계산할 수 있어요",
        onValue: (n) => { r.qty = n; renderFeeResult(); },
      });
      const couponRate = stepField({
        label: "할인율", who: `${who} 쿠폰`, value: r.coupon, min: 0, max: 100, step: 5, unit: "%", over: "100%까지만 넣을 수 있어요",
        onValue: (n) => { r.coupon = n; renderFeeResult(); },
      });
      couponRate.classList.add("is-sub");
      const coupon = switchLine("쿠폰", r.couponOn, (on) => { r.couponOn = on; });
      const netEl = el("span", { class: "fee-net" });
      r.paint = (maxCoupon) => {
        netEl.replaceChildren(...(r.price > 0n ? [...bpNodes(el, r.net), " 받아요"] : []));
        couponRate.hidden = !r.couponOn;
        coupon.note.textContent = r.couponOn && r.coupon > maxCoupon ? `다른 할인과 합쳐 100%까지라 ${maxCoupon}%만 적용돼요` : "";
      };
      const priceBox = el("label", { class: "fee-price" }, el("span", { class: "fee-name", text: "판매 금액" }), price.input, price.hint);
      if (!many) return [priceBox, qty, coupon, couponRate];

      const delBtn = el("button", { type: "button", class: "fee-del", text: "✕", ariaLabel: `${who} 삭제` });
      delBtn.addEventListener("click", () => {
        feeState.rows.splice(idx, 1);
        renderFee();
        addBtn.focus({ preventScroll: true });
      });
      return [el("div", { class: "fee-group", role: "group", ariaLabel: who },
        el("div", { class: "fee-group-top" }, el("strong", { text: who }), netEl, delBtn),
        priceBox, qty, coupon, couponRate)];
    });
    outWho.textContent = many ? `${feeState.rows.length}명 합계` : "";
    feeCard.replaceChildren(...groups.flat(), el("div", { class: "fee-perks" }, ...perks), addBtn, outEl);
    renderFeeResult();
  }
  renderFee();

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
  };

  const trSearchIn = el("input", {
    type: "search",
    class: "rec-input",
    placeholder: "선수 이름 검색 (예: 굴리트, 음바페, 호날두)",
    ariaLabel: "집중훈련 선수 검색",
    autocomplete: "off",
  });
  const trDropdown = el("div", { class: "tr-dropdown", hidden: true });
  // 처음엔 선수를 미리 골라두지 않고, 점선 빈 칸에 안내만 띄운다
  const trEmpty = () => el("div", { class: "tr-empty" },
    el("p", { text: "선수를 고르면 오버롤을 올리는 집중훈련을 계산해요." }),
    el("div", { class: "rk-tiers", role: "group", ariaLabel: "예시 선수" },
      ...["굴리트", "음바페", "호날두", "반다이크"].map((name) => {
        const b = el("button", { type: "button", text: name });
        b.addEventListener("click", () => { trSearchIn.value = name; runCardSearch(name); });
        return b;
      })));
  const trWorkWrap = el("div", { class: "tr-work" }, trEmpty());

  trainPane.replaceChildren(
    el("div", { class: "tr-search-wrap" }, trSearchIn, trDropdown),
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

  // 다음 오버롤까지 가장 적게 훈련하는 방법: 비중이 큰 능력치부터 채운다. 남은 횟수로 못 올리면 null
  function planNextOvr(calc) {
    const cands = Object.entries(calc.weights)
      .flatMap(([stat, w]) => Array.from({ length: Math.max(0, 2 - (trState.deltas[stat] || 0)) }, () => ({ stat, w })))
      .sort((a, b) => b.w - a.w)
      .slice(0, calc.maxPts - calc.used);
    let gained = 0;
    const last = cands.findIndex((c) => (gained += c.w) >= calc.pointsToNext);
    return last < 0 ? null : cands.slice(0, last + 1).map((c) => c.stat);
  }

  function applyOvrPlusOne() {
    const plan = planNextOvr(computeOvrState());
    if (!plan) return;
    for (const s of plan) trState.deltas[s] = (trState.deltas[s] || 0) + 1;
    renderTrainingBody();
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

    const heroDelta = calc.curOvr - calc.baseOvr;
    const progressPct = Math.max(0, Math.min(100, 100 - calc.pointsToNext));

    const playerCard = el("div", { class: "tr-player-card" },
      photo({ sp_id: c.spid, pid: c.pid, name: c.name, grade: trState.grade }),
      el("div", { class: "tr-p-meta" },
        el("div", { class: "tr-p-name" },
          c.season_img ? el("img", { src: c.season_img, alt: c.season_code || "", class: "pick-ss", onerror() { this.remove(); } }) : null,
          el("strong", { text: c.name }),
          el("span", { class: "stat", text: `급여 ${c.salary ?? "-"}` }))),
      el("div", { class: "tr-ovr-pill" },
        el("span", { class: "pos", text: trState.pos }),
        el("strong", { text: String(calc.curOvr) }),
        heroDelta > 0 ? el("span", { class: "tr-ovr-up", text: `+${heroDelta}` }) : null));
    // 스쿼드메이커 경기장 카드와 같은 ✕: 올리면 오른쪽 위에 떠서 선수를 비운다
    const rm = el("button", { type: "button", class: "sm-slot-rm", text: "✕", ariaLabel: "선수 지우기", title: "지우기" });
    rm.addEventListener("click", () => {
      trState.card = null;
      trState.deltas = {};
      trSearchIn.value = "";
      trWorkWrap.replaceChildren(trEmpty());
    });
    playerCard.append(rm);

    const posSel = glideSelect({
      ariaLabel: "포지션", value: trState.pos,
      options: POS_LIST.map((p) => ({ value: p, label: p })),
      onChange: (v) => {
        trState.pos = v;
        trState.deltas = {};
        renderTrainingBody();
      },
    });

    const gradeTier = (g) => (g >= 11 ? "platinum" : g >= 8 ? "gold" : g >= 5 ? "silver" : g >= 2 ? "bronze" : "");
    const setGrade = (g) => {
      trState.grade = g;
      // Trim excess points if dropping from 11+ -> <=10
      const cap = g >= 11 ? 12 : 10;
      let total = 0;
      for (const k of Object.keys(trState.deltas)) {
        const allow = Math.max(0, Math.min(trState.deltas[k] || 0, cap - total));
        trState.deltas[k] = allow;
        total += allow;
      }
      renderTrainingBody();
    };
    const gradeBar = el("div", { class: "tr-grades", role: "radiogroup", ariaLabel: "강화 등급" },
      ...Array.from({ length: 13 }, (_, i) => i + 1).map((g) => {
        const b = el("button", { type: "button", role: "radio", class: g === trState.grade ? "on" : "", ariaChecked: String(g === trState.grade), ariaLabel: `${g}강` },
          el("span", { class: "gr " + gradeTier(g), text: String(g) }));
        b.addEventListener("click", () => setGrade(g));
        return b;
      }));

    const tcSel = glideSelect({
      ariaLabel: "팀컬러 보너스", value: String(trState.tcBonus),
      options: Array.from({ length: 13 }, (_, i) => ({ value: String(i), label: i === 0 ? "팀컬러 +0" : `팀컬러 +${i}` })),
      onChange: (v) => { trState.tcBonus = Number(v); renderTrainingBody(); },
    });

    const controls = el("div", { class: "tr-controls" }, gradeBar, posSel, tcSel); // 적응은 기본(+5)으로 고정

    const plan = planNextOvr(calc);
    const times = {};
    for (const s of plan || []) times[s] = (times[s] || 0) + 1;
    const stats = Object.keys(times);
    const how = stats.length > 2 ? `능력치 ${stats.length}개에 ${plan.length}번` : stats.map((s) => `${s} ${times[s]}번`).join(" · ");
    const statusBar = el("div", { class: "tr-status" },
      el("div", { class: "tr-status-row" },
        plan
          ? el("span", {}, el("strong", { text: how }), " 훈련하면 ", el("strong", { text: `${calc.curOvr + 1}` }), "까지 올라요")
          : el("span", { text: calc.used >= calc.maxPts ? "집중훈련을 모두 썼어요" : `남은 훈련으로는 ${calc.curOvr + 1}까지 올릴 수 없어요` }),
        el("span", { class: "stat", text: `집중훈련 ${calc.used} / ${calc.maxPts}번 사용` })),
      el("div", { class: "tr-progress" }, el("span", { style: `width:${progressPct}%` })));

    const remBudget = calc.maxPts - calc.used;
    const nextBtn = el("button", {
      type: "button",
      class: "tr-act-btn primary",
      text: "오버롤 +1 추천",
      disabled: !plan,
      title: plan ? "가장 적은 훈련으로 오버롤을 1 올려요" : "남은 훈련으로는 더 올릴 수 없어요",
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

    const otherOpen = !!trWorkWrap.querySelector(".tr-other-details")?.open; // 다시 그려도 펼친 채로 둔다
    const otherDetails = el("details", { class: "tr-other-details", open: otherOpen },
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
    trWorkWrap.replaceChildren(el("div", { class: "rec-loading" }, el("div", { class: "logo-loader", role: "status", ariaLabel: "불러오는 중" })));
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

  function setTab(next) {
    if (activeTab !== next) recordFeature(next);
    activeTab = next;
    tabSeg.set(activeTab);
    feePane.hidden = activeTab !== "fee";
    trainPane.hidden = activeTab !== "training";
    deps.setRoute({ tab: activeTab === "training" ? "training" : "" }, { replace: true });
  }

  setTab("fee");

  return {
    onShow() {
      recordFeature(activeTab);
    },
    setTab,
    applyRoute(q) { setTab(q.get("tab") === "training" ? "training" : "fee"); },
  };
}
