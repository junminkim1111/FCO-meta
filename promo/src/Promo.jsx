import {AbsoluteFill, Img, OffthreadVideo, Sequence, staticFile, useCurrentFrame, interpolate, spring, Easing, delayRender, continueRender} from 'remotion';

// 실제 FCLM 화면 녹화(public/real/main.mp4, capture/main.mjs)를 편집한 홍보 영상.
// 포스터 부분은 '기본' 시안으로 따로 녹화한 public/real/poster.mp4 (capture/poster.mjs). 그 원본 시각 = main 시각 - 63.1
//
// 모션 규칙 (motion-skills: motion-art-direction) — 모든 움직임이 이것만 쓴다
//   성격      Energetic(게임) — 뻔한 곳은 빠르게, 보여줄 곳은 천천히, 화면은 카메라만 움직이고 그래픽은 아바타·글자 두 가지
//   가속      들어옴 OUT(0.16,1,0.3,1) · 나감 IN(0.7,0,0.84,0) · 카메라 MOVE(0.7,0,0.3,1). 스프링은 아바타와 글자(사이트와 같은 값)만
//   단위      6프레임(0.2s). 글자 한 자 간격 1프레임
//   전환      카메라 밀기/당기기. 시간을 크게 건너뛰는 곳은 겹쳐 녹이거나 검정 설명 카드로 넘긴다. 번쩍임 없음
//   글자      사이트 그대로: Wanted Sans 800 + 단어 굴리기(글자가 아래에서 솟아오름). 한 박자에 한 줄
//   캐릭터    사이트 봇 아바타(eye-tracker.js의 Hex flat + Slant 눈)는 맨 앞 인사에만. 그 뒤 '생각 중'은 녹화된 실제 화면

const fontHandle = delayRender('fonts');
Promise.all([
  new FontFace('Pretendard', `url(${staticFile('fonts/Pretendard.woff2')})`, {weight: '45 920'}).load(),
  new FontFace('Wanted Sans', `url(${staticFile('fonts/WantedSans.ttf')})`, {weight: '400 1000'}).load(),
]).then((fs) => { fs.forEach((x) => document.fonts.add(x)); continueRender(fontHandle); });

