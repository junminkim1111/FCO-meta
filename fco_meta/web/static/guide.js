import { recordFeature, adminHeader } from "/static/feature-usage.js";
// 가이드 페이지 공통: 실제 화면을 HTML로 다시 그린 모형(.m-window[data-scene])을 화면에 보일 때만 반복 재생한다.
// 움직임 줄이기를 켠 사용자에게는 마지막 장면을 멈춘 채로 보여 준다. 꼬리말도 여기서 붙인다.
recordFeature(location.pathname === "/changelog" ? "changelog" : "guide");
const REDUCE = matchMedia("(prefers-reduced-motion: reduce)").matches;

class Stop extends Error {}
// "194억 7,800만" → "195억" (억 단위로 반올림, 메인 web-ui.js의 toEok와 같다). 1억이 안 되거나 못 읽으면 그대로
const toEok = (s) => {
  const m = String(s ?? "").replace(/,/g, "").match(/^(?:(\d+)조)?\s*(?:(\d+)억)?\s*(?:(\d+)만)?/);
  const man = m ? (+m[1] || 0) * 1e8 + (+m[2] || 0) * 1e4 + (+m[3] || 0) : 0;
  if (man < 1e4) return s;
  const eok = Math.round(man / 1e4), jo = Math.floor(eok / 1e4), rest = eok % 1e4;
  return jo ? `${jo}조${rest ? ` ${rest.toLocaleString()}억` : ""}` : `${eok.toLocaleString()}억`;
};
const pct = (x) => (x * 100).toFixed(1) + "%";
const html = (s) => { const t = document.createElement("template"); t.innerHTML = s.trim(); return t.content.firstElementChild; };

// 장면 하나를 돌리는 도구 모음. 모든 대기는 멈춤 신호를 확인한다
function tools(win, stage, run) {
  const cursor = win.querySelector(".m-cursor");
  const wait = (ms) => new Promise((ok, no) => setTimeout(() => (run.stop ? no(new Stop()) : ok()), REDUCE ? 0 : ms));
  const t = {
    stage, wait,
    q: (sel) => stage.querySelector(sel),
    put(parent, markup, cls = "m-in") { const n = html(markup); if (cls && !REDUCE) n.classList.add(cls); parent.append(n); return n; },
    async type(el, text, ms = 48) {
      el.closest(".m-input, .m-teambox")?.querySelector(".ph")?.remove();
      if (REDUCE) { el.textContent += text; return; }
      for (const ch of text) { el.textContent += ch; await wait(ms + Math.random() * ms * 0.6); }
    },
    async erase(el, ms = 18) { while (el.textContent) { el.textContent = el.textContent.slice(0, -1); await wait(REDUCE ? 0 : ms); } },
    async point(el, dx = 0.5, dy = 0.5) { // 커서를 요소 위로
      if (REDUCE) return;
      const a = win.getBoundingClientRect(), b = el.getBoundingClientRect();
      cursor.style.opacity = 1;
      cursor.style.transform = `translate(${b.left - a.left + b.width * dx}px, ${b.top - a.top + b.height * dy}px)`;
      await wait(750);
    },
    async click() { if (REDUCE) return; cursor.classList.remove("click"); void cursor.offsetWidth; cursor.classList.add("click"); await wait(260); },
    hideCursor() { cursor.style.opacity = 0; },
  };
  return t;
}

function play(win, scene) {
  const stage = win.querySelector(".m-stage");
  win.append(html(`<svg class="m-cursor" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 2l15 9-6.5 1.6L9.6 19z" fill="#fff" stroke="#000" stroke-width="1.3"/></svg>`));
  let run = null;
  async function loop() {
    const mine = run = { stop: false };
    const t = tools(win, stage, mine);
    try {
      do {
        stage.replaceChildren(); t.hideCursor();
        await scene(t);
        if (REDUCE) return;
        await t.wait(2600);
      } while (!mine.stop);
    } catch (e) { if (!(e instanceof Stop)) console.error(e); }
  }
  new IntersectionObserver(([e]) => {
    if (e.isIntersecting && (!run || run.stop)) loop();
    else if (!e.isIntersecting && run && !REDUCE) run.stop = true;
  }, { threshold: 0.35 }).observe(win);
}

// ---------- 공통 조각 ----------
const chat = (hello = "시세와 게임 데이터는 수집한 시각 기준이라 이적시장에 따라 조금 다를 수 있어요.") => `
  <div class="m-chat"><div class="m-title">FCLM<small>AI가 데이터로 선수와 스쿼드를 추천해요</small></div>
    <div class="m-log"><p class="m-hello">${hello}</p></div>
    <div class="m-form"><div class="m-input"><span class="chipslot"></span><span class="txt"></span><span class="m-caret"></span><span class="ph">무엇이든 물어보세요</span><span class="m-send">↑</span></div></div>
  </div>`;
