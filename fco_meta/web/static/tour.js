// 둘러보기: 가이드 홈의 버튼(/#tour)이나 카드(/#tour=단계 번호), 채팅창의 /help로 켜면 봇 아바타가 실제 화면을 돌며 설명한다.
// 설명하는 칸만 남기고 어둡게 하고(.tour-hole), 맨 위 단계 표시(step-progress.js)를 누르면 그 단계로 건너뛴다.
import { botAvatar } from "/static/bot-avatar.js";
import { stepProgress } from "/static/step-progress.js";

const narrow = matchMedia("(max-width: 860px)"); // 사이드바 대신 아래쪽 메뉴가 나오는 폭 (web-ui.js NARROW와 같음)
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
const $ = (id) => document.getElementById(id);

const CHAPTERS = ["통계", "메인 챗봇", "사이드바", "스쿼드메이커", "전적검색", "편의기능·효율", "그 밖에"];
/* ch: 단계 번호, view: 열 화면, at: 비출 칸 (여러 개면 다 들어가게 비추고, 안 보이는 것은 뺀다), say: 할 말
   act: 아바타 소품(bot-avatar.js ACTS), when: 거짓이면 건너뛴다, scroll: PC에서도 한눈에 안 들어오면 그 칸까지 내린다
   play(c, d): 가짜 커서로 해 보일 시범 (c: 아래 hand(), d: deps), off: 나갈 때 할 일, set: 여러 장면이 이어 쓰는 무대(SETS)
   by: 아바타가 이 칸의 왼쪽 아래에 선다 (없으면 at의 옆)
   첫 장면(인사)은 at이 없다: 화면을 다 어둡게 하고 한가운데에 선다 */
