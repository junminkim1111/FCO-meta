// 게임 카드 앞면 그리기: 넥슨 스쿼드메이커 카드와 같은 자리에 틀·사진·OVR·포지션·급여·강화·이름을 놓는다.
// 스쿼드 포스터(카드 시안)와 상점 카드깡이 함께 쓴다.
export const asset = (kind, key) => "/api/squad-maker/poster-image/" + kind + "/" + encodeURIComponent(key) + ".png"; // .png: Cloudflare가 엣지에 캐시
export const seasonKey = (img) => img?.match(/\/([\w-]+)\.png(?:\?.*)?$/i)?.[1];
export const SANS = '"Pretendard Variable", Pretendard, system-ui, sans-serif';

// 카드 안 좌표는 넥슨 .playerCardWrap(238×383) 단위 그대로다. 틀 그림(340×400)은 이 상자 기준 (-74.75, -36)에 387.5×455로 놓인다
export const CARD_W = 238, CARD_H = 383;
const PAY_HEX = new Path2D("M17,33 L1,26 L1,8 L17,1 L33,8 L33,26 L17,33 Z"); // 넥슨 급여 육각형 34×34

function cardPhoto(img, fade, n) {
  // 넥슨처럼 사진 아래쪽 15%를 투명하게 (시즌 규칙에 fade가 있을 때만)
  const c = document.createElement("canvas");
  c.width = c.height = n;
  const x = c.getContext("2d");
  x.drawImage(img, 0, 0, n, n);
  if (fade) {
    const m = x.createLinearGradient(0, 0, 0, n); m.addColorStop(.85, "#000"); m.addColorStop(1, "transparent");
    x.globalCompositeOperation = "destination-in"; x.fillStyle = m; x.fillRect(0, 0, n, n);
  }
  return c;
}

// 카드 틀 + 선수 사진. photoPx: 사진을 미리 줄여 둘 크기 (카드를 크게 띄우면 키운다)
export function drawCardArt(g, photo, c, photoPx = 180) {
  if (photo.frame) g.drawImage(photo.frame, -74.75, -36, 387.5, 455);
  else { g.beginPath(); g.roundRect(0, 0, CARD_W, CARD_H, 18); g.fillStyle = "#2b2b2f"; g.fill(); }
  g.shadowColor = "transparent";
  drawCardPhoto(g, photo, c, photoPx);
}

export function drawCardPhoto(g, photo, c, photoPx = 180) {
  // 사진: 오른쪽 위 215×274 칸 안, 오른쪽 아래에 180×180
  if (photo.portrait) {
    g.save(); g.beginPath(); g.rect(23, 0, 215, 274); g.clip();
    g.drawImage(cardPhoto(photo.portrait, c.fade, photoPx), 58, 94, 180, 180); g.restore();
  }
}

// 넥슨처럼 이름 전체를 쓰되, 칸보다 길면 80%까지 가로로 누르고 그래도 넘치면 "…"로 줄인다 (fillText의 maxWidth가 누른다)
function fitName(g, name, room) {
  if (g.measureText(name).width <= room / .8) return name;
  while (name.length > 1 && g.measureText(name + "…").width > room / .8) name = name.slice(0, -1);
  return name + "…";
}

// 카드 위 글씨. p: { ovr, pos, salary, grade, name }
export function drawCardInk(g, p, icon, grades, c) {
  g.textAlign = "center"; g.textBaseline = "middle";
  // 넥슨 글꼴(FCOAllSans)은 좁아서, 같은 65칸에 들어가게 가로로 눌러 쓴다
  g.fillStyle = c.ovr || "#fff"; g.font = `700 40px ${SANS}`; g.fillText(p.ovr ?? "–", 37.5, 74, 58);
  g.fillStyle = c.pos || "#fff"; g.font = `600 27px ${SANS}`; g.fillText(p.pos || "", 37.5, 111, 58);
  if (p.salary != null && p.salary !== "") {
    g.save(); g.translate(20.5, 131);
    if (c.hexFill) { g.fillStyle = c.hexFill; g.fill(PAY_HEX); }
    g.strokeStyle = c.hex || "#fff"; g.lineWidth = 2; g.stroke(PAY_HEX); g.restore();
    g.fillStyle = c.pay || "#fff"; g.font = `800 20px ${SANS}`; g.fillText(String(p.salary), 37.5, 149, 28);
  }
  if (p.grade) g.drawImage(grades, 0, (p.grade - 1) * 48, 72, 48, 11, 238, 54, 36);
  // 이름 줄: 시즌 아이콘 + 이름 전체(넥슨처럼)
  g.font = `600 26px ${SANS}`;
  const iw = icon ? 26 * icon.width / icon.height : 0, room = CARD_W - 20 - iw - 5;
  const name = fitName(g, (p.name || "").trim(), room);
  const nw = Math.min(g.measureText(name).width, room), rw = iw + (icon ? 5 : 0) + nw;
  let nx = CARD_W / 2 - rw / 2;
  if (icon) { g.drawImage(icon, nx, 287, iw, 26); nx += iw + 5; }
  g.textAlign = "left"; g.fillStyle = c.name || "#fff"; g.fillText(name, nx, 301, nw);
}