const ARSENAL = [ // 2026-11-11 데이터로 받은 실제 답 (아스널 50억)
  ["ST", "티에리 앙리", "UC", 8, 34, "14억 2,000만", "53.7%"], ["ST", "이언 라이트", "SPT", 8, 33, "8억 100만", "25.0%"],
  ["LM", "부카요 사카", "25 UCL", 8, 28, "8억 1,300만", "19.7%"], ["RM", "가브리엘 마르티넬리", "25DP", 9, 28, "900만", "11.2%"],
  ["DM", "데클런 라이스", "25 UCL", 8, 28, "8억 9,200만", "72.3%"], ["DM", "수비멘디", "PTG", 9, 28, "4,580만", "47.3%"],
  ["LB", "애슐리 콜", "EVO-CU", 10, 27, "6,790만", "46.3%"], ["CB", "가브리엘 마갈량이스", "25 UCL", 8, 29, "3억 100만", "61.7%"],
];
async function ask(t, text, chip = null) {
  const input = t.q(".m-input"), txt = input.querySelector(".txt");
  await t.type(txt, text);
  await t.wait(350);
  const log = t.q(".m-log");
  t.put(log, `<div class="m-me">${chip ? `<span class="at">${chip}</span> ` : ""}${text}</div>`);
  txt.textContent = ""; input.querySelector(".chipslot").replaceChildren();
  const dots = t.put(log, `<div class="m-dots"><i></i><i></i><i></i></div>`);
  await t.wait(1300);
  dots.remove();
  return log;
}
async function attach(t, mark, value, chip) { // @·#: 칸을 열고 값을 넣어 팀을 붙인다
  const form = t.q(".m-form"), txt = t.q(".m-input .txt");
  await t.type(txt, mark); await t.wait(250); txt.textContent = "";
  t.q(".m-input .chipslot").append(html(`<span class="m-chip">${mark}</span>`));
  const box = t.put(form, `<div class="m-teambox"><span class="val"><span class="ph">${mark === "#" ? "스쿼드 피드 ID" : "구단주명"}</span><span class="v"></span></span><span class="go">→</span></div>`, "m-pop");
  await t.wait(500);
  await t.type(box.querySelector(".v"), value, 60);
  await t.point(box.querySelector(".go")); await t.click();
  const hint = t.put(box, `<span class="hint">팀을 불러오는 중…</span>`);
  await t.wait(900);
  box.remove(); hint.remove(); t.hideCursor();
  t.q(".m-input .chipslot").replaceChildren(html(`<span class="m-chip m-in">${chip}</span>`));
  await t.wait(500);
}

// ---------- 스쿼드메이커 조각: 실제 화면과 같은 경기장에 2026-12-26 데이터로 짠 첼시 10억 스쿼드 ----------
const CDN = "https://fco.dn.nexoncdn.co.kr/live/externalAssets/common";
const SPOTS = { ST: [50, 12], LAM: [18, 29], CAM: [50, 34], RAM: [82, 29], LDM: [33, 53], RDM: [67, 53], LB: [10, 65], LCB: [33, 72], RCB: [67, 72], RB: [90, 65], GK: [50, 90.5] };
const card = (id, name, g, ovr, price, sal) => ({ id, name, g, ovr, price, sal });
const CHELSEA = {
  ST: card(868013128, "셰우첸코", 9, 149, "2,730만", 32), LAM: card(846183277, "아자르", 9, 147, "2,800만", 30), CAM: card(868005471, "램파드", 9, 149, "1억 4,500만", 31),
  RAM: card(848189505, "페드로", 9, 148, "4억 400만", 30), LDM: card(868045674, "에시앙", 8, 146, "1,050만", 29), RDM: card(863238074, "제임스", 9, 148, "1억 8,800만", 27),
  LB: card(863239231, "쿠쿠레야", 8, 146, "1,820만", 26), LCB: card(867001116, "드사이", 9, 150, "2,660만", 32), RCB: card(848232756, "토모리", 9, 146, "2,960만", 29),
  RB: card(863259307, "귀스토", 9, 144, "817만", 25), GK: card(863202811, "마르티네스", 9, 146, "927만", 24),
};
const NEW8 = { CAM: { ...CHELSEA.CAM, g: 8, ovr: 147, price: "1,640만" }, ST: { ...CHELSEA.ST, g: 8, ovr: 147, price: "2,060만" } }; // 목록에서 넣으면 +8
const UP10 = { LDM: { ...CHELSEA.LDM, g: 10, ovr: 150, price: "10억 3,000만" }, RDM: { ...CHELSEA.RDM, g: 10, ovr: 150, price: "8억 1,000만" },
               LCB: { ...CHELSEA.LCB, g: 10, ovr: 152, price: "3억 5,200만" }, RCB: { ...CHELSEA.RCB, g: 10, ovr: 148, price: "6억 3,700만" } };
const DROGBA = card(867031432, "드로그바", 8, 151, "8억 6,500만", 34);
const line = (k) => (k === "GK" ? "gk" : /B$/.test(k) ? "df" : /M$/.test(k) ? "mf" : "fw");
const grade = (g) => `<b class="m-gr">${g}</b>`;
const face = (p) => `<span class="m-face"><img src="${CDN}/playersAction/p${p.id}.png" data-next="${CDN}/players/p${p.id % 1e6}.png" alt=""></span>`;
const man = (k, p) => `<span class="m-ovr">${p.ovr}</span>${face(p)}<span class="nm">${p.name}${grade(p.g)}</span><b class="m-price"><em class="pos-${line(k)}">${k}</em> ${p.price}</b>`;
const smPitch = (empty = []) => `<div class="m-pitch m-smpitch"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path d="M3 3H97V97H3ZM3 50H97M27 3V18H73V3M27 97V82H73V97"/></svg><i class="m-circle"></i>
  ${Object.entries(SPOTS).map(([k, [x, y]]) => `<div class="m-slot${empty.includes(k) ? "" : " filled"}" data-k="${k}" style="left:${x}%;top:${y}%">${empty.includes(k) ? `<i>+</i><b class="pos-${line(k)}">${k}</b>` : man(k, CHELSEA[k])}</div>`).join("")}</div>`;
