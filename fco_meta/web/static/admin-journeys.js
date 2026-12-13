const actionNames = {
  home: "홈", record: "전적검색 화면", tools: "편의 기능", efficiency: "효율 분석", "squad-maker": "스쿼드 메이커",
  main_chat: "메인 챗봇 질문", squad_chat: "메이커 챗봇 질문", record_search: "전적검색 요청", record_result: "전적검색 결과", record_failed: "전적검색 실패",
  manager_open: "감독모드 분포", rank_detail: "랭커 분포 상세", squad_view: "스쿼드 패널", comparison: "선수 비교",
  team_attach: "팀 첨부", feedback: "답변 평가", squad_send: "스쿼드 보내기", squad_loaded: "불러오기 성공", squad_failed: "불러오기 실패",
  squad_edit: "스쿼드 편집", player_search: "선수 검색", player_detail: "선수 상세", formation_change: "포메이션 변경",
  squad_ai_apply: "AI 스쿼드 적용", squad_export: "스쿼드 내보내기", poster_start: "포스터 생성", poster_ready: "포스터 완성",
  poster_failed: "포스터 생성 실패", poster_download: "포스터 다운로드", fc_open: "상점 효율 · FC", mileage_open: "상점 효율 · 마일리지",
  special_open: "상점 효율 · 스페셜", upgrade: "강화 효율", simulator: "강화 시뮬레이터", training: "훈련", fee: "수수료 계산",
  shop_search: "상점 상품 검색", shop_product: "상점 상품 상세", shop_external: "웹상점 이동", squad_chat_panel: "메이커 채팅창", squad_search_panel: "메이커 검색창",
  guide: "가이드", send: "내보내기 안내", changelog: "업데이트 내역",
};
const eventName = key => actionNames[key] || key;
const funnelSteps = ["main_chat", "record_result", "squad-maker"];
const tally = (map, key) => map.set(key, (map.get(key) || 0) + 1);
const byCount = (a, b) => b[1] - a[1];
const finishedVisits = () => (data.journeys || []).filter(v => v.ended);

function actionSelect(value, label, change) {
  return el("select", {class: "btn", ariaLabel: label, onchange: e => change(e.target.value)},
    ...Object.entries(actionNames).map(([key, text]) => el("option", {value: key, text, selected: key === value})));
}

function flowTable(headers, rows) {
  return table(headers, rows.map(row => el("tr", {}, ...row.map((text, i) =>
    el("td", {text, class: i ? "n" : ""})))), headers.slice(1).map((_, i) => i + 1));
}

function exitRows(visits, rateOrder = false) {
  const reach = new Map(), exits = new Map();
  for (const {events} of visits) {
    for (const action of new Set(events.map(([key]) => key))) tally(reach, action);
    tally(exits, events.at(-1)[0]);
  }
  return [...reach].map(([key, n]) => ({key, n, exits: exits.get(key) || 0}))
    .sort((a, b) => (rateOrder ? b.exits / b.n - a.exits / a.n : 0) || b.exits - a.exits || b.n - a.n);
}

function exitTable(rows) {
  if (!rows.length) return empty("종료된 방문이 쌓이면 이탈 순위가 표시됩니다.");
  const peak = Math.max(1, ...rows.map(r => r.exits));
  return table(["행동", "도달 방문", "종료 방문", "종료율"], rows.map(r =>
    el("tr", {}, el("td", {text: eventName(r.key)}), el("td", {class: "n", text: num(r.n)}),
      el("td", {class: "n"}, el("div", {class: "exit-volume"},
        el("span", {class: "exit-bar", style: `width:${100 * r.exits / peak}%`}), el("b", {text: num(r.exits)}))),
      el("td", {class: "n", text: pct(r.exits, r.n)}))), [1, 2, 3]);
}

function renderExitOverview() {
  $("exit-overview").replaceChildren(exitTable(exitRows(finishedVisits()).filter(r => r.exits).slice(0, 3)));
}

