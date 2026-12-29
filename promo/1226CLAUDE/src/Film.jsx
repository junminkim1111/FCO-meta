import {AbsoluteFill, Audio, Img, OffthreadVideo, Sequence, staticFile, useCurrentFrame, interpolate, spring, Easing, delayRender, continueRender, getStaticFiles} from 'remotion';
import {F, BG} from './beats.js';
import {at} from './cursor.js';
import {Pitch, Focus} from './Pitch.jsx';
import korea from './layers-korea.json'; import noiz from './layers-noiz.json';
import type1 from './caret/type1.json'; import type2 from './caret/type2.json'; import type3 from './caret/type3.json';
import type4 from './caret/type4.json'; import card from './caret/card.json';

const hold = delayRender('font');
new FontFace('Wanted Sans', `url(${staticFile('fonts/WantedSans.ttf')})`, {weight: '400 1000'}).load().then((f) => { document.fonts.add(f); continueRender(hold); });
const FONT = '"Wanted Sans", sans-serif', FPS = 60;
const MOVE = Easing.bezier(.7, 0, .2, 1), OUT = Easing.bezier(.16, 1, .3, 1), clamp = {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'};
const mix = (f, a, b, x, y, e = MOVE) => interpolate(f, [F(a), F(b)], [x, y], {easing: e, ...clamp});

// ── 사이트 화면이 놓인 평면. 단위는 사이트의 CSS px, 구역마다 따로 찍은 고해상도 영상을 제자리에 놓는다
const PILL = [1183, 917, 694, 62], CHAT = [1177, 93, 706, 890], LEFT = [98, 92, 1062, 892], FULL = [98, 92, 1786, 892], WIDE = [98, 60, 1786, 930], COACH = [912, 92, 972, 890], HOME = [990, 300, 816, 380], MENU = [1177, 740, 520, 243];
// [이름, 구역, 촬영 시작 박, 보이는 구간, 'in'·'out' = 카메라가 비추는 중에 나타나거나 사라지는 판은 녹인다]
const PLATES = [
  ['ask1', CHAT, 7.9, 7.9, 15, 'in'], ['type1', PILL, 0, 0, 8.35], ['build', LEFT, 18.5, 18.8, 22.6, 'in'], ['build2', LEFT, 22.6, 22.6, 24.3],
  ['reply', CHAT, 27.4, 27.55, 34.05, 'in out'], ['type2', PILL, 23.8, 23.8, 27.95], ['type3', PILL, 33.6, 33.7, 36.35], ['swap', LEFT, 36, 36, 40.5],
  ['drag', FULL, 40, 40.1, 43.35, 'in out'], ['review', CHAT, 45.2, 45.35, 50, 'in'], ['type4', PILL, 42.8, 42.95, 45.7], ['compare', WIDE, 49.8, 50, 53.9], ['compare2', WIDE, 53.8, 53.9, 59],
  ['menu', MENU, 58.8, 59, 64.5, 'out'], ['card', CHAT, 63, 63.2, 69.6, 'in'], ['noiz', LEFT, 71.2, 71.6, 76, 'in'],
  ['coach', COACH, 75.8, 76, 82.6], ['coach2', COACH, 82.5, 82.6, 88], ['home', HOME, 99.9, 100, 105.5],
];
// 카메라: [박, x, y, 배율, 앞뒤 기울기, 돌림, 옆 기울기]. 각도는 도. 같은 박이 두 번 나오면 컷
const caretAt = (list, f) => { const r = list[Math.max(0, Math.min(list.length - 1, f - list[0][0]))]; return r; };
const smoothX = (list, f) => { let s = 0; for (let i = -14; i <= 14; i++) s += caretAt(list, f + i)[1]; return s / 29; };
const CAM = [
  [0, 0, 948, 7.0, 8, 0, 30], [6.4, 0, 948, 6.6, 4, 0, -16], [7.4, 1530, 948, 2.55], [8, 1530, 948, 2.55], [9, 1530, 268, 2.6], [10.2, 1530, 276, 2.6], [11.2, 1375, 612, 2.85], [14.4, 1370, 620, 3.0], [15, 1370, 622, 3.05],
  [15, 629, 588, 1.9, 56, -26], [16, 681, 262, 4.9, 62, -10], [17.5, 681, 258, 5.3, 60, 4], [21.1, 470, 542, 1.36], [23.6, 474, 542, 1.39], [24.4, 1372, 948, 4.4, 3, 0, 20], [27.5, 1384, 948, 4.6, 2, 0, -10],
  [28.4, 1530, 790, 2.65, 6, 0, 12], [29.5, 1528, 806, 2.7, 6, 0, 11], [31.5, 1478, 860, 3.05, 4, 0, 5], [33.5, 1474, 862, 3.15, 3, 0, 0], [34.3, 1372, 948, 4.5, 3, 0, 18], [36.2, 1380, 948, 4.6, 2, 0, 6],
  [36.9, 862, 372, 2.5], [40.6, 866, 376, 2.65], [42.3, 1374, 690, 1.9], [42.9, 1374, 690, 1.92], [43.6, 1400, 948, 4.2, 3, 0, -18], [45.3, 1406, 948, 4.3, 2, 0, -8], [46.2, 1530, 790, 2.65, 6, 0, -12], [47, 1502, 806, 2.74, 5, 0, -10], [48.4, 1492, 846, 2.9, 4, 0, -5], [50, 1490, 848, 2.97, 3, 0, -1],
  [50, 630, 325, 2.5], [53.6, 616, 335, 2.8], [54.3, 812, 400, 1.5], [55.7, 812, 402, 1.5], [57.5, 812, 588, 1.5], [59, 812, 592, 1.52],
  [59, 1338, 890, 3.9, 40, -17], [63.4, 1346, 888, 4.2, 32, -10], [64.6, 1366, 512, 3.1], [69.6, 1366, 520, 3.3], [69.6, 629, 560, 1.75, 62, 30], [73.8, 629, 542, 1.38], [76, 629, 542, 1.41],
  [76, 1398, 330, 1.9], [79.4, 1398, 336, 1.92], [80.5, 1398, 545, 1.88], [82.9, 1398, 552, 1.9], [84, 1180, 632, 3.7, 34, -9], [88, 1180, 630, 4.0, 26, -5],
  [100, 1398, 470, 2.05], [104.8, 1398, 455, 2.2], [106, 1398, 455, 2.3],
];
// 크게 당겨 보는 곳의 초점 (화면 px)
const FOCUS = [[0, 7.2, 960, 540, 620, 300, 9, .6], [24.4, 28, 960, 540, 640, 300, 8, .55], [29, 34, 960, 520, 860, 330, 7, .5], [34.3, 36.5, 960, 540, 640, 300, 8, .55], [43.6, 45.8, 960, 540, 640, 300, 8, .55], [46.4, 50, 960, 540, 860, 330, 7, .5], [59, 64.2, 900, 560, 620, 330, 9, .6], [83.6, 88, 900, 470, 760, 230, 9, .55]];
const camera = (f) => {
  const b = f / (60 / 124.005 * 60);
  let i = CAM.length - 1; while (i > 0 && F(CAM[i][0]) > f) i--;
  const p = CAM[i], q = CAM[Math.min(i + 1, CAM.length - 1)], span = F(q[0]) - F(p[0]);
  const u = span ? Math.min(1, (f - F(p[0])) / span) : 1, drop = p[0] === 17.5 || p[0] === 69.6; // 피치에서 물러나는 두 곳은 먼저 멀어지고, 각도는 나중에 눕힌다
  const t = (drop ? Easing.bezier(.4, .1, .2, 1) : p[0] === 15 ? Easing.in(Easing.quad) : span > F(1.35) ? Easing.inOut(Easing.sin) : MOVE)(u), r = drop ? Easing.inOut(Easing.sin)(Math.max(0, (u - .12) / .88)) : t;
  let [, x0, y0, z0, a0 = 0, s0 = 0, w0 = 0] = p, [, x1, y1, z1, a1 = 0, s1 = 0, w1 = 0] = q;
  if (!x0) x0 = smoothX(type1, f) - 26; if (!x1) x1 = smoothX(type1, f) - 26; // 첫 장면은 글이 써지는 자리를 따라간다
  const z = z0 * (z1 / z0) ** t, k = z0 === z1 ? t : (1 / z0 - 1 / z) / (1 / z0 - 1 / z1); // 확대하면서 옮길 때 목표가 화면 안에서 곧게 움직이게
  return {x: x0 + (x1 - x0) * k, y: y0 + (y1 - y0) * k, z, tilt: a0 + (a1 - a0) * r, spin: s0 + (s1 - s0) * r, yaw: w0 + (w1 - w0) * r, b};
};

const Plate = ({name, zone: [x, y, w, h], shot, from, to, fade = ''}) => { const f = useCurrentFrame();
  const o = (fade.includes('in') ? mix(f, from, from + .32, 0, 1, Easing.linear) : 1) * (fade.includes('out') ? mix(f, to - .32, to, 1, 0, Easing.linear) : 1);
  return <Sequence from={F(from)} durationInFrames={F(to) - F(from)} layout="none">
  <OffthreadVideo muted src={staticFile(`plates/${name}.mp4`)} startFrom={F(from) - F(shot)} style={{position: 'absolute', left: x, top: y, width: w, height: h, mixBlendMode: 'lighten', opacity: o}} />
</Sequence>; };

const Caret = ({list, from, to}) => { const f = useCurrentFrame(); if (f < F(from) || f >= F(to)) return null;
  const [, x, y, size] = caretAt(list, f), last = caretAt(list, f - 26)[1] === x; if (!x || (last && Math.floor((f - F(from)) / 32) % 2)) return null;
  return <div style={{position: 'absolute', left: x + .8, top: y - size * .62, width: 1.5, height: size * 1.24, background: '#ededef', borderRadius: 1}} />; };

const CLICKS = [12.8, 14.3, 40.6, 50.3, 52, 53.6, 60.6, 63.2, 69];
const Cursor = ({z}) => { const f = useCurrentFrame(), c = at(f); if (!c) return null;
  const press = CLICKS.reduce((m, b) => Math.min(m, 1 - .2 * Math.max(0, 1 - Math.abs(f - F(b)) / 7)), 1);
  return <svg viewBox="0 0 24 28" style={{position: 'absolute', left: c.x, top: c.y, width: 62 / z, height: 72 / z, transform: `translate(-8%, -4%) scale(${press})`, transformOrigin: '10% 5%', opacity: c.o, filter: `drop-shadow(0 ${3 / z}px ${5 / z}px rgba(0,0,0,.45))`}}>
    <path d="M2 1.5v21.2l5.6-5.1 3.5 8.1 4-1.7-3.5-8h7.7z" fill="#fff" stroke="#111" strokeWidth="1.4" strokeLinejoin="round" /></svg>; };

// ── 자막. 글자가 아래에서 솟아오른다(사이트의 단어 굴리기와 같은 스프링)
const Caption = ({text, from, to, size = 104, color = '#f4f4f5', scrim = false, x = 96, y = 0}) => { const f = useCurrentFrame(); if (f < F(from) || f >= F(to)) return null;
  const out = mix(f, to - .45, to, 1, 0, Easing.in(Easing.cubic)); let n = 0;
  return <AbsoluteFill style={{justifyContent: 'flex-end', padding: `0 0 84px ${x}px`}}>
    {scrim && <div style={{position: 'absolute', inset: 'auto 0 0 0', height: 460, background: `linear-gradient(transparent, ${BG}e6 62%, ${BG})`, opacity: Math.min(out, mix(f, from, from + .5, 0, 1))}} />}
    <div style={{position: 'relative', font: `800 ${size}px/1.16 ${FONT}`, letterSpacing: '-.035em', color, opacity: out, transform: `translateY(${y}px)`}}>
      {text.split('\n').map((line, l) => <div key={l} style={{overflow: 'hidden', padding: '.04em 0 .06em', margin: '-.04em 0 -.06em', whiteSpace: 'pre'}}>{[...line].map((ch, i) => {
        const s = spring({frame: f - F(from) - n++ * 1.6, fps: FPS, config: {stiffness: 300, damping: 26}}); return <span key={i} style={{display: 'inline-block', transform: `translateY(${(1 - s) * 110}%)`}}>{ch === ' ' ? '\u00a0' : ch}</span>; })}</div>)}
    </div></AbsoluteFill>; };

// ── 포스터: 차범근 얼굴을 한자리에 고정한 채 여섯 가지 그림체로 바뀌고, 여섯 장이 펼쳐진 뒤 매거진만 남아 종이색이 화면을 채운다
const PICK = 2, PAPER = '#ebe5d6', FAN = 92, ONE = 95.6, POSTER_END = 100;
const FACE = [[.5, .169, 2700], [.514, .238, 2700], [.501, .234, 2350], [.501, .308, 1960], [.499, .214, 2350], [.503, .135, 2700]], CUT = [[88, 0], [89, 1], [90, 5], [90.5, 3], [91, 4], [91.5, 2]]; // 얼굴 자리(비율)와 화면에서의 포스터 너비 · 바뀌는 박
const Posters = () => { const f = useCurrentFrame(); if (f < F(88) || f >= F(POSTER_END + .02)) return null;
  const hero = (id, a) => { const [u, v, w0] = FACE[id], w = w0 * (1 + .05 * mix(f, a, a + 1, 0, 1, OUT)); return {w, x: 960 + (.5 - u) * w, y: 400 + (.5 - v) * w * 1.25}; };
  if (f < F(FAN)) { const [a, id] = CUT.findLast(([b]) => F(b) <= f), {w, x, y} = hero(id, a); return <AbsoluteFill style={{background: BG}}><Img src={staticFile(`posters/${id}.png`)} style={{position: 'absolute', left: x, top: y, width: w, height: w * 1.25, transform: 'translate(-50%,-50%)', imageRendering: id === 4 ? 'pixelated' : undefined}} /></AbsoluteFill>; }
  const fill = mix(f, ONE, ONE + .8, 0, 1), W = 392, from = hero(PICK, 91.5);
  return <AbsoluteFill style={{background: BG}}>
    <div style={{position: 'absolute', left: 1330, top: 540, width: 2 * 1900 * fill, height: 2 * 1900 * fill, borderRadius: '50%', background: PAPER, transform: 'translate(-50%,-50%)'}} />
    {[0, 1, 5, 3, 4, 2].map((id) => { const me = id === PICK, col = [0, 1, 2, 3, 4, 5].indexOf(id), d = Math.abs(col - 2.5), s = spring({frame: f - F(FAN) - (me ? 0 : 5 + d * 3), fps: FPS, config: {stiffness: me ? 110 : 150, damping: 20}});
      const drift = mix(f, FAN, ONE, 0, 1, Easing.linear), gone = me ? 0 : mix(f, ONE - .2, ONE + .5, 0, 1, Easing.in(Easing.cubic)), p = me ? spring({frame: f - F(ONE), fps: FPS, config: {stiffness: 120, damping: 20}}) : 0, push = me ? mix(f, ONE + .8, POSTER_END, 0, 1, Easing.linear) : 0;
      const X = 960 + (col - 2.5) * 288 * (1 + .03 * drift), Y = 540 + d ** 2 * 9, home = me ? from : {w: W * .7, x: 960 + (col - 2.5) * 60, y: 600}, w1 = home.w + (W - home.w) * s, w = w1 + (784 - W) * p + 26 * push;
      const x = home.x + (X - home.x) * s, y = home.y + (Y - home.y) * s, r = (col - 2.5) * 3.2 * s;
      return <Img key={id} src={staticFile(`posters/${id}.png`)} style={{position: 'absolute', left: x + (1330 - x) * p, top: y + (540 - y) * p + gone * 1100, width: w, height: w * 1.25, zIndex: me && s < .9 ? 9 : p ? 9 : col,
        transform: `translate(-50%,-50%) perspective(1800px) rotateY(${(col - 2.5) * -5 * s * (1 - p)}deg) rotate(${r * (1 - p) + (1.6 - 1.2 * push) * p + gone * (col - 2.5) * 6}deg)`, borderRadius: 10 * (1 - p) + 4, boxShadow: `0 30px 70px rgba(0,0,0,${me ? .45 - .15 * p : .45})`, opacity: me ? 1 : Math.min(1, s * 3)}} />; })}
  </AbsoluteFill>; };

const End = () => { const f = useCurrentFrame(); if (f < F(105.3)) return null;
  const s = spring({frame: f - F(105.4), fps: FPS, config: {stiffness: 160, damping: 22}}), u = spring({frame: f - F(105.9), fps: FPS, config: {stiffness: 200, damping: 24}});
  return <AbsoluteFill style={{background: BG, opacity: mix(f, 105.3, 105.6, 0, 1), alignItems: 'center', justifyContent: 'center', gap: 34}}>
    <Img src={staticFile('logo-full.png')} style={{width: 720, opacity: Math.min(1, s * 1.2), transform: `translateY(${(1 - s) * 40}px)`}} />
    <div style={{overflow: 'hidden'}}><div style={{font: `700 54px/1.25 ${FONT}`, letterSpacing: '-.01em', color: '#c9cad0', transform: `translateY(${(1 - u) * 110}%)`}}>fclm.kr</div></div>
  </AbsoluteFill>; };

export const Film = () => {
  const f = useCurrentFrame(), c = camera(f), K = c.tilt || c.yaw ? Math.min(6, Math.ceil(c.z)) : 1;
  return <AbsoluteFill style={{background: BG, overflow: 'hidden'}}>
    <AbsoluteFill style={{perspective: 1700}}>
      <AbsoluteFill style={{transformStyle: 'preserve-3d', transform: c.tilt || c.yaw ? `rotateX(${c.tilt}deg) rotateY(${c.yaw}deg) rotateZ(${c.spin}deg)` : undefined}}>
        <div style={{position: 'absolute', left: 0, top: 0, transformOrigin: '0 0', transform: `translate(${960 - c.x * c.z}px, ${540 - c.y * c.z}px) scale(${c.z / K})`}}><div style={{zoom: K}}>{/* 기울인 화면은 크게 놓고 줄여야 글자가 선명하다 */}
          <div style={{position: 'absolute', left: 0, top: 0, width: 1920, height: 1000, background: BG}} />{/* 영상 압축으로 살짝 어두워진 바탕을 lighten으로 같은 색에 맞춘다 */}
          {PLATES.map(([name, zone, shot, from, to, fade]) => <Plate key={name} {...{name, zone, shot, from, to, fade}} />)}
          {f >= F(84.3) && f < F(88) && <Img src={staticFile('coachline.png')} style={{position: 'absolute', left: 940, top: 582, width: 620, height: 92}} />}
          <Caret list={type1} from={0} to={8} /><Caret list={type2} from={24} to={27.6} /><Caret list={type3} from={34} to={36.2} />
          <Caret list={type4} from={43.1} to={45.4} /><Caret list={card} from={65.4} to={69} />
          <Cursor z={c.z} />
        </div></div>
        <Pitch name="korea" info={korea} c={c} from={15} to={22.4} draw={[15, 16]} flood={[16, 17.2]} seed={9} land={[19.75, 19.25, 19.5, 18.75, 19, 18.25, 18.5, 17.75, 18, 16, 17.5]} drop />
        <Pitch name="noiz" info={noiz} c={c} from={69.6} to={75} flood={[69.4, 69.5]} seed={9} land={[71.8, 71.4, 71.5, 71.3, 71.6, 71, 71.1, 70.6, 70.7, 70.4, 70.1]} />
      </AbsoluteFill>
    </AbsoluteFill>
    <Focus list={FOCUS} />
    <Caption text={'한마디면,\n11명'} from={19.4} to={23.7} size={128} />
    <Caption text="바꾸고," from={37.1} to={40.4} x={1200} /><Caption text={'끌어다\n묻고,'} from={41.95} to={45.2} x={168} />
    <Caption text="비교하고," from={54.6} to={59} size={92} x={72} />
    <Caption text="내 팀 약점까지" from={84} to={88} scrim />
    <Posters />
    <Caption text="자랑까지" from={96.6} to={100} size={168} color="#1b1a17" y={-340} />
    <End />
    {getStaticFiles().some((s) => s.name === 'mix.wav') && <Audio src={staticFile('mix.wav')} />}
  </AbsoluteFill>;
};