const smTiles = (sal, ovr, val) => `<div class="m-stats m-smtiles"><div><small>급여</small><b class="sal">${sal}/315</b></div><div><small>OVR</small><b class="ovr">${ovr}</b></div><div><small>스쿼드 가치</small><b class="val">${val}</b></div></div>`;
const at = (t, k) => t.q(`.m-slot[data-k="${k}"]`);
function place(t, k, p, extra = "") { const s = at(t, k); s.className = `m-slot filled land ${extra}`; s.innerHTML = man(k, p); }
function smSum(t, sal, ovr, val) { t.q(".sal").textContent = `${sal}/315`; t.q(".ovr").textContent = ovr; t.q(".val").textContent = val; }
function smMenu(t, slot, title, items) { // 누른 선수 옆에. 아래로 넘치면 위로 올린다
  const a = t.stage.getBoundingClientRect(), b = slot.getBoundingClientRect();
  const menu = t.put(t.stage, `<div class="m-dmenu"><div class="m-dhead">${title}<span>✕</span></div>${items}</div>`, "m-pop");
  menu.style.left = `${Math.min(b.left - a.left + b.width / 2 - 8, a.width - 182)}px`;
  menu.style.top = `${Math.min(b.top - a.top + 4, a.height - 178)}px`;
  return menu;
}
document.addEventListener("error", (e) => { // 액션 사진이 없으면 기본 사진, 그것도 없으면 빈 원
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.closest(".m-face")) return;
  if (img.dataset.next) { img.src = img.dataset.next; delete img.dataset.next; } else img.remove();
}, true);

// ---------- 장면 ----------
const FALLBACK = { // API를 못 쓰면 (2026-11-11 기준 값)
  formations: [["4-2-2-2", .388], ["4-2-2-1-1", .233], ["4-2-3-1", .207], ["4-1-4-1", .052], ["4-1-2-3", .031]],
  teams: [["레알 마드리드", .0772], ["FC 바르셀로나", .0658], ["바이에른 뮌헨", .0627], ["첼시", .0543], ["리버풀", .0516]],
};
const cache = {};
async function json(url) { if (!(url in cache)) cache[url] = fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null); return cache[url]; }
async function statRows() {
  const f = await json("/api/formations"), c = await json("/api/teamcolors");
  return {
    formations: f ? f.formations.slice(0, 5).map((x) => [x.formation, x.share]) : FALLBACK.formations,
    teams: c ? c.rows.slice(0, 5).map((x) => [x.team_color, x.share]) : FALLBACK.teams,
  };
}
async function detail(kind, name) {
  const d = await json(`/api/${kind}?name=${encodeURIComponent(name)}`);
  return d && d.ranking ? d : null;
}

function bars(list) { // 분포 막대 목록: fill(데이터)로 다시 그리며 자란다 (막대는 그 목록의 1위 기준, 실제 화면과 같게)
  return (data) => {
    const top = Math.max(...data.map((r) => r[1]));
    list.replaceChildren(...data.map(([n, s], i) => html(`<div class="m-row${i ? "" : " on"}"><em>${n}</em><span class="t"><i style="transform:scaleX(0)"></i></span><small>${pct(s)}</small></div>`)));
    requestAnimationFrame(() => list.querySelectorAll(".t i").forEach((b, i) => setTimeout(() => (b.style.transform = `scaleX(${data[i][1] / top})`), REDUCE ? 0 : i * 90)));
  };
}
const TABS = `<div class="m-tabs"><b class="on">포메이션 분포</b><b>팀컬러 분포</b></div>`;
async function switchTab(t, tabs, to) {
  await t.point(tabs[to]); await t.click();
  tabs[1 - to].classList.remove("on"); tabs[to].classList.add("on");
}

