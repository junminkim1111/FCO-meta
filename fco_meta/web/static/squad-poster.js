import { recordFeature } from "/static/feature-usage.js";
import { pixelPhoto, pixelPortrait } from "/static/pixel-portrait.js";
import { rubberSegment } from "/static/rubber-segment.js";
import { mountOrb } from "/static/orb.js";
import { stepProgress } from "/static/step-progress.js";

// 스쿼드 이미지 저장: 시안 고르기 → 꾸미기. 미리보기와 저장 PNG는 같은 1080×1350 캔버스.
const PAPER = "#f5eddc";
const INK = "#261f1c";
const asset = (kind, key) => "/api/squad-maker/poster-image/" + kind + "/" + encodeURIComponent(key) + ".png"; // .png: Cloudflare가 엣지에 캐시
// 화면에만 보이는 사진(갤러리·시즌 버튼)은 넥슨 CDN에서 바로 받는다. 캔버스에 그릴 때만 위 프록시를 거친다
const NEXON = "https://fco.dn.nexoncdn.co.kr/live/externalAssets/common/";
const direct = (url) => url.replace(/^\/api\/squad-maker\/poster-image\/(\w+)\/([\w-]+)\.png$/, (_, kind, key) =>
  kind === "season" ? `https://ssl.nexon.com/s2/game/fc/online/obt/externalAssets/new/season/${key}.png` : `${NEXON}${kind}/p${key}.png`);
const seasonKey = (img) => img?.match(/\/([\w-]+)\.png(?:\?.*)?$/i)?.[1];
const normal = '900 150px PosterBlock, "Arial Black", sans-serif';
const italic = 'italic 500 150px PosterSerif, Georgia, serif';

function luminance(hex) {
  const [r,g,b] = hex.slice(1).match(/../g).map(h => parseInt(h,16) / 255)
    .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  return .2126*r + .7152*g + .0722*b;
}

// Follow the opaque silhouette and leave slightly uneven scissor margins.
function cutout(img) {
  const cv = document.createElement("canvas");
  cv.width = cv.height = 150;
  const ctx = cv.getContext("2d");
  ctx.drawImage(img,8,8,134,134);
  const data = ctx.getImageData(0,0,150,150).data;
  const opaque = (x,y) => data[(150*y+x)*4+3] > 80;
  ctx.clearRect(0,0,150,150);
  ctx.fillStyle = "#f8efdd";
  ctx.beginPath();
  for (let y=7; y<144; y+=2) for (let x=7; x<144; x+=2) {
    if (!opaque(x,y) || [opaque(x-2,y),opaque(x+2,y),opaque(x,y-2),opaque(x,y+2)].every(Boolean)) continue;
    const r = 4.5 + 1.6*Math.sin(x*.32+y*.21) + .9*Math.cos(y*.63);
    ctx.moveTo(x+r,y); ctx.arc(x,y,r,0,Math.PI*2);
  }
  ctx.fill(); ctx.drawImage(img,8,8,134,134);
  return cv;
}