const wide = () => innerWidth > 980; // 스쿼드메이커에 선수 검색 칸이 따로 있는 폭 (좁으면 검색이 창으로 열리고, 여러 명 고르기도 없다)
const slots = (from, to) => () => [...document.querySelectorAll(".sm-pitch .sm-slot")].slice(from, to);
const STEPS = [
  { view: "home", ch: -1, say: "구단주님 반가워요! 저는 FCLM봇이에요! \n 그럼 지금부터 저랑 같이 둘러볼까요?" },
  { ch: 0, view: "home", at: "#dist-stage", say: "랭커 1만 명이 실제로 쓰는 포메이션과 팀컬러예요. 위쪽 탭에서 감독모드와 오늘의 메타도 볼 수 있어요.",
    async play(c) { // 하나씩 눌러 보고 처음 모습으로 돌아온다
      await c.wait(700); await c.press("#dist-mode button:nth-of-type(2)", tap);
      await c.wait(1100); await c.press("#dist-mode button:nth-of-type(1)", tap);
      await c.wait(500); await c.press("#tab-manager");
      await c.wait(1100); await c.press("#tab-meta");
      await c.wait(1600); await c.press("#tab-official");
    }, off: (d) => d.stats() },
  { ch: 0, view: "home", at: "#detail-stage", scroll: true, say: "막대를 누르면 여기에 승률, 평균 구단가치, 랭커가 쓰는 스쿼드가 나와요.",
    async play(c) { c.look("#dist-stage"); await c.press("#fchart .row:nth-child(2)"); c.look(""); } },
  { ch: 1, view: "home", at: ".chat-composer, #goo .bub", say: "+를 누르면 특정 스쿼드나 지금 보고 있는 화면을 붙여서 물어볼 수 있어요.",
    async play(c, d) { await c.press("#goo .main", () => d.goo.open()); await c.wait(400); c.look(".chat-composer, #goo .bub"); }, // 메뉴가 입력칸 위로 열려서, 휴대폰은 메뉴까지 보이게 다시 맞춘다
    off: (d) => d.goo.close() },
  { ch: 1, view: "home", at: "#chat", act: "think", say: "궁금한 건 저한테 물어보세요. 랭커 기록을 찾아보고 답해 드려요.",
    async play(c, d) {
      const { main } = await c.hold(talk());
      d.chat.start();
      if (narrow.matches) c.look(".chat-composer"); // 휴대폰은 말풍선이 입력칸을 가려서 위로 올려 보인다
      await c.type("#msg", main.q);
      await c.press("#send", () => d.chat.ask(main));
      c.look("");
    }, off: (d) => d.chat.clear() },
  { ch: 2, view: "home", at: ".sb-rail, #mobile-nav", say: "다른 메뉴는 여기서 골라요. 이제 하나씩 들어가 볼까요?",
    play: (c, d) => { d.sidebar.open(); }, off: (d) => d.sidebar.close() },
  { ch: 3, view: "squad-maker", at: ".sm-left, .sm-right", by: ".sm-right", set: "squad", get say() { return `여기는 스쿼드메이커예요! 오른쪽 ${wide() ? "아래" : "위"}에 있는 저를 불러서 말로 시키면 제가 바로 도와드려요!`; }, // 좁은 폭은 챗봇 버튼이 위에 있다
    async play(c, d) {
      await SETS.squad.on(c, d, 0, false);
      await c.wait(1000);
      await c.press(".sm-ai-fab");
      await c.wait(1800); // 인사가 나온다
      await SETS.squad.ask(c, 0);
    } },
  { ch: 3, view: "squad-maker", at: ".sm-left, .sm-right", by: ".sm-right", set: "squad", say: "마음에 안 드는 자리도 말로 바꾸면 돼요. 바뀐 금액과 급여도 알려 드려요.",
    async play(c, d) { await SETS.squad.on(c, d, 1, true); await SETS.squad.ask(c, 1); } },
  { ch: 3, view: "squad-maker", at: ".sm-left, .sm-right", by: ".sm-right", set: "squad", say: "선수를 저한테 끌어다 놓거나 ‘챗봇에게 물어보기’를 누르면, 그 선수에 대해 물어볼 수 있어요.",
    async play(c, d) {
      await SETS.squad.on(c, d, 2, true);
      if (wide()) await c.drag(slots(10), ".sm-composer");
      else { c.look(".sm-left"); await c.press(slots(10)); await c.wait(500); await c.press("[data-value='ask']"); }
      await SETS.squad.ask(c, 2);
    } },
  { ch: 3, view: "squad-maker", at: ".sm-left, .sm-right", by: ".sm-right", when: wide, set: "squad", say: "직접 찾아서 끌어다 놓아도 돼요. 지금은 시범이라 저장되지 않아요.",
    async play(c, d) {
      await SETS.squad.on(c, d, 3);
      const room = maker.empty(10);
      if (rectOf(".sm-chat-overlay")) await c.press(".sm-chat-hdr-icon.end");
      await c.find(".sm-card-row .pos-fw");
      const cards = [...document.querySelectorAll(".sm-card-row")].filter((n) => n.querySelector(".pos-fw"));
      const cheap = (n) => /^(1?\d억|[\d,]+만)/.test(n.querySelector(".sm-card-price").textContent); // 앞에서 100억에 맞춘 팀이라 20억 넘는 카드는 피한다
      const card = cards.find((n) => Number(n.querySelector(".sm-card-sal").textContent) <= room && cheap(n)) || cards[0];
      card.parentElement.scrollTop = card.offsetTop; // 목록 맨 위로 (아래쪽은 말풍선이 가린다)
      await c.drag(card, slots(10));
    } },
  { ch: 3, view: "squad-maker", at: ".sm-left", when: wide, set: "squad", say: "빈 곳부터 끌면 여러 명을 한 번에 골라요. 같이 옮기거나 강화 단계를 한꺼번에 바꿀 수 있어요.",
    async play(c, d) {
      await SETS.squad.on(c, d, 3, false);
      const back = () => rectOf(() => slots(1, 5)().map((n) => n.querySelector(".pw"))); // 수비 네 명의 얼굴 (이름표까지 감싸면 골키퍼도 잡힌다)
      await c.drag(".sm-pitch", () => ({ x: back().r + 6, y: back().b }), () => ({ x: back().l - 6, y: back().t - 6 }));
      await c.wait(400);
      await c.press(slots(2, 3));
    }, off: letGo },
  { ch: 3, view: "squad-maker", at: ".sm-left", set: "squad", say: "선수를 누르면 강화 단계나 시즌을 바꾸고, 상세 스탯도 볼 수 있어요.",
    async play(c, d) { await SETS.squad.on(c, d, 3, false); await c.press(slots(9, 10)); await c.wait(500); await c.press("[data-value='change']"); }, off: letGo },
  { ch: 3, view: "squad-maker", at: ".sm-tool-stack, .sm-tool-stack .dm-box", say: "구단주명으로 내 팀을 가져올 수 있고, 다 짠 팀은 이미지로 저장할 수 있어요.",
    play: (c) => c.press(".sm-tool-stack > :nth-child(3) button"), off: letGo },
  { ch: 4, view: "record", at: "#view-record", act: "search", set: "coach", say: "여기는 전적검색이에요! 구단주명을 검색하면 전적이 나와요. 예시로 만든 ‘에프씨엘엠’ 구단주를 찾아볼게요.",
    play: (c) => SETS.coach.name(c) },
  { ch: 4, view: "record", at: ".ranker-head, .rec-tier-grid, .rec-coach-content > .tiles", set: "coach", say: "티어와 최근 승률이에요. ‘스쿼드메이커로 보내기’를 누르면 이 팀을 그대로 가져가서 고쳐 볼 수 있어요.",
    play: (c, d) => SETS.coach.on(c, d) },
  { ch: 4, view: "record", at: ".rec-subbox.is-plain", set: "coach", scroll: true, say: "최근에 쓴 선발이에요. 선수를 누르면 저한테 바로 물어볼 수 있어요.",
    play: (c, d) => SETS.coach.on(c, d) },
  { ch: 4, view: "record", at: ".rec-bench-box", set: "coach", scroll: true, say: "랭커 평균과 비교한 위치예요. 구단주님 이름으로 검색하면 어디가 부족한지 바로 보여요.",
    play: (c, d) => SETS.coach.on(c, d) },
  { ch: 5, view: "tools", at: "#view-tools", act: "laptop", say: "다음은 편의 기능 탭이에요! 선수를 팔면 수수료를 떼고 얼마 받는지 계산해요. 옆 탭은 집중훈련 계산기예요." },
  { ch: 5, view: "efficiency", at: "#view-efficiency", act: "laptop", set: "shop", say: "여기는 효율이에요! 상점 상품을 사면 평균 얼마가 나오는지 비교해요. 효율 점수가 높을수록 같은 FC로 BP를 더 많이 받아요.",
    play: (c, d) => SETS.shop.list(d) },
  { ch: 5, view: "efficiency", at: ".shop-rec-card", set: "shop", say: "가진 FC를 적으면 예산에 맞는 상품을 골라 드려요. 저한테 ‘3만 FC로 뭐 사?’라고 물어봐도 돼요.",
    async play(c, d) {
      SETS.shop.list(d);
      await c.press(".shop-rec-toggle");
      await c.wait(600);
      (await c.find(".shop-budget-in")).value = "";
      await c.type(".shop-budget-in", "30000");
      await c.press(".shop-rec-go");
    } },
  { ch: 5, view: "efficiency", at: "#view-efficiency", set: "shop", say: "상품을 누르면 기댓값과 구성품을 자세히 볼 수 있어요. 구성품을 누르면 나올 확률도 나와요.",
    async play(c, d) {
      SETS.shop.list(d);
      if (narrow.matches) c.look(shop.row);
      await c.press(shop.row);
      c.look("");
    } },
  { ch: 5, view: "efficiency", at: "dialog.cpk", set: "shop", say: "‘1개 개봉’으로 미리 까 볼 수도 있어요. 실제 확률대로 나오고, 다 까면 영수증을 드려요.",
    async play(c, d) {
      const btn = ".shop-sim-btn.primary", one = (q) => document.querySelector(q);
      if (!rectOf(btn)) { SETS.shop.list(d); await c.find(shop.row); shop.row()[0].click(); }
      if (narrow.matches) c.look(".shop-sim-sec");
      await c.press(btn);
      c.look("");
      for (let i = 0; i < 2; i++) { // 손잡이를 돌리고(팩이면 찢고) 나온 것을 연다
        await c.find(".cpk-hit, .cpk-next");
        await c.wait(700);
        await c.press(".cpk-stage", () => (one(".cpk-hit") || one(".cpk-next"))?.click());
        await c.wait(900);
      }
      await c.wait(1200);
      await c.press(".cpk-top > :nth-last-child(2)"); // 한 번에 까기
    }, off: () => document.querySelector("dialog.cpk")?.close() },
  { ch: 5, view: "efficiency", at: "#view-efficiency", act: "laptop", set: "shop", say: "옆 탭은 강화 효율이에요. 몇 강에서 어떤 카드가 이득인지 순위로 볼 수 있어요.",
    play: (c) => c.press("[aria-label='효율 메뉴'] button:nth-of-type(2)") },
  { ch: 6, view: "home", at: ".sb-foot > .sb-hide:first-child, #mobile-acc", when: () => !$("mobile-acc").hidden, say: "그 밖에 로그인하면 하루 20번까지 물어볼 수 있고, 대화와 스쿼드가 계정에 저장돼요.",
    play: (c, d) => { d.sidebar.open(); }, off: (d) => d.sidebar.close() },
  { ch: 6, view: "home", at: ".sb-foot", when: () => !narrow.matches, say: "화면이 버벅이면 설정에서 경량 모드를 켜 보세요.",
    async play(c, d) { d.sidebar.open(); await c.press(".sb-foot [aria-label='설정']", (b) => b.ariaExpanded === "true" || b.click()); }, off: (d) => d.sidebar.close() },
  { ch: 6, view: "home", at: "#chat", act: "think", say: "쓰다가 막히면 저한테 물어보세요. 사용법도 알려 드려요.",
    async play(c, d) { d.chat.start(); if (narrow.matches) c.look(".chat-composer"); d.chat.hints(ASKS); }, off: (d) => d.chat.clear() },
  { ch: 6, view: "home", at: ".guide-link", say: "이제 끝이에요! 이 안내를 다시 보고 싶으면 여기 ‘FCLM이 처음이라면?’을 눌러 주세요. 그럼 마음껏 둘러보세요!" },
];
const ASKS = ["스쿼드메이커 어떻게 열어?", "로그인하면 뭐가 좋아?", "내 팀은 어떻게 불러와?", "수수료 계산기는 어디 있어?", "랭커 전적은 어디서 봐?"];
// 시범 대화: 2026-12-29에 운영 모델에 실제로 물어 받아 둔 질문과 답 (둘러볼 때는 서버에 묻지 않는다). coach는 지어낸 예시 전적
let talked;
const talk = () => (talked ??= fetch("/static/tour-demo.json").then((r) => r.json()));
let shop = null; // 상점 효율의 시범 (efficiency-view.js demo)
let maker = null; // 스쿼드메이커의 시범 모드 (squad-maker-view.js demo): 저장하지 않고, 끝나면 쓰던 스쿼드로 되돌린다
const SETS = {
  squad: {
    // 받아 둔 대화를 n번까지 마친 스쿼드로 (open: 챗봇을 열지 닫을지)
    async on(c, d, n, open) { const { squad } = await c.hold(talk()); maker = await c.hold(d.demo()); await c.hold(maker.start(squad, n, open)); },
    async ask(c, n) { // n번 질문을 쳐서 보낸다
      const turn = (await c.hold(talk())).squad[n];
      if (!wide()) c.look(".sm-composer"); // 경기장 아래에 챗봇이 있는 폭: 입력칸 → 대화 → 바뀐 경기장 차례로 비춘다
      await c.type(".sm-chat-input", turn.q);
      await c.press(".sm-send-btn", () => maker.ask(turn));
      if (wide()) return c.look("");
      c.look(".sm-chat-log");
      if (turn.squad) { await c.wait(4000); c.look(".sm-left"); }
    },
    off: () => maker?.stop(),
  },
  shop: {
    list(d) { shop = d.shop(); shop.reset(); },
    off: () => shop?.reset(),
  },
  coach: {
    async name(c) { // 만들어 둔 구단주의 이름만 쳐 둔다
      const { coach } = await c.hold(talk());
      if (document.querySelector(".rec-coach-content")) SETS.coach.off();
      (await c.find(".rec-input")).value = "";
      await c.type(".rec-input", coach.nickname);
    },
    async on(c, d) { // 검색을 눌러 전적을 띄운다 (서버에 묻지 않는다)
      const { coach } = await c.hold(talk());
      if (document.querySelector(".ranker-title h2")?.textContent !== coach.nickname) {
        c.look("#view-record");
        if (document.querySelector(".rec-input")?.value !== coach.nickname) await SETS.coach.name(c);
        await c.press(".rec-submit", () => d.record(coach));
      }
      c.look("");
    },
    off() { // 랭커 목록으로
      document.querySelector(".rec-back:not([hidden])")?.click();
      const input = document.querySelector(".rec-input");
      if (input) input.value = ""; // 치다가 만 이름
    },
  },
};

