import {AbsoluteFill, Img, staticFile, useCurrentFrame, interpolate, spring, Easing, random, delayRender, continueRender} from 'remotion';

// ── 글꼴: 사이트와 같은 Pretendard(본문) + Wanted Sans(제목·숫자)
const fontHandle = delayRender('fonts');
Promise.all([
  new FontFace('Pretendard', `url(${staticFile('fonts/Pretendard.woff2')})`, {weight: '45 920'}).load(),
  new FontFace('Wanted Sans', `url(${staticFile('fonts/WantedSans.ttf')})`, {weight: '400 1000'}).load(),
]).then((fs) => { fs.forEach((x) => document.fonts.add(x)); continueRender(fontHandle); });

const BODY = 'Pretendard, sans-serif';
const DISPLAY = '"Wanted Sans", Pretendard, sans-serif';
const C = {bg: '#101116', text: '#ededef', muted: '#8e8e98', faint: '#5f5f69', line: 'rgba(255,255,255,.08)',
  chat: '#15161a', surface: '#202229', ai: '#23252d', me: '#eceae4', meInk: '#17171a', point: '#4ade80', accent: '#a5b4fc'};

// ── 타임라인 (30fps). 숫자만 바꾸면 전체 속도를 조절할 수 있다
const T = {
  q: 10, enter: 74, morph: 82, think: 96, answer: 124, cards: 134,
  e1: 214, e1send: 236, e1swap: 244,
  e2: 290, e2send: 314, e2swap: 322,
  p: 380, psend: 400, pmorph: 408,
  kin: 556, end: 640,
};
export const TOTAL = 750;

const QUERY = '레알 좋아하는데, 나한테 맞는 팀 없을까?';
const EDIT1 = 'LS는 호드리구 말고 카카로';
const EDIT2 = '예산 560억 안으로 맞춰줘';
const POSTER_ASK = '포스터로 만들어줘';
const V0 = 6120000, V1 = 6712300, V2 = 5584850, BUDGET = 5600000; // 만 단위 (예시 값)

