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

// 스쿼드메이커 급여 육각형 (web-ui.css .sal의 SVG와 같은 모양, 24×26 기준)
const HEX = [[12, 1.4], [22.2, 7.2], [22.2, 18.8], [12, 24.6], [1.8, 18.8], [1.8, 7.2]];
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// 선수마다 (cx, cy) 기준 상자(boxes)를 두고, 다른 선수 상자와 gap보다 가까우면 덜 겹친 축으로 반씩 밀어낸다.
// 그림에서만 옮긴다 (스쿼드 자체는 그대로). 끝까지 밀어도 겹침이 남으면 false
function spread(items, gap, keepIn) {
  for (let pass = 0; pass < 40; pass++) {
    let moved = false;
    for (let i = 0; i < items.length; i++) for (const b of items.slice(i + 1)) {
      const a = items[i];
      for (const [ax, ay, aw, ah] of a.boxes) for (const [bx, by, bw, bh] of b.boxes) {
        const dx = (b.cx + bx + bw / 2) - (a.cx + ax + aw / 2), dy = (b.cy + by + bh / 2) - (a.cy + ay + ah / 2);
        const ox = (aw + bw) / 2 + gap - Math.abs(dx), oy = (ah + bh) / 2 + gap - Math.abs(dy);
        if (ox <= .5 || oy <= .5) continue;
        moved = true;
        if (ox < oy) { const m = (Math.sign(dx) || 1) * ox / 2; a.cx -= m; b.cx += m; }
        else { const m = (Math.sign(dy) || 1) * oy / 2; a.cy -= m; b.cy += m; }
        keepIn(a); keepIn(b);
      }
    }
    if (!moved) return true;
  }
  return false;
}

function drawBasic(canvas, squad, images, {title, lineOf, formatPrice, formatValue}) {
  const g = canvas.getContext("2d");
  g.textBaseline = "alphabetic";
  g.fillStyle = "#101116"; g.fillRect(0, 0, 1080, 1350);
  g.textAlign = "left";
  g.fillStyle = "#ededef"; g.font = `700 52px ${SANS}`;
  g.fillText(title.trim() || "내 스쿼드", 56, 104, 968);
  const t = squad.totals || {}, teamColor = squad.team_colors_detail?.affiliation?.current?.name;
  g.fillStyle = "#8e8e98"; g.font = `500 26px ${SANS}`;
  g.fillText(`${squad.formation} · OVR ${t.avg_ovr != null ? Math.round(t.avg_ovr) : "–"} · 급여 ${t.total_salary ?? 0}/${t.salary_cap ?? "–"} · 스쿼드 가치 ${formatValue(t.total_price_bp)}${teamColor ? ` · 팀컬러 ${teamColor}` : ""}`, 56, 150, 968);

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

  // 카드마다 글자·배지 자리를 (cx, cy) 기준 상자로 재 두고, 다른 카드 상자와 겹치면 서로 조금씩 밀어낸다
  // (매거진 시안처럼 그림에서만 옮긴다. 스쿼드 자체는 그대로)
  const cards = squad.slots.filter((s) => s.player).map((slot) => {
    const p = slot.player, photo = images.players.get(slot.index) || {};
    const ovr = p.final_ovr ?? p.ovr, name = (p.name || "").trim().split(" ").pop(); // 경기장처럼 성만 ("안드리 셰우첸코" → "셰우첸코")
    const pos = slot.slot || "", price = formatPrice(p.price_bp); // 스쿼드메이커 "가격 표시"와 같은 만 단위
    const icon = photo.season, iw = icon ? 26 * icon.width / icon.height : 0;
    g.font = `600 26px ${SANS}`; const nw = Math.min(g.measureText(name).width, 180), rw = iw + (icon ? 6 : 0) + nw;
    g.font = `700 19px ${SANS}`; const pw = g.measureText(pos).width, bw = pw + g.measureText(price).width + 30;
    g.font = `900 26px ${SANS}`; const vw = ovr != null ? g.measureText(String(ovr)).width : 0;
    return {p, photo, ovr, name, pos, price, icon, iw, rw, pw, bw,
      cx: X + W * (6 + pct(slot.x) * .88) / 100,
      cy: Y + H * (slot.code === 0 ? 90 : 76 - pct(slot.y) * .67) / 100,
      boxes: [[-60, -80, 117, 106], [-26 - vw, -84, vw, 24], [-rw / 2, 30, rw, 28], [-bw / 2, 64, bw, 30]]};
  });
  spread(cards, 10, (c) => { c.cx = clamp(c.cx, X + W * .06, X + W * .94); c.cy = clamp(c.cy, Y + 84, Y + H - 94); });

  for (const {p, photo, ovr, name, pos, price, icon, iw, rw, pw, bw, cx, cy} of cards) {
    const fy = cy - 30;
    g.save(); g.beginPath(); g.arc(cx, fy, 50, 0, Math.PI * 2); g.fillStyle = "#24262d"; g.fill(); g.clip();
    if (photo.portrait) { const img = photo.portrait; g.drawImage(img, cx - 50, fy - 50, 100, 100 * img.height / img.width); }
    g.restore();
    // 스쿼드메이커 경기장 카드처럼: 왼쪽 아래 신규특성(위로 쌓음), 오른쪽 아래 강화, 그 위 급여, 왼쪽 위 OVR
    (photo.traits || []).forEach((img, i) => g.drawImage(img, cx - 60, fy + 15 - i * 43, 41, 41));
    if (p.grade) g.drawImage(images.grades, 0, (p.grade - 1) * 48, 72, 48, cx + 14, fy + 26, 42, 28);
    if (p.salary != null && p.salary !== "") {
      const sx = cx + 22, sy = p.grade ? fy - 19 : fy + 16;
      g.save(); g.translate(sx, sy); g.scale(35 / 24, 38 / 26);
      g.globalAlpha = .85; g.shadowColor = "rgba(0,0,0,.65)"; g.shadowBlur = 4; g.shadowOffsetY = 1;
      g.beginPath(); HEX.forEach(([hx, hy]) => g.lineTo(hx, hy)); g.closePath();
      const fill = g.createLinearGradient(0, 0, 0, 26); fill.addColorStop(0, "#283040"); fill.addColorStop(1, "#12161f");
      g.fillStyle = fill; g.fill();
      g.shadowColor = "transparent"; g.strokeStyle = "#dce1ec"; g.lineWidth = 1.7; g.lineJoin = "round"; g.stroke();
      g.restore();
      g.save(); g.shadowColor = "rgba(0,0,0,.85)"; g.shadowBlur = 3; g.shadowOffsetY = 1;
      g.fillStyle = "#e2e8f0"; g.font = `800 17px ${SANS}`; g.textAlign = "center";
      g.fillText(String(p.salary), sx + 17.5, sy + 25); g.restore();
    }
    if (ovr != null) {
      g.save(); g.shadowColor = "rgba(0,0,0,.9)"; g.shadowBlur = 4; g.shadowOffsetY = 1;
      g.fillStyle = "#fff"; g.font = `900 26px ${SANS}`; g.textAlign = "right"; g.textBaseline = "top";
      g.fillText(String(ovr), cx - 26, fy - 54); g.restore();
    }
    // 이름 줄: 시즌 아이콘 + 성 (가운데 정렬)
    let x = cx - rw / 2;
    if (icon) { g.drawImage(icon, x, cy + 30, iw, 26); x += iw + 6; }
    g.font = `600 26px ${SANS}`; g.fillStyle = "#f5f7f2"; g.textAlign = "left"; g.fillText(name, x, cy + 52, 180);
    // 포지션 · 가격 알약
    g.font = `700 19px ${SANS}`;
    g.beginPath(); g.roundRect(cx - bw / 2, cy + 64, bw, 30, 15);
    g.fillStyle = "rgba(16,17,22,.84)"; g.fill();
    g.strokeStyle = "rgba(255,255,255,.14)"; g.lineWidth = 1.5; g.stroke();
    g.fillStyle = LINE_COLOR[lineOf(pos)] || "#4ade80"; g.fillText(pos, cx - bw / 2 + 11, cy + 86);
    g.fillStyle = "#f1f5f9"; g.fillText(price, cx - bw / 2 + 19 + pw, cy + 86);
  }
  g.drawImage(images.logo, 48, 1301, 122, 26);
  g.fillStyle = "#5f5f69"; g.font = `500 22px ${SANS}`; g.textAlign = "right";
  g.fillText("fclm.kr", 1032, 1322);
}

// 카드 시안: 넥슨 스쿼드메이커 카드(시즌별 카드 틀 + 같은 자리의 OVR·포지션·급여·강화·이름)를
// 포메이션대로 놓고, 바탕은 COSMOS처럼 따뜻한 미색 종이 + 큰 검은 글자 + 알약 칩.
// 카드 안 좌표는 넥슨 .playerCardWrap(238×383) 단위 그대로다. 틀 그림(340×400)은 이 상자 기준 (-74.75, -36)에 387.5×455로 놓인다
const CARD_W = 238, CARD_H = 383;
const PAY_HEX = new Path2D("M17,33 L1,26 L1,8 L17,1 L33,8 L33,26 L17,33 Z"); // 넥슨 급여 육각형 34×34