// Subdivide each rip at uneven intervals so the long tear and the fine fibres
// follow the same contour. A fixed seed keeps the printed scraps still on edit.
function tornPaper(g, x, y, w, h, seed, stock) {
  let state = seed + 187;
  const random = () => ((state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 4294967296);
  const path = new Path2D();
  function rip(ax, ay, bx, by, depth) {
    const dx = bx - ax, dy = by - ay, length = Math.hypot(dx,dy);
    if (length < 2.6) { path.lineTo(bx,by); return; }
    const t = .35 + random() * .3;
    const offset = (random() - .5) * Math.min(depth, length * .48);
    const mx = ax + dx*t - offset*dy/length, my = ay + dy*t + offset*dx/length;
    rip(ax,ay,mx,my,depth*.67); rip(mx,my,bx,by,depth*.67);
  }
  const points = [[x+3,y+2],[x+w*.76,y],[x+w-2,y+h*.04],[x+w,y+h*.68],
    [x+w-Math.min(12,h*.17),y+h],[x+w*.31,y+h-1],[x,y+h-Math.min(8,h*.06)],[x+2,y+h*.44]];
  path.moveTo(...points[0]);
  points.forEach((point,i) => rip(...point,...points[(i+1)%points.length],Math.min(20,h*.25,w*.085)));
  path.closePath();
  g.save();
  g.shadowColor="#20190f77"; g.shadowOffsetY=2;
  g.fillStyle=stock; g.fill(path); g.shadowColor="transparent";
  g.clip(path); g.strokeStyle="#fff8e9"; g.lineWidth=2.8; g.stroke(path);
  g.restore();
  return path;
}

function drawMagazine(canvas, squad, images, {run1, run2, pitch: accent, paper}) {
  const title = [run1.trim(), run2.trim()];
  const g = canvas.getContext("2d");
  const text = (s, x, y, font, color, align = "left", width) => {
    g.fillStyle = color; g.font = font; g.textAlign = align;
    g.fillText(String(s), x, y, width);
  };
  const fill = (color, x, y, w, h) => { g.fillStyle = color; g.fillRect(x, y, w, h); };
  const pageInk = luminance(paper) > .28 ? INK : PAPER;
  fill(paper, 0, 0, 1080, 1350);
  fill(pageInk, 45, 45, 990, 4);
  // The two independently editable title runs retain the original print hierarchy.
  const pitchLuma = luminance(accent), paperLuma = luminance(paper);
  const fieldInk = pitchLuma > .28 ? INK : PAPER;
  const contrast = (Math.max(pitchLuma,paperLuma)+.05)/(Math.min(pitchLuma,paperLuma)+.05);
  const runs = [[title[0], normal, pageInk], [title[1], italic, contrast >= 3 ? accent : pageInk]].filter(([s]) => s);
  const widths = runs.map(([s, font]) => { g.font = font; return g.measureText(s).width; });
  const natural = widths.reduce((a, b) => a + b, 0);
  const scale = Math.min(1.8, (976 - 20 * (runs.length - 1)) / (natural || 1));
  let tx = 47;
  runs.forEach(([s, font, color], i) => {
    g.save(); g.translate(tx, 209); g.scale(scale, 1); text(s, 0, 0, font, color); g.restore();
    tx += widths[i] * scale + 20;
  });
  tornPaper(g,21,251,1036,987,14,"#362f2b");
  const field = tornPaper(g,24,247,1032,985,82,accent);
  g.save(); g.clip(field);
  g.drawImage(images.pitch,23,248,1034,993);
  g.restore();

  const players = squad.slots.filter(s => s.player).map(slot => ({
    slot, x: 132 + Math.max(0, Math.min(100, slot.x)) * 8.16,
    y: slot.code === 0 ? 1096 : 952 - Math.max(0, Math.min(100, slot.y)) * 5.84,
  }));
  // Spread nearby stickers without changing their football positions or the editable squad.
  for (let pass = 0; pass < 40; pass++) {
    for (let i = 0; i < players.length; i++) for (const b of players.slice(i + 1)) {
      const a = players[i], dx = b.x - a.x, dy = b.y - a.y;
      const ox = 162 - Math.abs(dx), oy = 165 - Math.abs(dy);
      if (ox <= 0 || oy <= 0) continue;
      if (ox < oy) {
        const move = (Math.sign(dx) || 1) * ox / 2;
        a.x = Math.max(116, Math.min(964, a.x - move)); b.x = Math.max(116, Math.min(964, b.x + move));
      } else {
        const move = (Math.sign(dy) || 1) * oy / 2;
        a.y = Math.max(362, Math.min(1100, a.y - move)); b.y = Math.max(362, Math.min(1100, b.y + move));
      }
    }
  }
  for (const {slot, x, y} of players) {
    const p = slot.player, photo = images.players.get(slot.index);
    g.save(); g.translate(x, y); g.rotate(((slot.index % 3) - 1) * .026);
    if (photo.face) g.drawImage(photo.face,-75,-96);
    tornPaper(g,-87,36,171,41,slot.index*17,"#eee4cf");
    let left=-76;
    if (photo.season) {
      const w=Math.min(39,21*photo.season.width/photo.season.height);
      g.drawImage(photo.season,left,46,w,21); left+=w+6;
    }
    const right=p.grade ? 44 : 79;
    text(p.name,(left+right)/2,66,'650 28px Hahmlet, serif',INK,"center",right-left);
    if (p.grade) {
      g.save(); g.translate(72,65); g.rotate(.055);
      tornPaper(g,-25,-16,51,35,slot.index+24,"#dcd2ba");
      g.drawImage(images.grades,0,(p.grade-1)*48,72,48,-21,-14,42,28);
      g.restore();
    }
    photo.traits.forEach((img,i) => {
      const size=Math.min(49,106/photo.traits.length);
      g.save(); g.translate(43+i%2*5,44-size/2-i*size); g.rotate(i%2 ? .09 : -.11);
      tornPaper(g,-size*.52,-size*.49,size*1.06,size,slot.index*13+i+64,"#e3d7ba");
      g.drawImage(img,-size/2,-size/2,size,size); g.restore();
    });
    g.restore();
  }
  const totals = squad.totals;
  // 왼쪽: 팀컬러 / 가치, 오른쪽: 포메이션 / 라인별 능력치.
  // Anton에는 한글이 없어서 글자별로 나눠 숫자·영문은 Anton, 한글만 Hahmlet로 찍는다 (넘치면 가로로 줄인다)
  const mixed = (str, x, y, max) => {
    const runs = String(str).match(/[\uac00-\ud7a3\u3131-\u318e]+|[^\uac00-\ud7a3\u3131-\u318e]+/g) || [];
    const fontOf = (r) => /[\uac00-\ud7a3\u3131-\u318e]/.test(r) ? "650 44px Hahmlet, sans-serif" : "46px PosterBlock, sans-serif";
    const widths = runs.map((r) => { g.font = fontOf(r); return g.measureText(r).width; });
    const k = Math.min(1, max / (widths.reduce((a, b) => a + b, 0) || 1));
    g.save(); g.translate(x, y); g.scale(k, 1);
    let cx = 0;
    runs.forEach((r, i) => { text(r, cx, 0, fontOf(r), fieldInk); cx += widths[i]; });
    g.restore();
  };
  const tcName = squad.team_colors_detail?.affiliation?.current?.name || "–";
  const value = totals.filled || totals.subs_filled ? totals.total_price || "–" : "–";
  for (const [label,v,baseline] of [["TEAM COLOR",tcName,1106],["VALUE",value,1197]]) {
    text(label,66,baseline-48,"bold 18px sans-serif",fieldInk);
    mixed(v,63,baseline,330);
  }
  text("FORMATION",998,1058,"bold 18px sans-serif",fieldInk,"right");
  text(squad.formation,998,1106,"46px PosterBlock, sans-serif",fieldInk,"right");
  ["FW","MF","DF"].forEach((line,i) => {
    const x=816+i*91;
    text(line,x,1149,"bold 18px sans-serif",fieldInk,"right");
    text(totals.line_ovr?.[line] ?? "–",x,1197,"46px PosterBlock, sans-serif",fieldInk,"right");
  });
  fill(pageInk,45,1261,990,2);
  g.save(); g.translate(46,1290); g.rotate(-.025);
  g.drawImage(pageInk === INK ? images.inkLogo : images.logo,0,0,145,31); g.restore();
  text("fclm.kr",1034,1314,"bold 32px Georgia, serif",pageInk,"right");
  // Keep the heavier paper grain outside the flat printed field.
  const margin = new Path2D(field);
  margin.rect(0,0,canvas.width,canvas.height);
  g.save(); g.clip(margin,"evenodd");
  g.fillStyle = g.createPattern(images.grain,"repeat");
  g.fillRect(0,0,canvas.width,canvas.height); g.restore();
}

// 기본 시안: 스쿼드메이커 경기장을 그대로 옮긴 그림 (좌표 변환은 squad-maker-view.js의 nexonXToPx·nexonYToPy와 같다)
const SANS = '"Pretendard Variable", Pretendard, system-ui, sans-serif';
const LINE_COLOR = { fw: "#f87171", mf: "#4ade80", df: "#60a5fa", gk: "#facc15" };
const pct = (v) => Math.max(0, Math.min(100, Number(v ?? 50)));

function drawBasic(canvas, squad, images, {title, lineOf}) {
  const g = canvas.getContext("2d");
  g.textBaseline = "alphabetic";
  g.fillStyle = "#101116"; g.fillRect(0, 0, 1080, 1350);
  g.textAlign = "left";
  g.fillStyle = "#ededef"; g.font = `700 52px ${SANS}`;
  g.fillText(title.trim() || "내 스쿼드", 56, 104, 968);
  const t = squad.totals || {};
  g.fillStyle = "#8e8e98"; g.font = `500 26px ${SANS}`;
  g.fillText(`${squad.formation} · OVR ${t.avg_ovr != null ? Math.round(t.avg_ovr) : "–"} · 급여 ${t.total_salary ?? 0}/${t.salary_cap ?? "–"}`, 56, 150);

  const X = 48, Y = 184, W = 984, H = 1100;
  g.save(); g.beginPath(); g.roundRect(X, Y, W, H, 24); g.clip();
  for (let i = 0; i < 9; i++) { g.fillStyle = i % 2 ? "#1a5530" : "#1f5f36"; g.fillRect(X, Y + H * i / 9, W, H / 9 + 1); }
  g.strokeStyle = "rgba(255,255,255,.32)"; g.lineWidth = 2;
  g.strokeRect(X + W * .04, Y + H * .04, W * .92, H * .92);
  g.beginPath(); g.moveTo(X + W * .04, Y + H / 2); g.lineTo(X + W * .96, Y + H / 2); g.stroke();
  g.beginPath(); g.arc(X + W / 2, Y + H / 2, W * .11, 0, Math.PI * 2); g.stroke();
  g.strokeRect(X + W * .26, Y + H * .04, W * .48, H * .14);
  g.strokeRect(X + W * .26, Y + H * .82, W * .48, H * .14);
  g.restore();

  for (const slot of squad.slots) {
    const p = slot.player;
    if (!p) continue;
    const cx = X + W * (6 + pct(slot.x) * .88) / 100;
    const cy = Y + H * (slot.code === 0 ? 90 : 76 - pct(slot.y) * .67) / 100;
    const photo = images.players.get(slot.index) || {};
    const fy = cy - 30;
    g.save(); g.beginPath(); g.arc(cx, fy, 50, 0, Math.PI * 2); g.fillStyle = "#24262d"; g.fill(); g.clip();
    if (photo.portrait) { const img = photo.portrait; g.drawImage(img, cx - 50, fy - 50, 100, 100 * img.height / img.width); }
    g.restore();
    if (p.grade) g.drawImage(images.grades, 0, (p.grade - 1) * 48, 72, 48, cx + 14, fy + 26, 42, 28);
    // 이름 줄: 시즌 아이콘 + 이름 (가운데 정렬)
    g.font = `600 26px ${SANS}`;
    const icon = photo.season, iw = icon ? 26 * icon.width / icon.height : 0;
    const name = p.name || "", nw = Math.min(g.measureText(name).width, 180);
    let x = cx - (iw + (icon ? 6 : 0) + nw) / 2;
    if (icon) { g.drawImage(icon, x, cy + 30, iw, 26); x += iw + 6; }
    g.fillStyle = "#f5f7f2"; g.textAlign = "left"; g.fillText(name, x, cy + 52, 180);
    // 포지션 · OVR 알약
    const pos = slot.slot || "", ovr = String(p.final_ovr ?? p.ovr ?? "");
    g.font = `700 19px ${SANS}`;
    const pw = g.measureText(pos).width, ow = g.measureText(ovr).width, bw = pw + ow + 30;
    g.beginPath(); g.roundRect(cx - bw / 2, cy + 64, bw, 30, 15);
    g.fillStyle = "rgba(16,17,22,.84)"; g.fill();
    g.strokeStyle = "rgba(255,255,255,.14)"; g.lineWidth = 1.5; g.stroke();
    g.fillStyle = LINE_COLOR[lineOf(pos)] || "#4ade80"; g.fillText(pos, cx - bw / 2 + 11, cy + 86);
    g.fillStyle = "#f1f5f9"; g.fillText(ovr, cx - bw / 2 + 19 + pw, cy + 86);
  }
  g.drawImage(images.logo, 48, 1301, 122, 26);
  g.fillStyle = "#5f5f69"; g.font = `500 22px ${SANS}`; g.textAlign = "right";
  g.fillText("fclm.kr", 1032, 1322);
}

// 사진에만 푸른 암부와 분홍빛 하이라이트, 망점을 입힌다.
function y2kPortrait(img) {
  const cv = document.createElement("canvas");
  cv.width = cv.height = 256;
  const g = cv.getContext("2d");
  g.drawImage(img,0,0,256,256);
  const pixels = g.getImageData(0,0,256,256), data = pixels.data;
  for (let i=0; i<data.length; i+=4) {
    if (!data[i+3]) continue;
    const r = data[i], green = data[i+1], b = data[i+2];
    data[i] = 9 + 1.09*r - .09*green;
    data[i+1] = 10 + 1.09*green - .09*r;
    data[i+2] = 48 + .91*b + .045*r - .165*green;
  }
  g.putImageData(pixels,0,0);
  g.globalCompositeOperation = "source-atop";
  g.fillStyle = "#09013e24";
  for (let y=0; y<256; y+=3) for (let x=y%2*3; x<256; x+=6) g.fillRect(x,y,1.6,1.6);
  return cv;
}

// 원본 특성의 어두운 그림만 분리해 크롬 육각형 위에 찍는다.
function y2kTrait(img) {
  const cv = document.createElement("canvas");
  cv.width = cv.height = 112;
  const g = cv.getContext("2d");
  g.drawImage(img,11,11,90,90);
  const pixels = g.getImageData(0,0,112,112), data = pixels.data;
  for (let i=0; i<data.length; i+=4) {
    data[i+3] *= (185-data[i+1])/125;
    data[i] = 9; data[i+1] = 12; data[i+2] = 73;
  }
  g.putImageData(pixels,0,0);
  const hex = new Path2D("M56 5L100 30V82L56 107L12 82V30Z");
  const chrome = g.createLinearGradient(40,9,70,103);
  ["#719aff","#fff","#b6eaff","#899bfd","#fafaff","#ffcbfa","#6b89f8","#fff"].forEach((color,i) => chrome.addColorStop(i/7,color));
  g.globalCompositeOperation = "destination-over";
  g.fillStyle = chrome; g.fill(hex);
  g.globalCompositeOperation = "source-over";
  for (const [width,color] of [[8,"#070c46"],[5,"#fff"],[3,chrome]]) {
    g.lineWidth = width; g.strokeStyle = color; g.stroke(hex);
  }
  g.fillStyle = "#fff";
  g.fill(new Path2D("M90 2Q91 23 110 24Q91 25 90 46Q89 25 70 24Q89 23 90 2"));
  return cv;
}

// 제목 문구를 바꾸면 박혀 있는 "STARTING XI" 자리를 같은 분위기(파란 하프톤 배경 + 크롬 글자 + 궤도)로 다시 그린다
const Y2K_TITLE = "STARTING XI";
function drawY2KTitle(g, title) {
  const W = 1080, H = 272;
  const bg = g.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, "#0b1a8f"); bg.addColorStop(.45, "#2040d8"); bg.addColorStop(1, "#0a1470");
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  g.fillStyle = "#ffffff26";
  for (let y = 0, r = 0; y < H; y += 9, r++) for (let x = (r % 2) * 4.5; x < W; x += 9) {
    const k = Math.max(0, 1 - Math.hypot(x - W / 2, y - H / 2) / 620); // 가운데로 갈수록 작아지는 망점
    g.beginPath(); g.arc(x, y, 0.4 + 2 * (1 - k) * (1 - k), 0, 7); g.fill();
  }
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  g.fillStyle = "#fff";
  for (let i = 0; i < 60; i++) { g.globalAlpha = .25 + rnd() * .6; g.fillRect(rnd() * W, rnd() * H, 2, 2); }
  g.globalAlpha = 1;
  const star = (x, y, r) => g.fill(new Path2D(`M${x} ${y - r}Q${x} ${y} ${x + r} ${y}Q${x} ${y} ${x} ${y + r}Q${x} ${y} ${x - r} ${y}Q${x} ${y} ${x} ${y - r}`));
  // 궤도
  g.save(); g.translate(540, 140); g.rotate(-.12);
  const ring = g.createLinearGradient(-520, 0, 520, 0);
  ring.addColorStop(0, "#eef2ff"); ring.addColorStop(.5, "#8d9bd6"); ring.addColorStop(1, "#f3f6ff");
  g.strokeStyle = ring; g.lineWidth = 9; g.beginPath(); g.ellipse(0, 0, 520, 92, 0, 0, 7); g.stroke();
  g.restore();
  // 크롬 글자: 기울이고, 폭에 맞춰 글자 크기를 줄인다
  const text = title.toUpperCase();
  g.save();
  g.textAlign = "center"; g.textBaseline = "alphabetic";
  let size = 190; g.font = `${size}px PosterBlock, sans-serif`;
  const fit = 900 / Math.max(g.measureText(text).width, 1);
  if (fit < 1) { size = Math.floor(size * fit); g.font = `${size}px PosterBlock, sans-serif`; }
  const base = 140 + size * .36;
  g.translate(540, base); g.transform(1, 0, -0.22, 1, 0, 0);
  g.lineJoin = "round";
  g.strokeStyle = "#020a40"; g.lineWidth = 26; g.strokeText(text, 0, 0);
  g.strokeStyle = "#6c7fe6"; g.lineWidth = 15; g.strokeText(text, 0, 0);
  g.strokeStyle = "#f4f7ff"; g.lineWidth = 7; g.strokeText(text, 0, 0);
  const top = -size * .78, chrome = g.createLinearGradient(0, top, 0, 0);
  for (const [o, c] of [[0, "#ffffff"], [.38, "#cdd7ff"], [.5, "#5d6fc9"], [.53, "#eae2ff"], [.78, "#ffffff"], [1, "#c8a9ff"]]) chrome.addColorStop(o, c);
  g.fillStyle = chrome; g.fillText(text, 0, 0);
  g.restore();
  g.fillStyle = "#fff"; star(118, 62, 44); star(988, 52, 36); star(300, 232, 24); star(770, 188, 28); star(60, 192, 14);
  g.fillStyle = "#050619"; g.fillRect(0, H - 2, W, 2); // 아래 칸과 이어지는 경계
}

