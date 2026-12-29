import {Easing, continueRender, delayRender, interpolate, spring, staticFile} from 'remotion';

export const FPS = 60;
export const W = 1920;
export const H = 1080;

export const COLORS = {
  bg: '#07080B',
  cardBg: '#0E1016',
  emerald: '#22C55E',
  emeraldSoft: '#86EFAC',
  amber: '#FBBF24',
  text: '#EDEDEF',
  muted: '#8E8E98',
  border: 'rgba(255,255,255,0.10)',
  borderSubtle: 'rgba(255,255,255,0.06)',
};

export const FONTS = {
  display: '"Wanted Sans", Pretendard, sans-serif',
  body: 'Pretendard, sans-serif',
  mono: '"Inter Bold", Pretendard, sans-serif',
};

export const OUT = Easing.bezier(0.16, 1, 0.3, 1);
export const IN = Easing.bezier(0.7, 0, 0.84, 0);
export const MOVE = Easing.bezier(0.65, 0, 0.25, 1);

export const SNAP_SPRING = {stiffness: 340, damping: 28, mass: 0.9};
export const SOFT_SPRING = {stiffness: 180, damping: 24, mass: 1.0};

let fontsPromise = null;
export const ensureFonts = () => {
  if (fontsPromise) return fontsPromise;
  const handle = delayRender('load-1226agy-fonts');
  fontsPromise = Promise.all([
    new FontFace('Wanted Sans', `url(${staticFile('assets/WantedSans.ttf')})`, {weight: '400 1000'}).load(),
    new FontFace('Pretendard', `url(${staticFile('assets/Pretendard.woff2')})`, {weight: '45 920'}).load(),
    new FontFace('Inter Bold', `url(${staticFile('assets/Inter-Bold.woff2')})`, {weight: '700'}).load(),
  ])
    .then((loaded) => {
      loaded.forEach((f) => document.fonts.add(f));
      continueRender(handle);
    })
    .catch((err) => {
      console.error('Font load error', err);
      continueRender(handle);
    });
  return fontsPromise;
};

export const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

export const lerp = (frame, a, b, from = 0, to = 1, easing = MOVE) =>
  interpolate(frame, [a, b], [from, to], {
    easing,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

export const sp = (frame, at, config = SNAP_SPRING) =>
  frame < at ? 0 : spring({frame: frame - at, fps: FPS, config});

/**
 * Edge-clamped Screen Studio camera transform.
 * Keyframes: [{f, nx, ny, scale, rx, ry}, ...]
 * Ensures zero black gaps inside the rounded floating viewport at every scale.
 */
export const computeCameraTransform = (frame, keyframes, frameW, frameH) => {
  const frames = keyframes.map((k) => k.f);
  const pick = (key, fallback = 0) =>
    interpolate(
      frame,
      frames,
      keyframes.map((k) => k[key] ?? fallback),
      {easing: MOVE, extrapolateLeft: 'clamp', extrapolateRight: 'clamp'}
    );

  const nx = pick('nx', 0.5);
  const ny = pick('ny', 0.5);
  const scale = Math.max(1.0, pick('scale', 1.0));
  const rx = pick('rx', 0);
  const ry = pick('ry', 0);

  const maxTx = ((scale - 1) / (2 * scale)) * frameW;
  const maxTy = ((scale - 1) / (2 * scale)) * frameH;
  const tx = clamp((0.5 - nx) * frameW, -maxTx, maxTx);
  const ty = clamp((0.5 - ny) * frameH, -maxTy, maxTy);

  return {nx, ny, scale, tx, ty, rx, ry};
};