function cardPhoto(img, fade) {
  // 넥슨처럼 사진 아래쪽 15%를 투명하게 (시즌 규칙에 fade가 있을 때만)
  const c = document.createElement("canvas");
  c.width = c.height = 180;
  const x = c.getContext("2d");
  x.drawImage(img, 0, 0, 180, 180);
  if (fade) {
    const m = x.createLinearGradient(0, 0, 0, 180); m.addColorStop(.85, "#000"); m.addColorStop(1, "transparent");
    x.globalCompositeOperation = "destination-in"; x.fillStyle = m; x.fillRect(0, 0, 180, 180);
  }
  return c;
}

// 넥슨처럼 이름 전체를 쓰되, 칸보다 길면 80%까지 가로로 누르고 그래도 넘치면 "…"로 줄인다 (fillText의 maxWidth가 누른다)
function fitName(g, name, room) {
  if (g.measureText(name).width <= room / .8) return name;
  while (name.length > 1 && g.measureText(name + "…").width > room / .8) name = name.slice(0, -1);
  return name + "…";
}

// 항공 사진 같은 잔디: 깎은 줄무늬 + 잔디결 + 가장자리 어둡게. 고정 시드라 다시 그려도 같다 (한 번 만들어 둔다)
let grassCache;
function grassTexture(w, h) {
  if (grassCache?.width === w && grassCache.height === h) return grassCache;
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const x = c.getContext("2d");
  const base = x.createLinearGradient(0, 0, 0, h); base.addColorStop(0, "#3a6a30"); base.addColorStop(1, "#30592a");
  x.fillStyle = base; x.fillRect(0, 0, w, h);
  for (let i = 0; i < 12; i += 2) { x.fillStyle = "rgba(255,255,255,.055)"; x.fillRect(0, h * i / 12, w, h / 12); }
  let seed = 7;
  const rnd = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296);
  x.lineWidth = 1;
  for (let i = 0; i < 26000; i++) {
    const px = rnd() * w, py = rnd() * h, len = 2 + rnd() * 4, tilt = (rnd() - .5) * 1.5;
    x.strokeStyle = rnd() < .5 ? "rgba(255,255,240,.06)" : "rgba(0,20,0,.09)";
    x.beginPath(); x.moveTo(px, py); x.lineTo(px + tilt, py - len); x.stroke();
  }
  const v = x.createRadialGradient(w / 2, h * .45, h * .25, w / 2, h / 2, h * .8);
  v.addColorStop(0, "rgba(0,0,0,0)"); v.addColorStop(1, "rgba(0,0,0,.38)");
  x.fillStyle = v; x.fillRect(0, 0, w, h);
  return (grassCache = c);
}

// 세로 경기장 선 (위가 공격 방향). 실제 규격 비율: 페널티 박스 폭 59%·깊이 16%, 골 에어리어 27%·5%, 센터서클 반지름은 폭의 13%
function pitchLines(g, x, y, w, h) {
  const cx = x + w / 2, r = w * .13;
  g.strokeStyle = "rgba(255,255,255,.86)"; g.fillStyle = "rgba(255,255,255,.86)"; g.lineWidth = 3;
  g.strokeRect(x, y, w, h);
  g.beginPath(); g.moveTo(x, y + h / 2); g.lineTo(x + w, y + h / 2); g.stroke();
  g.beginPath(); g.arc(cx, y + h / 2, r, 0, Math.PI * 2); g.stroke();
  g.beginPath(); g.arc(cx, y + h / 2, 5, 0, Math.PI * 2); g.fill();
  for (const [gy, dir] of [[y, 1], [y + h, -1]]) {
    const bd = h * .157, gd = h * .052, spot = gy + dir * h * .105;
    g.strokeRect(cx - w * .296, Math.min(gy, gy + dir * bd), w * .592, bd);
    g.strokeRect(cx - w * .135, Math.min(gy, gy + dir * gd), w * .27, gd);
    g.beginPath(); g.arc(cx, spot, 4, 0, Math.PI * 2); g.fill();
    // 페널티 아크: 박스 밖으로 나온 부분만
    const out = Math.acos(Math.min(1, (bd - h * .105) / r));
    g.beginPath(); g.arc(cx, spot, r, dir > 0 ? Math.PI / 2 - out : -Math.PI / 2 - out, dir > 0 ? Math.PI / 2 + out : -Math.PI / 2 + out); g.stroke();
  }
  for (const [ax, ay, a0] of [[x, y, 0], [x + w, y, Math.PI / 2], [x + w, y + h, Math.PI], [x, y + h, Math.PI * 1.5]]) {
    g.beginPath(); g.arc(ax, ay, 12, a0, a0 + Math.PI / 2); g.stroke();
  }
}
// 카드 시안의 머리 네 가지. y 0~226 안에서만 그린다. 포메이션이 주인공이고 전체 평균 OVR은 쓰지 않는다
const INKC = "#121212", MUTED = "#8b877f";
const sans = (n, w = 800) => `${w} ${n}px ${SANS}`, block = (n) => `${n}px PosterBlock, sans-serif`;
// 폭(room)을 넘으면 글자를 40%까지 줄이고, 그래도 넘치면 눌러 쓴다. 그려진 폭을 돌려준다
function put(g, s, x, y, room, size, {font = sans, fill = INKC, align = "left"} = {}) {
  g.font = font(size);
  g.font = font(Math.floor(clamp(size * room / g.measureText(s).width, size * .4, size)));
  g.fillStyle = fill; g.textAlign = align; g.fillText(s, x, y, room); g.textAlign = "left";
  return Math.min(g.measureText(s).width, room);
}
const cap = (g, s, x, y, fill = MUTED) => { g.font = sans(17, 600); g.fillStyle = fill; g.fillText(s, x, y); };
// 탑승권 바코드: 진짜 Code 39로 적은 FCLM.KR (굵은 칸 5px, 가는 칸 2px)
const CODE39 = {"*": "nwnnwnwnn", F: "nnwnwwnnn", C: "wnwnnwnnn", L: "nnwnnnnww", M: "wnwnnnnwn", ".": "wwnnnnwnn", K: "wnnnnnnww", R: "wnnnnnwwn"};
const CARD_HEADS = {
  ticket(g, d) {
    const x = 40, y = 34, w = 1000, h = 172, cut = 690, POINT = "#ff4b1f";
    const paper = new Path2D(); paper.roundRect(x, y, w, h, 14);
    g.save(); g.shadowColor = "rgba(60,50,30,.16)"; g.shadowBlur = 18; g.shadowOffsetY = 5; g.fillStyle = "#fffefb"; g.fill(paper); g.restore();
    g.save(); g.clip(paper); g.fillStyle = POINT; g.fillRect(x, y, 14, h); g.restore();
    g.fillStyle = d.bg; for (const cy of [y, y + h]) { g.beginPath(); g.arc(cut, cy, 13, 0, 7); g.fill(); }
    g.save(); g.strokeStyle = "#cfcac0"; g.lineWidth = 2; g.setLineDash([3, 8]); g.beginPath(); g.moveTo(cut, y + 22); g.lineTo(cut, y + h - 20); g.stroke(); g.restore();
    put(g, d.title, 78, 94, 584, 50);
    let fx = 78;
    for (const [label, v] of d.fields) { cap(g, label, fx, 138); fx += Math.max(put(g, v, fx, 178, 664 - fx, 32), 66) + 44; }
    cap(g, "포메이션", 720, 64);
    put(g, d.formation, 718, 156, 290, 90, {font: block, fill: POINT});
    let bx = 719; g.fillStyle = INKC;
    for (const c of "*FCLM.KR*") [...CODE39[c] + "n"].forEach((n, i) => { const bw = n === "w" ? 5 : 2; if (i % 2 === 0) g.fillRect(bx, 170, bw, 22); bx += bw; });
  },
  type(g, d) {
    const x = 50 + put(g, d.formation, 50, 202, 600, 178, {font: block, fill: d.ink}) + 40, room = 1028 - x;
    put(g, d.title, x, 84, room, 50, {fill: d.ink});
    g.fillStyle = d.ink; g.fillRect(x, 104, room, 2.5);
    d.fields.forEach(([label, v], i) => { cap(g, label, x, 136 + i * 33, d.muted); put(g, v, 1028, 137 + i * 33, room - 90, 25, {fill: d.ink, align: "right"}); });
  },
  label(g, d) {
    const x = 40, y = 34, w = 1000, h = 172, a = x + 400, b = a + 370; // 제목·팀컬러 | 포메이션(색을 뒤집은 칸) | 급여·구단가치
    g.fillStyle = d.ink; g.fillRect(a, y, b - a, h);
    g.strokeStyle = d.ink; g.lineWidth = 3; g.strokeRect(x + 1.5, y + 1.5, w - 3, h - 3);
    g.beginPath(); g.moveTo(x, y + 104); g.lineTo(a, y + 104); g.moveTo(b, y + 86); g.lineTo(x + w, y + 86); g.stroke();
    put(g, d.title, x + 20, y + 71, 360, 52, {fill: d.ink});
    cap(g, "팀컬러", x + 20, y + 145, d.ink); put(g, d.teamColor || "없음", x + 82, y + 149, 300, 30, {fill: d.ink});
    // 포메이션 점: 아래가 골키퍼, 위가 공격
    const rows = [1, ...d.formation.split("-").map(Number)];
    g.fillStyle = d.bg;
    rows.forEach((n, i) => { for (let j = 0; j < n; j++) { g.beginPath(); g.arc(a + 72 + (j - (n - 1) / 2) * 24, y + h - 26 - (h - 52) * i / (rows.length - 1), 6, 0, 7); g.fill(); } });
    cap(g, "포메이션", a + 140, y + 34, d.bg);
    put(g, d.formation, a + 138, y + 146, 214, 100, {font: block, fill: d.bg});
    cap(g, "급여", b + 18, y + 31, d.ink); put(g, d.pay, x + w - 18, y + 32, 140, 23, {fill: d.ink, align: "right"});
    g.lineWidth = 2; g.strokeRect(b + 19, y + 47, 192, 22); g.fillStyle = d.ink; g.fillRect(b + 23, y + 51, 184 * d.payRatio, 14);
    cap(g, "구단가치", b + 18, y + 114, d.ink); put(g, d.value, b + 18, y + 153, 196, 35, {fill: d.ink});
  },
  timing(g, d) {
    const x = 40, y = 34, w = 1000, h = 172, DIM = "#8c8c94", cut = 690;
    g.beginPath(); g.roundRect(x, y, w, h, 16); g.fillStyle = "#0d0d0f"; g.fill();
    if (d.ink !== INKC) { g.strokeStyle = "rgba(255,255,255,.2)"; g.lineWidth = 2; g.stroke(); } // 어두운 배경에서 판이 묻히지 않게
    put(g, d.title, 68, 88, 590, 44, {fill: "#fff"});
    // 라인별 OVR = 구간 기록: 가장 높은 라인은 보라, 가장 낮은 라인은 노랑, 나머지는 초록
    const line = Object.entries(d.line), all = line.map(([, v]) => v), max = Math.max(...all), min = Math.min(...all);
    line.forEach(([k, v], i) => {
      const lx = 68 + i * 76, fill = v === max ? "#c77dff" : v === min ? "#ffd60a" : "#3ddc84";
      cap(g, k, lx, 130, DIM); put(g, String(v), lx, 172, 62, 38, {font: block, fill}); g.fillRect(lx, 181, 62, 5);
    });
    d.fields.forEach(([label, v], i) => { cap(g, label, 392, 130 + i * 28, DIM); put(g, v, 662, 131 + i * 28, 192, 21, {fill: "#fff", align: "right"}); });
    g.fillStyle = "#2b2b30"; g.fillRect(cut, y + 24, 2, h - 48);
    cap(g, "포메이션", 720, 68, DIM); put(g, d.formation, 718, 184, 292, 118, {font: block, fill: "#fff"});
  },
};