// 배경의 3·4·4칸을 공격 쪽부터 채운 뒤, 각 줄을 왼쪽부터 정렬한다.
function drawY2K(canvas, squad, images, {caption, y2kTitle}) {
  const g = canvas.getContext("2d");
  const lime = "#d2ff29", black = "#050619", white = "#f6fbff";
  const mono = 'bold 22px "Courier New", monospace';
  const text = (s, x, y, font, color, width) => {
    g.font = font; g.fillStyle = color; g.fillText(s, x, y, width);
  };
  g.save();
  g.textAlign = "left"; g.textBaseline = "alphabetic";
  if (images.y2k) { g.drawImage(images.y2k, 0, 0); if (y2kTitle.trim() && y2kTitle.trim().toUpperCase() !== Y2K_TITLE) drawY2KTitle(g, y2kTitle.trim()); }
  else {
    g.fillStyle = "#1125bd"; g.fillRect(0,0,1080,1350);
    text("STARTING XI", 24,218,"156px PosterBlock, sans-serif",white);
  }
  g.drawImage(images.logo, 26, 21, 142, 30);
  const players = squad.slots.filter(s => s.player).sort((a,b) => b.y - a.y || a.x - b.x);
  const {total_price, total_salary, salary_cap} = squad.totals;
  g.textAlign = "right";
  text(`VALUE [${total_price || "–"}]`, 812, 249, mono, white, 366);
  text(`SALARY [${total_salary ?? 0}/${salary_cap ?? "–"}]`, 1056, 249, mono, white);
  g.textAlign = "left";
  const rows = [[274,354,[305,412,305]], [633,274,[254,254,254,255]], [912,274,[254,254,254,255]]];
  for (const [y,h,widths] of rows) {
    const row = players.splice(0,widths.length).sort((a,b) => (a.code === 0) - (b.code === 0) || a.x - b.x);
    let x = 24;
    for (const [i,s] of row.entries()) {
      const w = widths[i], p = s.player, photo = images.players.get(s.index);
      g.save(); g.translate(x,y);
      g.beginPath(); g.rect(0,0,w,h); g.clip();
      const size = Math.round(h * .86), top = h-size+18;
      if (photo.portrait) {
        photo.y2k ??= y2kPortrait(photo.portrait);
        g.save();
        g.shadowColor = "#ff2ab7cc"; g.shadowOffsetX = -4;
        g.drawImage(photo.y2k,(w-size)/2,h-size,size,size);
        g.shadowColor = "#33faffcc"; g.shadowOffsetX = 4;
        g.drawImage(photo.y2k,(w-size)/2,h-size,size,size);
        g.restore();
      }
      const side = Math.round(h * .46), left = Math.round((w-side)/2);
      g.lineWidth = 5; g.strokeStyle = "#02032966";
      g.strokeRect(left,top,side,side);
      g.lineWidth = 3; g.strokeStyle = lime;
      g.strokeRect(left,top,side,side);
      g.fillStyle = lime;
      for (const dx of [0,side]) for (const dy of [0,side]) g.fillRect(left+dx-4,top+dy-4,8,8);
      const font = `800 ${y === 274 ? 32 : 27}px ${SANS}`;
      g.font = font;
      const icon = photo.season, iw = icon ? Math.min(44, 24*icon.width/icon.height) : 0;
      const pad = icon ? iw+6 : 0;
      const label = Math.min(w-16, Math.ceil(g.measureText(p.name).width)+18+pad);
      const lx = Math.min(left-2,w-8-label);
      g.fillRect(lx,top-37,label,38);
      if (icon) g.drawImage(icon,lx+8,top-30,iw,24);
      text(p.name,lx+9+pad,top-7,font,black,label-18-pad);
      const bx = Math.max(left,left+side-144), by = top+side+2;
      g.fillStyle = black; g.fillRect(bx,by,146,33);
      text(s.slot,bx+7,by+24,mono,white);
      text(p.final_ovr ?? p.ovr ?? "–",bx+57,by+24,mono,lime);
      if (p.grade) {
        let color = p.grade >= 8 ? "#ffcf42" : p.grade >= 5 ? "#c8d2e5" : white;
        if (p.grade >= 11) {
          color = g.createLinearGradient(bx+110,by+21,bx+135,by+10);
          color.addColorStop(0,"#58faff");
          color.addColorStop(.5,"#f8edff");
          color.addColorStop(1,"#ff83ec");
        }
        text("+"+p.grade,bx+(p.grade >= 10 ? 102 : 108),by+24,mono,color);
      }
      if (photo.traits.length) {
        photo.y2kTraits ??= photo.traits.map(y2kTrait);
        const badge = Math.min(70,(h-16)/photo.traits.length);
        g.save(); g.shadowColor = black; g.shadowOffsetY = 2; g.shadowBlur = 3;
        photo.y2kTraits.forEach((img,j) => g.drawImage(img,4,h-(j+1)*badge-6,badge,badge));
        g.restore();
      }
      if (y === 274 && i === 1) {
        // Pixel pointer at the selected frame.
        g.translate(left+side+24,top+side-14); g.scale(4,4);
        const arrow = new Path2D("M0 0V16H1V15H2V14H3V13H5V15H6V17H7V19H10V17H9V15H8V13H7V11H12V10H11V9H10V8H9V7H8V6H7V5H6V4H5V3H4V2H3V1H2V0Z");
        g.strokeStyle = black; g.lineWidth = 2; g.stroke(arrow);
        g.fillStyle = white; g.fill(arrow);
      }
      g.restore(); x += w+5;
    }
  }
  const name = caption.trim() || squad.team_colors_detail?.affiliation?.current?.name || "내 스쿼드";
  text("SQUAD",34,1238,mono,lime);
  text(name,32,1307,`900 56px ${SANS}`,white,370);
  text("FORMATION",434,1238,mono,lime);
  text(squad.formation,433,1308,"60px PosterBlock, sans-serif",white,178);
  text("OVR",644,1238,mono,lime);
  const avg = squad.totals.avg_ovr;
  text(avg == null ? "–" : Math.round(avg),643,1308,"60px PosterBlock, sans-serif",white);
  text("fclm.kr",967,1324,mono,white);
  g.globalAlpha = .64;
  g.fillStyle = g.createPattern(images.grain,"repeat");
  g.fillRect(0,0,1080,1350);
  g.globalAlpha = 1;
  g.fillStyle = "#04073718";
  for (let y=0;y<1350;y+=3) g.fillRect(0,y,1080,1);
  g.restore();
}

