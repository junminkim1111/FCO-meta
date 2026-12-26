// Pixel Transition (React Bits "PixelTransition"을 의존성 없는 ES 모듈로 옮김, MIT + Commons Clause).
// 원본은 호버로 앞면 ↔ 뒷면을 바꾸지만, 여기선 "이전 얼굴(cover)을 픽셀로 덮고 → 걷으면 지금 얼굴"을 한 번만 재생한다.
// 픽셀 패턴·모양·시간 계산(draw)은 원본 그대로.
// pixelSwap(host, { cover, ...원본 옵션 }) → 끝나면 resolve되는 Promise. host는 사진 원(.ph 등).

const PATTERNS = ['random', 'dither', 'ripple', 'wipe'];
const ANIMATIONS = ['pop', 'grow', 'fade'];
const SHAPES = ['square', 'rounded', 'circle'];
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const WINDOW = 0.35;
const SEAL = 0.22;
const TONES = 5;
const LEVELS = 16;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const smooth = t => t * t * (3 - 2 * t);

const hash = (x, y, seed) => {
  let h = Math.imul(x + 1, 0x27d4eb2d) ^ Math.imul(y + 1, 0x165667b1) ^ Math.imul(seed + 1, 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

export function pixelSwap(host, {
  cover = null,
  from = null, // 우리 추가: 빈 칸에 이 그림 조각이 찍히고 → 조각 색이 새 얼굴로 번진 뒤 → 걷힌다
  gridSize = 10,
  pixelColor = '#ffffff',
  mosaic = 0,
  animationStepDuration = 0.4,
  pattern = 'random',
  randomness = 0.3,
  pixelAnimation = 'pop',
  pixelShape = 'square',
  gap = 0,
  delay = 0
} = {}) {
  const s = {
    gridSize: clamp(Math.round(gridSize), 2, 80),
    pixelColor,
    mosaic: clamp(mosaic, 0, 1),
    duration: Math.max(0.05, animationStepDuration),
    pattern: PATTERNS.includes(pattern) ? pattern : 'random',
    randomness: clamp(randomness, 0, 1),
    animation: ANIMATIONS.includes(pixelAnimation) ? pixelAnimation : 'pop',
    shape: SHAPES.includes(pixelShape) ? pixelShape : 'square',
    gap: Math.max(0, gap)
  };
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  if (reduce) return Promise.resolve();

  if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
  const layer = document.createElement('div');
  layer.className = 'pixel-swap__cover';
  if (cover) layer.append(cover);
  const canvas = document.createElement('canvas');
  canvas.className = 'pixel-swap__pixels';
  canvas.setAttribute('aria-hidden', 'true');
  host.append(layer, canvas);
  const ctx = canvas.getContext('2d');
  const probe = document.createElement('canvas');
  probe.width = 1;
  probe.height = 1;
  const probeCtx = probe.getContext('2d', { willReadFrequently: true });
  const state = { progress: 0, time: 0, blend: 1, seed: Math.floor(Math.random() * 65536), originX: 0.5, originY: 0.5, edge: 'left', tones: ['#ffffff'], toneKey: '', dpr: 1 };

  const resolveTones = () => {
    canvas.style.color = s.pixelColor;
    const color = getComputedStyle(canvas).color;
    canvas.style.color = '';
    let rgba = [255, 255, 255, 1];
    if (probeCtx) {
      probeCtx.clearRect(0, 0, 1, 1);
      probeCtx.fillStyle = color;
      probeCtx.fillRect(0, 0, 1, 1);
      const data = probeCtx.getImageData(0, 0, 1, 1).data;
      rgba = [data[0], data[1], data[2], data[3] / 255];
    }
    const target = (0.2126 * rgba[0] + 0.7152 * rgba[1] + 0.0722 * rgba[2]) / 255 > 0.5 ? 0 : 255;
    state.tones = Array.from({ length: TONES }, (_, index) => {
      const mix = s.mosaic * 0.5 * (index / (TONES - 1));
      const [r, g, b] = rgba.slice(0, 3).map(value => Math.round(value + (target - value) * mix));
      return `rgba(${r}, ${g}, ${b}, ${rgba[3]})`;
    });
    state.toneKey = `${s.pixelColor}|${s.mosaic}`;
  };

  // 사진을 cols×rows 칸으로 줄여 둔 캔버스 (Nexon CDN은 CORS가 없어 픽셀은 못 읽지만, 줄여 그린 걸 다시 키워 그리는 건 된다)
  const oldImg = from ?? (cover instanceof HTMLImageElement ? cover : cover?.querySelector?.('img'));
  const newImg = [...host.querySelectorAll('img')].find(img => !layer.contains(img));
  const mosaics = new Map();
  const mosaicOf = (img, cols, rows) => {
    if (!img || !img.complete || !img.naturalWidth) return null;
    const key = `${img.currentSrc || img.src}|${cols}x${rows}`;
    if (!mosaics.has(key)) {
      const c = document.createElement('canvas');
      c.width = cols;
      c.height = rows;
      const k = Math.max(cols / img.naturalWidth, rows / img.naturalHeight);
      const sw = cols / k, sh = rows / k; // object-fit: cover, 위쪽 기준 (사진 원과 같게)
      const g = c.getContext('2d');
      g.fillStyle = getComputedStyle(host).backgroundColor;
      g.fillRect(0, 0, cols, rows);
      g.globalAlpha = Number(img.style.opacity || 1); // 연하게 깐 그림은 조각도 같은 색으로
      g.drawImage(img, (img.naturalWidth - sw) / 2, 0, sw, sh, 0, 0, cols, rows);
      mosaics.set(key, c);
    }
    return mosaics.get(key);
  };

  const draw = () => {
    const { width, height } = canvas;
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, width, height);
    const progress = state.progress;
    if (progress <= 0 || progress >= 1) return;
    if (state.toneKey !== `${s.pixelColor}|${s.mosaic}`) resolveTones();

    const covering = progress < 0.5;
    const local = covering ? progress * 2 : progress * 2 - 1;
    const seal = covering ? smooth(clamp((local - 1 + SEAL) / SEAL, 0, 1)) : 1 - smooth(clamp(local / SEAL, 0, 1));
    const cols = s.gridSize;
    const cell = width / cols;
    const rows = Math.ceil(height / cell);
    const top = (height - rows * cell) / 2;
    const gap = Math.min(cell * 0.8, s.gap * state.dpr) * (1 - seal);
    const ox = state.originX * width;
    const oy = state.originY * height;
    const far = Math.max(
      Math.hypot(ox, oy),
      Math.hypot(width - ox, oy),
      Math.hypot(ox, height - oy),
      Math.hypot(width - ox, height - oy)
    );
    const paths = new Map();

    for (let row = 0; row < rows; row++) {
      const y0 = top + row * cell;
      const cy = y0 + cell / 2;
      for (let col = 0; col < cols; col++) {
        const x0 = col * cell;
        const cx = x0 + cell / 2;
        const noise = hash(col, row, state.seed);
        let delay = noise;
        if (s.pattern === 'dither') delay = (BAYER[(row & 3) * 4 + (col & 3)] + noise) / 16;
        else if (s.pattern !== 'random') {
          let base;
          if (s.pattern === 'ripple') base = Math.hypot(cx - ox, cy - oy) / Math.max(1, far);
          else if (state.edge === 'left') base = cx / width;
          else if (state.edge === 'right') base = 1 - cx / width;
          else if (state.edge === 'top') base = cy / height;
          else base = 1 - cy / height;
          delay = clamp(base, 0, 1) * (1 - s.randomness) + noise * s.randomness;
        }

        let amount;
        if (s.animation === 'pop') amount = local >= delay === covering ? 1 : 0;
        else {
          const t = smooth(clamp((local - delay * (1 - WINDOW)) / WINDOW, 0, 1));
          amount = covering ? t : 1 - t;
        }
        if (amount <= 0.002) continue;

        const size = (s.animation === 'grow' ? cell * amount : cell) - gap;
        if (size <= 0) continue;
        const level = s.animation === 'fade' ? Math.max(1, Math.round(amount * LEVELS)) : LEVELS;
        const tone = s.mosaic > 0 ? Math.floor(hash(col, row, 7) * TONES) : 0;
        const key = tone * (LEVELS + 1) + level;
        let path = paths.get(key);
        if (!path) {
          path = new Path2D();
          paths.set(key, path);
        }

        if (s.shape === 'circle') {
          const radius = (size / 2) * (1 + 0.45 * seal);
          path.moveTo(cx + radius, cy);
          path.arc(cx, cy, radius, 0, Math.PI * 2);
        } else if (s.shape === 'rounded' && seal < 1 && path.roundRect) {
          path.roundRect(cx - size / 2, cy - size / 2, size, size, size * 0.3 * (1 - seal));
        } else if (size >= cell - 0.01) {
          const left = Math.round(x0);
          const upper = Math.round(y0);
          path.rect(left, upper, Math.round(x0 + cell) - left, Math.round(y0 + cell) - upper);
        } else {
          path.rect(cx - size / 2, cy - size / 2, size, size);
        }
      }
    }

    // 우리 추가: 칸을 단색 대신 사진의 모자이크 색으로 채운다 (덮을 땐 이전 얼굴, 걷을 땐 새 얼굴)
    // 새 얼굴이 아직 안 받아졌으면 이전 그림 색으로 걷는다
    const tiles = (!covering && mosaicOf(newImg, cols, rows)) || ((covering || newImg) && mosaicOf(oldImg, cols, rows));
    if (tiles) {
      const all = new Path2D();
      paths.forEach(path => all.addPath(path));
      ctx.save();
      ctx.clip(all);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(tiles, 0, top, cols * cell, rows * cell);
      const old = state.blend < 1 && !covering && mosaicOf(oldImg, cols, rows);
      if (old) {
        ctx.globalAlpha = 1 - smooth(state.blend);
        ctx.drawImage(old, 0, top, cols * cell, rows * cell);
      }
      ctx.restore();
      return;
    }
    paths.forEach((path, key) => {
      ctx.globalAlpha = (key % (LEVELS + 1)) / LEVELS;
      ctx.fillStyle = state.tones[Math.floor(key / (LEVELS + 1))] ?? state.tones[0];
      ctx.fill(path);
    });
    ctx.globalAlpha = 1;
  };

  state.dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.max(1, Math.round(host.clientWidth * state.dpr));
  canvas.height = Math.max(1, Math.round(host.clientHeight * state.dpr));
  resolveTones();

  return new Promise(resolve => {
    let last = 0;
    const frame = now => {
      if (!host.isConnected) return resolve(); // 그사이 경기장이 다시 그려지면 그냥 끝
      const dt = last ? Math.min(0.1, (now - last) / 1000) : 1 / 60;
      last = now;
      const t = state.time = Math.min(1, state.time + dt / (2 * s.duration));
      if (from) { // 찍기 40% → 색 번지기 30% → 걷기 30%
        state.blend = clamp((t - 0.4) / 0.3, 0, 1);
        state.progress = t < 0.4 ? t / 0.8 : t < 0.7 ? 0.5 : 0.5 + (t - 0.7) / 0.6;
        if (t === 1) state.progress = 1; // 소수 오차로 안 끝나는 일 방지
      } else state.progress = t;
      if (state.progress >= 0.5) layer.style.visibility = 'hidden'; // 다 덮인 순간 이전 얼굴을 치운다
      draw();
      if (state.progress < 1) requestAnimationFrame(frame);
      else {
        layer.remove();
        canvas.remove();
        resolve();
      }
    };
    setTimeout(() => requestAnimationFrame(frame), delay);
  });
}