function drawCards(canvas, squad, images, {title, cardHead, cardBg, formatPrice, formatValue}) {
  const g = canvas.getContext("2d");
  g.textBaseline = "alphabetic"; g.textAlign = "left";
  const light = luminance(cardBg) > .28, ink = light ? INKC : "#fff", muted = light ? "rgba(18,18,18,.55)" : "rgba(255,255,255,.65)";
  g.fillStyle = cardBg; g.fillRect(0, 0, 1080, 1350);
  const t = squad.totals || {}, pay = `${t.total_salary ?? 0}/${t.salary_cap ?? "–"}`, value = formatValue(t.total_price_bp);
  const teamColor = squad.team_colors_detail?.affiliation?.current?.name;
  CARD_HEADS[cardHead](g, {bg: cardBg, ink, muted, title: title.trim() || "내 스쿼드", formation: squad.formation, pay, value, teamColor, line: t.line_ovr || {},
    payRatio: t.salary_cap ? Math.min(1, t.total_salary / t.salary_cap) : 0,
    fields: [["급여", pay], ["구단가치", value], teamColor && ["팀컬러", teamColor]].filter(Boolean)});

  // 경기장: COSMOS의 항공 사진 같은 잔디 판 (깎은 줄무늬·잔디결·가장자리 어둡게) + 또렷한 흰 선
  const X = 40, Y = 226, W = 1000, H = 1044;
  g.save(); g.beginPath(); g.roundRect(X, Y, W, H, 28); g.clip();
  g.drawImage(grassTexture(W, H), X, Y);
  pitchLines(g, X + 30, Y + 30, W - 60, H - 60);
  g.restore();

  // 카드는 스쿼드메이커 경기장과 같은 좌표에 작게 둔다. 겹치면 조금만 밀고, 그래도 안 되면 카드를 줄인다
  const PILL = 30, players = squad.slots.filter((sl) => sl.player);
  let cards, k;
  for (k = .52; ; k -= .02) {
    const w = CARD_W * k, h = CARD_H * k;
    const keep = (c) => { c.cx = clamp(c.cx, X + w / 2 + 14, X + W - w / 2 - 14); c.cy = clamp(c.cy, Y + h / 2 + 14, Y + H - h / 2 - PILL - 10); };
    cards = players.map((slot) => {
      const c = {slot, cx: X + W * (6 + pct(slot.x) * .88) / 100, cy: Y + H * (slot.code === 0 ? 90 : 76 - pct(slot.y) * .67) / 100,
        boxes: [[-w / 2 - 8 * k, -h / 2, w + 16 * k, h - 4 + PILL]]};
      keep(c); c.home = [c.cx, c.cy];
      return c;
    });
    // 제자리에서 조금만 움직이고, 원래 위·아래로 떨어져 있던 선수끼리는 위아래 순서가 그대로 보여야 한다
    const fits = spread(cards, 6, keep) && cards.every((a) => Math.abs(a.cy - a.home[1]) < h * .35 && Math.abs(a.cx - a.home[0]) < w * .7
      && cards.every((b) => b.home[1] - a.home[1] <= h * .5 || b.cy - a.cy >= h * .5));
    if (fits || k <= .38) break;
  }
  cards.sort((a, b) => a.cy - b.cy); // 넥슨처럼 아래 줄 카드가 위에 온다

  for (const {slot, cx, cy} of cards) {
    const p = slot.player, photo = images.players.get(slot.index) || {};
    const c = images.cardColors[seasonKey(p.season_img)?.toLowerCase()] || {};
    const bx = cx - CARD_W * k / 2, by = cy - CARD_H * k / 2;
    g.save(); g.translate(bx, by); g.scale(k, k);
    g.shadowColor = "rgba(0,0,0,.45)"; g.shadowBlur = 16; g.shadowOffsetX = 10; g.shadowOffsetY = 16; // 항공 사진처럼 비스듬한 그림자
    if (photo.frame) g.drawImage(photo.frame, -74.75, -36, 387.5, 455);
    else { g.beginPath(); g.roundRect(0, 0, CARD_W, CARD_H, 18); g.fillStyle = "#2b2b2f"; g.fill(); }
    g.shadowColor = "transparent";
    // 사진: 오른쪽 위 215×274 칸 안, 오른쪽 아래에 180×180
    if (photo.portrait) {
      g.save(); g.beginPath(); g.rect(23, 0, 215, 274); g.clip();
      g.drawImage(cardPhoto(photo.portrait, c.fade), 58, 94, 180, 180); g.restore();
    }
    g.textAlign = "center"; g.textBaseline = "middle";
    const ovr = p.final_ovr ?? p.ovr;
    // 넥슨 글꼴(FCOAllSans)은 좁아서, 같은 65칸에 들어가게 가로로 눌러 쓴다
    g.fillStyle = c.ovr || "#fff"; g.font = `700 40px ${SANS}`; g.fillText(ovr ?? "–", 37.5, 74, 58);
    g.fillStyle = c.pos || "#fff"; g.font = `600 27px ${SANS}`; g.fillText(slot.slot || "", 37.5, 111, 58);
    if (p.salary != null && p.salary !== "") {
      g.save(); g.translate(20.5, 131);
      if (c.hexFill) { g.fillStyle = c.hexFill; g.fill(PAY_HEX); }
      g.strokeStyle = c.hex || "#fff"; g.lineWidth = 2; g.stroke(PAY_HEX); g.restore();
      g.fillStyle = c.pay || "#fff"; g.font = `800 20px ${SANS}`; g.fillText(String(p.salary), 37.5, 149, 28);
    }
    if (p.grade) g.drawImage(images.grades, 0, (p.grade - 1) * 48, 72, 48, 11, 238, 54, 36);
    // 이름 줄: 시즌 아이콘 + 이름 전체(넥슨처럼)
    g.font = `600 26px ${SANS}`;
    const icon = photo.season, iw = icon ? 26 * icon.width / icon.height : 0, room = CARD_W - 20 - iw - 5;
    const name = fitName(g, (p.name || "").trim(), room);
    const nw = Math.min(g.measureText(name).width, room), rw = iw + (icon ? 5 : 0) + nw;
    let nx = CARD_W / 2 - rw / 2;
    if (icon) { g.drawImage(icon, nx, 287, iw, 26); nx += iw + 5; }
    g.textAlign = "left"; g.fillStyle = c.name || "#fff"; g.fillText(name, nx, 301, nw);
    // 신규특성: 강화단계와 같은 높이의 오른쪽 끝, 카드 테두리에 살짝 걸친 배지처럼 (카드마다 많아야 1개)
    g.shadowColor = "rgba(0,0,0,.95)"; g.shadowBlur = 7; g.shadowOffsetX = 0; g.shadowOffsetY = 1;
    (photo.traits || []).forEach((img, i) => g.drawImage(img, 182, 217 - i * 74, 72, 72));
    g.restore();
    // 가격: 카드 틀 아래 장식에 걸친 검은 알약 (넥슨 가격판 자리)
    const price = formatPrice(p.price_bp);
    const label = price === "–" ? "시세 없음" : `${price} BP`;
    g.font = `600 15px ${SANS}`; g.textAlign = "center"; g.textBaseline = "middle";
    const pw = Math.min(g.measureText(label).width + 28, CARD_W * k + 24);
    g.beginPath(); g.roundRect(cx - pw / 2, by + CARD_H * k - 4, pw, PILL, PILL / 2);
    g.fillStyle = "rgba(12,12,12,.86)"; g.fill();
    g.fillStyle = "#fff"; g.fillText(label, cx, by + CARD_H * k - 4 + PILL / 2 + 1, pw - 20);
    g.textAlign = "left"; g.textBaseline = "alphabetic";
  }
  g.drawImage(light ? images.inkLogo : images.logo, 52, 1294, 122, 26);
  g.fillStyle = muted; g.font = `500 22px ${SANS}`; g.textAlign = "right";
  g.fillText("fclm.kr", 1028, 1316);
  g.textAlign = "left";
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

// 수묵화: 오래된 종이 위에 붓으로 그은 경기장, 붉은 해, 매화 가지. 선수는 먹색 사진으로 포메이션대로 서고
// 강화는 낙관, 포지션은 먹 글씨, 시즌·신규특성은 먹 도장. 아래 제발(題跋)에 팀컬러·포메이션·구단가치
const INK_SERIF = '"Song Myung", Hahmlet, serif';
const SEAL = "#b0301f";
const ovrOf = (p) => p.final_ovr ?? p.ovr ?? "";
const seeded = (seed) => () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296);