const pixelCache = new WeakMap();
const PIXEL_TITLE = "PIXEL XI";

// 배경 맨 아래 58행은 기본 타이틀이 없는 하늘이다. 글씨도 배경과 같은 해상도로 그린다.
function pixelHeader(field, title) {
  const cv = document.createElement("canvas");
  cv.width = 360; cv.height = 58;
  const g = cv.getContext("2d");
  g.drawImage(field,0,450,360,58,0,0,360,58);
  g.font = "700 36px Galmuri11, monospace";
  g.textAlign = "center"; g.lineJoin = "round";
  const m = g.measureText(title);
  const scale = Math.min(1,220/m.width);
  const baseline = (m.actualBoundingBoxAscent-m.actualBoundingBoxDescent)/2;
  g.translate(209,26);
  g.transform(1,0,-.22,1,0,0);
  g.scale(scale,Math.max(.52,scale));
  for (const [dy,width,color] of [[6,8,"#10143a"],[4,5,"#ed4c24"],[0,6,"#10143a"],[0,2,"#fff7d5"]]) {
    g.strokeStyle = color; g.lineWidth = width;
    g.strokeText(title,0,baseline+dy);
  }
  const fill = g.createLinearGradient(0,-16,0,16);
  fill.addColorStop(0,"#ffffe7"); fill.addColorStop(.5,"#ffdf2f"); fill.addColorStop(1,"#ff7621");
  g.fillStyle = fill; g.fillText(title,0,baseline);
  return cv;
}

// 원본 특성의 어두운 심볼만 추려 금색 도트 배지에 얹는다.
function pixelTrait(icon) {
  const cv = document.createElement("canvas");
  cv.width = cv.height = 35;
  const g = cv.getContext("2d");
  g.imageSmoothingQuality = "high";
  g.drawImage(icon,2,2,31,31);
  const {data} = g.getImageData(0,0,35,35);
  g.clearRect(0,0,35,35);
  for (let y=0;y<35;y++) for (let x=0;x<35;x++) {
    const dx = Math.abs(x-17), dy = Math.abs(y-17);
    const edge = Math.max(dx+2,dy+Math.floor(dx/2));
    if (edge>17) continue;
    const i = 4*(y*35+x);
    const tone = data[i+3]>120 ? data[i+1] : 255;
    g.fillStyle = edge>=16 ? "#090f2b" : tone<85 ? "#211832" :
      tone<116 ? "#654032" : tone<155 ? "#c48736" :
      edge>=14 ? (y<17 ? "#fffbb1" : "#d87a1c") :
      y<12 ? "#ffef88" : y<23 ? "#ffda43" : "#ffb630";
    g.fillRect(x,y,1,1);
  }
  return cv;
}

