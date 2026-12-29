import {Img, staticFile, useCurrentFrame, interpolate, spring, Easing} from 'remotion';
import {F, BG} from './beats.js';
const clamp = {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'}, OUT = Easing.bezier(.16, 1, .3, 1), D = Math.PI / 180;
const M = 28, K = 6; // 3D 안에서는 크롬이 배치된 크기로 한 번 그린 뒤 늘리므로, 크게 놓고 줄여야 당겨도 선명하다
const mix = (f, a, b, x, y, e = OUT) => interpolate(f, [F(a), F(b)], [x, y], {easing: e, ...clamp});

// 피치를 층으로 쌓는다: 선 → 잔디 → 서 있는 선수. 카메라가 똑바로 내려다보면(기울기 0) 사이트 화면과 똑같이 겹친다
// land = 선수마다 도착하는 박, drop = 위에서 떨어짐(아니면 누워 있다가 일어섬), seed = 잔디가 번지기 시작하는 선수
export const Pitch = ({name, info, c, from, to, draw, flood, seed, land, drop}) => {
  const f = useCurrentFrame(); if (f < F(from) || f >= F(to)) return null;
  const [px, py, pw, ph] = info.pitch, foot = ({box: [x, y, w, h]}) => [x + w / 2, y + h - M], [sx, sy] = foot(info.slots[seed]);
  const ink = draw ? mix(f, flood[0], flood[1] + 2, .95, .32) : .32, pen = (i) => draw ? 1 - mix(f, draw[0] + i * .13, draw[0] + i * .13 + (draw[1] - draw[0]) * .62, 0, 1, Easing.inOut(Easing.cubic)) : 0;
  const line = (i) => ({fill: 'none', stroke: `rgba(255,255,255,${ink})`, strokeWidth: 1 + 2 * (ink - .32), pathLength: 1, strokeDasharray: '1 1', strokeDashoffset: pen(i), opacity: pen(i) === 1 ? 0 : 1});
  const [, [, cx, cy, cw], [, tx, ty, tw, th], [, bx, by]] = info.parts, L = info.parts[0][1] - 1, T = ty - 1, W = info.parts[0][3] + 2, H = by + th - ty + 2, X = (x) => x - px, Y = (y) => y - py;
  return <div style={{position: 'absolute', left: 0, top: 0, width: 1920, height: 1000, transformOrigin: '0 0', transformStyle: 'preserve-3d', transform: `translate3d(${960 - c.x * c.z}px, ${540 - c.y * c.z}px, 0) scale3d(${c.z},${c.z},${c.z})`}}>
    <div style={{position: 'absolute', left: px, top: py, width: pw * K, height: ph * K, transformOrigin: '0 0', transform: `translateZ(.1px) scale(${1 / K})`, background: BG}}>
      <Img src={staticFile(`layers/${name}/grass.jpg`)} style={{position: 'absolute', width: pw * K, height: ph * K, borderRadius: 14 * K, clipPath: `circle(${K * mix(f, ...flood, 0, 1000, Easing.bezier(.3, 0, .3, 1))}px at ${K * X(sx)}px ${K * Y(sy)}px)`}} />
      <svg width={pw * K} height={ph * K} viewBox={`0 0 ${pw} ${ph}`} style={{position: 'absolute', overflow: 'visible'}}>
        <path d={`M${X(L + W / 2)} ${Y(cy + cw / 2)}H${X(L)}M${X(L + W / 2)} ${Y(cy + cw / 2)}H${X(L + W)}`} {...line(0)} />
        <circle cx={X(cx + cw / 2)} cy={Y(cy + cw / 2)} r={cw / 2 - .5} {...line(1)} />
        <rect x={X(L) + .5} y={Y(T) + .5} width={W - 1} height={H - 1} {...line(2)} />
        <path d={`M${X(tx) + .5} ${Y(T)}V${Y(ty + th) - .5}H${X(tx + tw) - .5}V${Y(T)}`} {...line(3)} /><path d={`M${X(bx) + .5} ${Y(T + H)}V${Y(by) + .5}H${X(bx + tw) - .5}V${Y(T + H)}`} {...line(3)} />
      </svg>
    </div>
    {info.slots.map((s, i) => { const [x, y, w, h] = s.box, [ax, ay] = foot(s), k = f - F(land[i]), lie = Math.sin(c.tilt * D);
      if (k < -13) return null;
      const up = drop ? 1 : spring({frame: k, fps: 60, config: {stiffness: 150, damping: 15}}), z = drop && k < 0 ? 330 * (1 - ((k + 13) / 13) ** 2) : 0, bump = drop && k >= 0 ? Math.exp(-k / 6) * Math.cos(k / 3.4) : 0;
      const deep = ((ay - c.y) * Math.cos(c.spin * D) + (ax - c.x) * Math.sin(c.spin * D)) * c.z * lie, near = deep - (drop ? 90 * c.z * lie : 0), blur = Math.min(9, Math.max(0, Math.abs(near) - 260) / 60) / c.z, o = drop ? Math.min(1, (k + 13) / 4) * Math.min(1, Math.max(0, (820 - deep - z * c.z * Math.cos(c.tilt * D)) / 260)) : Math.min(1, Math.max(0, k / 5)); // 카메라 코앞을 지나는 카드는 화면을 덮기 전에 지운다
      const ring = k >= 0 && k < 34 ? k / 34 : null;
      return <div key={i} style={{position: 'absolute', left: ax, top: ay, transformStyle: 'preserve-3d'}}>
        {lie > .02 && <div style={{position: 'absolute', left: -46, top: -15, width: 92, height: 26, borderRadius: '50%', background: 'radial-gradient(closest-side, rgba(0,0,0,.55), transparent)', transform: `translateZ(.4px) scale(${1 + z / 260})`, opacity: o * lie * (1 - z / 420)}} />}
        {ring !== null && <div style={{position: 'absolute', left: -420, top: -420, width: 840, height: 840, borderRadius: '50%', border: '9px solid #fff', transform: `translateZ(.5px) scale(${(.2 + OUT(ring) * (i === seed ? 1.9 : 1)) / 6})`, opacity: (1 - ring) * .6 * Math.min(1, lie * 1.6)}} />}
        <Img src={staticFile(`layers/${name}/${i}.png`)} style={{position: 'absolute', left: x - ax - w * (K - 1) / 2, top: y - ay - (h - M) * (K - 1), width: w * K, height: h * K, transformOrigin: `50% ${(h - M) * K}px`, opacity: o, filter: blur > .05 ? `blur(${blur * K}px)` : undefined,
          transform: `translateZ(${z + .8 + i * .02}px) rotateZ(${-c.spin}deg) rotateY(${-c.yaw}deg) rotateX(${-c.tilt * up}deg) scale(${(1 + .1 * bump) / K}, ${(1 - .16 * bump) / K})`}} />
      </div>; })}
  </div>;
};

// 초점: 볼 곳만 또렷하고 가장자리로 갈수록 흐리고 어둡다. [시작 박, 끝 박, x, y, 가로 반지름, 세로 반지름, 흐림 px, 어둠]
export const Focus = ({list}) => { const f = useCurrentFrame(), q = list.find(([a, b]) => f >= F(a) && f < F(b)); if (!q) return null;
  const [a, b, x, y, rx, ry, blur, dark] = q, o = Math.min(mix(f, a, a + .5, 0, 1, Easing.linear), mix(f, b - .5, b, 1, 0, Easing.linear)), at = (s) => `radial-gradient(ellipse ${rx * s}px ${ry * s}px at ${x}px ${y}px`;
  return <>{[[1, .3], [1.45, .6], [1.9, 1]].map(([s, k]) => { const m = `${at(s * 1.25)}, transparent 72%, #000 100%)`; return <div key={s} style={{position: 'absolute', inset: 0, backdropFilter: `blur(${blur * k * o}px)`, maskImage: m, WebkitMaskImage: m}} />; })}
    <div style={{position: 'absolute', inset: 0, opacity: o, background: `${at(2.6)}, transparent 40%, rgba(8,9,12,${dark}) 100%)`}} />
    <div style={{position: 'absolute', inset: 0, opacity: .14 * o, mixBlendMode: 'overlay', background: `url(${staticFile('noise.png')})`}} /></>; };