function renderNext(visits) {
  const key = $("next-action").value;
  const counts = new Map();
  for (const {events} of visits) events.forEach(([action], i) => {
    if (key === action) tally(counts, events[i + 1]?.[0] || "방문 종료");
  });
  const total = [...counts.values()].reduce((a,b) => a+b, 0);
  $("next-list").replaceChildren(total ? flowTable(["바로 다음 행동", "횟수", "비율"], [...counts].sort(byCount)
    .map(([name,n]) => [eventName(name), num(n), pct(n,total)])) : empty("이 행동을 한 종료 방문이 없습니다."));
}

function renderFunnel(visits) {
  const controls = funnelSteps.map((key, i) => actionSelect(key, (i + 1) + "단계", v => { funnelSteps[i] = v; renderFunnel(visits); }));
  controls.push(el("button", {class:"btn", text:"단계 추가", onclick: () => { funnelSteps.push("squad_edit"); renderFunnel(visits); }}));
  if (funnelSteps.length > 1) controls.push(el("button", {class:"btn", text:"마지막 단계 삭제", onclick: () => { funnelSteps.pop(); renderFunnel(visits); }}));
  $("funnel-steps").replaceChildren(...controls);
  const hits = funnelSteps.map(() => 0);
  for (const {events} of visits) {
    let stage = 0;
    for (const [key] of events) if (key === funnelSteps[stage]) {
      hits[stage]++;
      stage++;
      if (stage === hits.length) break;
    }
  }
  $("funnel-list").replaceChildren(flowTable(["단계", "도달 방문", "전환율"], hits.map((n,i) =>
    [(i+1) + ". " + eventName(funnelSteps[i]), num(n), pct(n, i ? hits[i-1] : visits.length)])));
}

function pathLabel(events) {
  const runs = [];
  for (const [key] of events) {
    if (runs.at(-1)?.key === key) runs.at(-1).n++;
    else runs.push({key,n:1});
  }
  return runs.map(({key,n}) => eventName(key) + (n > 1 ? " ×" + n : "")).join(" → ");
}

function renderJourneys() {
  const visits = data.journeys || [], closed = finishedVisits();
  $("journey-kpis").replaceChildren(kpi("기록된 방문", num(visits.length)), kpi("종료 방문", num(closed.length)),
    kpi("진행 중", num(visits.length - closed.length)), kpi("기록된 행동", num(visits.reduce((n,v) => n + v.events.length, 0))));
  const rank = () => $("exit-list").replaceChildren(exitTable(exitRows(closed, $("exit-sort").value === "rate")));
  $("exit-sort").onchange = rank;
  rank();
  const current = $("next-action").value || "main_chat";
  $("next-action").replaceChildren(...Object.entries(actionNames).map(([key,text]) => el("option",{value:key,text,selected:key===current})));
  $("next-action").onchange = () => renderNext(closed);
  renderNext(closed);
  renderFunnel(closed);
  const paths = new Map();
  for (const visit of closed) tally(paths, pathLabel(visit.events));
  $("common-paths").replaceChildren(paths.size ? flowTable(["종료 경로 · 상위 10개","방문","비율"], [...paths].sort(byCount).slice(0,10)
    .map(([path,n]) => [path,num(n),pct(n,closed.length)])) : empty("종료된 방문이 없습니다."));
  const box = $("visit-timelines");
  box.replaceChildren();
  const ordered = [...visits].sort((a,b) => b.events.at(-1)[1] - a.events.at(-1)[1]);
  const time = stamp => new Date(stamp*1000).toLocaleString("ko-KR",{timeZone:"Asia/Seoul",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit"});
  let shown = 0;
  function more() {
    for (const v of ordered.slice(shown, shown + 25)) {
      const detail = el("details",{class:"journey-line"}, el("summary",{text:time(v.events[0][1]) + " · " + (v.ended?"종료":"진행 중") + " · " + pathLabel(v.events)}));
      detail.ontoggle = () => {
        if (detail.open && !detail.querySelector("ol")) detail.append(el("ol", {}, ...v.events.map(([key,t]) => el("li",{text:time(t) + " · " + eventName(key)}))));
      };
      box.append(detail);
    }
    shown += 25;
    if (shown < ordered.length) {
      const b = el("button",{class:"btn",text:"방문 더 보기",onclick:() => { b.remove(); more(); }});
      box.append(b);
    }
  }
  if (ordered.length) more(); else box.append(empty("선택 기간에 기록된 방문 경로가 없습니다."));
}