const SCENES = {
  async hub(t) {
    t.stage.innerHTML = chat();
    const txt = t.q(".m-input .txt");
    await t.wait(400);
    await t.type(txt, "레알 5억 미만 공격수를 추천해 줘."); await t.wait(1100); await t.erase(txt);
    await t.wait(300);
    t.q(".m-input .chipslot").append(html(`<span class="m-chip m-in">@구단주명</span>`));
    await t.type(txt, "내 팀 약점이 뭐야?"); await t.wait(1100); await t.erase(txt); t.q(".m-input .chipslot").replaceChildren();
    await t.wait(300);
    await attach(t, "#", "KQ221UD8K7R53LN", "#KQ221UD8K7R53LN");
    await t.type(txt, "이렇게 팀 맞추려고 하는데 어때?");
    await t.wait(1400);
  },

  async screen(t) {
    const rows = await statRows();
    t.stage.innerHTML = `<div class="m-split"><div class="m-col">
        <div class="m-panel">${TABS}<div class="rows"></div></div>
        <div class="m-panel det"></div></div>${chat()}</div>`;
    const list = t.q(".rows"), det = t.q(".det"), tabs = t.stage.querySelectorAll(".m-tabs b"), fill = bars(list);
    const show = async (kind, name) => {
      const d = await detail(kind, name), r = d && d.ranking;
      det.replaceChildren(html(`<div class="m-in"><div class="m-h">${name}<small>${r ? `사용률 ${r.usage_rank}위 · ${pct(r.share)}` : ""}</small></div>
        <div class="m-stats"><div><small>시즌 승률</small><b>${r ? pct(r.season_win_rate) : "-"}</b></div><div><small>평균 ELO</small><b>${r ? Math.round(r.avg_elo) : "-"}</b></div>
        <div><small>평균 구단가치</small><b>${r ? toEok(r.avg_squad_value) || "-" : "-"}</b></div><div><small>최고 순위</small><b>${r ? r.best_rank + "위" : "-"}</b></div></div></div>`));
    };
    fill(rows.formations);
    await show("formation", rows.formations[0][0]);
    await t.wait(1200);
    const second = list.children[1];
    await t.point(second, 0.3); await t.click();
    list.querySelector(".on").classList.remove("on"); second.classList.add("on");
    await show("formation", rows.formations[1][0]);
    await t.wait(1500);
    await switchTab(t, tabs, 1);
    fill(rows.teams);
    await show("teamcolor", rows.teams[0][0]);
    t.hideCursor();
    await t.wait(1600);
  },

  async bars(t) { // 왼쪽 분포 칸만 크게: 막대가 자라고, 위 버튼으로 포메이션 ↔ 팀컬러
    const rows = await statRows();
    t.stage.innerHTML = `<div class="m-panel m-big">${TABS}<div class="rows"></div></div>`;
    const tabs = t.stage.querySelectorAll(".m-tabs b"), fill = bars(t.q(".rows"));
    fill(rows.formations);
    await t.wait(1800);
    await switchTab(t, tabs, 1); fill(rows.teams);
    await t.wait(1800);
    await switchTab(t, tabs, 0); fill(rows.formations);
    t.hideCursor();
    await t.wait(1400);
  },

  async detail(t) { // 상세를 내려 상대 포메이션별 전적까지, 막대에 커서를 올리면 경기 수·승무패
    const name = (await statRows()).formations[0][0], d = await detail("formation", name), r = d && d.ranking;
    const opp = d ? d.matchups.opponents.slice(0, 6) : [];
    const spots = [[38, 12], [62, 12], [30, 34], [70, 34], [40, 56], [60, 56], [12, 66], [36, 76], [64, 76], [88, 66], [50, 92]];
    t.stage.innerHTML = `<div class="m-panel m-scrollbox"><div class="m-scroll">
      <div class="m-h">${name}<small>${r ? `사용률 ${r.usage_rank}위 · ${pct(r.share)}` : ""}</small></div>
      <div class="m-stats"><div><small>시즌 승률</small><b>${r ? pct(r.season_win_rate) : "-"}</b></div><div><small>평균 ELO</small><b>${r ? Math.round(r.avg_elo) : "-"}</b></div>
        <div><small>평균 구단가치</small><b>${r ? toEok(r.avg_squad_value) || "-" : "-"}</b></div><div><small>최고 순위</small><b>${r ? r.best_rank + "위" : "-"}</b></div></div>
      <p class="m-sub">스쿼드</p><div class="m-pitch">${spots.map(([x, y]) => `<div class="m-pl" style="left:${x}%;top:${y}%"><i></i></div>`).join("")}</div>
      <p class="m-sub mu-head">상대 포메이션별 전적</p>
      <p class="m-legend"><span><i style="background:var(--win)"></i>승</span><span><i style="background:var(--draw)"></i>무</span><span><i style="background:var(--loss)"></i>패</span></p>
      <div class="m-mu">${opp.map((o) => `<span>vs ${o.opponent}</span><span class="stack"><i style="flex:${o.wins};background:var(--win)"></i><i style="flex:${o.draws};background:var(--draw)"></i><i style="flex:${o.losses};background:var(--loss)"></i></span><small>${pct(o.win_rate)}</small>`).join("")}</div>
    </div></div>`;
    const scroll = t.q(".m-scroll"), box = t.q(".m-scrollbox");
    await t.wait(1400);
    scroll.style.transform = `translateY(${-Math.max(0, t.q(".mu-head").offsetTop - 14)}px)`;
    await t.wait(1300);
    const stacks = t.stage.querySelectorAll(".m-mu .stack");
    const tip = t.put(box, `<div class="m-tipbox" hidden></div>`, null);
    for (const i of [0, 2]) {
      if (!stacks[i]) break;
      await t.point(stacks[i], 0.45);
      const o = opp[i], a = box.getBoundingClientRect(), b = stacks[i].getBoundingClientRect();
      tip.textContent = `vs ${o.opponent}\n${o.games.toLocaleString()}경기 ${o.wins}승 ${o.draws}무 ${o.losses}패 · 승률 ${pct(o.win_rate)}`;
      tip.hidden = false; // 칸 밖으로 나가지 않게 오른쪽 끝에서 멈춘다
      tip.style.left = `${Math.min(b.left - a.left + b.width * 0.45 + 14, a.width - tip.offsetWidth - 8)}px`; tip.style.top = `${b.bottom - a.top + 6}px`;
      await t.wait(1700);
      tip.hidden = true;
    }
    t.hideCursor();
    await t.wait(600);
  },

  async ask(t) {
    t.stage.innerHTML = chat();
    await t.wait(400);
    const log = await ask(t, "아스널 스쿼드를 50억으로 짜 줘.");
    const bot = t.put(log, `<div class="m-bot"></div>`);
    t.put(bot, `<p>아스널 랭커들이 가장 많이 쓰는 <b>4-2-2-2</b> 기반 50억 BP 스쿼드예요. (아스널 랭커 188명, 2026-11-11 05:00 기준)</p>`);
    await t.wait(400);
    t.put(bot, `<p><b>총 급여 315 / 315 · 총액 49억 4,420만 (남은 금액 5,580만)</b></p>`);
    await t.wait(400);
    const body = t.put(bot, `<table class="m-table"><thead><tr><th>자리</th><th>선수</th><th>시즌</th><th>강화</th><th>급여</th><th>시세</th><th>사용률</th></tr></thead><tbody></tbody></table>`).querySelector("tbody");
    for (const r of ARSENAL) { t.put(body, `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`); await t.wait(170); }
    await t.wait(300);
    t.put(bot, `<p><span class="m-pill">스쿼드 열기</span></p>`);
    await t.wait(1400);
  },

  async examples(t) {
    t.stage.innerHTML = chat();
    const txt = t.q(".m-input .txt");
    for (const q of ["라브가 달린 뮌헨 윙어를 추천해 줘.", "라이스랑 수비멘디를 비교해 줘.", "UC 마네 대신 급여를 1 줄일 수 있는 윙어가 있어?", "요즘 사용률이 가장 많이 오른 팀컬러는 뭐야?"]) {
      await t.type(txt, q, 40); await t.wait(1000); if (REDUCE) return; await t.erase(txt); await t.wait(200);
    }
  },

  async team(t) {
    t.stage.innerHTML = chat();
    await t.wait(400);
    await attach(t, "@", "구단주명", "@구단주명");
    const log = await ask(t, "내 팀 약점이 뭐야?", "@구단주명");
    const bot = t.put(log, `<div class="m-bot"></div>`);
    t.put(bot, `<p>불러온 팀(최근 경기 선발 11명, 팀컬러 기준)을 랭커들의 같은 자리 선수와 비교했어요.</p>`);
    await t.wait(450);
    t.put(bot, `<p>· 사용률이 낮은 자리부터 업그레이드 후보<br>· 랭커 평균보다 급여를 많이 쓰는 자리<br>· 같은 팀컬러 랭커들이 많이 쓰는 대안 선수</p>`);
    await t.wait(1500);
    await ask(t, "내 플레이스타일도 분석해 줘."); // 팀은 대화에 남아 있어 다시 붙이지 않는다
    const bot2 = t.put(log, `<div class="m-bot"></div>`);
    t.put(bot2, `<p>최근 공식경기 <b>20경기</b>(12승 3무 5패) 기록을 집계했어요. 경기당 <b>2.4골 득점 · 1.3골 실점</b>.</p>`);
    await t.wait(450);
    t.put(bot2, `<p>· 득점의 35%가 헤더 — 크로스 위주 공격<br>· 실점의 40%가 박스 밖 — 중거리 견제가 약함<br>· 스루패스 비중 18%, 점유율 평균 48%</p>`);
    await t.wait(1800);
  },

  async feed(t) {
    t.stage.innerHTML = chat();
    await t.wait(400);
    await attach(t, "#", "KQ221UD8K7R53LN", "#KQ221UD8K7R53LN");
    const log = await ask(t, "이 스쿼드에서 급여를 줄이려면?", "#KQ221UD8K7R53LN");
    const bot = t.put(log, `<div class="m-bot"></div>`);
    t.put(bot, `<p>피드의 선발 11명을 기준으로, 급여를 줄일 수 있는 자리와 랭커들이 쓰는 대안을 찾았어요.</p>`);
    await t.wait(1500);
  },

  async record(t) { // 전적검색: 구단주명 검색 → 티어 · 최근 경기 요약 · 30일 추이 · 득점 경로
    t.stage.innerHTML = `<div class="m-panel m-rec"><div class="m-search"><span class="m-field"><span class="ph">구단주명을 입력하세요</span><span class="txt"></span></span><b class="m-btn">검색</b></div><div class="m-recbody"></div></div>`;
    const body = t.q(".m-recbody");
    await t.wait(400);
    await t.type(t.q(".m-search .txt"), "구단주명", 70);
    t.q(".m-search .ph")?.remove();
    await t.point(t.q(".m-btn")); await t.click(); t.hideCursor();
    await t.wait(500);
    t.put(body, `<div class="m-rechead"><div class="m-h">구단주명<small>4-2-2-2 · 레알 마드리드</small></div><span class="m-pill">@팀 불러오기</span><span class="m-pill">스쿼드메이커로 보내기</span></div>`);
    await t.wait(350);
    t.put(body, `<div class="m-stats m-tiers"><div><small>현재 티어 (공식경기)</small><b>슈퍼챔피언스 · 812위</b></div><div><small>역대 최고 티어</small><b>슈퍼챔피언스 · 96위</b></div></div>`);
    await t.wait(350);
    t.put(body, `<div class="m-stats"><div><small>최근 30경기 승률</small><b>63.3%</b></div><div><small>평균 득 / 실</small><b>2.4 / 1.3</b></div><div><small>평균 점유율</small><b>52%</b></div><div><small>패스 · 태클</small><b>86% · 41%</b></div></div>`);
    await t.wait(350);
    const spark = t.put(body, `<div class="m-spark"><small>30일 랭킹 추이</small><svg viewBox="0 0 300 50" preserveAspectRatio="none"><path d="M0 38 L30 35 L60 40 L90 30 L120 32 L150 24 L180 27 L210 18 L240 20 L270 12 L300 9"/></svg></div>`);
    requestAnimationFrame(() => requestAnimationFrame(() => spark.classList.add("on"))); // 왼쪽에서 오른쪽으로 그려진다
    await t.wait(900);
    const routes = t.put(body, `<div class="m-routes"><small>득점 경로</small></div>`);
    for (const [k, v] of [["박스 안", .78], ["박스 밖", .22], ["헤더", .35], ["필드골", .58]]) {
      t.put(routes, `<div class="m-row"><em>${k}</em><span class="t"><i style="transform:scaleX(${v})"></i></span><small>${pct(v)}</small></div>`);
      await t.wait(160);
    }
    await t.wait(1800);
  },

  async squad(t) { // 스쿼드메이커: 자리 고르기 → 목록에서 누르면 그 자리에 → 선수를 누르면 메뉴
    t.stage.innerHTML = `<div class="m-split m-sm"><div class="m-col">${smTiles(252, 147, "7억 2,234만")}${smPitch(["CAM", "ST"])}</div>
      <div class="m-panel"><div class="m-h">선수 검색</div><div class="m-field m-sfield"><span class="ph">선수 이름을 검색하세요.</span></div>
        <div class="m-cards">${[["CAM", "프랭크 램파드"], ["ST", "안드리 셰우첸코"]].map(([k, name]) => `<div class="m-card">${face(NEW8[k])}<span><b>${name}</b> ${grade(8)}<br><small><em class="pos-${line(k)}">${k}</em> 급여 ${NEW8[k].sal} · ${NEW8[k].price}</small></span></div>`).join("")}
          <div class="m-card dim">${face(DROGBA)}<span><b>디디에 드로그바</b> ${grade(8)}<br><small><em class="pos-fw">ST</em> 급여 34 · 8억 6,500만</small></span></div></div></div></div>`;
    const cards = t.stage.querySelectorAll(".m-card"), ph = t.q(".m-sfield .ph");
    for (const [i, k, ...sum] of [[0, "CAM", 283, 147, "7억 3,874만"], [1, "ST", 315, 147, "7억 5,934만"]]) {
      await t.wait(500);
      await t.point(at(t, k), 0.5, 0.35); await t.click();
      at(t, k).classList.add("on");
      ph.textContent = `${k}에 넣을 선수 이름을 검색하세요.`;
      await t.wait(500);
      if (cards[i].offsetParent) { await t.point(cards[i], 0.4); await t.click(); } // 폰에선 목록이 숨어 있다
      place(t, k, NEW8[k]); smSum(t, ...sum);
    }
    ph.textContent = "선수 이름을 검색하세요.";
    await t.wait(700);
    await t.point(at(t, "ST"), 0.5, 0.35); await t.click();
    const menu = smMenu(t, at(t, "ST"), "셰우첸코", `<p>챗봇에게 물어보기</p><p>상세 스탯 보기</p><p>변경하기 <small>›</small></p>`);
    await t.wait(1000);
    await t.point(menu.querySelectorAll("p")[2], 0.3); await t.click();
    menu.innerHTML = `<div class="m-dhead">변경하기<span>✕</span></div><p>다른 선수로 변경하기</p><p>강화 단계 변경하기 <small>+8</small></p><p>시즌 변경하기</p>`;
    t.hideCursor();
    await t.wait(2000);
  },

  async multi(t) { // 빈 곳을 끌어 네 명을 고르고, 한 명을 눌러 강화를 한꺼번에 +10으로
    const picked = ["LDM", "RDM", "LCB", "RCB"];
    t.stage.innerHTML = `<div class="m-col m-full">${smTiles(315, 147, "8억 9,464만")}${smPitch()}</div>`;
    const pitch = t.q(".m-smpitch");
    await t.wait(700);
    const X = [21, 79], Y = [43, 84]; // 상자의 시작·끝 (경기장 %)
    await t.point(pitch, X[0] / 100, Y[0] / 100);
    if (!REDUCE) {
      const box = t.put(pitch, `<div class="m-marquee" style="left:${X[0]}%;top:${Y[0]}%"></div>`, null);
      box.getBoundingClientRect(); // 0에서 커지게
      box.style.width = `${X[1] - X[0]}%`; box.style.height = `${Y[1] - Y[0]}%`;
      t.point(pitch, X[1] / 100, Y[1] / 100).catch(() => {}); // 상자 모서리를 따라간다
      for (const k of picked) { await t.wait(170); at(t, k).classList.add("hit"); }
      await t.wait(420);
      box.remove();
    }
    picked.forEach((k) => { at(t, k).classList.remove("hit"); at(t, k).classList.add("picked"); });
    await t.wait(600);
    await t.point(at(t, "RDM"), 0.5, 0.35); await t.click();
    const menu = smMenu(t, at(t, "RDM"), "선수 4명", `<p>챗봇에게 물어보기</p><p>강화 단계 일괄 변경 <small>›</small></p>`);
    await t.wait(700);
    await t.point(menu.querySelectorAll("p")[1], 0.3); await t.click();
    menu.innerHTML = `<div class="m-dhead">+8</div><div class="m-grades">${Array.from({ length: 13 }, (_, i) => `<span${i === 7 ? ' class="on"' : ""}>+${i + 1}</span>`).join("")}</div>`;
    await t.wait(400);
    await t.point(menu.querySelectorAll(".m-grades span")[9]); await t.click();
    menu.remove(); t.hideCursor();
    for (const k of picked) { place(t, k, UP10[k], "picked"); await t.wait(90); }
    smSum(t, 315, 148, "34억 6,894만");
    await t.wait(1600);
  },

  async send(t) { // 챗봇 추천 스쿼드 → 스쿼드메이커로 보내기 → 같은 자리 그대로 놓인다
    const url = t.stage.parentElement.querySelector(".m-bar span");
    url.textContent = "fclm.kr";
    t.stage.innerHTML = `<div class="m-split m-sendsplit"><div class="m-panel m-col"><div class="m-h">추천 스쿼드</div>${smPitch()}</div>${chat("")}</div>`;
    const pitch = t.q(".m-smpitch"), log = t.q(".m-log");
    const btn = t.put(pitch, `<span class="m-send-btn">스쿼드메이커로 보내기</span>`, null);
    t.put(log, `<div class="m-me">첼시 10억 4-2-3-1 짜줘</div>`, null);
    t.put(log, `<div class="m-bot"><p><b>총 급여 315 / 315<br>총액 8억 9,464만</b></p><p><span class="m-pill">스쿼드 열기</span></p></div>`, null);
    await t.wait(1100);
    await t.point(btn); await t.click(); t.hideCursor();
    btn.textContent = "보내는 중…";
    await t.wait(500);
    url.textContent = "fclm.kr/squad-maker";
    t.stage.innerHTML = `<div class="m-col m-full">${smTiles(0, "–", "–")}${smPitch(Object.keys(SPOTS))}</div>`;
    await t.wait(350);
    for (const k of Object.keys(SPOTS)) { place(t, k, CHELSEA[k]); await t.wait(70); }
    smSum(t, 315, 147, "8억 9,464만");
    await t.wait(1500);
  },

  async bot(t) { // 스쿼드 봇: 말한 대로 바꾸고, 카드의 되돌리기로 취소 (2026-12-26 실제 답)
    t.stage.innerHTML = `<div class="m-split m-sm m-botsplit"><div class="m-col">${smTiles(315, 147, "8억 9,464만")}${smPitch()}</div>${chat("")}</div>`;
    t.q(".m-title").textContent = "스쿼드 봇"; t.q(".m-input .ph").textContent = "메시지 보내기";
    await t.wait(500);
    const log = await ask(t, "드로그바 넣어줘");
    place(t, "ST", DROGBA, "fresh"); smSum(t, 317, 147, "17억 3,234만"); t.q(".sal").classList.add("over");
    t.put(log, `<div class="m-bot"><p>ST에 SPT 디디에 드로그바 +8을 넣었어요. 셰우첸코 2,730만에서 8억 6,500만으로 오르면서 총액이 17억 3,234만이 됐고, 급여도 317로 상한 315를 2 넘었어요.</p></div>`);
    await t.wait(300);
    const card = t.put(log, `<div class="m-swap"><div class="m-swapfaces">${face(CHELSEA.ST)}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>${face(DROGBA)}</div>
      <b>선수 1명 교체</b><small>[ST] 26FSL 셰우첸코 +9 → SPT 드로그바 +8</small><span class="m-undo">되돌리기</span></div>`);
    await t.wait(2600);
    const undo = card.querySelector(".m-undo");
    await t.point(undo); await t.click(); t.hideCursor();
    undo.textContent = "적용하기";
    place(t, "ST", CHELSEA.ST, "fresh"); smSum(t, 315, 147, "8억 9,464만"); t.q(".sal").classList.remove("over");
    await t.wait(1400);
  },

  async etc(t) { // 수수료 계산기 → 강화 효율 순위
    t.stage.innerHTML = `<div class="m-panel m-etc"><div class="m-tabs"><b class="on">수수료 계산기</b><b>강화 효율</b></div><div class="m-etcbody"></div></div>`;
    const body = t.q(".m-etcbody"), tabs = t.stage.querySelectorAll(".m-tabs b");
    body.innerHTML = `<div class="m-fee"><div class="m-field"><span class="ph">예: 1억 2000만</span><span class="txt"></span></div>
      <div class="m-chips"><span class="pc">PC방 30%</span><span>TOP CLASS 20%</span></div>
      <div class="m-chips cp"><small>쿠폰</small>${[0, 10, 20, 30, 40, 50].map((c) => `<span data-c="${c}"${c ? "" : ' class="on"'}>${c}%</span>`).join("")}</div>
      <div class="m-feeres"><small>최종 수령 금액</small><b>–</b><span>최종 수수료 <em>–</em></span></div></div>`;
    await t.wait(400);
    await t.type(t.q(".m-fee .txt"), "10억", 90); t.q(".m-fee .ph")?.remove();
    const res = t.q(".m-feeres b"), fee = t.q(".m-feeres em");
    res.textContent = "6억"; fee.textContent = "- 4억 (40%)";
    await t.wait(500);
    await t.point(t.q(".m-chips .pc")); await t.click(); t.q(".m-chips .pc").classList.add("on");
    res.textContent = "7억 2,000만"; fee.textContent = "- 2억 8,000만 (28%)";
    await t.wait(500);
    const c30 = t.q('.cp [data-c="30"]');
    await t.point(c30); await t.click();
    t.stage.querySelectorAll(".cp span").forEach((n) => n.classList.toggle("on", n === c30));
    res.textContent = "8억 4,000만"; fee.textContent = "- 1억 6,000만 (16%)";
    await t.wait(1500);
    await switchTab(t, tabs, 1); t.hideCursor();
    body.innerHTML = `<div class="m-h">+5 → +6 강화 효율<small>회수율 높은순</small></div><div class="m-eff"></div>`;
    const list = t.q(".m-eff");
    for (const [n, r, p] of [["UC 앙리", .97, "+1,240만"], ["25 UCL 라이스", .94, "+820만"], ["SPT 라이트", .91, "+410만"], ["PTG 수비멘디", .88, "-90만"]]) {
      t.put(list, `<div class="m-row"><em>${n}</em><span class="t"><i style="transform:scaleX(${r})"></i></span><small>${Math.round(r * 100)}% · ${p}</small></div>`);
      await t.wait(220);
    }
    await t.wait(1800);
  },
};