const BODY = 'Pretendard, sans-serif';
const DISPLAY = '"Wanted Sans", Pretendard, sans-serif';
const C = {bg: '#000', text: '#ededef', muted: '#8e8e98', accent: '#a5b4fc'};
const FPS = 30;
const OUT = Easing.bezier(0.16, 1, 0.3, 1), IN = Easing.bezier(0.7, 0, 0.84, 0), MOVE = Easing.bezier(0.7, 0, 0.3, 1);
const lerp = (f, a, b, from = 0, to = 1, e = MOVE) =>
  interpolate(f, [a, b], [from, to], {easing: e, extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
const LETTER = {stiffness: 420, damping: 26, mass: 1}; // word-roll.js의 LETTER_SPRING
const sp = (f, at, config = LETTER) => (f < at ? 0 : spring({frame: f - at, fps: FPS, config}));

// ── 편집표. [원본 시작초, 원본 끝초, 배속, 앞 장면과 겹쳐 녹일 프레임, 포스터 녹화 여부]: 실제 화면 녹화. 원본 시각은 out/rec/main.json의 marks
// 배속: 메뉴 이동처럼 뻔한 곳은 빠르게, 선수 입장·교체처럼 보여줄 곳은 원래 속도 이하로
// {chat}: 채팅창만 따로 그린 장면 (질문 입력 → '생각 중'). {card}: 화면이 검정으로 물러나고 설명 한 줄이 지나간다
const HOOK = 40; // 영상 맨 앞: 아바타 인사
const CARD = 42;
const G = '#86efac', Y = '#fbbf24', P = '#f9a8d4'; // web-ui.js 단어 굴리기 색
const TIMELINE = [
  {chat: 'q', d: 150},                       // 질문 → 생각 중 → 첫 답 → 초안 짜는 중
  [6.1, 8.3, 0.9, 10],                       // 선수 11명이 경기장에 들어옴
  {card: [['말 한마디면 ', C.text], ['바로 수정', G]]},
  {chat: 'e1', d: 66},                       // 수정 1 → 생각 중
  [37.2, 39.6, 0.9, 10],                     // 골키퍼 교체 + 스쿼드 가치 변화
  {card: [['예산', Y], ['도 알아서 맞추고', C.text]]},
  {chat: 'e2', d: 66},                       // 수정 2 → 생각 중
  [53.6, 55.4, 0.8, 10],                     // 3명 교체
  [55.4, 62.4, 6],                           // 답변
  [62.4, 63.6, 1.2],                         // 선수 3명 변경 카드
  {card: [['완성한 스쿼드는 ', C.text], ['포스터', P], ['로', C.text]]},
  [63.7, 66.4, 2.2, 0, 1],                   // ⋯ → 스쿼드 이미지 저장하기
  [66.4, 68.9, 2.5, 0, 1],                   // 시안 고르기
  [68.9, 71.4, 3, 0, 1],                     // 미니페이스온
  [71.4, 74.5, 8, 0, 1],                     // 포스터 생성 중
  [74.5, 75.8, 0.9, 0, 1],                   // 완성된 기본 포스터 (멈춘 자리에서 다른 시안으로 차례로 바뀐다)
];
const SEGS = [], CARDS = [], CHATS = [];
let UI_END = HOOK;
for (const it of TIMELINE) {
  if (it.card) { CARDS.push({parts: it.card, at: UI_END, end: UI_END + CARD}); UI_END += CARD; continue; }
  if (it.chat) { CHATS.push({kind: it.chat, at: UI_END, d: it.d, afterCard: CARDS.at(-1)?.end === UI_END}); UI_END += it.d; continue; }
  const [s, e, r, x = 0, alt = 0] = it, d = Math.round(((e - s) * FPS) / r);
  SEGS.push({s, e, r, x, alt, at: UI_END, d, fromChat: CHATS.at(-1) && CHATS.at(-1).at + CHATS.at(-1).d === UI_END}); UI_END += d;
}
const toFrame = (t) => { for (const g of SEGS) { if (t <= g.s) return g.at; if (t <= g.e) return g.at + ((t - g.s) / (g.e - g.s)) * g.d; } return UI_END; };

// ── 카메라: [원본 시각, 화면 중앙에 둘 지점 x, y (1600×900 CSS px), 배율, rotateX, rotateY]
const PITCH = [491, 540], GK = [491, 745], VALUE = [790, 205], CARD3 = [1155, 640];
const CAM = [
  [6.1, ...PITCH, 1.3, 0, 0], [8.3, ...PITCH, 1.45, 0, 0],
  [37.2, ...GK, 2.3, 0, 0], [38.4, ...GK, 2.3, 0, 0], [39.0, ...VALUE, 2.4, 0, 0], [39.6, ...VALUE, 2.5, 0, 0],
  [53.6, 615, 480, 1.3, 0, 0], [55.4, 615, 480, 1.34, 0, 0],
  [57.5, 1240, 420, 1.5, 0, 0], [62.2, 1240, 420, 1.5, 0, 0], [62.7, ...CARD3, 1.8, 0, 0], [63.6, ...CARD3, 1.85, 0, 0],
  [63.7, 900, 330, 1.7, 0, 0], [66.0, 900, 330, 1.7, 0, 0],
  [66.6, 800, 430, 1.05, 0, 0], [68.9, 800, 430, 1.1, 0, 0],
  [70.9, 800, 450, 1.05, 0, 0], [74.5, 800, 450, 1.0, 0, 0],
  [75.2, 648, 517, 1.28, 0, 0], [75.55, 648, 517, 1.36, 0, 0], [75.8, 648, 517, 1.36, 0, 0],
].map(([t, ...v]) => [toFrame(t), ...v]);
CAM.forEach((k, i) => { if (i && k[0] <= CAM[i - 1][0]) k[0] = CAM[i - 1][0] + 0.001; });
const cam = (f) => [1, 2, 3, 4, 5].map((i) =>
  interpolate(f, CAM.map((k) => k[0]), CAM.map((k) => k[i]), {easing: MOVE, extrapolateLeft: 'clamp', extrapolateRight: 'clamp'}));

const M = UI_END, ROLL = M + 110, SOON = ROLL + 6 + 3 * 17 + 22;
export const TOTAL = SOON + 66;

export const Promo = () => {
  const f = useCurrentFrame();
  const g = SEGS.find((x) => f >= x.at - x.x && f < x.at + x.d);
  return (
    <AbsoluteFill style={{background: C.bg, fontFamily: BODY, color: C.text, overflow: 'hidden', opacity: lerp(f, TOTAL - 8, TOTAL, 1, 0)}}>
      {g && <Screen f={f} />}
      {CHATS.map((c) => f >= c.at - 4 && f < c.at + c.d && <ChatWin key={c.at} f={f} c={c} />)}
      {CARDS.map((c) => f >= c.at - 4 && f < c.end + 8 && <Card key={c.at} f={f} c={c} />)}
      {f < HOOK + 4 && <Hook f={f} />}
      {f >= M - 8 && <Finale f={f} />}
      {f < HOOK + 10 && <BotAvatar f={f} />}
    </AbsoluteFill>
  );
};

// ── 녹화 화면(1600×900 CSS)을 1920×1080에 1.2배로 깔고 카메라로 움직인다
const Screen = ({f}) => {
  let [cx, cy, z, rx, ry] = cam(f);
  if (z >= 1) { cx = Math.min(1600 - 800 / z, Math.max(800 / z, cx)); cy = Math.min(900 - 450 / z, Math.max(450 / z, cy)); }
  const s = 1.2 * z;
  // 채팅창 장면 뒤: 채팅창이 앞으로 빠지는 동안 화면이 살짝 뒤에서 나타난다
  const fc = SEGS.find((x) => x.fromChat && f >= x.at - x.x && f < x.at + 12);
  const enter = fc ? lerp(f, fc.at - fc.x, fc.at, 0, 1, OUT) : 1;
  // 설명 카드: 화면이 살짝 물러나며 검정으로 빠지고, 카드가 끝나면 살짝 앞에서 제자리로 들어온다
  let vis = 1, push = 1;
  for (const c of CARDS) {
    const o = lerp(f, c.at - 8, c.at, 0, 1, IN), i = lerp(f, c.end, c.end + 12, 0, 1, OUT);
    vis *= 1 - o + i; push *= f < c.end ? 1 - 0.06 * o : 1.06 - 0.06 * i;
  }
  return (
    <AbsoluteFill style={{perspective: 2400, opacity: enter * vis * (1 - lerp(f, M - 8, M, 0, 1, Easing.linear))}}> {/* 끝: 포스터 이미지가 덮는 동안 주변 창만 사라진다 */}
      <AbsoluteFill style={{transform: `rotateX(${rx}deg) rotateY(${ry}deg) scale(${(0.96 + 0.04 * enter) * push})`}}>
        <div style={{position: 'absolute', left: 0, top: 0, width: 1600, height: 900, transformOrigin: '0 0', borderRadius: 18, overflow: 'hidden',
          boxShadow: '0 0 0 1px rgba(255,255,255,.08)', background: '#101116',
          transform: `translate(${960 - cx * s}px, ${540 - cy * s}px) scale(${s})`}}>
          {SEGS.map((g, i) => (
            <Sequence key={i} from={g.at - g.x} durationInFrames={g.d + g.x} layout="none">
              <OffthreadVideo src={staticFile(g.alt ? 'real/poster.mp4' : 'real/main.mp4')} muted trimBefore={Math.round((g.s - 63.1 * g.alt) * FPS - g.x * g.r)} trimAfter={Math.round((g.e - 63.1 * g.alt) * FPS)} playbackRate={g.r}
                style={{position: 'absolute', left: 0, top: 0, width: 1600, height: 900, opacity: g.x && !g.fromChat ? lerp(f, g.at - g.x, g.at, 0, 1, Easing.linear) : 1}} />
            </Sequence>
          ))}
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

// ── 채팅창 단독 장면: 사이트 스쿼드 봇 채팅(web-ui.css .sm-chat-*)을 그대로 옮겨 검정 위에 띄운다
const CW = 560, CH = 440, CS = 1.6; // 창 크기(CSS px)와 기본 배율
const GREETING = '안녕하세요! 저는 구단주님의 스쿼드 진단, 선수 배치, 선수 평가 등 스쿼드에 관한 모든걸 도와드리는 스쿼드 봇이에요! 무엇을 도와드릴까요?';
const Q = '레알 좋아하는데, 600억으로 나한테 맞는 팀 없을까?';
const R1 = '레알 마드리드 4-2-2-2로 600억 안에서 짜볼게요.';
const E1 = '골키퍼는 쿠르투아로 바꿔줘';
const R2 = 'GK를 22UCL 티보 쿠르투아 +12로 바꿨어요.';
const E2 = '예산 500억 안으로 줄여줘';
const CLOSEUP = [280, 310], CLOSER = [262, 312]; // 맨 아래 말풍선(생각 중, y≈338)이 화면 아래쪽에 크게, 창 폭은 다 들어오게
// 장면별: 이전 대화, 입력할 말, 보내는 때, 생각 중 나오는 때, (답이 흘러나오는 때, 다음 '…중'), 카메라 [t, x, y, 배율]
const CHAT = {
  q: {history: [{ai: GREETING}], text: Q, typeAt: 10, sendAt: 54, thinkAt: 62, replyAt: 108, next: ['초안 짜는 중', 124],
    cam: [[0, 280, 220, 1.1], [12, 280, 220, 1.1], [44, 280, 250, 1.3], [56, 280, 260, 1.35], [74, ...CLOSEUP, 2.05], [108, ...CLOSER, 2.2], [130, 270, 300, 2.05]]},
  e1: {history: [{me: Q}, {ai: R1}], text: E1, typeAt: 6, sendAt: 30, thinkAt: 36,
    cam: [[0, 280, 250, 1.3], [26, 280, 260, 1.35], [46, ...CLOSEUP, 2.05], [66, ...CLOSER, 2.2]]},
  e2: {history: [{me: E1}, {ai: R2}], text: E2, typeAt: 6, sendAt: 30, thinkAt: 36,
    cam: [[0, 280, 250, 1.3], [26, 280, 260, 1.35], [46, ...CLOSEUP, 2.05], [66, ...CLOSER, 2.2]]},
};
let mctx;
const measure = (t, font) => { mctx ||= document.createElement('canvas').getContext('2d'); mctx.font = font; mctx.letterSpacing = '0px'; return mctx.measureText(t).width; };
const BUB = {fontSize: 13.8, lineHeight: 1.55, letterSpacing: '-.01em', borderRadius: 20, wordBreak: 'keep-all'};
const Me = ({text, k = 1}) => (
  <div style={{...BUB, alignSelf: 'flex-end', maxWidth: '82%', padding: '10px 15px', background: '#eceae4', color: '#17171a', fontWeight: 500, borderBottomRightRadius: 7,
    opacity: k, transform: `translateY(${(1 - k) * 14}px) scale(${0.94 + 0.06 * k})`, transformOrigin: '100% 100%'}}>{text}</div>
);
const Dots = ({t}) => (
  <span style={{display: 'inline-flex', alignItems: 'center', gap: 3}}>
    {[0, 0.15, 0.3].map((dl) => { const p = (((t - dl) % 1.2) + 1.2) % 1.2 / 1.2, b = p < 0.8 ? Math.sin((Math.PI * p) / 0.8) : 0;
      return <i key={dl} style={{display: 'block', width: 5, height: 5, borderRadius: '50%', background: C.muted, opacity: 0.45 + 0.55 * b, transform: `translateY(${-4 * b}px)`}} />; })}
  </span>
);
const Think = ({t, label}) => (
  <span style={{display: 'inline-flex', alignItems: 'center', gap: 8, whiteSpace: 'nowrap'}}>
    <Dots t={t} />
    <span style={{fontSize: 13, fontWeight: 500, color: 'transparent', WebkitBackgroundClip: 'text', backgroundClip: 'text',
      backgroundImage: `linear-gradient(90deg, ${C.muted} 20%, ${C.text} 50%, ${C.muted} 80%)`, backgroundSize: '200% 100%', backgroundPosition: `${-200 * ((t % 1.4) / 1.4)}% 0`}}>{label}</span>
  </span>
);
const thinkW = (label) => 32 + 21 + 8 + measure(label, '500 13px Pretendard');
// 봇 말풍선: '생각 중'이 돌다가 답이 오면 폭이 답 길이로 늘고 낱말이 차례로 나타난다
const Ai = ({t, label = '생각 중', text, replyAt = 1e9, k = 1}) => {
  const r = text && replyAt < 1e9 ? lerp(t * FPS, replyAt, replyAt + 10, 0, 1, OUT) : text ? 1 : 0;
  const w = text && replyAt < 1e9 ? thinkW(label) + (32 + measure(text, '400 13.8px Pretendard') + 4 - thinkW(label)) * r : null;
  return (
    <div style={{...BUB, position: 'relative', alignSelf: 'flex-start', maxWidth: '88%', width: w ?? 'fit-content', padding: '11px 16px', background: '#23252d', borderBottomLeftRadius: 7, overflow: 'hidden',
      opacity: k, transform: `translateY(${(1 - k) * 14}px) scale(${0.94 + 0.06 * k})`, transformOrigin: '0 100%'}}>
      {r < 1 && <span style={{display: 'block', opacity: 1 - r, position: r > 0 ? 'absolute' : 'static', left: 16, top: 11, height: 21.4, lineHeight: '21.4px'}}><Think t={t} label={label} /></span>}
      {text && r > 0 && <span style={{whiteSpace: replyAt < 1e9 ? 'nowrap' : 'normal'}}>{replyAt < 1e9 ? text.split(' ').map((wd, i) => {
        const a = lerp(t * FPS, replyAt + 2 + i * 2, replyAt + 8 + i * 2, 0, 1, OUT);
        return <span key={i} style={{display: 'inline-block', opacity: a, transform: `translateY(${(1 - a) * 6}px)`, marginRight: '.28em'}}>{wd}</span>;
      }) : text}</span>}
    </div>
  );
};
const grow = (t, at, h) => { const k = sp(t, at, {stiffness: 300, damping: 26, mass: 1}); return {k, h: h * k}; };
const Icon = ({d}) => (
  <div style={{width: 38, height: 38, borderRadius: '50%', display: 'grid', placeItems: 'center', background: '#202229', border: '1px solid rgba(255,255,255,.07)',
    boxShadow: '0 4px 16px rgba(0,0,0,.34), inset 0 1px 0 rgba(255,255,255,.06)'}}>
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={C.text} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
  </div>
);
const ChatWin = ({f, c}) => {
  const S = CHAT[c.kind], t = f - c.at, sec = t / FPS;
  const keys = S.cam;
  const [cx, cy, z] = [1, 2, 3].map((i) => interpolate(t, keys.map((k) => k[0]), keys.map((k) => k[i]), {easing: MOVE, extrapolateLeft: 'clamp', extrapolateRight: 'clamp'}));
  const enter = c.kind === 'q' ? lerp(f, HOOK - 4, HOOK + 6, 0, 1, OUT) : lerp(t, 0, 12, 0, 1, OUT);
  const exit = lerp(t, c.d - 10, c.d, 0, 1, IN);
  const s = CS * z;
  const typed = t < S.sendAt ? [...S.text].slice(0, Math.max(0, Math.floor((t - S.typeAt) / 1.6) + 1)).join('') : '';
  const sent = t >= S.sendAt, me = grow(t, S.sendAt, 50), ai = grow(t, S.thinkAt, 52), nx = S.next ? grow(t, S.next[1], 52) : null;
  const press = t >= S.sendAt - 3 && t < S.sendAt + 4 ? 0.88 : 1;
  return (
    <AbsoluteFill style={{opacity: Math.min(1, enter * 1.5) * (1 - exit), transform: `scale(${(c.kind === 'q' ? 1.04 - 0.04 * enter : 1.06 - 0.06 * enter) * (1 + 0.05 * exit)})`}}>
      <div style={{position: 'absolute', left: 0, top: 0, width: CW, height: CH, transformOrigin: '0 0', transform: `translate(${960 - cx * s}px, ${540 - cy * s}px) scale(${s})`,
        background: '#15161a', borderRadius: 26, overflow: 'hidden', boxShadow: '0 0 0 1px rgba(255,255,255,.08), 0 40px 120px rgba(0,0,0,.6)', fontFamily: BODY}}>
        <div style={{position: 'absolute', left: 0, right: 0, top: 0, bottom: 66, padding: '118px 16px 14px', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', gap: 8}}>
          {S.history.map((m, i) => m.me ? <Me key={i} text={m.me} /> : <Ai key={i} t={sec} text={m.ai} />)}
          {t >= S.sendAt && <div style={{height: me.h - 8, flex: 'none', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', marginTop: -8 * (1 - me.k)}}><Me text={S.text} k={me.k} /></div>}
          {t >= S.thinkAt && <div style={{height: ai.h - 8, flex: 'none', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end'}}><Ai t={sec} text={S.replyAt ? R1 : undefined} replyAt={S.replyAt ?? 1e9} k={ai.k} /></div>}
          {nx && t >= S.next[1] && <div style={{height: nx.h - 8, flex: 'none', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end'}}><Ai t={sec} label={S.next[0]} k={nx.k} /></div>}
        </div>
        <div style={{position: 'absolute', left: 0, right: 0, top: 0, display: 'grid', gridTemplateColumns: '1fr auto 1fr', alignItems: 'start', padding: '14px 14px 22px',
          background: 'linear-gradient(to bottom, #15161a 52%, transparent)'}}>
          <div style={{justifySelf: 'start'}}><Icon d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5" /></div>
          <div style={{display: 'flex', flexDirection: 'column', alignItems: 'center'}}>
            <div style={{width: 76, height: 76, borderRadius: '50%', display: 'grid', placeItems: 'center', marginBottom: -16, position: 'relative', zIndex: 2,
              background: 'rgba(255,255,255,.1)', border: '1px solid rgba(255,255,255,.14)'}}>
              <div style={{opacity: c.kind === 'q' && f < HOOK + 8 ? 0 : 1}}><Face size={52} look={[0, 0.3]} lid={lidAt(t + 1000)} /></div>
            </div>
            <div style={{position: 'relative', zIndex: 3, marginTop: -4, padding: '5px 15px 4px', borderRadius: 999, background: '#eceae4', color: '#17171a',
              fontSize: 13.5, fontWeight: 700, lineHeight: 1.25, letterSpacing: '-.01em'}}>스쿼드 봇</div>
          </div>
          <div style={{justifySelf: 'end'}}><Icon d="M6 6l12 12M18 6L6 18" /></div>
        </div>
        <div style={{position: 'absolute', left: 0, right: 0, bottom: 0, padding: '8px 14px 12px'}}>
          <div style={{display: 'flex', alignItems: 'center', gap: 8, minHeight: 46, padding: '6px 7px 6px 8px', borderRadius: 23, background: '#202229',
            border: '1px solid rgba(255,255,255,.07)', boxShadow: '0 4px 16px rgba(0,0,0,.34), inset 0 1px 0 rgba(255,255,255,.06)'}}>
            <div style={{width: 32, height: 32, display: 'grid', placeItems: 'center', color: C.muted, fontSize: 20, fontWeight: 300}}>+</div>
            <div style={{flex: 1, fontSize: 14, height: 28, lineHeight: '28px', whiteSpace: 'nowrap', overflow: 'hidden', color: typed ? C.text : '#5f5f69', display: 'flex', alignItems: 'center'}}>
              {typed || '메시지 보내기'}
              {!sent && (t >= S.typeAt - 6 ? (t < S.sendAt - 4 || Math.floor(t / 15) % 2 === 0) : false) && <span style={{width: 1.5, height: 17, background: C.text, marginLeft: 1, order: typed ? 0 : -1}} />}
            </div>
            <div style={{width: 32, height: 32, borderRadius: '50%', display: 'grid', placeItems: 'center', background: typed ? '#eceae4' : 'transparent', transform: `scale(${press})`, opacity: typed ? 1 : 0.65}}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={typed ? '#17171a' : '#5f5f69'} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
            </div>
          </div>
        </div>
      </div>
    </AbsoluteFill>
  );
};

// ── 설명 카드: 검정 위에 한 줄. 사이트 첫 화면 문구처럼 글자가 솟아오르고 위로 빠진다
const Card = ({f, c}) => {
  let at = c.at;
  return (
    <div style={{position: 'absolute', left: 0, right: 0, top: 486, display: 'flex', justifyContent: 'center',
      fontFamily: DISPLAY, fontWeight: 800, fontSize: 88, letterSpacing: '-.02em'}}>
      {c.parts.map(([t, color]) => { const el = <Rise key={t} f={f} text={t} at={at} out={c.end - 10} color={color} />; at += [...t].length * 0.8; return el; })}
    </div>
  );
};

// ── 사이트 봇 아바타 (eye-tracker.js를 프레임 기반으로 옮김: Hex flat 몸통, Slant 눈 ×1.35, 구 위의 두 눈)
const HEX = 'M91.50 59.53 L79.00 81.18 Q73.50 90.70 62.50 90.70 L37.50 90.70 Q26.50 90.70 21.00 81.18 L8.50 59.53 Q3.00 50.00 8.50 40.47 L21.00 18.82 Q26.50 9.30 37.50 9.30 L62.50 9.30 Q73.50 9.30 79.00 18.82 L91.50 40.47 Q97.00 50.00 91.50 59.53 Z';
const EYE = {w: 9 * 1.35, h: 15 * 1.35, r: 4.5 * 1.35};
const Face = ({size, look = [0, 0], lid = 1, happy = 0}) => {
  const cl = (v) => Math.asin(Math.max(-0.92, Math.min(0.92, v)));
  const yaw = cl(look[0]), pitch = -cl(look[1]);
  const g0 = 0.19 * 1.08, tilt = 64 * look[0] * look[1];
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" style={{overflow: 'visible', filter: 'drop-shadow(0 18px 30px rgba(0,0,0,.45))'}}>
      <path d={HEX} fill={C.text} />
      {[-g0, g0].map((x0) => {
        const z0 = Math.sqrt(1 - x0 * x0);
        const x1 = x0 * Math.cos(yaw) + z0 * Math.sin(yaw), z1 = -x0 * Math.sin(yaw) + z0 * Math.cos(yaw);
        const y2 = -z1 * Math.sin(pitch), z2 = z1 * Math.cos(pitch);
        const near = Math.max(0, Math.min(1, z2)), k = 0.45 + 0.55 * near, sx = k * (0.7 + 0.3 * near);
        const w = EYE.w * sx, h = Math.max(0.6, EYE.h * k * lid);
        const aw = EYE.h * 0.7 * sx, ah = EYE.h * 0.5 * k;
        return (
          <g key={x0} transform={`translate(${50 + x1 * 50} ${50 + y2 * 50}) rotate(${tilt})`}>
            {happy ? <path d={`M${-aw / 2} ${ah / 2}Q0 ${-ah * 1.2} ${aw / 2} ${ah / 2}`} fill="none" stroke={C.bg} strokeWidth={EYE.w * 0.42 * k} strokeLinecap="round" />
              : <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={Math.min(EYE.r, w / 2, h / 2)} fill={C.bg} />}
          </g>
        );
      })}
    </svg>
  );
};
// 깜빡임: 160ms(5프레임) 동안 감았다 뜸
const BLINKS = [18];
const lidAt = (f) => BLINKS.reduce((l, b) => (f >= b && f < b + 5 ? Math.min(l, 1 - 0.9 * Math.sin(((f - b) / 5) * Math.PI)) : l), 1);
const lookPath = (p, keys) => [0, 1].map((i) => interpolate(p, keys.map((k) => k[0]), keys.map((k) => k[1][i]), {easing: MOVE, extrapolateLeft: 'clamp', extrapolateRight: 'clamp'}));

// 인사한 뒤 채팅창 머리의 아바타 자리로 들어가 겹친다 (채팅창 첫 카메라 (280,220)·배율 1.1에서 머리 아바타 (280,52), 52px)
const SEAT = {x: 960, y: 540 + (52 - 220) * CS * 1.1, size: 52 * CS * 1.1};
const BotAvatar = ({f}) => {
  const p = sp(f, 2, {stiffness: 260, damping: 18, mass: 0.8});
  const m = lerp(f, HOOK - 10, HOOK + 2, 0, 1, MOVE);
  const o = Math.min(1, p * 2) * (1 - lerp(f, HOOK + 8, HOOK + 9, 0, 1, Easing.linear)); // 창이 다 나타난 뒤 창 속 아바타로 바뀐다
  if (o <= 0) return null;
  const x = 960, y = interpolate(m, [0, 1], [400, SEAT.y]), size = interpolate(m, [0, 1], [220, SEAT.size]) * (0.4 + 0.6 * p);
  const look = lookPath(f, [[10, [0, 0]], [26, [0.35, -0.25]], [HOOK - 10, [0, 0]], [HOOK, [0, 0.3]]]);
  return (
    <div style={{position: 'absolute', left: x - size / 2, top: y - size / 2, opacity: o}}>
      <Face size={size} look={look} lid={lidAt(f)} />
    </div>
  );
};

// ── 글자: word-roll.js처럼 한 글자씩 아래에서 솟아오르고(1프레임 간격), 나갈 때 위로 빠진다
const Rise = ({f, text, at, out = 1e9, color = C.text, style}) => (
  <span style={{display: 'inline-flex', overflow: 'hidden', paddingBottom: '.08em', whiteSpace: 'pre', color, ...style}}>
    {[...text].map((ch, i) => {
      const y = f >= out ? -sp(f, out + i * 0.7) : 1 - sp(f, at + i);
      return <span key={i} style={{display: 'inline-block', transform: `translateY(${y * 105}%)`, opacity: Math.max(0, 1 - Math.abs(y) * 0.9)}}>{ch}</span>;
    })}
  </span>
);

// 맨 앞: 사이트 첫 화면의 인사
const Hook = ({f}) => {
  const o = 1 - lerp(f, HOOK - 12, HOOK - 4, 0, 1, IN); // 채팅창이 나타나기 전에 빠진다
  return (
    <div style={{position: 'absolute', left: 0, right: 0, top: 560, display: 'flex', justifyContent: 'center', opacity: o, transform: `translateY(${-60 * (1 - o)}px)`}}>
      <Rise f={f} text="구단주님, 처음 뵙네요!" at={8} style={{fontFamily: DISPLAY, fontWeight: 800, fontSize: 84, letterSpacing: '-.02em'}} />
    </div>
  );
};

// ── 마무리: 녹화 속 기본 포스터가 그 자리에서 매거진 → 픽셀 → Y2K로 바뀜 → Y2K 안의 FCLM 로고로 들어감 → 배경만 검게 → 문구 + Coming soon
const POSTERS = ['basic', 'magazine', 'pixel', 'y2k']; // 실제로 저장한 포스터 4종, 1080×1350. 첫 장은 녹화 속 포스터와 같다
const SWAP = [M - 8, M + 12, M + 28, M + 44]; // 각 포스터가 들어오는 프레임
const PW = 544 * 1.2 * 1.36, PH = PW * 1.25; // 녹화 마지막 장면의 포스터: CSS 544px 폭, 화면 한가운데
const PK = PW / 1080; // 포스터 1px → 화면 px
const LOGO = {cx: 96.5, cy: 37, w: 141}; // Y2K 포스터 속 FCLM 로고(포스터 px). logo-full.png는 불투명 영역 (8..763, 9..164) / 772×174
const P0 = [960 - PW / 2 + LOGO.cx * PK, 540 - PH / 2 + LOGO.cy * PK]; // 로고 중심
const LOGO_AT = [960, 390], LOGO_PX = 560; // 들어간 뒤 로고 중심과 폭
const ZMAX = LOGO_PX / (LOGO.w * PK);

const Finale = ({f}) => {
  const q = lerp(f, M + 62, M + 98, 0, 1, MOVE); // 로고로 들어가기
  const z = Math.exp(Math.log(ZMAX) * q);
  const c = [P0[0] + (LOGO_AT[0] - P0[0]) * q, P0[1] + (LOGO_AT[1] - P0[1]) * q];
  const bgOut = lerp(f, M + 100, M + 114, 0, 1, Easing.linear); // 로고만 두고 포스터가 검게 사라진다
  const lk = LOGO.w / 755, lw = 772 * lk; // logo-full.png를 포스터 속 로고 크기로
  return (
    <AbsoluteFill>
      <AbsoluteFill style={{transformOrigin: '0 0', transform: `translate(${c[0] - z * P0[0]}px, ${c[1] - z * P0[1]}px) scale(${z})`}}>
        {POSTERS.map((name, i) => {
          if (f < SWAP[i] || (i < 3 && f >= SWAP[i + 1] + 4)) return null;
          const k = lerp(f, SWAP[i], SWAP[i] + (i ? 4 : 8), 0, 1, Easing.linear), pop = i ? 1.03 - 0.03 * lerp(f, SWAP[i], SWAP[i] + 10, 0, 1, OUT) : 1;
          return (
            <div key={name} style={{position: 'absolute', left: 960 - PW / 2, top: 540 - PH / 2, width: PW, height: PH, opacity: k, transform: `scale(${pop})`}}>
              <Img src={staticFile(`real/poster-${name}.png`)} style={{width: PW, height: PH, display: 'block', opacity: 1 - bgOut}} />
              {i === 3 && <Img src={staticFile('logo-full.png')} style={{position: 'absolute', width: lw * PK,
                left: (LOGO.cx - 385.5 * lk) * PK, top: (LOGO.cy - 86.5 * lk) * PK, opacity: lerp(f, M + 78, M + 92, 0, 1, Easing.linear)}} />}
            </div>
          );
        })}
      </AbsoluteFill>
      {f >= ROLL && <Closing f={f} />}
    </AbsoluteFill>
  );
};

// 로고 아래: 사이트 첫 화면 문구 "○○ 고민, 제가 해결해드릴게요." 의 단어 굴리기 → Coming soon
const TOPICS = [['스쿼드', C.accent], ['선수', '#f9a8d4'], ['포메이션', '#7dd3fc'], ['모든 FC온라인', '#fdba74']]; // web-ui.js의 mountWordRoll 주제·색
const ROLL_FS = 72;
let measureCtx;
const textW = (t) => { measureCtx ||= document.createElement('canvas').getContext('2d'); measureCtx.font = `800 ${ROLL_FS}px "Wanted Sans"`; measureCtx.letterSpacing = `${-0.02 * ROLL_FS}px`; return measureCtx.measureText(t).width; };
const Closing = ({f}) => {
  const step = 17, starts = TOPICS.map((_, i) => ROLL + 6 + i * step);
  const idx = Math.max(0, starts.filter((s) => f >= s).length - 1);
  // 단어 칸 너비는 스프링으로 다음 단어 너비를 따라간다 (WIDTH_SPRING 320/30)
  const w = TOPICS.reduce((acc, [t], i) => (i === 0 ? textW(t) : acc + (textW(t) - textW(TOPICS[i - 1][0])) * sp(f, starts[i], {stiffness: 320, damping: 30, mass: 1})), 0);
  return (
    <AbsoluteFill>
      <div style={{position: 'absolute', left: 0, right: 0, top: 500, display: 'flex', justifyContent: 'center', alignItems: 'baseline', gap: '.26em',
        fontFamily: DISPLAY, fontWeight: 800, fontSize: ROLL_FS, letterSpacing: '-.02em'}}>
        <span style={{position: 'relative', width: w, height: '1.2em', display: 'inline-block'}}>
          {TOPICS.map(([t, color], i) => (i === idx || i === idx - 1) && (
            <span key={t} style={{position: 'absolute', left: 0, top: 0}}>
              <Rise f={f} text={t} at={starts[i]} out={i === idx ? 1e9 : starts[i + 1]} color={color} />
            </span>
          ))}
        </span>
        <Rise f={f} text="고민, 제가 해결해드릴게요." at={ROLL + 8} />
      </div>
      <div style={{position: 'absolute', left: 0, right: 0, top: 640, display: 'flex', justifyContent: 'center'}}>
        <Rise f={f} text="Coming soon" at={SOON} color={C.muted} style={{fontFamily: DISPLAY, fontWeight: 700, fontSize: 42, letterSpacing: '-.01em'}} />
      </div>
    </AbsoluteFill>
  );
};