const mouse = { x: 0, y: 0 }; // 가짜 커서의 자리
const poke = (el, type) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, isPrimary: true, pointerId: 99, pointerType: "mouse", clientX: mouse.x, clientY: mouse.y }));
const tap = (el) => { poke(el, "pointerdown"); poke(el, "pointerup"); }; // click이 아니라 포인터를 떼는 것에 반응하는 칸 (경기장, 분포 전환 버튼)
function letGo() { // 경기장 빈 곳을 한 번 누른 셈: 열린 선수 메뉴가 닫히고 고른 선수가 풀린다
  const pitch = document.querySelector(".sm-pitch");
  if (pitch) tap(pitch);
}

// what: 셀렉터 · 노드 · 노드들을 찾는 함수 (화면이 다시 그려져도 그때그때 찾게)
const nodesOf = (what) => (typeof what === "string" ? [...document.querySelectorAll(what)] : typeof what === "function" ? what() : [what]);
// 보이는 칸들을 모두 감싸는 사각형 (없으면 null)
function rectOf(what) {
  let box = null;
  for (const node of nodesOf(what)) {
    const r = node.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    box = box ? { l: Math.min(box.l, r.left), t: Math.min(box.t, r.top), r: Math.max(box.r, r.right), b: Math.max(box.b, r.bottom) }
      : { l: r.left, t: r.top, r: r.right, b: r.bottom };
  }
  return box;
}
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const ease = (p) => (p < .5 ? 4 * p ** 3 : 1 - (2 - 2 * p) ** 3 / 2); // 천천히 떠나 천천히 멈춘다
// 아바타의 제자리: 지금 화면에 떠 있는 챗봇의 아바타 (메인 챗봇, 스쿼드메이커의 둥근 버튼이나 챗봇 위쪽)
const seat = () => [...document.querySelectorAll("#chat-title .eyt, .sm-ai-fab, .sm-chat-avatar")].find((n) => n.getBoundingClientRect().width);
const body = (eyt) => { const r = eyt.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: eyt.querySelector("canvas").getBoundingClientRect().width }; };
const make = (tag, className, props = {}) => Object.assign(document.createElement(tag), { className }, props);