// 좁은 화면의 가로 목차: 지금 페이지 칸이 보이게
const ruler = document.querySelector(".g-ruler");
const here = ruler?.querySelector('[aria-current="page"]');
if (here && matchMedia("(max-width: 860px)").matches) ruler.scrollLeft = here.offsetLeft - ruler.offsetLeft - 16;
// 넓은 화면의 눈금자 목차: 포인터에 가까운 줄일수록 --i가 1에 가깝다 (64px 밖은 0)
if (ruler && !REDUCE && matchMedia("(hover: hover) and (min-width: 861px)").matches) {
  const rows = [...ruler.querySelectorAll("a")];
  ruler.addEventListener("pointermove", (e) => rows.forEach((a) => {
    const r = a.getBoundingClientRect(), d = Math.min(1, Math.abs(e.clientY - (r.top + r.height / 2)) / 64);
    a.style.setProperty("--i", ((1 - d) ** 2).toFixed(3));
  }));
  ruler.addEventListener("pointerleave", () => rows.forEach((a) => a.style.setProperty("--i", 0)));
}
// ---------- 데이터 & 문의: 수집 범위와 시각 ----------
const scopeLine = document.getElementById("g-scope");
if (scopeLine) json("/api/meta").then((m) => {
  const s = m && m.daily_scope;
  if (s && s.data_as_of) scopeLine.textContent = `랭킹 상위 ${s.top_rankers}명 · 스쿼드 ${s.squads_collected}명 · ${s.data_as_of.slice(0, 16).replace("T", " ")} 기준 (매일 갱신)`;
});