function drawPixel(canvas, squad, images, {pixelTitle, pixelName, pixelStyle}) {
  const g = canvas.getContext("2d");
  const ink = "#090f2b", gold = "#ffe147", white = "#fffeef", cyan = "#64f4ff";
  g.save(); g.scale(3,3); g.imageSmoothingEnabled = false;
  const box = (x,y,w,h,c) => { g.fillStyle = c; g.fillRect(x,y,w,h); };
  const label = (s,x,y,color,width,outline=false) => {
    g.font = "700 12px Galmuri11, monospace"; g.textAlign = "center";
    if (outline) { g.lineWidth = 2; g.strokeStyle = ink; g.strokeText(s,x,y,width); }
    g.fillStyle = color; g.fillText(s,x,y,width);
  };
  g.drawImage(images.pixelField,0,0,360,450,0,0,360,450);
  const title = pixelTitle.trim();
  if (title && title !== PIXEL_TITLE) g.drawImage(pixelHeader(images.pixelField,title),0,0);
  const name = pixelName.trim() || squad.team_colors_detail?.affiliation?.current?.name || "내 스쿼드";
  box(105,57,150,18,ink); box(105,58,150,1,cyan);
  label(name,180,72,white,144);
  // 빈 슬롯도 정렬에 포함해 일부 선수만 넣어도 포메이션을 유지한다.
  const slots = [...squad.slots].sort((a,b) => b.y-a.y);
  const rows = [...squad.formation.split("-").map(Number).filter(Boolean).reverse(),1];
  const step = 314/rows.length;
  rows.forEach((count,row) => {
    const line = slots.splice(0,count).sort((a,b) => a.x-b.x);
    const width = Math.min(108,Math.floor(350/count));
    const spacing = count === 2 ? Math.max(width,(line[1].x-line[0].x)*2.4) : width;
    const size = step < 60 || count === 5 ? 36 : 48;
    const y = Math.round(78 + step*(row+.5) - (size+14)/2);
    line.forEach((s,i) => {
      const p = s.player;
      if (!p) return;
      const x = Math.round(180 + (i-(count-1)/2)*spacing);
      const photo = images.players.get(s.index);
      if (photo.portrait && pixelStyle === "photo") {
        photo.pixelPhoto ??= pixelPhoto(photo.portrait,size);
        g.drawImage(photo.pixelPhoto,x-size/2,y);
      } else if (photo.portrait) {
        if (!pixelCache.has(photo.portrait)) {
          pixelCache.set(photo.portrait,pixelPortrait(photo.portrait,images.pixelCharacters,p.pid || p.sp_id % 1000000));
        }
        g.drawImage(pixelCache.get(photo.portrait),x-size/2,y,size,size);
      }
      const offset = Math.min(33,Math.floor(width/2)-11);
      label(s.slot,x-offset,y+14,gold,21,true);
      label(p.final_ovr ?? p.ovr ?? "–",x-offset,y+26,white,21,true);
      const iconSize = Math.min(count === 5 ? 20 : 23,Math.floor(size/(photo.traits.length || 1)));
      photo.traits.forEach((icon,j) => {
        if (!pixelCache.has(icon)) pixelCache.set(icon,pixelTrait(icon));
        g.drawImage(pixelCache.get(icon),x+offset-Math.floor(iconSize/2),y+size-4-(j+1)*iconSize,iconSize,iconSize);
      });
      const base = y+size-3, w = Math.min(Math.max(84,p.name.length*12+34),width-3), left = x-Math.floor(w/2);
      box(left+2,base+2,w,16,"#03483c"); box(left,base,w,16,ink);
      const season = photo.season ? 14 : 0;
      if (photo.season) {
        g.imageSmoothingEnabled = true;
        g.drawImage(photo.season,left+2,base+3,12,10);
        g.imageSmoothingEnabled = false;
      }
      const gradeW = p.grade ? (p.grade >= 10 ? 23 : 17) : 0;
      label(p.name,x+Math.round((season-gradeW)/2),base+13,white,w-season-gradeW-4);
      if (p.grade) label("+"+p.grade,left+w-Math.ceil(gradeW/2)-1,base+13,p.grade>=11?cyan:p.grade>=8?gold:"#d3defb",gradeW-1);
    });
  });
  label("PRESS START",302,372,gold,84,true);
  label("fclm.kr",54,381,cyan,64,true); // 배경에 박힌 FCLM 로고 바로 아래
  const t = squad.totals;
  for (const [head,value,x,w] of [["FORMATION",squad.formation,48,84],["OVR",t.avg_ovr == null ? "–" : Math.round(t.avg_ovr),115,42],
    ["SALARY",`${t.total_salary}/${t.salary_cap}`,185,84],["VALUE",t.total_price,294,116]]) {
    label(head,x,416,cyan,w); label(value,x,434,gold,w);
  }
  // CRT 주사선과 화면 가장자리의 감광.
  const shade = g.createRadialGradient(180,223,125,180,223,297);
  shade.addColorStop(0,"#09103000"); shade.addColorStop(1,"#03103454");
  box(0,0,360,450,shade);
  g.resetTransform();
  for (let y=2;y<1350;y+=3) box(0,y,1080,1,"#070b302b");
  g.restore();
}

// 아래 두 시안이 같이 쓰는 것: GK→DF→MF→FW 순서(같은 줄은 왼쪽부터), 아래쪽 수치 줄
const LINE_ORDER = { gk: 0, df: 1, mf: 2, fw: 3 };
const lineup = (squad, lineOf) => squad.slots.filter(s => s.player)
  .sort((a, b) => LINE_ORDER[lineOf(a.slot)] - LINE_ORDER[lineOf(b.slot)] || pct(a.x) - pct(b.x));
const ovrOf = (p) => p.final_ovr ?? p.ovr ?? "";
const statsOf = (squad) => {
  const t = squad.totals || {};
  return [["FORMATION", squad.formation], ["OVR", t.avg_ovr != null ? Math.round(t.avg_ovr) : "–"],
    ["SALARY", `${t.total_salary ?? 0}/${t.salary_cap ?? "–"}`], ["VALUE", t.filled ? t.total_price || "–" : "–"]];
};

// 띠 명단: 한 줄에 포지션 칸 + 큰 이름 + 얼굴 (cosmos "STARTING LINEUP" 소프트볼 포스터 참고)
function drawStrip(canvas, squad, images, {stripTitle, lineOf}) {
  const g = canvas.getContext("2d"), BLUE = "#1f3fd1", NAVY = "#0c1640";
  g.textBaseline = "alphabetic";
  g.fillStyle = "#e6ebf2"; g.fillRect(0, 0, 1080, 1350);
  g.drawImage(images.inkLogo, 56, 44, 122, 26);
  g.fillStyle = NAVY; g.font = `700 24px ${SANS}`; g.textAlign = "right"; g.fillText("fclm.kr", 1024, 66);
  g.textAlign = "center"; g.font = `800 26px ${SANS}`; g.letterSpacing = "10px"; g.fillText("STARTING", 545, 66); g.letterSpacing = "0px";
  tornPaper(g, 40, 88, 1000, 132, 5, BLUE);
  const title = (stripTitle.trim() || "LINEUP").toUpperCase();
  g.font = `118px PosterBlock, ${SANS}`;
  const k = Math.min(1, 900 / g.measureText(title).width);
  g.save(); g.translate(540, 204); g.scale(k, 1); g.fillStyle = "#fff"; g.fillText(title, 0, 0); g.restore();

  lineup(squad, lineOf).forEach((s, i) => {
    const p = s.player, y = 240 + i * 86, photo = images.players.get(s.index) || {};
    g.fillStyle = NAVY; g.fillRect(56, y + 6, 100, 74);
    g.fillStyle = "#fff"; g.font = `40px PosterBlock, ${SANS}`; g.textAlign = "center"; g.fillText(s.slot, 106, y + 59, 88);
    // 한글 굵은 글씨를 가로로 좁혀 응축체처럼 쓴다
    g.font = `900 66px ${SANS}`;
    const nk = Math.min(.84, 540 / g.measureText(p.name).width);
    g.save(); g.translate(176, y + 68); g.scale(nk, 1); g.textAlign = "left";
    g.lineJoin = "round"; g.lineWidth = 10; g.strokeStyle = "#fff"; g.strokeText(p.name, 0, 0);
    g.fillStyle = BLUE; g.fillText(p.name, 0, 0); g.restore();
    if (photo.season) g.drawImage(photo.season, 740, y + 30, 26 * photo.season.width / photo.season.height, 26);
    g.fillStyle = NAVY; g.font = `40px PosterBlock, ${SANS}`; g.textAlign = "right"; g.fillText(ovrOf(p), 836, y + 60);
    g.save(); g.beginPath(); g.rect(856, y + 6, 168, 74); g.fillStyle = "#c8d2e4"; g.fill(); g.clip();
    if (photo.portrait) g.drawImage(photo.portrait, 870, y - 2, 140, 140);
    g.restore();
  });

  g.fillStyle = NAVY; g.fillRect(56, 1206, 968, 3);
  statsOf(squad).forEach(([label, v], i) => {
    const x = 56 + i * 242;
    g.textAlign = "left"; g.fillStyle = "#5a6588"; g.font = `700 18px ${SANS}`; g.fillText(label, x, 1250);
    g.fillStyle = NAVY; g.font = `800 40px ${SANS}`; g.fillText(v, x, 1300, 226);
  });
}