// 사진을 먹그림으로: 잔무늬는 뭉개 농담 네 단계로 나누고, 윤곽과 경계는 먹선으로 그린다.
// 밝은 곳은 종이색이라 뒤의 선을 가리고, 아래와 양옆은 안개처럼 사라진다
function inkPortrait(img) {
  const S = 200, cv = document.createElement("canvas");
  cv.width = cv.height = S;
  const g = cv.getContext("2d");
  // 반 크기로 줄였다 키워 유니폼 무늬 같은 잔디테일을 지운다
  const half = document.createElement("canvas"); half.width = half.height = S / 2;
  half.getContext("2d").drawImage(img, 0, 0, S / 2, S / 2);
  g.imageSmoothingQuality = "high"; g.drawImage(half, 0, 0, S, S);
  const px = g.getImageData(0, 0, S, S), d = px.data, L = new Float32Array(S * S), A = new Float32Array(S * S);
  for (let i = 0; i < S * S; i++) { L[i] = (.3 * d[i * 4] + .59 * d[i * 4 + 1] + .11 * d[i * 4 + 2]) / 255; A[i] = d[i * 4 + 3] / 255; }
  const sob = (F, i) => {
    const x = i % S, y = (i / S) | 0;
    if (!x || !y || x === S - 1 || y === S - 1) return 0;
    const f = (dx, dy) => F[i + dx + dy * S];
    const gx = f(1, -1) + 2 * f(1, 0) + f(1, 1) - f(-1, -1) - 2 * f(-1, 0) - f(-1, 1);
    const gy = f(-1, 1) + 2 * f(0, 1) + f(1, 1) - f(-1, -1) - 2 * f(0, -1) - f(1, -1);
    return Math.hypot(gx, gy);
  };
  const step = (v, a, b) => Math.max(0, Math.min(1, (v - a) / (b - a)));
  for (let i = 0; i < S * S; i++) {
    const x = i % S, y = (i / S) | 0;
    // 농담 네 단계 (경계는 살짝 번지게)
    let t = .12 + .3 * step(L[i], .2, .26) + .28 * step(L[i], .42, .48) + .27 * step(L[i], .64, .7);
    // 밝기 경계와 실루엣 윤곽은 먹선
    t = Math.min(t, 1 - Math.min(.85, Math.max(0, sob(L, i) - .35) * 1.4), 1 - Math.min(.9, sob(A, i) * .9));
    d[i * 4] = 36 + t * 186; d[i * 4 + 1] = 29 + t * 168; d[i * 4 + 2] = 24 + t * 118;
    const side = Math.min(1, x / 36, (S - 1 - x) / 36), bottom = Math.min(1, (S - y) / 80);
    d[i * 4 + 3] = 255 * A[i] * side * bottom;
  }
  g.putImageData(px, 0, 0);
  return cv;
}