/* from: 시작할 단계 번호(1~7). 없으면 인사부터
   deps: go(view) 화면 바꾸기 · stats() 통계 칸을 처음 모습으로 · sidebar, goo { open, close } · chat 메인 챗봇 시범 · record(전적) 전적검색에 띄우기 · demo() 스쿼드메이커 시범 모드 · shop() 상점 효율 시범 · onEnd 끝났을 때 */
export function startTour(deps, from = 0) {
  const dialog = make("dialog", "tour", { ariaLabel: "둘러보기", tabIndex: -1 }); // showModal이라 뒤쪽 화면은 눌리지 않고 Esc로 닫힌다
  const hole = make("div", "tour-hole");
  const steps = stepProgress(CHAPTERS, (ch) => enter(next(STEPS.findIndex((s) => s.ch === ch), 1)));
  const quit = make("button", "tour-x", { type: "button", textContent: "둘러보기 종료", onclick: () => leave() });
  const bar = make("div", "tour-bar"); bar.append(steps.el);
  const avatar = botAvatar({ size: 92, label: "FCLM" });
  const text = make("p", "", { ariaLive: "polite" });
  const count = make("span", "tour-count");
  const prevBtn = make("button", "tour-prev", { type: "button", onclick: () => (at ? enter(next(at - 1, -1)) : leave()) });
  const nextBtn = make("button", "tour-next", { type: "button", onclick: () => (next(at + 1, 1) < 0 ? leave() : enter(next(at + 1, 1))) });
  const nav = make("div", "tour-nav"); nav.append(count, prevBtn, nextBtn);
  const bubble = make("div", "tour-bubble"); bubble.append(text, nav);
  const guide = make("div", "tour-guide"); guide.append(avatar, bubble);
  const cursor = make("div", "tour-cursor", { ariaHidden: "true", innerHTML: '<i></i><svg viewBox="0 0 24 24"><path d="M3 2l7.2 18.5 2.7-7.6 7.6-2.7z"/></svg>' });
  dialog.append(hole, bar, quit, guide, cursor);

  let run = 0, spot = "", hold = false; // run: 지금 장면의 시범 번호 (바뀌면 하던 시범이 멈춘다), spot·hold: 아래 look()
  let at = -1, raf = 0, last = 0, lastY = scrollY, seen = null, gone = false; // seen: 지금 단계에서 칸을 찾은 뒤의 자리, gone: 끝났다
  const page = document.documentElement.classList;
  const cur = { l: 0, t: 0, r: innerWidth, b: innerHeight }; // 화면 전체에서 비출 칸으로 줄어들며 어두워진다
  const pos = { x: 0, y: 0 };

  const next = (i, dir) => { while (STEPS[i]?.when?.() === false) i += dir; return STEPS[i] ? i : -1; };
  const STOP = Symbol("stop");
  // 가짜 커서의 손. 장면이 바뀌면(run) 다음 동작부터 STOP으로 끝난다
  function hand(id) {
    const check = () => { if (id !== run) throw STOP; };
    const center = (what) => { // 자리({ x, y })를 주는 함수면 그 자리, 아니면 칸의 한가운데
      const at = typeof what === "function" && what(); if (at?.x !== undefined) return at;
      const r = rectOf(what); return r ? { x: (r.l + r.r) / 2, y: (r.t + r.b) / 2 } : mouse;
    };
    const c = {
      hold: async (promise) => { const v = await promise; check(); return v; },
      wait: (ms) => c.hold(new Promise((r) => setTimeout(r, reduce ? 0 : ms))),
      look(selector, stay = false) { check(); hold = stay; if (spot !== selector) { spot = selector; seen = null; } }, // at 대신 여기를 비춘다 (""이면 다시 at). stay: 아바타는 제자리에
      async find(what) { // 보일 때까지 기다린다
        for (const t0 = performance.now(); !rectOf(what); await c.wait(50)) if (performance.now() - t0 > 8000) throw new Error(`둘러보기: ${what}이(가) 안 보여요`);
        return nodesOf(what)[0];
      },
      // 가는 동안 칸이 움직이면 따라간다. 지나가는 자리마다 pointermove를 보내 아바타의 눈과 끌기가 함께 따라온다
      glide: (what, ms = 750) => c.hold(new Promise((done, stop) => {
        const from = { ...mouse }, t0 = performance.now();
        cursor.classList.add("on");
        (function tick(now) {
          if (id !== run) return stop(STOP);
          const p = reduce ? 1 : clamp((now - t0) / ms, 0, 1), e = ease(p), to = center(what);
          mouse.x = from.x + (to.x - from.x) * e; mouse.y = from.y + (to.y - from.y) * e;
          cursor.style.translate = `${mouse.x}px ${mouse.y}px`;
          poke(document.body, "pointermove");
          if (p < 1) requestAnimationFrame(tick); else done();
        })(t0);
      })),
      async press(what, act = (el) => el.click()) {
        await c.find(what);
        await c.glide(what);
        cursor.classList.add("down");
        try { await c.wait(160); act(nodesOf(what)[0]); await c.wait(160); } finally { cursor.classList.remove("down"); }
      },
      async drag(what, to, from = what) { // what을 잡아(from 자리에서) to까지 끈다
        await c.find(what);
        await c.glide(from);
        cursor.classList.add("down");
        try {
          await c.wait(160);
          poke(nodesOf(what)[0], "pointerdown");
          await c.glide(to, 1100);
          await c.wait(200);
          poke(document.body, "pointerup");
        } catch (e) { poke(document.body, "pointercancel"); throw e; } finally { cursor.classList.remove("down"); }
      },
      async type(what, words) { // 글자만 넣어 보이고 보내지는 않는다
        const input = await c.find(what);
        await c.press(what, () => {});
        for (const ch of words) { input.value += ch; input.dispatchEvent(new Event("input", { bubbles: true })); await c.wait(60); }
      },
    };
    return c;
  }
  async function enter(i) {
    if (i < 0 || gone) return;
    const was = STEPS[at], s = STEPS[i], id = ++run, c = hand(id);
    was?.off?.(deps);
    if (was?.set && was.set !== s.set) SETS[was.set].off();
    at = i; seen = null; spot = ""; hold = false;
    if (s.at) steps.go(s.ch);
    try {
      if (document.body.dataset.nav !== s.view) { // 메뉴를 직접 눌러 옮겨 간다
        c.look(".sb-rail, #mobile-nav", true);
        deps.sidebar.open();
        await c.press(`.${narrow.matches ? "mnav-btn" : "sb-it"}[data-id="${s.view}"]`, () => deps.go(s.view));
        deps.sidebar.close();
        c.look("");
      }
      write(s, i);
      await c.hold(came); // 아바타가 와서 말을 꺼낸 다음에 시범을 시작한다
      await s.play?.(c, deps);
      await c.wait(500);
    } catch (e) { if (e !== STOP) { console.warn(e); c.look(""); } }
    if (id === run) cursor.classList.remove("on");
  }
  function write(s, i) {
    const mine = STEPS.filter((x) => x.ch === s.ch && x.when?.() !== false);
    text.replaceChildren(...s.say.split(" ").flatMap((w, k) => { if (w === "\n") return [make("br", "")]; const n = make("span", "", { textContent: w }); n.style.setProperty("--i", k); return [n, " "]; }));
    count.textContent = mine.length > 1 ? `${mine.indexOf(s) + 1}/${mine.length}` : "";
    prevBtn.textContent = s.at ? "이전" : "괜찮아요";
    prevBtn.hidden = i > 0 && next(i - 1, -1) < 1; // 인사로는 돌아가지 않는다
    nextBtn.textContent = !s.at ? "네, 둘러볼래요" : next(i + 1, 1) < 0 ? "마치기" : "다음";
    quit.hidden = next(i + 1, 1) < 0; // 마지막 장면은 그 자리의 ‘FCLM이 처음이라면?’을 비춘다
    avatar.setWorking(!!s.act, s.act);
    if (s.at) avatar.smile(); else avatar.celebrate();
  }
  // 아바타와 말풍선의 배치(hello 위아래 · flip 좌우 바꿈)를 바꾼다. 아바타는 있던 자리에서 새 자리로 미끄러진다
  function shape(cls) {
    if (guide.dataset.shape === cls) return;
    const a = avatar.getBoundingClientRect(), first = guide.dataset.shape === undefined;
    guide.dataset.shape = cls;
    if (first || reduce) return;
    const b = avatar.getBoundingClientRect(), origin = { transformOrigin: "top left" };
    avatar.animate([{ ...origin, transform: `translate(${a.left - b.left}px, ${a.top - b.top}px) scale(${a.width / b.width})` }, { ...origin, transform: "none" }],
      { duration: 450, easing: "cubic-bezier(.22, 1, .36, 1)" });
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    const first = !last, s = STEPS[at], W = guide.offsetWidth, H = guide.offsetHeight, vw = innerWidth, vh = innerHeight;
    const top = bar.getBoundingClientRect().bottom + 12, navH = narrow.matches ? $("mobile-nav").offsetHeight : 0, bottom = narrow.matches ? vh - navH - H - 24 : vh - 8;
    const what = spot || s.at, found = what && rectOf(what), r = found || (s.at ? rectOf(`#view-${s.view}`) : { l: vw / 2, t: vh / 2, r: vw / 2, b: vh / 2 }); // 아직 불러오는 중이면 그 화면 전체를 비춘다
    if (!r) return;
    const low = navH && found && r.t >= vh - navH - 1; // 휴대폰의 아래쪽 메뉴: 화면에 고정돼 있어 스크롤하지 않고, 아바타보다 아래를 비춘다
    if (found && !seen && !low) {
      const tall = narrow.matches || (s.set === "squad" && !wide()), down = tall || (s.scroll && !spot); // PC는 scroll 칸 말고는 모두 첫 화면 안에 있다
      if (!down || tall || r.t < top || r.b > vh) scrollTo({ top: down ? r.t + scrollY - top - 8 : 0, behavior: reduce ? "instant" : "smooth" });
    } else if (found && !low && scrollY !== lastY) { cur.t += r.t - seen.t; cur.b += r.t - seen.t; } // 스크롤은 늦지 않게 바로 따라간다
    seen = found; lastY = scrollY;

    const k = reduce ? 1 : 1 - Math.exp(-Math.min((now - last) / 1000, .05) * 12); last = now;
    const pad = Math.min(r.r - r.l, r.b - r.t) > 250 ? 0 : 6; // 큰 칸은 딱 맞게 (둘레가 남으면 테두리처럼 보인다)
    const to = !s.at || low ? r : { l: Math.max(4, r.l - pad), t: clamp(r.t - pad, 4, bottom - 40), r: Math.min(vw - 4, r.r + pad), b: clamp(r.b + pad, 44, bottom) };
    for (const e in cur) cur[e] += (to[e] - cur[e]) * k;
    Object.assign(hole.style, { left: `${cur.l}px`, top: `${cur.t}px`, width: `${Math.max(0, cur.r - cur.l)}px`, height: `${Math.max(0, cur.b - cur.t)}px` });

    if (hold) return;
    // 아바타 자리: 인사는 한가운데, 그다음은 칸의 오른쪽 → 왼쪽 → 둘 다 좁으면 화면 오른쪽 아래. 휴대폰은 늘 아래
    const by = !narrow.matches && s.by && rectOf(s.by)?.l - W - 12, beside = by > 8; // by: 그 칸의 왼쪽 아래에 선다 (칸 속의 입력칸을 가리지 않게)
    const right = vw - to.r >= W + 32, left = !right && to.l >= W + 32;
    const x = !s.at ? (vw - W) / 2 : narrow.matches ? 12 : beside ? by : right ? to.r + 20 : left ? to.l - 20 - W : vw - W - 24;
    const y = !s.at ? (vh - H) / 2 : narrow.matches || beside || !(right || left) ? vh - navH - H - 12 : clamp((to.t + to.b - H) / 2, top, vh - H - 12);
    shape(!s.at ? "hello" : (left || beside) && !narrow.matches ? "flip" : "");
    if (first) { pos.x = x; pos.y = y; }
    pos.x += (x - pos.x) * k; pos.y += (y - pos.y) * k;
    const px = (v) => Math.round(v * devicePixelRatio) / devicePixelRatio; // 화면 픽셀에 딱 맞춘다 (소수점 자리에 서면 글자가 흐려진다)
    guide.style.transform = `translate(${px(pos.x)}px, ${px(pos.y)}px)`;
  }

  dialog.addEventListener("click", (e) => { if (e.clientX) { mouse.x = e.clientX; mouse.y = e.clientY; } }, true); // 가짜 커서는 방금 누른 자리에서 떠난다
  dialog.addEventListener("click", (e) => e.stopPropagation()); // 바깥을 누르면 닫히는 메뉴(+ 메뉴)가 '다음'에 닫히지 않게
  dialog.addEventListener("keydown", (e) => {
    e.stopPropagation(); // 스쿼드메이커 단축키로 넘어가지 않게
    if (e.key === "Escape") { e.preventDefault(); leave(); } // 막지 않으면 브라우저가 바로 닫아 아바타가 돌아갈 틈이 없다
    else if (e.key === "ArrowRight" || (e.key === "Enter" && e.target === dialog)) nextBtn.click();
    else if (e.key === "ArrowLeft" && at && !prevBtn.hidden) prevBtn.click();
  });
  // 아바타가 제자리에서 나온다 (back: 돌아간다). 그 자리가 움직이면 따라가고, 털을 다 그려 보일 때까지는 원래 아바타를 둔다
  const commute = (back) => new Promise((done) => {
    let t0 = 0;
    (function tick(now) {
      if (!dialog.open) return;
      avatar.style.translate = avatar.style.scale = "";
      const home = seat(), ready = back || avatar.querySelector("canvas").style.opacity === "1";
      const skip = reduce || (ready && !home) || (!back && at >= 0 && at !== start); // 나오는 중에 '네'를 눌렀으면 바로 그 장면으로
      if (skip || ready) { t0 ||= now; page.add("tour-away"); }
      const p = t0 && clamp((now - t0) / 800, 0, 1);
      if (skip || p === 1) return done();
      if (!home || !ready) return requestAnimationFrame(tick); // 화면을 불러오거나 털을 그리는 중. 원래 자리가 화면 밖일 수 있어 다 그릴 때까지는 옮기지 않는다 (화면 밖이면 그려지지 않는다)
      const a = body(avatar), b = body(home), k = back ? ease(p) : 1 - ease(p);
      avatar.style.translate = `${(b.x - a.x) * k}px ${(b.y - a.y) * k}px`;
      avatar.style.scale = 1 + (b.w / a.w - 1) * k;
      requestAnimationFrame(tick);
    })(performance.now());
  });
  function tidy() { // 하던 시범을 치운다
    if (gone) return;
    gone = true;
    cancelAnimationFrame(raf);
    run++;
    STEPS[at].off?.(deps);
    SETS[STEPS[at].set]?.off();
    deps.sidebar.close();
    page.replace("touring", "tour-out");
  }
  async function leave() { // 어둠을 걷고, 아바타가 제자리로 돌아가면 닫는다
    if (gone) return;
    tidy();
    dialog.classList.add("bye");
    await commute(true);
    page.remove("tour-away", "tour-out");
    dialog.close();
  }
  dialog.addEventListener("close", () => { // 브라우저가 바로 닫는 길(휴대폰의 뒤로 가기)도 여기로 온다
    tidy();
    page.remove("tour-away", "tour-out");
    dialog.remove();
    deps.onEnd();
  });
  page.add("touring");
  dialog.classList.toggle("coming", !!from); // 말풍선은 아바타가 온 다음에 (인사는 hello 모양이 알아서 늦게 띄운다)
  document.body.append(dialog);
  dialog.showModal();
  dialog.focus(); // 첫 버튼에 테두리가 생기지 않게 창 자체에 둔다
  const start = from ? next(STEPS.findIndex((s) => s.ch === from - 1), 1) : 0;
  if (start) deps.go(STEPS[start].view); // 카드로 들어오면 인사 없이 그 화면부터
  const came = commute().then(() => dialog.classList.remove("coming"));
  enter(start);
  if (!start) shape("hello");
  raf = requestAnimationFrame(frame);
}
