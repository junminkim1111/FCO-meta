// 1개 개봉: 패키지나 상자를 맨 위 구성품부터 끝까지 이어서 깐다 (상자에서 팩이 나오면 그 팩부터).
// 예산별 추천 조합도 상품을 하나씩 같은 식으로 깐다.
// 왼쪽은 가지(무엇을 깠고 무엇이 남았는지, 지금까지 얼마), 오른쪽은 원래 쓰던 개봉 연출, 끝나면 영수증.
// 가지 모양은 React Bits "BranchedMenu"를 보고 CSS로 새로 만들었다.
import { openShell, topText, rankText, placeText, unit } from "/static/open-stage.js";
import { cardPackRound } from "/static/card-pack.js";
import { capsuleRound } from "/static/capsule.js";
import { bpSlotRound } from "/static/bp-slot.js";

const MOST = { box: 10, card_pack: 10, bp_pack: 55 }; // 한 번에 여는 개수. 더 많으면 나눠서 깐다
const RUNS = 20000; // 전체 상위 %를 재려고 같은 상품을 미리 까 보는 횟수. 수백 개짜리 조합은 0.4초 안에 되는 만큼만
const known = (row) => ["exact", "partial"].includes(row.status);
const plain = (name) => name.replace(/^(\[[^\]]*\]\s*)+/, "") || name; // 앞에 붙은 [쓸돌][메인] 같은 꼬리표는 뗀다
const times = (qty) => (qty && qty !== 1 ? ` ×${qty}` : "");

// 구성품 한 줄 → { type, name, qty, … }. type: box·card_pack·bp_pack(까는 것), bundle(나뉘기만), cash(금액이 정해진 것), none(BP가 아닌 것)
async function plan(row, load, makeDraw) {
  const node = { type: known(row) ? "cash" : "none", name: plain(row.name), qty: row.qty || 1, bp: Number(row.bp ?? row.total_expected_bp) || 0, image: row.image };
  if (!row.drillable || !known(row)) return node;
  const item = await load(row), each = (list) => Promise.all(list.map((c) => plan(c, load, makeDraw)));
  if (item.category_kind === "bundle") return { ...node, type: "bundle", parts: await each((item.components || []).map((c) => ({ ...c, qty: c.qty * node.qty, bp: c.bp * node.qty }))) };
  const draw = MOST[item.category_kind] ? makeDraw(item) : null;
  if (!draw?.pool.length) return { ...node, type: "none" };
  const inside = item.category_kind === "box" ? await each(draw.pool) : [];
  return { ...node, type: item.category_kind, item, draw, count: node.qty * (item.meta?.spec_qty || 1), outs: new Map(inside.map((o, i) => [draw.pool[i], o])) };
}

const draws = (node) => (node.type === "bundle" ? node.parts : [...(node.outs?.values() || [])]).reduce((t, x) => t + draws(x), node.type in MOST ? 1 : 0); // 뽑기가 모두 몇 군데인지
export const opens = (node) => node.type in MOST || (node.type === "bundle" && node.parts.some(opens));

// 화면 없이 한 번 까서 얻은 BP
export function roll(node) {
  if (node.type === "cash") return node.bp;
  if (node.type === "none") return 0;
  if (node.type === "bundle") return node.parts.reduce((t, p) => t + roll(p), 0);
  let sum = 0;
  for (let i = 0; i < node.count; i++) { const { entry } = node.draw.pickOne(); sum += node.type === "box" ? roll(node.outs.get(entry)) : Number(entry.bp) || 0; }
  return sum;
}