// 손으로 칠한 질감 재료: 고운 입자(반복 무늬), 번진 얼룩(작은 무작위 격자를 크게 늘림), 마른 붓
function grainTile(rnd) {
  const cv = document.createElement("canvas"); cv.width = cv.height = 256;
  const c = cv.getContext("2d"), px = c.createImageData(256, 256);
  for (let i = 3; i < px.data.length; i += 4) px.data[i] = rnd() ** 2.4 * 255;
  c.putImageData(px, 0, 0);
  // 두 배로 늘려 알갱이를 뭉개면 화면 잡음이 아니라 종이 섬유처럼 보인다
  const soft = document.createElement("canvas"); soft.width = soft.height = 512;
  const sc = soft.getContext("2d"); sc.imageSmoothingQuality = "high"; sc.drawImage(cv, 0, 0, 512, 512);
  return soft;
}
function blotches(rnd, w, h) {
  const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
  const c = cv.getContext("2d"), px = c.createImageData(w, h);
  for (let i = 3; i < px.data.length; i += 4) px.data[i] = rnd() * 255;
  c.putImageData(px, 0, 0);
  return cv;
}
// 따로 그린 먹 층에서 얼룩과 입자만큼 먹을 걷어 낸 뒤 곱하기로 얹는다: 고르지 않은 번짐과 종이 결이 생긴다
function inkWash(g, rnd, grain, paint, blot = .55, dry = .4, bleed = 0) {
  const cv = document.createElement("canvas"); cv.width = 1080; cv.height = 1350;
  const c = cv.getContext("2d");
  paint(c);
  c.globalCompositeOperation = "destination-out"; c.imageSmoothingQuality = "high";
  c.globalAlpha = blot; c.drawImage(blotches(rnd, 16, 20), 0, 0, 1080, 1350);
  c.globalAlpha = blot * .6; c.drawImage(blotches(rnd, 70, 88), 0, 0, 1080, 1350);
  c.globalAlpha = dry; c.fillStyle = c.createPattern(grain, "repeat"); c.fillRect(0, 0, 1080, 1350);
  // bleed: 먹이 종이에 스며 획 둘레가 번진다
  g.save(); g.globalCompositeOperation = "multiply";
  if (bleed) { g.shadowColor = `rgba(33,26,21,${bleed})`; g.shadowBlur = 6; }
  g.drawImage(cv, 0, 0); g.restore();
}
// 붓: 붓털 하나하나를 선으로 긋는다. 눌러 시작한 머리엔 먹이 뭉치고, 털마다 먹이 다하는 지점이 달라
// 끝으로 갈수록 결이 갈라지며(비백) 긁힌 꼬리로 빠진다. wet: 먹을 머금은 정도, ink: 먹의 농도
function brush(c, rnd, pts, w, color, wet = .7, ink = 1, head = w < 40) {
  const path = [];
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i], L = Math.hypot(bx - ax, by - ay);
    for (let d = 0; d < L; d += 2) path.push([ax + (bx - ax) * d / L, ay + (by - ay) * d / L]);
  }
  path.push(pts[pts.length - 1]);
  const N = path.length;
  if (N < 3) return;
  const nrm = path.map((_, i) => {
    const a = path[Math.max(0, i - 2)], b = path[Math.min(N - 1, i + 2)], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [-(b[1] - a[1]) / L, (b[0] - a[0]) / L];
  });
  // 누르는 힘: 머리에서 한 번 누르고, 가는 동안 획마다 다르게 출렁이다 끝에서 들린다
  const swell = .15 + rnd() * .3, sph = rnd() * 6, sf = 1 + rnd() * 2.5;
  const press = (t) => (t < .05 ? .8 + t * 6 : 1.1 - .55 * Math.max(0, (t - .55) / .45) ** 1.4) * (1 + swell * Math.sin(t * Math.PI * sf + sph));
  c.strokeStyle = c.fillStyle = color; c.lineCap = "round"; c.lineJoin = "round";
  const n = Math.max(6, Math.min(60, Math.round(w * .8)));
  // 기필: 붓을 비스듬히 대므로 한쪽 털이 조금 늦게 종이에 닿아 머리가 사선으로 잘린다
  const tilt = rnd() < .5 ? 1 : -1, entry = Math.min(N / 4, w * .35);
  for (let h = 0; h < n; h++) {
    const o = (h + rnd()) / n - .5, core = 1 - 2 * Math.abs(o), i0 = Math.round((.5 + tilt * o) * entry);
    const life = Math.min(1, .62 + rnd() * .38 + core * .3 * wet);
    const f1 = .05 + rnd() * .12, f2 = .013 + rnd() * .03, ph = rnd() * 9, wob = (rnd() - .5) * .08 * w, wf = .02 + rnd() * .05;
    c.lineWidth = Math.max(.7, w / n * (1.3 + rnd() + core));
    // 먹은 가운데 털에 많이 몰리고, 바깥 털은 옅고 자주 끊겨 획 가장자리가 거칠다
    c.globalAlpha = ink * (.5 + rnd() * .35) * (.5 + .5 * core);
    c.beginPath();
    let down = false;
    for (let i = i0; i < N; i++) {
      const t = i / (N - 1);
      if (t > life) break;
      const dryness = Math.max(0, (t - (life - .3)) / .3) * .95 + (1 - wet) * .3 * (1 - core * .5) + (core < .2 ? .22 : 0);
      const on = .5 + .5 * Math.sin(i * f1 + ph) * Math.sin(i * f2 + ph * 2) > dryness;
      const off = o * w * press(t) + Math.sin(i * wf + ph) * wob * (.2 + Math.abs(o) * 1.6);
      const x = path[i][0] + nrm[i][0] * off, y = path[i][1] + nrm[i][1] * off;
      if (on && down) c.lineTo(x, y); else if (on) { c.moveTo(x, y); down = true; } else down = false;
    }
    c.stroke();
  }
  // 눌러 시작한 머리 (넓은 평붓은 머리가 없다)
  if (head) {
    const j = Math.min(N - 1, Math.round(entry * .6)), [hx, hy] = path[j], [nx, ny] = nrm[j];
    c.globalAlpha = ink * .7;
    c.beginPath(); c.ellipse(hx, hy, w * .6, w * .4, Math.atan2(-nx, ny) + tilt * Math.PI / 4, 0, 7); c.fill();
  }
  c.globalAlpha = 1;
}
// 2차 곡선을 점으로 나누고 조금씩 흔든다
const curve = (rnd, x, y, cx, cy, x2, y2, steps = 14) => Array.from({length: steps + 1}, (_, i) => {
  const t = i / steps, u = 1 - t;
  return [u * u * x + 2 * u * t * cx + t * t * x2 + (rnd() - .5) * 2, u * u * y + 2 * u * t * cy + t * t * y2 + (rnd() - .5) * 2];
});
// 원호를 점으로 (반지름이 살짝 출렁인다)
const arc = (rnd, cx, cy, r, a0, a1, steps = 60) => Array.from({length: steps + 1}, (_, i) => {
  const a = a0 + (a1 - a0) * i / steps, rr = r * (1 + .018 * Math.sin(a * 3 + 1));
  return [cx + Math.cos(a) * rr + (rnd() - .5) * 1.5, cy + Math.sin(a) * rr + (rnd() - .5) * 1.5];
});

// 신규특성 아이콘: 금색 바탕은 걷고 그림만 먹으로 남겨, 옅은 먹 번짐과 붓으로 그은 둥근 테두리 위에 찍는다
function inkTrait(img, rnd) {
  const cv = document.createElement("canvas"); cv.width = cv.height = 112;
  const c = cv.getContext("2d");
  const wash = c.createRadialGradient(56, 56, 8, 56, 56, 50);
  wash.addColorStop(0, "rgba(33,26,21,.2)"); wash.addColorStop(1, "rgba(33,26,21,.05)");
  c.fillStyle = wash; c.beginPath(); c.arc(56, 56, 47, 0, 7); c.fill();
  const a0 = rnd() * 6.3;
  brush(c, rnd, arc(rnd, 56, 56, 47, a0, a0 + Math.PI * 1.85, 40), 7, "#211a15", .6);
  const glyph = document.createElement("canvas"); glyph.width = glyph.height = 112;
  const gc = glyph.getContext("2d");
  gc.drawImage(img, 12, 12, 88, 88);
  const px = gc.getImageData(0, 0, 112, 112), d = px.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i + 3] *= Math.max(0, Math.min(1, (185 - d[i + 1]) / 125));
    d[i] = 33; d[i + 1] = 26; d[i + 2] = 21;
  }
  gc.putImageData(px, 0, 0);
  c.drawImage(glyph, 0, 0);
  // 도장처럼 군데군데 먹이 덜 묻은 자리
  c.globalCompositeOperation = "destination-out";
  for (let k = 0; k < 90; k++) { c.globalAlpha = .3 + rnd() * .5; c.beginPath(); c.arc(rnd() * 112, rnd() * 112, .5 + rnd() * 1.4, 0, 7); c.fill(); }
  return cv;
}

// 시즌 배지: 먹의 농담으로 바꾸고 원래 색은 연하게만 남긴다. 밝은 글자는 종이색이 되어 먹으로 찍은 백문 도장처럼 보인다
function inkSeason(img, rnd) {
  const h = 48, w = Math.round(h * img.width / img.height);
  const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
  const c = cv.getContext("2d");
  c.drawImage(img, 0, 0, w, h);
  const px = c.getImageData(0, 0, w, h), d = px.data;
  for (let i = 0; i < d.length; i += 4) {
    const t = Math.max(0, Math.min(1, ((.3 * d[i] + .59 * d[i + 1] + .11 * d[i + 2]) / 255 - .3) / .42));
    // 원래 색은 60%만 섞어 은은하게 비치게
    d[i] = .4 * (33 + t * 186) + .6 * d[i]; d[i + 1] = .4 * (26 + t * 170) + .6 * d[i + 1]; d[i + 2] = .4 * (21 + t * 115) + .6 * d[i + 2];
  }
  c.putImageData(px, 0, 0);
  c.globalCompositeOperation = "destination-out";
  for (let k = 0; k < w * h / 40; k++) { c.globalAlpha = .25 + rnd() * .5; c.beginPath(); c.arc(rnd() * w, rnd() * h, .4 + rnd() * 1.1, 0, 7); c.fill(); }
  for (let k = 0; k < (w + h) * 1.2; k++) {
    const u = rnd() * (w + h) * 2, [x, y] = u < w ? [u, 0] : u < w + h ? [w, u - w] : u < 2 * w + h ? [u - w - h, h] : [0, u - 2 * w - h];
    c.globalAlpha = .5 + rnd() * .5; c.beginPath(); c.arc(x, y, 1 + rnd() * 2.6, 0, 7); c.fill();
  }
  return cv;
}

// "에프씨엘엠"을 판본체처럼 붓으로 쓴다: 동그란 ㅇ, 곧은 가로세로 획. 좌표는 글자 한 칸(100×100) 기준
const BRUSH_FCLM = (() => {
  const ㅇ = (cx, cy, r) => ({o: [cx, cy, r]});
  const ㅔ = (top, bottom) => [[[48, (top + bottom) / 2], [60, (top + bottom) / 2]], [[62, top + 8], [62, bottom - 8]], [[82, top], [82, bottom]]];
  return [
    [ㅇ(28, 50, 17), ...ㅔ(8, 92)],
    [[[22, 18], [78, 18]], [[38, 18], [38, 44]], [[62, 18], [62, 44]], [[18, 44], [82, 44]], [[8, 74], [92, 74]]],
    [[[22, 20], [8, 72]], [[20, 46], [34, 72]], [[50, 20], [36, 72]], [[48, 46], [62, 72]], [[82, 8], [82, 92]]],
    [ㅇ(26, 28, 15), ...ㅔ(4, 56), [[22, 66], [78, 66]], [[78, 66], [78, 80]], [[22, 80], [78, 80]], [[22, 80], [22, 94]], [[22, 94], [82, 94]]],
    [ㅇ(26, 28, 15), ...ㅔ(4, 56), [[24, 66], [24, 94]], [[24, 66], [76, 66]], [[76, 66], [76, 94]], [[24, 94], [76, 94]]],
  ];
})();
function brushFclm(c, rnd, x, y, size, color) {
  // 판본체는 굵기가 고른 곧은 획과 동그란 ㅇ이라 붓털 대신 둥근 끝 선으로 긋고, 거친 맛은 inkWash가 낸다
  const k = size / 100;
  c.strokeStyle = color; c.lineWidth = size * .13; c.lineCap = c.lineJoin = "round";
  BRUSH_FCLM.forEach((glyph, i) => {
    const ox = x + i * size * 1.02, j = () => (rnd() - .5) * size * .02;
    c.beginPath();
    for (const st of glyph) {
      if (st.o) { const [cx, cy, r] = st.o; c.moveTo(ox + (cx + r) * k, y + cy * k); c.arc(ox + cx * k, y + cy * k, r * k, 0, Math.PI * 2); }
      else st.forEach(([px, py], n) => c[n ? "lineTo" : "moveTo"](ox + px * k + j(), y + py * k + j()));
    }
    c.stroke();
  });
}
// 알갱이·얼룩의 알파는 그대로 두고 색만 입힌다
function tint(src, color) {
  const cv = document.createElement("canvas"); cv.width = src.width; cv.height = src.height;
  const c = cv.getContext("2d");
  c.drawImage(src, 0, 0); c.globalCompositeOperation = "source-in"; c.fillStyle = color; c.fillRect(0, 0, cv.width, cv.height);
  return cv;
}