// 방문 통계 (IP·UA는 서버가 해시로만)
{
  let token = ""; try { token = JSON.parse(localStorage.getItem("fclm-auth") || "null")?.access_token || ""; } catch {}
  fetch("/api/visit", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }), ...adminHeader() }, body: JSON.stringify({ path: location.pathname, ref: document.referrer }) }).catch(() => {});
}

// ---------- 꼬리말 ----------
document.body.append(html(`<footer class="foot">
  <p>© 2026 FCLM. All rights reserved.</p>
  <p>FCLM은 FC Online 유저를 위한 비공식 랭커 데이터 통계 서비스입니다. FC Online 관련 데이터는 NEXON Open API(Data based on NEXON Open API)와
    FC온라인 데이터센터의 공개 정보를 기반으로 제공됩니다. FCLM은 NEXON 및 EA SPORTS와 공식적으로 관련이 없습니다.
    게임 관련 상표, 이미지, 선수 정보 및 저작권은 EA SPORTS 및 NEXON에 있습니다.</p>
  <p>질문은 AI 모델(DeepSeek·OpenAI)로 처리되며 서비스 개선을 위해 기록됩니다.</p>
  <p class="contact"><a href="/privacy" style="color: inherit">개인정보 처리방침</a><span aria-hidden="true">·</span>버그 / 문의사항
    <a href="https://open.kakao.com/o/s3axuDWi" target="_blank" rel="noopener noreferrer" aria-label="카카오톡 오픈채팅으로 문의하기" title="카카오톡 오픈채팅">
      <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect width="24" height="24" rx="6" fill="#FEE500"/>
        <path fill="#191919" d="M12 5.5c-3.9 0-7 2.4-7 5.4 0 1.9 1.3 3.6 3.2 4.6l-.7 2.5c-.1.3.2.5.4.3l3-2c.4 0 .7.1 1.1.1 3.9 0 7-2.4 7-5.5S15.9 5.5 12 5.5z"/></svg></a>
    <a href="mailto:fclmdev@gmail.com" style="color: inherit" title="이메일로 문의하기"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
      stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/></svg>fclmdev@gmail.com</a></p>
</footer>`));

// ---------- 스쿼드 이미지 디자인: 이름을 누르면 그 견본이 맨 앞으로 ----------
const deck = document.querySelector(".g-deck");
if (deck) {
  const shots = [...deck.querySelectorAll("img")], picks = [...document.querySelectorAll(".g-picks button")];
  const show = (n) => {
    shots.forEach((im, i) => im.style.setProperty("--o", (i - n + shots.length) % shots.length));
    picks.forEach((b, i) => b.setAttribute("aria-pressed", i === n));
  };
  picks.forEach((b, i) => b.addEventListener("click", () => show(i)));
  deck.addEventListener("click", () => show((picks.findIndex((b) => b.ariaPressed === "true") + 1) % shots.length));
  show(1); // 카드형부터
}

document.querySelectorAll(".m-window[data-scene]").forEach((w) => SCENES[w.dataset.scene] && play(w, SCENES[w.dataset.scene]));