// 설계도 전술판: 파란 바탕에 흰 선 경기장(가로), 위아래는 잔글씨 덩어리 (cosmos "starting xi" 파란 피치 포스터 참고)
const BP_BLUE = "#2b45f2";
function drawBlueprint(canvas, squad, images, {bpTitle, lineOf}) {
  const g = canvas.getContext("2d"), W = "#fff";
  g.textBaseline = "alphabetic";
  g.fillStyle = "#121216"; g.fillRect(0, 0, 1080, 1350);
  g.fillStyle = BP_BLUE; g.fillRect(36, 36, 1008, 1278);
  const players = lineup(squad, lineOf);
  const words = players.flatMap(s => [s.slot, s.player.name, s.player.season || "", String(ovrOf(s.player)), "—"]).filter(Boolean);
  // 단어를 돌려 가며 칸이 찰 때까지 채운다
  const block = (top, bottom, from) => {
    g.font = `500 15px ${SANS}`; g.textAlign = "left"; g.fillStyle = "#ffffffc4";
    let line = "", y = top, i = from;
    while (y <= bottom) {
      const next = line ? line + " " + words[i % words.length] : words[i % words.length];
      if (g.measureText(next).width > 928) { g.fillText(line, 76, y); line = ""; y += 21; continue; }
      line = next; i++;
    }
  };
  g.fillStyle = W; g.textAlign = "left"; g.font = `800 60px ${SANS}`;
  g.fillText(bpTitle.trim() || "STARTING XI", 76, 128, 928);
  block(172, 420, 0);

  // 경기장 105×68m를 928px 폭에 맞춘다 (1m ≈ 8.84px)
  const X = 76, Y = 452, PW = 928, PH = 601, m = PW / 105;
  g.strokeStyle = W; g.lineWidth = 2;
  g.strokeRect(X, Y, PW, PH);
  g.beginPath(); g.moveTo(X + PW / 2, Y); g.lineTo(X + PW / 2, Y + PH); g.stroke();
  g.beginPath(); g.arc(X + PW / 2, Y + PH / 2, 9.15 * m, 0, Math.PI * 2); g.stroke();
  for (const side of [0, 1]) {
    const edge = side ? X + PW : X, dir = side ? -1 : 1;
    g.strokeRect(edge, Y + PH / 2 - 20.15 * m, dir * 16.5 * m, 40.3 * m);
    g.strokeRect(edge, Y + PH / 2 - 9.15 * m, dir * 5.5 * m, 18.3 * m);
    g.beginPath(); g.arc(edge + dir * 11 * m, Y + PH / 2, 9.15 * m, side ? Math.PI * .7 : -Math.PI * .3, side ? Math.PI * 1.3 : Math.PI * .3); g.stroke();
  }
  // 기본 시안의 세로 좌표를 눕힌다: 골키퍼가 왼쪽, 공격이 오른쪽
  for (const s of players) {
    const cx = X + PW * (s.code === 0 ? 7 : 24 + pct(s.y) * .67) / 100;
    const cy = Y + PH * (6 + pct(s.x) * .88) / 100;
    // 글자 뒤를 바탕색으로 지워 경기장 선이 글자를 가로지르지 않게 한다
    const label = (str, y, font, color, max) => {
      g.font = font; const w = Math.min(max, g.measureText(str).width);
      g.fillStyle = BP_BLUE; g.fillRect(cx - w / 2 - 6, y - 19, w + 12, 25);
      g.fillStyle = color; g.fillText(str, cx, y, max);
    };
    g.textAlign = "center";
    label(`${s.slot} ${ovrOf(s.player)}`, cy - 16, `700 15px ${SANS}`, "#ffffffb0", 150);
    label(s.player.name, cy + 32, `700 21px ${SANS}`, W, 150);
    g.fillStyle = W; g.beginPath(); g.arc(cx, cy, 8, 0, Math.PI * 2); g.fill();
  }

  statsOf(squad).forEach(([label, v], i) => {
    const x = 76 + i * 236;
    g.textAlign = "left"; g.fillStyle = "#ffffffa0"; g.font = `700 15px ${SANS}`; g.fillText(label, x, 1104);
    g.fillStyle = W; g.font = `800 32px ${SANS}`; g.fillText(v, x, 1142, 220);
  });
  block(1178, 1240, 7);
  g.drawImage(images.logo, 76, 1258, 122, 26);
  g.fillStyle = W; g.font = `600 22px ${SANS}`; g.textAlign = "right"; g.fillText("fclm.kr", 1004, 1280);
}

const TEMPLATES = [
  { id: "basic", name: "기본", sample: "/static/poster/sample-basic.webp", draw: drawBasic },
  { id: "magazine", name: "매거진", sample: "/static/poster/sample-magazine.webp", draw: drawMagazine },
  { id: "y2k", name: "Y2K 페이스 체크", sample: "/static/poster/sample-y2k.webp", draw: drawY2K },
  { id: "pixel", name: "픽셀 XI", sample: "/static/poster/sample-pixel.webp", draw: drawPixel },
  { id: "strip", name: "띠 명단", sample: "/static/poster/sample-strip.webp", draw: drawStrip },
  { id: "blueprint", name: "설계도", sample: "/static/poster/sample-blueprint.webp", draw: drawBlueprint },
];
const PITCH_SWATCHES = ["#80232b", "#1f5f36", "#1d3461", "#26221f"];
const PAPER_SWATCHES = [PAPER, "#ffffff", "#d9d4c7", "#1c1a18"];
const ICON = {
  close: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  plus: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
};

// 사진 목록 (넥슨 "선수 사진 변경"처럼 기본 제공 1장 + 전체 사진 격자). 미니페이스온 단계의 오른쪽 칸에 그린다
async function renderFaceGallery(box, {player: p, chosen, seasons, el, onPick}) {
  const defaultFace = (c) => asset("playersAction", c.sp_id);
  chosen ||= defaultFace(p);
  const tile = (url, label, badge) => {
    const b = el("button", {type: "button", class: "sp-tile", title: label, ariaLabel: label},
      el("img", {src: direct(url), alt: "", loading: "lazy", onerror() { b.remove(); }}),
      badge ? el("img", {class: "sp-tile-badge", src: direct(asset("season", badge)), alt: "", onerror() { this.remove(); }}) : null,
      el("span", {class: "sp-tile-tip", text: label}));
    b.ariaPressed = String(url === chosen);
    b.onclick = () => { for (const t of box.querySelectorAll(".sp-tile")) t.ariaPressed = String(t === b); onPick(url); };
    return b;
  };
  const all = el("div", {class: "sp-grid"}, el("div", {class: "logo-loader sp-loader", ariaLabel: "사진 불러오는 중"})), count = el("span");
  box.replaceChildren(
    el("h3", {class: "sp-gallery-name", text: p.name}),
    el("h3", {text: "기본 제공 사진"}),
    el("div", {class: "sp-grid"}, tile(defaultFace(p), `${p.season || ""} ${p.name}`.trim(), seasonKey(p.season_img))),
    el("h3", {}, "전체 사진 ", count), all);
  const list = await seasons(p.sp_id).catch(() => []);
  if (!all.isConnected) return;
  const tiles = list.map((sc) => tile(defaultFace(sc), `${sc.season_full || sc.season || ""} ${p.name}`.trim(), seasonKey(sc.season_img)));
  tiles.push(tile(asset("players", p.pid || p.sp_id % 1000000), `기본 얼굴 ${p.name}`));
  all.replaceChildren(...tiles);
  count.textContent = `${tiles.length}장`;
}