// 경기장 (세로, 위가 공격 방향). 선수 좌표도 여기에 맞춘다
const PX = 90, PY = 150, PW = 900, PH = 1030;

function drawInk(canvas, squad, images) {
  const g = canvas.getContext("2d"), rnd = seeded(11), INKC = "#211a15", grain = grainTile(rnd);
  g.textBaseline = "alphabetic";
  // 바탕: 오래된 종이 사진 (poster/ink-paper.webp)
  g.drawImage(images.inkPaper, 0, 0, 1080, 1350);

  // 붉은 해: 주홍 물감이 고르지 않게 먹은 원
  inkWash(g, rnd, grain, (c) => {
    const ph = rnd() * 9, rim = new Path2D();
    for (let k = 0; k <= 72; k++) {
      const a = k / 72 * Math.PI * 2, r = 66 * (1 + .025 * Math.sin(a * 3 + ph) + .015 * Math.sin(a * 7 + ph * 2));
      rim[k ? "lineTo" : "moveTo"](905 + Math.cos(a) * r, 92 + Math.sin(a) * r);
    }
    c.shadowColor = "rgba(197,90,48,.7)"; c.shadowBlur = 14;
    c.fillStyle = "rgba(192,83,43,.92)"; c.fill(rim);
    c.shadowBlur = 3; c.strokeStyle = "rgba(150,48,24,.45)"; c.lineWidth = 3; c.stroke(rim);
  }, .2, .2);
  // 잔디: 옅은 녹먹을 넓은 평붓으로 한 칸 건너 가로로 쓸어 준다
  inkWash(g, rnd, grain, (c) => {
    c.beginPath(); c.rect(PX - 4, PY - 4, PW + 8, PH + 8); c.clip();
    for (let i = 0; i < 10; i += 2) {
      const y = PY + PH * (i + .5) / 10, l2r = rnd() < .5, a = l2r ? PX - 10 : PX + PW + 10, b = l2r ? PX + PW + 14 : PX - 14;
      brush(c, rnd, curve(rnd, a, y + (rnd() - .5) * 10, PX + PW / 2, y + (rnd() - .5) * 14, b, y + (rnd() - .5) * 10, 30), PH / 10 * .95, "rgb(70,84,48)", .3, .42);
    }
  }, .3, .25);
  // 선: 한 획씩. 끝은 살짝 삐져나오고, 획마다 먹의 양이 다르다
  inkWash(g, rnd, grain, (c) => {
    const line = (x1, y1, x2, y2, w, ink = 1) => {
      if (rnd() < .5) [x1, y1, x2, y2] = [x2, y2, x1, y1];
      const L = Math.hypot(x2 - x1, y2 - y1), ux = (x2 - x1) / L, uy = (y2 - y1) / L, s = 3 + rnd() * 9, e = 2 + rnd() * 12, bow = (rnd() - .5) * Math.min(10, L * .02);
      brush(c, rnd, curve(rnd, x1 - ux * s, y1 - uy * s, (x1 + x2) / 2 - uy * bow, (y1 + y2) / 2 + ux * bow, x2 + ux * e, y2 + uy * e, Math.max(8, Math.round(L / 30))),
        w, INKC, .55 + rnd() * .35, ink);
    };
    const dot = (x, y, r) => {
      for (let k = 0; k < 7; k++) { c.globalAlpha = .4 + rnd() * .3; c.fillStyle = INKC; c.beginPath(); c.arc(x + (rnd() - .5) * r * .7, y + (rnd() - .5) * r * .7, r * (.5 + rnd() * .5), 0, 7); c.fill(); }
      c.globalAlpha = 1;
    };
    const R = PW * 9.15 / 68, cx = PX + PW / 2;
    line(PX, PY, PX + PW, PY, 18, 1.3); line(PX + PW, PY, PX + PW, PY + PH, 18, 1.3);
    line(PX + PW, PY + PH, PX, PY + PH, 18, 1.3); line(PX, PY + PH, PX, PY, 18, 1.3);
    line(PX, PY + PH / 2, PX + PW, PY + PH / 2, 15, .8);
    // 센터서클은 한 바퀴에 조금 못 미치는 일원상
    const a0 = rnd() * 6.3;
    brush(c, rnd, arc(rnd, cx, PY + PH / 2, R, a0, a0 + Math.PI * 1.9, 90), 22, INKC, .7, .72);
    dot(cx, PY + PH / 2, 9);
    for (const [goal, dir] of [[PY, 1], [PY + PH, -1]]) {
      const bw = PW * 40.3 / 68, bd = PH * 16.5 / 105, gw = PW * 18.3 / 68, gd = PH * 5.5 / 105, spot = goal + dir * PH * 11 / 105;
      line(cx - bw / 2, goal, cx - bw / 2, goal + dir * bd, 13, .65); line(cx - bw / 2, goal + dir * bd, cx + bw / 2, goal + dir * bd, 13, .65);
      line(cx + bw / 2, goal + dir * bd, cx + bw / 2, goal, 13, .65);
      line(cx - gw / 2, goal, cx - gw / 2, goal + dir * gd, 10, .5); line(cx - gw / 2, goal + dir * gd, cx + gw / 2, goal + dir * gd, 10, .5);
      line(cx + gw / 2, goal + dir * gd, cx + gw / 2, goal, 10, .5);
      dot(cx, spot, 7);
      const cut = Math.asin(Math.min(1, (bd - PH * 11 / 105) / R));
      brush(c, rnd, dir > 0 ? arc(rnd, cx, spot, R, cut, Math.PI - cut, 30) : arc(rnd, cx, spot, R, Math.PI + cut, Math.PI * 2 - cut, 30), 10, INKC, .6, .5);
    }
    for (const [x, y, a] of [[PX, PY, 0], [PX + PW, PY, Math.PI / 2], [PX + PW, PY + PH, Math.PI], [PX, PY + PH, Math.PI * 1.5]])
      brush(c, rnd, arc(rnd, x, y, 24, a, a + Math.PI / 2, 10), 8, INKC, .6, .6);
  }, .18, .22, .3);
  // 매화 가지: 왼쪽 위에서 굽이치며 한 획으로 이어지는 묵은 가지, 거기서 곧게 뻗는 잔가지. 끝은 봉오리, 마디마다 꽃
  // 가지 모양은 따로 정한 난수로 고정한다 (다른 획이 바뀌어도 가지가 경기장 쪽으로 처지지 않게)
  const blossoms = [], buds = [], rb = seeded(5);
  inkWash(g, rb, grain, (c) => {
    const rnd = rb, trunk = [[-30, 48]];
    for (let k = 0, ang = .75; k < 11; k++) {
      ang = Math.max(-.4, Math.min(.5, ang + (k % 2 ? .32 : -.3) * (.5 + rnd()) - .07));
      const [x, y] = trunk[k], len = 30 + rnd() * 14;
      trunk.push([x + Math.cos(ang) * len, y + Math.sin(ang) * len]);
    }
    // 굵기를 세 번에 나눠 이어 그어 끝으로 갈수록 가늘어진다
    brush(c, rnd, trunk.slice(0, 6), 32, "#1c1612", .5, 1.4, true);
    brush(c, rnd, trunk.slice(4, 10), 20, "#1c1612", .5, 1.4, false);
    brush(c, rnd, trunk.slice(8), 11, "#1c1612", .5, 1.4, false);
    const twig = (x, y, ang, len, w, depth) => {
      const x2 = x + Math.cos(ang) * len, y2 = y + Math.sin(ang) * len;
      brush(c, rnd, curve(rnd, x, y, (x + x2) / 2 + (rnd() - .5) * 6, (y + y2) / 2 + (rnd() - .5) * 6, x2, y2), w, "#1c1612", .4, 1.2, false);
      buds.push([x2, y2]);
      if (rnd() < .6) blossoms.push([x + (x2 - x) * (.4 + rnd() * .3), y + (y2 - y) * (.4 + rnd() * .3)]);
      if (depth && rnd() < .7) {
        const t = .45 + rnd() * .3;
        twig(x + (x2 - x) * t, y + (y2 - y) * t, ang + (rnd() < .5 ? -1 : 1) * (.4 + rnd() * .3), len * .5, w * .7, depth - 1);
      }
    };
    for (const k of [3, 5, 6, 8, 10]) {
      const [x, y] = trunk[k], up = k % 2 ? -1 : 1;
      twig(x, y, (up < 0 ? -.9 : .5) + (rnd() - .5) * .5, 50 + rnd() * 50, k < 6 ? 9 : 6, 1);
      if (rnd() < .7) blossoms.push([x + (rnd() - .5) * 10, y + (rnd() - .5) * 10]);
    }
    blossoms.push(trunk[11]);
  }, .2, .3, .25);
  inkWash(g, rnd, grain, (c) => {
    c.fillStyle = "#7d2219";
    for (const [x, y] of buds) { c.beginPath(); c.arc(x, y, 3 + rnd() * 1.5, 0, 7); c.fill(); }
  }, .25, .25);
  inkWash(g, rnd, grain, (c) => {
    for (const [x, y] of blossoms) {
      for (let k = 0; k < 5; k++) {
        const a = k * 1.2566 + x, r = 5 + rnd() * 2.5;
        c.fillStyle = `rgba(206,112,104,${.5 + rnd() * .3})`; c.beginPath(); c.arc(x + Math.cos(a) * 6.5, y + Math.sin(a) * 6.5, r, 0, 7); c.fill();
      }
      c.fillStyle = "#7d2219"; for (let k = 0; k < 4; k++) { c.beginPath(); c.arc(x + (rnd() - .5) * 5, y + (rnd() - .5) * 5, 1.3, 0, 7); c.fill(); }
    }
  }, .25, .25);

  // 먹선 위에서도 읽히게 글자 둘레를 종이색으로 감싼다
  const words = document.createElement("canvas"); words.width = 1080; words.height = 1350;
  const wc = words.getContext("2d");
  const inkText = (t, x, y, max) => {
    wc.font = g.font; wc.textAlign = g.textAlign; wc.fillStyle = g.fillStyle; wc.fillText(t, x, y, max);
  };
  const haloText = (t, x, y, max) => {
    g.save(); g.lineJoin = "round"; g.lineWidth = 8; g.strokeStyle = "rgba(216,192,130,.85)";
    g.strokeText(t, x, y, max); g.restore(); inkText(t, x, y, max);
  };
  const seal = (x, y, s, lines) => {
    g.fillStyle = SEAL; g.beginPath(); g.roundRect(x, y, s, s, 4); g.fill();
    g.strokeStyle = "#f3dcc0"; g.lineWidth = 1.5; g.strokeRect(x + 4, y + 4, s - 8, s - 8);
    g.fillStyle = "#f6e4cc"; g.textAlign = "center"; g.font = `700 ${s * .34}px ${INK_SERIF}`;
    lines.forEach((t, i) => g.fillText(t, x + s / 2, y + s * (lines.length === 1 ? .62 : .45 + i * .36)));
    g.fillStyle = "rgba(219,196,136,.7)";
    for (let k = 0; k < s * .9; k++) { g.beginPath(); g.arc(x + rnd() * s, y + rnd() * s, rnd() * 1.6, 0, 7); g.fill(); }
  };
  // 강화는 주문(朱文) 낙관: 종이 위에 붉은 테두리와 붉은 글자 (포지션의 백문 낙관과 짝을 이룬다)
  // "11강"을 한 줄로 쓴 가로 낙관. x는 오른쪽 끝
  const gradeSeal = (right, y, h, grade) => {
    const label = `${grade}강`;
    g.font = `700 ${h * .58}px ${INK_SERIF}`;
    const w = g.measureText(label).width + h * .5, x = right - w;
    g.fillStyle = "rgba(219,196,136,.88)"; g.beginPath(); g.roundRect(x, y, w, h, 5); g.fill();
    g.save(); g.globalCompositeOperation = "multiply";
    g.strokeStyle = SEAL; g.lineWidth = 3; g.beginPath(); g.roundRect(x + 1.5, y + 1.5, w - 3, h - 3, 5); g.stroke();
    g.fillStyle = SEAL; g.textAlign = "center"; g.fillText(label, x + w / 2, y + h * .72);
    g.restore();
    g.fillStyle = "rgba(219,196,136,.75)";
    for (let k = 0; k < w * .6; k++) { g.beginPath(); g.arc(x + rnd() * w, y + rnd() * h, rnd() * 1.4, 0, 7); g.fill(); }
  };
  const tc = squad.team_colors_detail?.affiliation?.current?.name || "";

  // 선수: 기본 시안과 같은 좌표를 경기장에 옮기고, 겹치면 밀어낸다
  const ps = squad.slots.filter(s => s.player).map(s => ({ s,
    x: PX + PW * (6 + pct(s.x) * .88) / 100, y: PY + PH * (s.code === 0 ? 90 : 76 - pct(s.y) * .67) / 100 }));
  const clampX = (v) => Math.max(PX + 50, Math.min(PX + PW - 50, v)), clampY = (v) => Math.max(PY + 70, Math.min(PY + PH - 90, v));
  for (let pass = 0; pass < 40; pass++) for (let i = 0; i < ps.length; i++) for (const b of ps.slice(i + 1)) {
    const a = ps[i], dx = b.x - a.x, dy = b.y - a.y, ox = 190 - Math.abs(dx), oy = 165 - Math.abs(dy);
    if (ox <= 0 || oy <= 0) continue;
    if (ox < oy) { const m = (Math.sign(dx) || 1) * ox / 2; a.x = clampX(a.x - m); b.x = clampX(b.x + m); }
    else { const m = (Math.sign(dy) || 1) * oy / 2; a.y = clampY(a.y - m); b.y = clampY(b.y + m); }
  }
  for (const q of ps) { q.x = clampX(q.x); q.y = clampY(q.y); }
  for (const {s, x, y} of ps) {
    const p = s.player, photo = images.players.get(s.index) || {};
    if (photo.portrait) {
      g.drawImage(inkPortrait(photo.portrait), x - 68, y - 92, 136, 136);
    }
    // 포지션은 먹 글씨, 그 아래 옅은 먹으로 능력치
    g.textAlign = "center";
    g.fillStyle = INKC; g.font = `700 24px ${INK_SERIF}`; haloText(s.slot, x - 73, y - 58);
    g.fillStyle = "#5b4a3b"; g.font = `700 19px ${INK_SERIF}`; haloText(ovrOf(p), x - 73, y - 34);
    // 오른쪽: 강화 배지, 그 아래 신규특성
    if (p.grade) gradeSeal(x + 90, y - 90, 32, p.grade);
    const ts = photo.traits || [], tsz = Math.min(44, 110 / Math.max(ts.length, 1));
    g.save(); g.globalCompositeOperation = "multiply";
    ts.forEach((img, k) => g.drawImage(inkTrait(img, rnd), x + 64 - tsz / 2, y - 48 + k * (tsz + 1), tsz, tsz));
    g.restore();
    // 시즌 배지 + 이름
    g.font = `30px ${INK_SERIF}`;
    const icon = photo.season && inkSeason(photo.season, rnd), iw = icon ? 24 * icon.width / icon.height : 0;
    const nw = Math.min(g.measureText(p.name).width, 196 - iw - 6);
    let nx = x - (iw + (icon ? 6 : 0) + nw) / 2;
    if (icon) {
      g.save(); g.globalCompositeOperation = "multiply"; g.shadowColor = "rgba(33,26,21,.45)"; g.shadowBlur = 4;
      g.drawImage(icon, nx, y + 48, iw, 24); g.restore(); nx += iw + 6;
    }
    g.fillStyle = INKC; g.textAlign = "left"; haloText(p.name, nx, y + 69, nw);
  }

  // 제발: 경기장 아래에 팀컬러 · 포메이션 · 구단가치, 맨 아래 로고와 주소
  const total = squad.totals || {};
  const items = [["팀컬러", tc || "–"], ["포메이션", squad.formation], ["구단가치", total.filled ? total.total_price || "–" : "–"]];
  const parts = items.flatMap(([k, v], i) => [[k + " ", `24px ${INK_SERIF}`, "#7a3a26"], [v, `30px ${INK_SERIF}`, INKC], ...(i < 2 ? [["   ·   ", `24px ${INK_SERIF}`, "#7a6a58"]] : [])]);
  const widths = parts.map(([t, f]) => { g.font = f; return g.measureText(t).width; });
  const k = Math.min(1, 940 / widths.reduce((a, b) => a + b, 0));
  wc.save(); wc.translate(540 - widths.reduce((a, b) => a + b, 0) * k / 2, 1262); wc.scale(k, 1);
  let cx = 0; g.textAlign = "left";
  parts.forEach(([t, f, c], i) => { g.font = f; g.fillStyle = c; inkText(t, cx, 0); cx += widths[i]; });
  wc.restore();
  inkWash(g, rnd, grain, (c) => brushFclm(c, rnd, 70, 1286, 34, INKC), .35, .45, .3);
  g.fillStyle = INKC; g.font = `26px ${INK_SERIF}`; g.textAlign = "right"; inkText("fclm.kr", 950, 1316);
  inkWash(g, rnd, grain, (c) => c.drawImage(words, 0, 0), .06, .16, .4);
  seal(962, 1278, 48, ["FC", "LM"]);

  // 낡게: 먹과 인주가 군데군데 벗겨지고, 큰 얼룩으로 바래고, 전체가 누렇게 늙고, 접힌 자국과 갈색 반점이 남는다
  const PAPERC = "rgb(224,203,146)";
  g.save();
  g.globalAlpha = .3; g.fillStyle = g.createPattern(tint(grainTile(rnd), PAPERC), "repeat"); g.fillRect(0, 0, 1080, 1350);
  g.globalAlpha = .1; g.imageSmoothingQuality = "high"; g.drawImage(tint(blotches(rnd, 12, 15), PAPERC), 0, 0, 1080, 1350);
  g.globalAlpha = 1; g.globalCompositeOperation = "multiply";
  g.fillStyle = "rgba(226,196,140,.22)"; g.fillRect(0, 0, 1080, 1350);
  const age = g.createRadialGradient(540, 640, 420, 540, 675, 940);
  age.addColorStop(0, "rgba(110,70,30,0)"); age.addColorStop(1, "rgba(110,70,30,.28)");
  g.fillStyle = age; g.fillRect(0, 0, 1080, 1350);
  for (let k = 0; k < 18; k++) {
    const x = rnd() * 1080, y = rnd() * 1350, r = 5 + rnd() * 22, spot = g.createRadialGradient(x, y, 0, x, y, r);
    spot.addColorStop(0, "rgba(120,72,30,.12)"); spot.addColorStop(1, "rgba(120,72,30,0)");
    g.fillStyle = spot; g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  g.globalCompositeOperation = "source-over";
  for (const [x, y, w, h] of [[538, 0, 2, 1350], [0, 674, 1080, 2]]) {
    g.fillStyle = "rgba(245,228,186,.18)"; g.fillRect(x, y, w, h);
    g.fillStyle = "rgba(90,60,25,.09)"; g.fillRect(x + (w > 2 ? 0 : 2), y + (h > 2 ? 0 : 2), w > 2 ? w : 1, h > 2 ? h : 1);
  }
  g.restore();
}

const TEMPLATES = [
  { id: "basic", name: "기본", sample: "/static/poster/sample-basic.webp", draw: drawBasic },
  { id: "cards", name: "카드형", sample: "/static/poster/sample-cards.webp", draw: drawCards },
  { id: "magazine", name: "매거진", sample: "/static/poster/sample-magazine.webp", draw: drawMagazine },
  { id: "y2k", name: "Y2K 페이스 체크", sample: "/static/poster/sample-y2k.webp", draw: drawY2K },
  { id: "pixel", name: "픽셀 XI", sample: "/static/poster/sample-pixel.webp", draw: drawPixel },
  { id: "ink", name: "수묵화", sample: "/static/poster/sample-ink.webp", draw: drawInk },
];
const PITCH_SWATCHES = ["#80232b", "#1f5f36", "#1d3461", "#26221f"];
const CARD_SWATCHES = ["#f4f3ef", "#161616", "#1b2d52", "#cfdcea"];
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

export function openSquadPoster({snapshot, el, traitIcons, lineOf, formatPrice, formatValue, evaluate, seasons: fetchSeasons}) {
  // 시즌 목록은 선수마다 한 번만 받고, 미니페이스온 화면을 열 때 11명 것을 미리 받아 둔다
  const seasonLists = new Map();
  const seasons = (id) => { if (!seasonLists.has(id)) seasonLists.set(id, fetchSeasons(id).catch(() => [])); return seasonLists.get(id); };
  const title = snapshot.title || "";
  const caption = title === "스쿼드메이커" ? "" : title;
  const opts = { title, caption, y2kTitle: Y2K_TITLE, pixelName: caption, pixelTitle: PIXEL_TITLE, pixelStyle: "character", cardHead: "ticket", cardBg: CARD_SWATCHES[0],
    run1: "Starting", run2: "XI", pitch: PITCH_SWATCHES[0], paper: PAPER, lineOf, formatPrice, formatValue };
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
    cards: [
      sec("상단 디자인", rubberSegment({
        items: [{value: "ticket", label: "탑승권"}, {value: "type", label: "타이포"}, {value: "label", label: "라벨"}, {value: "timing", label: "계측판"}],
        value: opts.cardHead, ariaLabel: "상단 디자인",
        onChange: value => { opts.cardHead = value; redraw(); },
      })),
      sec("배경색", swatches("cardBg", CARD_SWATCHES, "배경색")),
      sec("제목", input("title", "내 스쿼드")),
    ],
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
    ink: [],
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
      const frame = tpl?.id === "cards" && sKey ? load(asset("card", sKey)) : null; // 카드 시안만 시즌 카드 틀을 받는다
      const icons = await Promise.all([
        sKey ? load(asset("season", sKey)) : null,
        ...(p.new_traits || []).filter(t => traitIcons[t]).map(t => load(asset("traits", traitIcons[t]))),
      ]);
      if ((sKey && !icons[0]) || icons.slice(1).some(i => !i)) missing.push(p.name + " 아이콘 누락");
      if (portrait && !cutouts.has(portrait)) cutouts.set(portrait, cutout(portrait));
      return [id, {portrait, face: cutouts.get(portrait), season: icons[0], traits: icons.slice(1).filter(Boolean), frame: await frame}];
    }));
    if (seq !== renderId || !dialog.open) return;
    images.players = new Map(rows);
    status.textContent = missing.join(", ");
    if (makingTimer) finishMaking(); else { redraw(); save.disabled = !tpl; }
  }
  save.onclick = () => canvas.toBlob(blob => {
    if (!blob) { status.textContent = "PNG 저장에 실패했어요"; return; }
    const names = { basic: opts.title, cards: opts.title, magazine: `${opts.run1} ${opts.run2}`, y2k: opts.y2kTitle.trim() || "Starting XI Y2K", pixel: opts.pixelTitle.trim() || PIXEL_TITLE, ink: "수묵화" };
    const name = names[tpl.id].trim() || "스쿼드";
    const a = el("a", {href: URL.createObjectURL(blob), download: name.replace(/[\\/:*?"<>|]/g, "_") + ".png"});
    a.click(); recordFeature("poster_download"); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }, "image/png");
  if (!snapshot.slots.some(s => s.player)) { guide.hidden = true; pick.replaceChildren(el("p", {class: "sp-empty", text: "선발 선수를 배치해야 스쿼드 이미지를 확인할 수 있어요"})); return; }
  prepFaces();
  Promise.all([evaluate(), load("/static/poster/ink-field.png"), load("/static/fclm-logo.png"), load("/static/poster/grades.png"),
    load("/static/poster/print-grain.png"), load("/static/poster/starting-xi.webp"),
    load("/static/poster/pixel-field.webp"), load("/static/poster/pixel-characters.png"), load("/static/poster/ink-paper.webp"), document.fonts.load("700 12px Galmuri11","선수"),
    document.fonts.load("650 28px Hahmlet", "선수"), document.fonts.load("150px PosterBlock"), document.fonts.load("italic 500 150px PosterSerif"),
    document.fonts.load('30px "Song Myung"', "선수"), fetch("/static/poster/card-colors.json").then((r) => r.json()).catch(() => ({}))])
    .then(([result, pitch, logo, grades, grain, y2k, pixelField, pixelCharacters, inkPaper, ...rest]) => {
      const cardColors = rest.at(-1);
      if (!dialog.open) return;
      if (!result?.totals || !pitch || !logo || !grades || !grain || !pixelField || !pixelCharacters || !inkPaper) throw new Error();
      const inkLogo = document.createElement("canvas");
      inkLogo.width = logo.width; inkLogo.height = logo.height;
      const stamp = inkLogo.getContext("2d");
      stamp.drawImage(logo, 0, 0); stamp.globalCompositeOperation = "source-in";
      stamp.fillStyle = INK; stamp.fillRect(0, 0, logo.width, logo.height);
      squad = result; images = {pitch, logo, inkLogo, grain, grades, y2k, pixelField, pixelCharacters, inkPaper, cardColors, players: new Map()};
      return refreshPhotos();
    }).catch(() => { assetsFailed = true; renderFailed(); });
}