// openUnbox({ el, title, rows, expected, brief, load, makeDraw, formatBp, bpCoin, gradeChip, onDone })
// rows: 구성품들 [{ name, qty, status, drillable, … }], load(row) → 그 구성품의 상세, onDone(얻은 BP, 맨 처음 나온 것): 다 깔 때마다
// brief: 줄이 많은 조합. 다 깐 상품은 접고, 영수증에는 상품마다 한 줄씩만 적는다
export async function openUnbox({ el, title, rows, expected, brief, load, makeDraw, formatBp, bpCoin, gradeChip, onDone }) {
  const tops = await Promise.all(rows.map((row) => plan(row, load, makeDraw)));
  const runs = [], until = performance.now() + 400;
  while (runs.length < RUNS && (runs.length < 300 || performance.now() < until)) runs.push(tops.reduce((t, node) => t + roll(node), 0));

  const list = el("ul"), tree = el("div", { class: "ub-tree", id: "ub-tree" }, title ? el("p", { class: "ub-title", text: plain(title) }) : null, list);
  const step = el("b"), sums = [el("strong"), el("strong")];
  const bar = el("button", { type: "button", class: "ub-bar", ariaExpanded: "false", onclick() { bar.ariaExpanded = String(side.classList.toggle("is-open")); } }, step, el("span", { text: "지금까지" }), sums[0], bpCoin(), el("i", { class: "ub-chev" }));
  bar.setAttribute("aria-controls", "ub-tree");
  const side = el("aside", { class: "ub-side", ariaLabel: "개봉 순서" }, bar, tree, el("div", { class: "ub-sum" }, el("span", { text: "지금까지" }), el("span", {}, sums[1], bpCoin())));
  let closed = false, end;
  const shell = openShell({ el, label: "1개 개봉", className: "is-run", onClose: () => { closed = true; end?.(); } });
  const { dialog, stage, result, top, tap } = shell;
  const name = el("b", { class: "ub-now" }), allBtn = el("button", { type: "button", class: "cpk-btn", text: "한 번에 까기" });
  dialog.prepend(side); top.prepend(name); top.lastChild.before(allBtn);
  let branches, total, all, rush; // all: 한 번에 까기를 눌렀는지, rush: 누르면 풀리는 약속

  // 새로 생긴 줄이 가려지지 않게 (접힌 줄이 다 펴진 뒤에)
  const reveal = (li) => setTimeout(() => {
    const r = li.getBoundingClientRect(), t = tree.getBoundingClientRect(), pad = 24;
    if (r.bottom > t.bottom - pad) tree.scrollBy({ top: Math.min(r.bottom - t.bottom + pad, r.top - t.top - pad), behavior: "smooth" });
    else if (r.top < t.top + pad) tree.scrollBy({ top: r.top - t.top - pad, behavior: "smooth" });
  }, 320);

  // 가지 하나. host: 부모 가지의 목록
  function branch(node, host) {
    const kids = el("ul"), amount = el("span", { class: "ub-amt" });
    const row = el("button", { type: "button", class: "ub-row", disabled: true, title: node.name }, el("i", { class: "ub-mark" }), el("span", { class: "ub-name", text: node.name + times(node.qty) }), amount, el("i", { class: "ub-chev" }));
    const li = el("li", { class: node.type === "none" ? "is-none" : "" }, el("i", { class: "ub-elbow" }), el("i", { class: "ub-trunk" }), row, el("div", { class: "ub-kids" }, kids));
    row.onclick = () => { row.ariaExpanded = String(!li.classList.toggle("is-fold")); };
    host.append(li);
    return { node, li, row, amount, kids, state: "todo", inner: [], bp: 0, entries: [] };
  }
  const mark = (b, state) => { b.state = state; b.li.classList.remove("is-now", "is-done"); b.li.classList.add("is-lit", `is-${state}`); };
  // 결과 줄: 선수(강화 단계와 이름)나 BP. 금액을 더하고 부모 가지에도 (접으면 보이는) 합을 적는다
  function gain(b, bp) {
    b.bp += bp; b.amount.replaceChildren(formatBp(b.bp), bpCoin());
    if (b.up) gain(b.up, bp); else { total += bp; for (const s of sums) { s.textContent = formatBp(total); if (bp && !all) s.animate([{ opacity: .35 }, { opacity: 1 }], 400); } }
  }
  function grow(b, add) { // 접은 채로 붙였다가 펴서 자라나게 (한 번에 깔 때는 수백 줄이라 그냥 붙인다)
    if (all) add(); else { b.li.classList.add("is-fold"); add(); b.li.offsetHeight; b.li.classList.remove("is-fold"); reveal(b.li); }
    b.row.disabled = false; b.row.ariaExpanded = "true";
  }
  const cash = (b) => { mark(b, "done"); gain(b, b.node.bp); };
  function inner(b, nodes) { // 금액이 정해진 것은 나오자마자 더한다
    const fresh = nodes.map((node) => Object.assign(branch(node, b.kids), { up: b }));
    grow(b, () => b.inner.push(...fresh)); fresh.filter((x) => x.node.type === "cash").forEach(cash);
  }
  // 같은 금액의 BP 카드는 묶어서 한 줄 (1,500만 ×8), 선수는 한 명씩
  function results({ node, entries }) {
    if (node.type === "card_pack") return entries.map((e) => ({ name: e.name, grade: e.g, season: e.sc, icon: node.item.season_imgs?.[e.sc], bp: Number(e.bp) || 0 }));
    const groups = new Map();
    for (const { bp } of entries) groups.set(bp, (groups.get(bp) || 0) + 1);
    return [...groups].sort((x, y) => y[0] - x[0]).map(([bp, qty]) => ({ name: `BP 카드 ${formatBp(bp)}${times(qty)}`, bp: bp * qty }));
  }
  const left = (list) => list.some((b) => (b.state === "todo" && opens(b.node)) || left(b.inner));

  // 한 판: 연출을 보여 주고 화면을 누르기를 기다린다. 한 번에 까기를 누르면 그 자리에서 끝난다
  async function show(b, n, picks, more) {
    const { node } = b, { draw } = node;
    let first = true;
    const opts = { el, n, formatBp, bpCoin, commit() {}, packOf: () => null, seasonImgs: node.item.season_imgs || {}, pick: (k) => (first ? (first = false, picks) : draw.pick(k)) };
    const act = { box: capsuleRound, card_pack: cardPackRound, bp_pack: bpSlotRound }[node.type](opts);
    end?.(); end = act.end;
    dialog.className = `cpk is-run ${n === 1 ? "is-one" : ""} ${act.className || ""}`;
    name.textContent = node.name + times(node.qty);
    await Promise.race([shell.play(act.round), rush]);
    if (closed) return new Promise(() => {}); // 창이 닫혔으면 여기서 멈춘다
    if (all) return;
    const sum = picks.reduce((t, p) => t + (Number(p.entry.bp) || 0), 0), top = node.type === "bp_pack" ? "" : rankText(el, draw.topShare(picks.map((p) => p.entry)));
    return () => Promise.race([rush, tap(`화면을 누르면 ${more() ? "다음으로 넘어가요" : "영수증이 나와요"}`, result, ...(node.type === "box" ? [el("strong", { class: "cpk-total", text: placeText(picks) }), top] : [top, el("strong", { class: "cpk-total" }, `총 ${formatBp(sum)}`, bpCoin())]))]);
  }

  async function open(b) {
    const { node } = b;
    if (node.type === "none" || b.state === "done") { b.state = "done"; return; }
    if (node.type === "cash") return cash(b);
    mark(b, "now"); if (!all) reveal(b.li);
    step.textContent = `${branches.filter((x) => opens(x.node) && x.state !== "todo").length}/${branches.filter((x) => opens(x.node)).length}`;
    if (node.type === "bundle") inner(b, node.parts);
    for (let rest = node.count || 0; rest > 0; rest -= MOST[node.type]) {
      const n = Math.min(rest, MOST[node.type]), picks = node.draw.pick(n);
      const wait = all ? null : await show(b, n, picks, () => rest > n || left(branches));
      b.entries.push(...picks.map((p) => p.entry));
      if (node.type === "box") inner(b, picks.map((p) => node.outs.get(p.entry)));
      else if (rest <= n) grow(b, () => {
        for (const r of results(b)) { b.kids.append(el("li", { class: "is-gain is-lit" }, el("i", { class: "ub-elbow" }), el("i", { class: "ub-trunk" }), el("div", { class: "ub-row" }, r.icon ? el("img", { class: "ub-season", src: r.icon, alt: r.season, onerror() { this.replaceWith(r.season); } }) : r.season || null, el("span", { class: "ub-name", text: r.name }), gradeChip(r.grade), el("span", { class: "ub-amt" }, formatBp(r.bp), bpCoin())))); gain(b, r.bp); }
      });
      await wait?.();
      if (closed) return new Promise(() => {});
    }
    mark(b, "done");
    for (const x of b.inner) await open(x);
    if (brief && !b.up) { b.li.classList.add("is-fold"); b.row.ariaExpanded = "false"; }
  }

  // 영수증: 가지와 같은 순서로 나온 것과, 상자·팩마다 상위 몇 %인지
  function receipt() {
    const line = (depth, cls, left, right) => { const node = el("div", { class: `ub-line ${cls}` }, el("span", { text: left }), el("b", { text: right })); node.style.setProperty("--d", depth); return node; };
    const random = [], walk = (b, depth) => {
      const { node } = b, head = node.name + times(node.qty);
      if (node.type === "none") return [line(depth, "is-none", head, "")];
      if (node.type === "cash") return [line(depth, "", head, formatBp(b.bp))];
      let share = "";
      if (node.type !== "bundle") { random.push(node.draw.topShare(b.entries)); share = `상위 ${topText(random.at(-1))}`; }
      return [line(depth, "is-head", head, share), ...b.inner.flatMap((x) => walk(x, depth + 1)),
        ...(b.inner.length ? [] : results(b).map((r) => line(depth + 1, "", r.grade ? `${r.name} ${r.grade}강` : r.name, formatBp(r.bp))))];
    };
    const parts = brief ? [el("div", { class: "ub-part" }, ...branches.map((b) => line(0, "", b.node.name + times(b.node.qty), formatBp(b.bp))))]
      : branches.map((b) => el("div", { class: "ub-part" }, ...walk(b, 0))), diff = (total / expected - 1) * 100;
    const share = !brief && tops.reduce((t, x) => t + draws(x), 0) === 1 ? random[0] : (runs.reduce((t, v) => t + (v >= total - 1), 0) || 1) / runs.length; // 뽑기가 하나뿐이면 그 확률이 곧 전체
    const now = new Date(), two = (v) => String(v).padStart(2, "0");
    const paper = el("div", { class: "ub-paper" },
      el("div", { class: "ub-head" }, el("img", { src: "/static/fclm-logo.png", alt: "FCLM" }), el("h2", { text: plain(title || rows[0].name) }), el("time", { text: `${now.getFullYear()}.${two(now.getMonth() + 1)}.${two(now.getDate())} ${two(now.getHours())}:${two(now.getMinutes())}` })),
      ...parts,
      el("div", { class: "ub-part is-sum" }, el("div", { class: "ub-total" }, el("span", { text: "합계" }), el("strong", {}, formatBp(total), bpCoin())),
        expected > 0 ? line(0, "", `기댓값 ${formatBp(expected)}보다`, `${diff >= 0 ? "+" : ""}${diff.toFixed(Math.abs(diff) < 100 ? 1 : 0)}%`) : null,
        line(0, "", "전체", `상위 ${topText(share)}`)));
    const wrap = el("div", { class: "ub-receipt", tabIndex: 0, role: "region", ariaLabel: "영수증" }, paper);
    end?.(); end = null; shell.stop();
    dialog.className = "cpk is-run is-receipt"; name.textContent = "";
    stage.append(wrap);
    result.replaceChildren(el("button", { type: "button", class: "cpk-again", text: "한 번 더 까기", onclick: run }), el("button", { type: "button", class: "cpk-again is-line", text: "닫기", onclick: () => dialog.close() }));
    result.firstChild.focus({ preventScroll: true });
    // 스크롤 없이 한눈에 들어오게 글자를 줄인다 (읽기 어려울 만큼은 말고). 그래도 길면 합계가 있는 아래쪽부터
    const fit = (wrap.clientHeight - 24) / paper.offsetHeight;
    if (fit < 1) paper.style.setProperty("--u", `${unit() * Math.max(.82, fit)}px`);
    wrap.scrollTop = wrap.scrollHeight;
  }

  async function run() {
    total = 0; all = false; list.replaceChildren(); for (const s of sums) s.textContent = "0";
    rush = new Promise((done) => { allBtn.onclick = () => { all = true; shell.stop(); done(); }; });
    branches = tops.map((node) => branch(node, list));
    for (const b of branches) await open(b);
    receipt();
    onDone(total, branches[0].entries[0]);
  }
  run();
}