export function openSquadPoster({snapshot, el, traitIcons, lineOf, evaluate, seasons: fetchSeasons}) {
  // 시즌 목록은 선수마다 한 번만 받고, 미니페이스온 화면을 열 때 11명 것을 미리 받아 둔다
  const seasonLists = new Map();
  const seasons = (id) => { if (!seasonLists.has(id)) seasonLists.set(id, fetchSeasons(id).catch(() => [])); return seasonLists.get(id); };
  const title = snapshot.title || "";
  const caption = title === "스쿼드메이커" ? "" : title;
  const opts = { title, caption, y2kTitle: Y2K_TITLE, pixelName: caption, pixelTitle: PIXEL_TITLE, pixelStyle: "character",
    run1: "Starting", run2: "XI", stripTitle: "LINEUP", bpTitle: "STARTING XI", pitch: PITCH_SWATCHES[0], paper: PAPER, lineOf };
  let tpl = null, squad, images, renderId = 0, dialog;
  const ready = () => images?.players.size && dialog?.open;
  function redraw() { if (ready() && tpl && !makingTimer) tpl.draw(canvas, squad, images, opts); }
  // 시안을 고르면 오브 + "스쿼드 포스터를 생성하고 있어요…"를 띄우고, 그림이 준비되면(최소 0.9초) 걷는다
  let makingTimer = 0, stopOrb = null, assetsFailed = false;
  function startMaking() {
    stopMaking(false);
    recordFeature("poster_start");
    stage.classList.add("is-making"); save.disabled = true;
    makingTimer = setTimeout(() => { makingTimer = -1; finishMaking(); }, 900);
    const orb = el("canvas", {ariaHidden: "true"});
    making.replaceChildren(orb, el("span", {class: "shimmer sp-making-text", text: "스쿼드 포스터를 생성하고 있어요…"}));
    stopOrb = mountOrb(orb, "connecting", 64);
  }
  function finishMaking() {
    if (makingTimer !== -1 || !ready() || !tpl) return;
    try {
      tpl.draw(canvas, squad, images, opts);
      stopMaking(true);
      recordFeature("poster_ready");
    } catch {
      renderFailed();
    }
  }
  function renderFailed() {
    if (makingTimer && dialog.open) recordFeature("poster_failed");
    stopMaking(false);
    status.textContent = "이미지를 불러오지 못했어요. 창을 닫고 다시 열어 주세요";
    if (!tpl) pick.append(status);
  }
  function stopMaking(done) {
    clearTimeout(makingTimer > 0 ? makingTimer : 0); makingTimer = 0;
    stopOrb?.(); stopOrb = null;
    stage.classList.remove("is-making"); making.replaceChildren();
    save.disabled = !(done && ready());
  }
  const iconBtn = (svg, label) => { const b = el("button", {type: "button", class: "sp-icon", ariaLabel: label}); b.innerHTML = svg; return b; };

  // 위: 단계 표시 + 안내 문구. 1 시안 → 2 미니페이스온 → 3 꾸미기·저장
  const close = iconBtn(ICON.close, "닫기");
  const steps = stepProgress(["시안 선택", "미니페이스온", "꾸미기·저장"]);
  const guide = el("p", {class: "sp-guide"});
  const GUIDES = ["어떤 디자인 시안으로 진행할까요?", "이미지에 들어갈 미니페이스온을 확정해 주세요", "제목과 색을 꾸미고 PNG로 저장하세요"];
  const show = (i) => { steps.go(i); guide.textContent = GUIDES[i]; };
  const prevBtn = () => { const b = el("button", {type: "button", class: "sp-save sp-prev", text: "이전"}); b.onclick = goBack; return b; };
  // 시안 목록
  // 시안 목록: 미리 만들어 둔 예시 그림 (내 스쿼드로는 시안을 고른 뒤에 그린다)
  const pick = el("div", {class: "sp-pick"}, ...TEMPLATES.map((t) => {
    const b = el("button", {type: "button", class: "sp-tpl"}, el("img", {src: t.sample, alt: "", width: 1080, height: 1350}), el("b", {text: t.name}));
    b.onclick = () => {
      const img = b.querySelector("img");
      if (snapshot.slots.every((x) => x.player)) return faces(t, img);
      askIncomplete(() => faces(t, img));
    };
    return b;
  }));
  // 꾸미기
  const canvas = el("canvas", {width: 1080, height: 1350, ariaLabel: "스쿼드 이미지 미리보기"});
  const input = (key, label, placeholder=label, maxLength=32) => {
    const i = el("input", {value: opts[key], maxLength, ariaLabel: label, placeholder});
    i.oninput = () => { opts[key] = i.value; redraw(); };
    return i;
  };
  function swatches(key, values, label) {
    const row = el("div", {class: "sp-swatches", role: "radiogroup", ariaLabel: label});
    const custom = el("input", {type: "color", value: opts[key], ariaLabel: `${label} 직접 고르기`});
    const customWrap = el("label", {class: "sp-sw sp-sw-custom"}, custom);
    customWrap.insertAdjacentHTML("beforeend", ICON.plus);
    const set = (v) => {
      opts[key] = v;
      for (const b of row.querySelectorAll("button")) b.setAttribute("aria-checked", String(b.dataset.v === v));
      const own = !values.includes(v);
      customWrap.classList.toggle("is-on", own);
      customWrap.style.background = own ? v : "";
      redraw();
    };
    for (const v of values) {
      const b = el("button", {type: "button", class: "sp-sw", role: "radio", ariaLabel: v});
      b.dataset.v = v; b.style.background = v; b.onclick = () => set(v);
      row.append(b);
    }
    custom.oninput = () => set(custom.value);
    row.append(customWrap);
    set(opts[key]);
    return row;
  }
  const sec = (title, ...kids) => el("section", {class: "sp-sec"}, el("h3", {text: title}), ...kids);
  const sub = (label, control) => el("label", {class: "sp-sub"}, el("span", {text: label}), control);
  const status = el("p", {class: "sp-status", role: "status"});
  const save = el("button", {type: "button", class: "sp-save", text: "PNG 저장", disabled: true});
  const sections = {
    basic: [sec("제목", input("title", "내 스쿼드"))],
    pixel: [
      sec("선수 스타일", rubberSegment({
        items: [{value: "character", label: "캐릭터형"}, {value: "photo", label: "실사형"}],
        value: opts.pixelStyle, ariaLabel: "선수 스타일",
        onChange: value => { opts.pixelStyle = value; redraw(); },
      })),
      sec("제목", input("pixelTitle", "제목", PIXEL_TITLE, 16)),
      sec("팀 이름", input("pixelName", "팀 이름", "팀컬러 이름")),
    ],
    y2k: [sec("제목", input("y2kTitle", "제목", Y2K_TITLE, 14)), sec("스쿼드명", input("caption", "팀컬러 이름"))],
    strip: [sec("제목", input("stripTitle", "제목", "LINEUP", 14))],
    blueprint: [sec("제목", input("bpTitle", "제목", "STARTING XI", 24))],
    magazine: [
      sec("제목", el("div", {class: "sp-pair"}, sub("굵게", input("run1", "Starting")), sub("기울임", input("run2", "XI")))),
      sec("색", sub("피치", swatches("pitch", PITCH_SWATCHES, "피치 색")), sub("종이", swatches("paper", PAPER_SWATCHES, "종이 색"))),
    ],
  };
  const fields = el("div", {class: "sp-fields"});
  const making = el("div", {class: "sp-making", role: "status"});
  const stage = el("div", {class: "sp-stage"}, canvas, making);
  const editView = el("div", {class: "sp-edit", hidden: true},
    stage,
    el("aside", {class: "sp-panel"}, fields, el("footer", {class: "sp-foot"}, prevBtn(), save)));

  // 1 시안 목록 → 2 미니페이스온 고르기(내 스쿼드가 포메이션대로 뜬다) → 3 꾸미기
  let chosen = null;
  const slotCards = new Map();
  const nextBtn = el("button", {type: "button", class: "sp-save", text: "다음"});
  const pitchEl = el("div", {class: "sp-faces-pitch"});
  const facePanel = el("div", {class: "sp-fields sp-face-panel"});
  const emptyPanel = () => facePanel.replaceChildren(el("p", {class: "sp-faces-hint", text: "경기장의 선수를 누르면 여기서 미니페이스온을 바꿀 수 있어요"}));
  const facesView = el("div", {class: "sp-edit sp-faces", hidden: true},
    el("div", {class: "sp-stage sp-faces-stage"}, pitchEl),
    el("aside", {class: "sp-panel"}, facePanel, el("footer", {class: "sp-foot"}, prevBtn(), nextBtn)));
  // 경기장 사진이 늦게 오면 FCLM 로고 로딩을 덮어 둔다 (0.3초 안에 다 오면 안 보인다)
  let pending = 0;
  function settle() {
    if (!this.dataset.wait) return;
    delete this.dataset.wait; pending--; pitchEl.classList.toggle("is-loading", pending > 0);
  }
  pitchEl.append(el("div", {class: "sp-pitch-loader"}, el("div", {class: "logo-loader", ariaLabel: "미니페이스온 불러오는 중"})));
  const faceUrl = (s) => picks.get(s.index) || asset("playersAction", s.player.sp_id);
  for (const s of snapshot.slots) {
    const [gk, x, y] = [s.code === 0, s.x ?? 50, s.y ?? 50];
    const img = el("img", {alt: "", onload: settle, onerror() { if (this.dataset.fb) return settle.call(this); this.dataset.fb = 1; this.src = direct(asset("players", s.player.pid || s.player.sp_id % 1000000)); }});
    const card = el("button", {type: "button", class: "sp-fc", style: `left:${6 + x * 0.88}%;top:${gk ? 90 : 76 - y * 0.67}%`, ariaLabel: `${s.slot} ${s.player?.name || "빈 자리"}`, disabled: !s.player},
      el("span", {class: "sp-fc-ph"}, s.player ? img : null), el("b", {text: s.player?.name || ""}), el("small", {text: s.slot}));
    if (s.player) for (const ev of ["pointerenter", "pointerdown", "focus"]) card.addEventListener(ev, () => prepGallery(s.player), {once: true});
    if (s.player) card.onclick = () => {
      for (const c of pitchEl.querySelectorAll(".sp-fc")) c.ariaPressed = String(c === card);
      renderFaceGallery(facePanel, {player: s.player, chosen: faceUrl(s), seasons, el,
        onPick: (url) => { picks.set(s.index, url); setFace(img, url); prepPortrait(url); }});
    };
    slotCards.set(s.index, img);
    pitchEl.append(card);
  }
  // 경기장 사진 11장과 시즌 목록: 창을 열자마자 받기 시작해, 시안을 고르는 동안 끝나게 한다
  function prepFaces() { for (const s of snapshot.slots) if (s.player) { setFace(slotCards.get(s.index), faceUrl(s)); seasons(s.player.sp_id); } }
  // 사진을 바꾸면 캔버스용(프록시)도 바로 받아 오려 둔다 — "다음"을 누를 때쯤 끝나 있게
  function prepPortrait(url) { load(url).then((img) => { if (img && !cutouts.has(img)) cutouts.set(img, cutout(img)); }); }
  // 선수에 올리거나 누르려는 순간 그 선수의 사진 목록(다른 시즌·기본 얼굴·시즌 배지)을 미리 받는다
  const warmed = [];
  function prepGallery(p) {
    seasons(p.sp_id).then((list) => {
      const urls = list.flatMap((sc) => [asset("playersAction", sc.sp_id), seasonKey(sc.season_img) && asset("season", seasonKey(sc.season_img))]);
      urls.push(asset("players", p.pid || p.sp_id % 1000000));
      for (const u of urls) if (u) { const i = new Image(); i.src = direct(u); warmed.push(i); } // 갤러리 칸과 같은 주소라 캐시를 그대로 쓴다
    });
  }
  function setFace(img, url) {
    const src = direct(url);
    if (img.getAttribute("src") === src) return;
    if (!img.dataset.wait) pending++;
    img.dataset.wait = 1; delete img.dataset.fb; img.src = src;
    setTimeout(() => pitchEl.classList.toggle("is-loading", pending > 0), 300);
  }
  // 고른 시안 그림이 경기장 자리로 커지며 바뀐다
  function faces(t, from) {
    chosen = t; pick.hidden = true; editView.hidden = true; facesView.hidden = false; show(1);
    prepFaces();
    if (!from) return;
    emptyPanel();
    const a = from.getBoundingClientRect(), b = pitchEl.getBoundingClientRect();
    if (!a.width || !b.width || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    pitchEl.animate([{transformOrigin: "0 0", transform: `translate(${a.left - b.left}px, ${a.top - b.top}px) scale(${a.width / b.width}, ${a.height / b.height})`, opacity: .4},
      {transformOrigin: "0 0", transform: "none", opacity: 1}], {duration: 520, easing: "cubic-bezier(.2, .8, .2, 1)"});
    facesView.querySelector(".sp-panel").animate([{transform: "translateX(24px)", opacity: 0}, {transform: "none", opacity: 1}],
      {duration: 360, delay: 220, easing: "cubic-bezier(.2, .8, .2, 1)", fill: "backwards"});
  }
  nextBtn.onclick = () => { facesView.hidden = true; edit(chosen); if (assetsFailed) renderFailed(); else refreshPhotos().catch(renderFailed); };
  function goBack() {
    stopMaking(false);
    if (tpl) { tpl = null; faces(chosen); return; }
    facesView.hidden = true; pick.hidden = false; show(0);
  }
  // 11명이 다 안 찼을 때 안내창 (스쿼드메이커 초기화 확인창과 같은 UI)
  const warnNo = el("button", {type: "button", class: "sm-confirm-no", text: "돌아갈게요"});
  const warnYes = el("button", {type: "button", class: "sm-confirm-yes", text: "그대로 진행할게요"});
  const warn = el("div", {class: "sm-confirm sm-confirm-left sp-warn", hidden: true},
    el("div", {class: "sm-confirm-box", role: "alertdialog", ariaLabel: "스쿼드 확인"},
      el("p", {class: "sm-confirm-title", text: "선수 11명이 다 채워지지 않았어요."}),
      el("p", {class: "sm-confirm-desc", text: "빈 자리는 이미지에 비어 있는 채로 나와요. 그대로 진행할까요?"}),
      el("div", {class: "sm-confirm-row"}, warnNo, warnYes)));
  let onWarnYes = null;
  const askIncomplete = (go) => { onWarnYes = go; warn.hidden = false; warnYes.focus(); };
  warnNo.onclick = () => { warn.hidden = true; };
  warnYes.onclick = () => { warn.hidden = true; onWarnYes?.(); };
  warn.addEventListener("pointerdown", (ev) => { if (ev.target === warn) warn.hidden = true; });
  warn.addEventListener("keydown", (ev) => { if (ev.key === "Escape") { ev.stopPropagation(); ev.preventDefault(); warn.hidden = true; } });
  dialog = el("dialog", {class: "sm-poster", ariaLabel: "스쿼드 이미지 저장"},
    el("header", {class: "sp-top sp-steps"}, steps.el, close), guide, pick, facesView, editView, warn);
  document.body.append(dialog); dialog.showModal();
  show(0);
  close.onclick = () => dialog.close();
  dialog.onclose = () => { stopMaking(false); dialog.remove(); };
  function edit(t) {
    tpl = t; pick.hidden = true; editView.hidden = false; show(2);
    fields.replaceChildren(...sections[t.id], status);
    startMaking();
  }

  const cutouts = new WeakMap();
  const cache = new Map(), picks = new Map();
  function load(url) {
    if (!cache.has(url)) cache.set(url, new Promise(resolve => {
      const img = new Image(); img.onload = () => resolve(img); img.onerror = () => resolve(null); img.src = url;
    }));
    return cache.get(url);
  }
  async function refreshPhotos() {
    if (!squad) return;
    const seq = ++renderId;
    save.disabled = true; status.textContent = "선수 사진 불러오는 중";
    const missing = [];
    const rows = await Promise.all(squad.slots.filter(s => s.player).map(async s => {
      const p = s.player, id = s.index;
      const basic = asset("players", p.pid || p.sp_id % 1000000);
      const preferred = picks.get(id) || asset("playersAction", p.sp_id);
      let portrait = await load(preferred);
      if (!portrait) {
        portrait = await load(basic) || await load(asset("playersAction", p.sp_id));
        missing.push(p.name + (portrait ? " 대체 사진" : " 사진 없음"));
      }
      const sKey = seasonKey(p.season_img);
      const icons = await Promise.all([
        sKey ? load(asset("season", sKey)) : null,
        ...(p.new_traits || []).filter(t => traitIcons[t]).map(t => load(asset("traits", traitIcons[t]))),
      ]);
      if ((sKey && !icons[0]) || icons.slice(1).some(i => !i)) missing.push(p.name + " 아이콘 누락");
      if (portrait && !cutouts.has(portrait)) cutouts.set(portrait, cutout(portrait));
      return [id, {portrait, face: cutouts.get(portrait), season: icons[0], traits: icons.slice(1).filter(Boolean)}];
    }));
    if (seq !== renderId || !dialog.open) return;
    images.players = new Map(rows);
    status.textContent = missing.join(", ");
    if (makingTimer) finishMaking(); else { redraw(); save.disabled = !tpl; }
  }
  save.onclick = () => canvas.toBlob(blob => {
    if (!blob) { status.textContent = "PNG 저장에 실패했어요"; return; }
    const names = { basic: opts.title, magazine: `${opts.run1} ${opts.run2}`, y2k: opts.y2kTitle.trim() || "Starting XI Y2K", pixel: opts.pixelTitle.trim() || PIXEL_TITLE,
      strip: opts.stripTitle.trim() || "LINEUP", blueprint: opts.bpTitle.trim() || "STARTING XI" };
    const name = names[tpl.id].trim() || "스쿼드";
    const a = el("a", {href: URL.createObjectURL(blob), download: name.replace(/[\\/:*?"<>|]/g, "_") + ".png"});
    a.click(); recordFeature("poster_download"); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }, "image/png");
  if (!snapshot.slots.some(s => s.player)) { pick.replaceChildren(el("p", {class: "sp-empty", text: "선발 선수를 먼저 배치해 주세요"})); return; }
  prepFaces();
  Promise.all([evaluate(), load("/static/poster/ink-field.png"), load("/static/fclm-logo.png"), load("/static/poster/grades.png"),
    load("/static/poster/print-grain.png"), load("/static/poster/starting-xi.webp"),
    load("/static/poster/pixel-field.webp"), load("/static/poster/pixel-characters.png"), document.fonts.load("700 12px Galmuri11","선수"),
    document.fonts.load("650 28px Hahmlet", "선수"), document.fonts.load("150px PosterBlock"), document.fonts.load("italic 500 150px PosterSerif")])
    .then(([result, pitch, logo, grades, grain, y2k, pixelField, pixelCharacters]) => {
      if (!dialog.open) return;
      if (!result?.totals || !pitch || !logo || !grades || !grain || !pixelField || !pixelCharacters) throw new Error();
      const inkLogo = document.createElement("canvas");
      inkLogo.width = logo.width; inkLogo.height = logo.height;
      const stamp = inkLogo.getContext("2d");
      stamp.drawImage(logo, 0, 0); stamp.globalCompositeOperation = "source-in";
      stamp.fillStyle = INK; stamp.fillRect(0, 0, logo.width, logo.height);
      squad = result; images = {pitch, logo, inkLogo, grain, grades, y2k, pixelField, pixelCharacters, players: new Map()};
      return refreshPhotos();
    }).catch(() => { assetsFailed = true; renderFailed(); });
}