const ease = Easing.bezier(0.7, 0, 0.3, 1);
const out = Easing.bezier(0.16, 1, 0.3, 1);
const lerp = (f, a, b, from = 0, to = 1, e = ease) =>
  interpolate(f, [a, b], [from, to], {easing: e, extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
const pop = (f, at, cfg = {damping: 14, stiffness: 190, mass: 0.6}) => spring({frame: f - at, fps: 30, config: cfg});
const typed = (f, text, at, fpc = 1.4) => text.slice(0, Math.max(0, Math.min(text.length, Math.floor((f - at) / fpc))));
const won = (v) => { v = Math.round(v / 50) * 50; const e = Math.floor(v / 10000), m = v % 10000;
  return e ? `${e}억${m ? ` ${m.toLocaleString()}만` : ''}` : `${m.toLocaleString()}만`; };

// ── 선수 (얼굴: 넥슨 CDN playersAction, 시즌 배지: meta_season.season_img)
const P = {
  kaka: ['카카', 'uc', 877138449, 153], mbappe: ['킬리안 음바페', 'ptg', 863231747, 151],
  rc: ['호베르투 카를루스', 'spt', 867001040, 157], vini: ['비니시우스', '25ucl', 856238794, 151],
  bell: ['주드 벨링엄', 'spt', 867252371, 151], valv: ['페데리코 발베르데', 'ws', 848239053, 151],
  cucu: ['쿠쿠레야', 'ptg', 863239231, 146], tcha: ['A. 추아메니', '26tots', 866241637, 153],
  rudi: ['안토니오 뤼디거', 'fac', 852205452, 148], mendy: ['페를랑 멘디', 'evo_cu', 886228618, 145],
  cour: ['티보 쿠르투아', '25ucl', 856192119, 137], rodry: ['호드리구', 'ptg', 863243812, 147],
  marc: ['마르셀루', 'spt', 867176676, 152], carv: ['카르바할', 'ws', 848204963, 150],
};
// 4-2-2-2, 등장 순서 = 배열 순서 (골키퍼부터 쌓아 올림)
const SLOTS = [
  {pos: 'GK', x: 50, y: 87, a: 'cour'},
  {pos: 'LB', x: 12, y: 66, a: 'marc', b: 'cucu', swap: T.e2swap},
  {pos: 'LCB', x: 37, y: 71, a: 'tcha'},
  {pos: 'RCB', x: 63, y: 71, a: 'rudi'},
  {pos: 'RB', x: 88, y: 66, a: 'carv', b: 'mendy', swap: T.e2swap + 7},
  {pos: 'LDM', x: 37, y: 48, a: 'bell'},
  {pos: 'RDM', x: 63, y: 48, a: 'valv'},
  {pos: 'LM', x: 14, y: 31, a: 'rc'},
  {pos: 'RM', x: 86, y: 31, a: 'vini'},
  {pos: 'LS', x: 37, y: 12, a: 'rodry', b: 'kaka', swap: T.e1swap},
  {pos: 'RS', x: 63, y: 12, a: 'mbappe'},
];

// ── 화면 배치 (1920×1080 무대 좌표)
const CHAT = {x: 150, y: 100, w: 720, h: 880};
const PITCH = {x: 930, y: 100, w: 840, h: 880};
const FIELD = {x: 30, y: 150, w: 780, h: 700}; // PITCH 안쪽
const SEARCH = {x: 390, y: 485, w: 1140, h: 112};
const INPUT = {x: CHAT.x + 22, y: CHAT.y + CHAT.h - 98, w: CHAT.w - 44, h: 76};
const slotXY = (s) => [PITCH.x + FIELD.x + (s.x / 100) * FIELD.w, PITCH.y + FIELD.y + (s.y / 100) * FIELD.h];

// ── 카메라: [프레임, 화면 중앙에 올 무대 x, y, 배율, rotateX, rotateY]
const LS = slotXY(SLOTS[9]);
const CAM = [
  [0, 960, 540, 1, 18, 0], [24, 960, 540, 1.02, 0, 0], [74, 960, 540, 1.14, 0, 0],
  [90, 960, 540, 1, 0, 0], [126, 960, 540, 1, 0, 0],
  [138, 1350, 560, 1.1, 16, -6], [186, 1350, 560, 1.2, 10, -3], [204, 960, 540, 1, 0, 0],
  [214, 520, 760, 1.28, 0, 0], [236, 520, 760, 1.28, 0, 0], [246, LS[0], LS[1] + 40, 1.75, 0, 0], [272, LS[0], LS[1] + 40, 1.8, 0, 0],
  [284, 960, 540, 1, 0, 0], [290, 520, 760, 1.28, 0, 0], [314, 520, 760, 1.28, 0, 0],
  [324, 1350, 520, 1.12, 8, -4], [366, 1350, 520, 1.16, 6, -2], [378, 960, 540, 1, 0, 0],
  [384, 520, 760, 1.22, 0, 0], [400, 520, 760, 1.22, 0, 0], [408, 960, 540, 1, 0, 0],
];
const cam = (f) => [1, 2, 3, 4, 5].map((i) =>
  interpolate(f, CAM.map((k) => k[0]), CAM.map((k) => k[i]), {easing: ease, extrapolateLeft: 'clamp', extrapolateRight: 'clamp'}));

// ────────────────────────────────────────────────────────────
export const Promo = () => {
  const f = useCurrentFrame();
  const fade = lerp(f, TOTAL - 12, TOTAL, 1, 0);
  return (
    <AbsoluteFill style={{background: C.bg, fontFamily: BODY, color: C.text, overflow: 'hidden', opacity: fade}}>
      <Backdrop f={f} />
      {f < T.kin && <AppStage f={f} />}
      {f >= T.pmorph && f < T.kin && <Posters f={f} />}
      {f >= T.kin && f < T.end + 4 && <Kinetic f={f} />}
      {f >= T.end && <EndCard f={f} />}
      <AbsoluteFill style={{backgroundImage: `url(${staticFile('sand-grain.png')})`, opacity: 0.05, mixBlendMode: 'overlay'}} />
    </AbsoluteFill>
  );
};

const Backdrop = ({f}) => {
  const d = Math.sin(f / 40) * 60;
  return (
    <AbsoluteFill>
      <div style={{position: 'absolute', inset: 0, background:
        `radial-gradient(900px 600px at ${30 + d / 20}% ${20 + d / 30}%, rgba(99,102,241,.20), transparent 70%),` +
        `radial-gradient(800px 600px at ${78 - d / 25}% ${85 - d / 40}%, rgba(56,189,248,.13), transparent 70%)`}} />
      {[0, 1].map((i) => (
        <div key={i} style={{position: 'absolute', width: 2400, height: 160, left: -240, top: 200 + i * 520 + d,
          transform: `rotate(-18deg) translateX(${((f * (1.6 + i)) % 900) - 300}px)`, filter: 'blur(50px)',
          background: 'linear-gradient(90deg, transparent, rgba(165,180,252,.07), transparent)'}} />
      ))}
    </AbsoluteFill>
  );
};

// ── 검색창 → 챗봇 + 스쿼드메이커
const AppStage = ({f}) => {
  const [cx, cy, s, rx, ry] = cam(f);
  const exit = lerp(f, T.pmorph, T.pmorph + 14);
  return (
    <AbsoluteFill style={{perspective: 2200}}>
      <AbsoluteFill style={{transform: `rotateX(${rx}deg) rotateY(${ry}deg)`, transformStyle: 'preserve-3d'}}>
        <div style={{position: 'absolute', left: 0, top: 0, width: 1920, height: 1080, transformOrigin: '0 0',
          transform: `translate(${960 - cx * s}px, ${540 - cy * s}px) scale(${s})`}}>
          <div style={{opacity: 1 - exit, transform: `translateX(${-500 * exit}px)`}}><ChatPanel f={f} /></div>
          <div style={{opacity: 1 - lerp(f, T.pmorph + 4, T.pmorph + 14), transform: `translateX(${-390 * exit}px) scale(${1 - 0.06 * exit})`}}>
            <PitchPanel f={f} />
          </div>
          <div style={{opacity: 1 - exit, transform: `translateX(${-500 * exit}px)`}}><InputBar f={f} /></div>
          <Suggestions f={f} />
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

const Suggestions = ({f}) => {
  const o = lerp(f, 6, 18) * (1 - lerp(f, T.q + 8, T.q + 20));
  if (o <= 0) return null;
  return (
    <div style={{position: 'absolute', left: SEARCH.x, top: SEARCH.y + SEARCH.h + 28, width: SEARCH.w, display: 'flex', gap: 14, justifyContent: 'center', opacity: o}}>
      {['50억으로 가성비 스쿼드', '요즘 랭커 메타 포메이션', '음바페 대체 선수'].map((t, i) => (
        <div key={t} style={{padding: '12px 22px', borderRadius: 999, border: `1px solid ${C.line}`, background: 'rgba(255,255,255,.04)',
          fontSize: 22, color: C.muted, transform: `translateY(${(1 - pop(f, 8 + i * 3)) * 20}px)`}}>{t}</div>
      ))}
    </div>
  );
};

// 사용자가 보낸 순간들: 입력창이 비고 말풍선이 생긴다
const SENDS = [[T.q, T.enter, QUERY], [T.e1, T.e1send, EDIT1], [T.e2, T.e2send, EDIT2], [T.p, T.psend, POSTER_ASK]];

const InputBar = ({f}) => {
  const m = pop(f, T.morph, {damping: 20, stiffness: 140});
  const r = Object.fromEntries(['x', 'y', 'w', 'h'].map((k) => [k, SEARCH[k] + (INPUT[k] - SEARCH[k]) * m]));
  const intro = pop(f, 0, {damping: 18, stiffness: 120});
  const cur = SENDS.find(([a, b]) => f >= a && f < b + 1);
  const text = cur ? typed(f, cur[2], cur[0], cur === SENDS[0] ? 2.6 : 1.1) : '';
  const press = SENDS.some(([, b]) => f >= b - 2 && f < b + 4) ? 0.86 : 1;
  const fs = 40 + (24 - 40) * m;
  const typing = cur && text.length < cur[2].length;
  const caret = typing || Math.floor(f / 14) % 2 === 0;
  const placeholder = m < 0.5 ? '무엇이든 물어보세요' : '바꾸고 싶은 걸 말해보세요';
  return (
    <div style={{position: 'absolute', left: r.x, top: r.y, width: r.w, height: r.h, borderRadius: r.h / 2,
      background: m < 0.5 ? 'rgba(255,255,255,.06)' : C.surface, border: '1px solid rgba(255,255,255,.14)',
      boxShadow: '0 20px 60px rgba(0,0,0,.45), inset 0 1px 0 rgba(255,255,255,.08)',
      display: 'flex', alignItems: 'center', gap: 18 - 6 * m, padding: `0 ${14 - 4 * m}px 0 ${30 - 8 * m}px`,
      opacity: Math.min(1, intro * 1.4), filter: `blur(${(1 - intro) * 14}px)`, transform: `scale(${0.88 + 0.12 * intro})`}}>
      <Img src={staticFile('logo-mark.png')} style={{height: 46 - 18 * m, opacity: 0.95}} />
      <div style={{flex: 1, fontSize: fs, fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', display: 'flex', alignItems: 'center'}}>
        {text && <span>{text}</span>}
        <span style={{width: 3, height: fs * 1.1, margin: '0 3px', background: C.accent, opacity: caret ? 1 : 0, borderRadius: 2, flexShrink: 0}} />
        {!text && <span style={{color: C.faint}}>{placeholder}</span>}
      </div>
      <div style={{width: r.h - 24, height: r.h - 24, borderRadius: '50%', display: 'grid', placeItems: 'center',
        background: text ? C.text : 'rgba(255,255,255,.08)', transform: `scale(${press})`}}>
        <svg width={(r.h - 24) * 0.45} viewBox="0 0 24 24" fill="none" stroke={text ? C.bg : C.muted} strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 19V5M5 12l7-7 7 7" />
        </svg>
      </div>
    </div>
  );
};

const panelIn = (f, delay) => pop(f, T.morph + delay, {damping: 20, stiffness: 150});
const panelStyle = (r, p) => ({position: 'absolute', left: r.x, top: r.y, width: r.w, height: r.h, borderRadius: 28,
  border: `1px solid ${C.line}`, boxShadow: '0 30px 80px rgba(0,0,0,.5)', overflow: 'hidden',
  opacity: p, transform: `translateY(${(1 - p) * 60}px) scale(${0.96 + 0.04 * p})`});

const MSGS = [
  {at: T.morph + 6, me: true, text: QUERY, h: 60},
  {at: T.think, think: true, h: 44},
  {at: T.answer, text: '레알 마드리드 4-2-2-2 어때요?\n상위 랭커들이 가장 많이 쓰는 조합이에요.', chip: '스쿼드메이커에 적용했어요', h: 148},
  {at: T.e1send, me: true, text: EDIT1, h: 60},
  {at: T.e1swap + 2, text: 'LS를 카카(UC)로 바꿨어요.', h: 60},
  {at: T.e2send, me: true, text: EDIT2, h: 60},
  {at: T.e2swap + 2, text: '풀백 두 자리를 바꿔서\n558억 4,850만으로 맞췄어요.', h: 90},
  {at: T.psend, me: true, text: POSTER_ASK, h: 60},
];

const ChatPanel = ({f}) => {
  const p = panelIn(f, 0);
  if (p <= 0.001) return null;
  return (
    <div style={{...panelStyle(CHAT, p), background: C.chat}}>
      <div style={{height: 76, display: 'flex', alignItems: 'center', gap: 12, padding: '0 28px', borderBottom: `1px solid ${C.line}`}}>
        <Img src={staticFile('logo-mark.png')} style={{height: 24}} />
        <span style={{fontFamily: DISPLAY, fontWeight: 800, fontSize: 22}}>FCLM 챗봇</span>
        <span style={{marginLeft: 'auto', fontSize: 16, color: C.muted}}>랭커 상위 10,000명 데이터</span>
      </div>
      <div style={{position: 'absolute', left: 24, right: 24, top: 90, bottom: 112, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', gap: 14,
        maskImage: 'linear-gradient(transparent, #000 60px)'}}>
        {MSGS.map((m, i) => <Message key={i} f={f} m={m} />)}
      </div>
    </div>
  );
};

const Message = ({f, m}) => {
  const p = pop(f, m.at, {damping: 18, stiffness: 220, mass: 0.5});
  if (f < m.at) return null;
  const bubble = {fontSize: 21, lineHeight: 1.45, padding: '14px 20px', borderRadius: 22, whiteSpace: 'pre-line', maxWidth: 560};
  let body;
  if (m.me) body = <div style={{...bubble, background: C.me, color: C.meInk, fontWeight: 500, borderBottomRightRadius: 8}}>{m.text}</div>;
  else if (m.think) {
    const done = f >= T.answer;
    const n = Math.round(lerp(f, m.at, T.answer - 2, 0, 10000, Easing.out(Easing.quad)));
    body = (
      <div style={{display: 'flex', alignItems: 'center', gap: 12, fontSize: 19, color: C.muted}}>
        {done ? <Check size={22} /> : <div style={{width: 20, height: 20, borderRadius: '50%', border: '3px solid rgba(165,180,252,.25)', borderTopColor: C.accent, transform: `rotate(${f * 24}deg)`}} />}
        <span>랭커 스쿼드 <b style={{color: C.text, fontFamily: DISPLAY, fontVariantNumeric: 'tabular-nums'}}>{n.toLocaleString()}</b>개 {done ? '분석 완료' : '분석 중'}</span>
      </div>
    );
  } else {
    const shown = typed(f, m.text, m.at, 0.55);
    body = (
      <div style={{...bubble, background: C.ai, borderBottomLeftRadius: 8}}>
        {shown}
        {m.chip && f > m.at + 30 && (
          <div style={{marginTop: 12, display: 'inline-flex', alignItems: 'center', gap: 8, padding: '7px 14px', borderRadius: 999, fontSize: 17,
            background: 'rgba(74,222,128,.12)', color: C.point, fontWeight: 600, transform: `scale(${pop(f, m.at + 30)})`, transformOrigin: 'left center'}}>
            <Check size={18} /> {m.chip}
          </div>
        )}
      </div>
    );
  }
  return (
    <div style={{height: m.h * Math.min(1, p), flexShrink: 0, display: 'flex', alignItems: 'flex-end', justifyContent: m.me ? 'flex-end' : 'flex-start',
      opacity: Math.min(1, p * 1.5)}}>
      <div style={{transform: `translateY(${(1 - p) * 16}px) scale(${0.92 + 0.08 * p})`, transformOrigin: m.me ? 'right bottom' : 'left bottom'}}>{body}</div>
    </div>
  );
};

const Check = ({size}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={C.point} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
);

const value = (f) => {
  if (f < T.e1swap + 6) return lerp(f, T.cards, T.cards + 54, 0, V0, out);
  if (f < T.e2swap + 6) return lerp(f, T.e1swap + 6, T.e1swap + 22, V0, V1, out);
  return lerp(f, T.e2swap + 6, T.e2swap + 30, V1, V2, out);
};

const PitchPanel = ({f}) => {
  const p = panelIn(f, 6);
  if (p <= 0.001) return null;
  const stat = (label, val, at, extra) => {
    const q = pop(f, at);
    return (
      <div style={{display: 'flex', flexDirection: 'column', gap: 6, opacity: Math.min(1, q), transform: `translateY(${(1 - q) * 18}px)`}}>
        <span style={{fontSize: 14, letterSpacing: '.14em', color: C.muted, fontWeight: 600}}>{label}</span>
        <span style={{fontFamily: DISPLAY, fontWeight: 800, fontSize: 34, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', ...extra}}>{val}</span>
      </div>
    );
  };
  const v = value(f);
  const under = f >= T.e2swap + 30;
  const budgetO = lerp(f, T.e2send, T.e2send + 8);
  return (
    <div style={{...panelStyle(PITCH, p), background: 'linear-gradient(180deg, #13161b, #0f1214)'}}>
      <div style={{position: 'absolute', left: 36, right: 36, top: 30, display: 'flex', gap: 46, alignItems: 'flex-start'}}>
        {stat('TEAM COLOR', '레알 마드리드', T.answer + 4)}
        {stat('FORMATION', '4-2-2-2', T.answer + 8)}
        {stat('VALUE', won(v), T.cards, {color: under ? C.point : C.text, minWidth: 250})}
      </div>
      {budgetO > 0 && (
        <div style={{position: 'absolute', right: 36, top: 104, width: 330, opacity: budgetO, fontSize: 14, color: C.muted}}>
          <div style={{height: 6, borderRadius: 3, background: 'rgba(255,255,255,.08)', position: 'relative'}}>
            <div style={{position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: 3, width: `${Math.min(100, (v / 7000000) * 100)}%`, background: under ? C.point : '#e66767'}} />
            <div style={{position: 'absolute', left: `${(BUDGET / 7000000) * 100}%`, top: -5, width: 2, height: 16, background: C.text}} />
          </div>
        </div>
      )}
      <Field f={f} />
    </div>
  );
};

const Field = ({f}) => {
  const {x, y, w, h} = FIELD;
  const draw = lerp(f, T.morph + 10, T.morph + 40);
  const L = 'rgba(255,255,255,.13)';
  const per = 2 * (w + h);
  return (
    <div style={{position: 'absolute', left: x, top: y, width: w, height: h}}>
      <svg width={w} height={h} style={{position: 'absolute', inset: 0, overflow: 'visible'}} fill="none" stroke={L} strokeWidth="2">
        <rect x="1" y="1" width={w - 2} height={h - 2} rx="10" strokeDasharray={per} strokeDashoffset={per * (1 - draw)} fill="rgba(74,222,128,.025)" />
        <g opacity={draw}>
          <line x1="0" y1={h / 2} x2={w} y2={h / 2} />
          <circle cx={w / 2} cy={h / 2} r="70" />
          <rect x={w / 2 - 170} y="0" width="340" height="110" />
          <rect x={w / 2 - 170} y={h - 110} width="340" height="110" />
          <rect x={w / 2 - 70} y="0" width="140" height="40" />
          <rect x={w / 2 - 70} y={h - 40} width="140" height="40" />
        </g>
      </svg>
      {SLOTS.map((s, i) => <Slot key={s.pos} f={f} s={s} i={i} />)}
    </div>
  );
};

const Slot = ({f, s, i}) => {
  const at = T.cards + i * 4;
  if (f < at) return null;
  const k = pop(f, at, {damping: 16, stiffness: 120, mass: 0.7});
  const [sx, sy] = slotXY(s);
  // 챗봇 답변 말풍선 쪽에서 날아온다
  const dx = (520 - sx) * (1 - k), dy = (700 - sy) * (1 - k);
  const land = lerp(f, at + 8, at + 22);
  const swapping = s.swap && f >= s.swap - 10;
  const hl = s.swap ? lerp(f, s.swap - 10, s.swap - 4) * (1 - lerp(f, s.swap + 22, s.swap + 32)) : 0;
  const o = s.swap ? lerp(f, s.swap, s.swap + 6, 0, 1, Easing.in(Easing.quad)) : 0;
  const n = s.swap ? pop(f, s.swap + 6, {damping: 13, stiffness: 200, mass: 0.6}) : 0;
  const tag = s.swap ? pop(f, s.swap + 8) * (1 - lerp(f, s.swap + 44, s.swap + 52)) : 0;
  return (
    <div style={{position: 'absolute', left: (s.x / 100) * FIELD.w, top: (s.y / 100) * FIELD.h, width: 0, height: 0,
      transform: `translate(${dx}px, ${dy}px) scale(${0.25 + 0.75 * k})`, filter: `blur(${Math.max(0, (1 - k) * 8)}px)`, opacity: Math.min(1, k * 2)}}>
      {/* 착지 순간 퍼지는 고리 */}
      <div style={{position: 'absolute', left: -60, top: -60, width: 120, height: 120, borderRadius: '50%',
        border: `2px solid ${C.point}`, opacity: (1 - land) * (land > 0 ? 0.8 : 0), transform: `scale(${0.6 + land * 1.2})`}} />
      {hl > 0 && <div style={{position: 'absolute', left: -96, top: -84, width: 192, height: 168, borderRadius: 22,
        boxShadow: `0 0 0 3px ${C.point}, 0 0 40px rgba(74,222,128,${0.5 * hl})`, opacity: hl * (0.75 + 0.25 * Math.sin(f / 2))}} />}
      {(!swapping || o < 1) && <Card id={s.a} pos={s.pos} style={{transform: `rotateY(${o * 90}deg)`, opacity: 1 - o}} />}
      {swapping && n > 0.01 && <Card id={s.b} pos={s.pos} style={{transform: `rotateY(${(1 - n) * -90}deg) scale(${0.85 + 0.15 * n})`}} />}
      {tag > 0.01 && (
        <div style={{position: 'absolute', left: 0, top: -120, transform: `translateX(-50%) translateY(${(1 - tag) * 14}px)`, opacity: tag,
          whiteSpace: 'nowrap', padding: '8px 16px', borderRadius: 999, background: C.point, color: '#06210f', fontWeight: 700, fontSize: 18}}>
          {P[s.a][0]} → {P[s.b][0]}
        </div>
      )}
    </div>
  );
};

const Card = ({id, pos, style}) => {
  const [name, season, sp, ovr] = P[id];
  return (
    <div style={{position: 'absolute', left: -95, top: -78, width: 190, display: 'flex', flexDirection: 'column', alignItems: 'center', backfaceVisibility: 'hidden', ...style}}>
      <Img src={staticFile(`faces/${sp}.png`)} style={{width: 104, height: 104, filter: 'drop-shadow(0 8px 14px rgba(0,0,0,.5))'}} />
      <div style={{marginTop: -6, display: 'flex', alignItems: 'center', gap: 7, padding: '6px 10px', borderRadius: 10, whiteSpace: 'nowrap',
        background: 'rgba(22,24,30,.92)', border: '1px solid rgba(255,255,255,.12)', boxShadow: '0 6px 16px rgba(0,0,0,.4)'}}>
        <Img src={staticFile(`seasons/${season}.png`)} style={{height: 18}} />
        <span style={{fontSize: 17, fontWeight: 600}}>{name}</span>
        <span style={{fontFamily: DISPLAY, fontSize: 16, fontWeight: 800, color: C.point}}>{ovr}</span>
      </div>
      <span style={{marginTop: 4, fontSize: 12, letterSpacing: '.12em', color: C.muted, fontWeight: 700}}>{pos}</span>
    </div>
  );
};

// ── 포스터: 스타일을 빠르게 넘기다 Y2K에 멈추고, 네 장을 펼친다
const POSTERS = [['sample-basic', '베이직'], ['sample-pixel', '픽셀'], ['sample-magazine', '매거진'], ['sample-y2k', 'Y2K']];
const Posters = ({f}) => {
  const P0 = T.pmorph + 8;
  const idx = f < P0 + 10 ? 0 : f < P0 + 18 ? 1 : f < P0 + 26 ? 2 : 3;
  const since = f - [P0, P0 + 10, P0 + 18, P0 + 26][idx];
  const flip = (1 - lerp(since, 0, 7, 0, 1, out)) * -40;
  const enter = pop(f, T.pmorph + 4, {damping: 18, stiffness: 140});
  const fan = lerp(f, 508, 530);
  const W = 632, H = 790;
  const glare = lerp(f, P0 + 32, P0 + 52, -1, 1.4, Easing.inOut(Easing.quad));
  const tilt = lerp(f, P0 + 26, 508, -10, 6, Easing.inOut(Easing.quad));
  const XS = [-675, -225, 225, 675];
  const fanScale = 0.6;
  return (
    <AbsoluteFill style={{perspective: 2000}}>
      {POSTERS.slice(0, 3).map(([src], i) => {
        const q = pop(f, 512 + i * 3, {damping: 16, stiffness: 150});
        if (f < 512 + i * 3) return null;
        return <Img key={src} src={staticFile(`${src}.webp`)} style={{position: 'absolute', left: 960 - W / 2, top: 540 - H / 2 - 20, width: W, height: H, borderRadius: 14,
          boxShadow: '0 30px 70px rgba(0,0,0,.55)', opacity: Math.min(1, q * 1.5),
          transform: `translate(${XS[i]}px, ${(1 - q) * 400}px) scale(${fanScale}) rotate(${(i - 1.5) * 3}deg)`}} />;
      })}
      <div style={{position: 'absolute', left: 960 - W / 2, top: 540 - H / 2 - 20, width: W, height: H,
        transform: `translateX(${XS[3] * fan}px) scale(${(0.86 + 0.14 * enter) * (1 - (1 - fanScale) * fan)}) rotateY(${(flip + tilt) * (1 - fan)}deg) rotate(${4.5 * fan}deg)`,
        opacity: Math.min(1, enter * 1.6), borderRadius: 14, overflow: 'hidden', boxShadow: '0 40px 90px rgba(0,0,0,.6)'}}>
        <Img src={staticFile(`${POSTERS[idx][0]}.webp`)} style={{width: '100%', height: '100%', filter: `brightness(${1 + Math.max(0, 1 - since / 4) * 0.5})`}} />
        <div style={{position: 'absolute', inset: 0, background: 'linear-gradient(105deg, transparent 35%, rgba(255,255,255,.35) 50%, transparent 65%)',
          transform: `translateX(${glare * 100}%)`}} />
      </div>
      <div style={{position: 'absolute', left: 0, right: 0, top: 960, display: 'flex', justifyContent: 'center', gap: 12, opacity: lerp(f, P0, P0 + 6) * (1 - fan)}}>
        {POSTERS.map(([, label], i) => (
          <div key={label} style={{padding: '10px 24px', borderRadius: 999, fontSize: 22, fontWeight: 600,
            background: i === idx ? C.text : 'rgba(255,255,255,.06)', color: i === idx ? C.bg : C.muted, border: `1px solid ${C.line}`}}>{label}</div>
        ))}
      </div>
    </AbsoluteFill>
  );
};

// ── 키네틱 타이포: 질문 한 줄로 → 단어 교체
const WORDS = [['팀 추천', T.kin], ['선수 교체', T.kin + 18], ['예산 맞춤', T.kin + 36], ['포스터까지', T.kin + 54]];
const Kinetic = ({f}) => {
  const o = lerp(f, T.kin, T.kin + 6) * (1 - lerp(f, T.end - 6, T.end + 2));
  return (
    <AbsoluteFill style={{display: 'grid', placeItems: 'center', opacity: o, background: C.bg}}>
      <div style={{display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6}}>
        <div style={{fontSize: 46, fontWeight: 500, color: C.muted, transform: `translateY(${(1 - pop(f, T.kin)) * 30}px)`}}>질문 한 줄로</div>
        <div style={{position: 'relative', height: 190, width: 1400, overflow: 'hidden'}}>
          {WORDS.map(([w, at], i) => {
            const next = WORDS[i + 1]?.[1] ?? 1e9;
            if (f < at || f >= next + 6) return null;
            const inP = lerp(f, at, at + 6, 0, 1, out), outP = lerp(f, next, next + 6, 0, 1, Easing.in(Easing.quad));
            return (
              <div key={w} style={{position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', fontFamily: DISPLAY, fontWeight: 900, fontSize: 168, letterSpacing: '-.02em',
                color: i === WORDS.length - 1 ? C.point : C.text,
                transform: `translateY(${(1 - inP) * 120 - outP * 120}px)`, filter: `blur(${(1 - inP) * 10 + outP * 10}px)`, opacity: inP * (1 - outP)}}>{w}</div>
            );
          })}
        </div>
      </div>
    </AbsoluteFill>
  );
};

// ── 엔드카드: 로고 + Coming soon
const SCRAMBLE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#%&';
const EndCard = ({f}) => {
  const k = lerp(f, T.end, T.end + 20, 0, 1, out);
  const text = 'COMING SOON';
  const st = T.end + 20;
  const scr = text.split('').map((ch, i) => (ch === ' ' || f >= st + i * 2 + 6) ? ch : f < st + i * 2 ? '' :
    SCRAMBLE[Math.floor(random(`${i}-${f}`) * SCRAMBLE.length)]).join('');
  return (
    <AbsoluteFill style={{display: 'grid', placeItems: 'center', background: C.bg}}>
      <div style={{position: 'absolute', inset: 0, background: `radial-gradient(700px 400px at 50% 48%, rgba(99,102,241,${0.18 * k}), transparent 70%)`}} />
      <div style={{display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 56}}>
        <Img src={staticFile('logo-full.png')} style={{width: 700, opacity: k, filter: `blur(${(1 - k) * 18}px)`, transform: `scale(${1.12 - 0.12 * k})`}} />
        <div style={{fontFamily: DISPLAY, fontWeight: 700, fontSize: 40, letterSpacing: '.42em', height: 50, color: C.text, paddingLeft: '.42em'}}>{scr}</div>
      </div>
      <div style={{position: 'absolute', bottom: 70, fontSize: 24, color: C.muted, letterSpacing: '.08em', opacity: lerp(f, T.end + 50, T.end + 62)}}>fclm.kr</div>
    </AbsoluteFill>
  );
};
