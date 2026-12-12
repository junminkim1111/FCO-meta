const INK = 0x100e25;
const clamp = (n,min,max) => Math.max(min,Math.min(max,n));
const quantile = (a,q) => a.sort((a,b) => a-b)[Math.floor(a.length*q)] ?? 0;

// 투명 배경의 선수 사진에서 머리 부분만 36×30 격자로 옮긴다.
// 머리 폭은 윗부분의 넓은 행을 기준으로 잡되 튀어나온 한두 줄은 제외한다.
function readHead(img) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext("2d",{willReadFrequently:true});
  ctx.drawImage(img,0,0,128,128);
  const data = ctx.getImageData(0,0,128,128).data;
  const rows = [];
  for (let y = 0;y<128;y++) {
    let left = 128,right = -1;
    for (let x = 0;x<128;x++) if (data[4*(128*y+x)+3]>140) {
      left = Math.min(left,x); right = x;
    }
    rows.push({w:right-left+1,c:(left+right)/2});
  }
  const top = rows.findIndex(row => row.w>6);
  if (top<0 || top>36) return;
  const band = rows.slice(top+10,top+32).sort((a,b)=>a.w-b.w);
  const {w,c} = band[Math.floor(band.length*.8)];
  if (w<20 || w>94) return;
  const shoulder = rows.findIndex((row,y)=>y>top+w*.8 && row.w>w*1.2)-top;
  const h = Math.min(w*1.41,Math.max(w*1.14,shoulder>0 ? shoulder+4 : w*1.3));
  const sample = (x,y)=>{
    const u = Math.round(c+(x-17.5)*w/25),v = Math.round(top+(y-1)*h/26);
    const i = 4*(128*v+u);
    if (u<1||u>=127||v<1||v>=127||data[i+3]<110) return [0,0,0];
    return [0,1,2].map(k=>Math.max(1,Math.round((2*data[i+k]+data[i+k-4]+data[i+k+4]+data[i+k-512]+data[i+k+512])/6)));
  };
  return Array.from({length:30},(_,y)=>Array.from({length:36},(_,x)=>sample(x,y)));
}

// 피부에서 대비가 큰 적색 채널을 사용한다. 0은 투명 영역이다.
// 이마·볼 사이의 어두운 두 눈과 그 아래의 입이 함께 맞는 위치를 찾는다.
function landmarks(pixels) {
  const red = (x,y)=>pixels[y][x][0];
  const value = (x,y)=>red(x,y) || 240;
  let best = -Infinity,center = 18,eye = 13,lip = 21;
  for (let y = 8;y<=17;y++) for (let x = 8;x<=27;x++) {
    let score = -Math.abs(13-y)*65-Math.abs(18-x)*12;
    for (let j = -5;j<=5;j++) {
      const u = x+j;
      const brow = value(u,y);
      const up = red(u,y-3),down = red(u,y+3);
      score+=(up+down)*.39;
      if (Math.abs(j)>1) score+=(Math.min(up,down)*.35+down*.65-brow)*1.1;
      else score+=brow*.5;
    }
    let mouthScore = -Infinity, row = 0;
    for (let v = y+6;v<=y+10;v++) {
      let d = -Math.abs(v-y-8)*25;
      for (let u = x-2;u<=x+2;u++) d+=.5*(red(u,v-2)+red(u,v+2))-value(u,v);
      if (d>mouthScore) { mouthScore = d; row = v; }
    }
    score+=Math.min(235,mouthScore)*.85 - Math.max(0,row-24)*350;
    if (score>best) { best = score; center = x; eye = y; lip = row; }
  }
  const skin = [];
  for (let y = eye-4;y<=lip;y++) for (let x = center-5;x<=center+5;x++) if (red(x,y)) skin.push(red(x,y));
  const tone = quantile(skin,.65);
  if (tone < 75 || tone-quantile(skin,.1) < 22) return;
  let mouth = 0;
  for (let y = lip-2;y<=lip+2;y++) for (let x = center-3;x<=center+3;x++) if (value(x,y)<tone*.6) mouth++;
  return {center,eye,lip,tone,mouth};
}

function drawHead(img) {
  const pixels = readHead(img);
  if (!pixels) return;
  const features = landmarks(pixels);
  if (!features) return;
  const {eye,lip,tone,mouth,center:axis} = features;
  const red = (x,y)=>pixels[y][x][0];
  const band = (x1,x2,y1,y2)=>pixels.slice(y1,y2).flatMap(r=>r.slice(x1,x2)).filter(p=>p[0]);
  const channel = (a,k=0,q=.5) => quantile(a.map(p => p[k]),q);
  const hair = band(7,29,1,7), mid = band(axis-4,axis+5,eye-3,lip);
  const cheeks = band(axis-5,axis+6,eye+1,lip), chin = band(axis-5,axis+6,lip+1,lip+5);
  const mask = band(3,33,5,18).filter(([r,g,b])=>b>r+15&&b>g+10).length>25;
  const light = channel(hair,0,.3), shine = channel(hair,0,.84);
  const bald = light>tone*.84 && shine-light<85;
  const center = mask ? (channel(band(4,18,8,15)) > channel(band(18,32,8,15)) ? 13 : 23) : axis;
  const patch = channel(hair)>tone*.51 && channel(hair,0,.12)<tone*.30 && channel(mid,1)>channel(mid)*.9 && light<90;
  const beard = !patch && !bald && mouth>10 && channel(chin,1)>tone*.6 &&
    channel(band(center-5,center+6,lip-2,lip+2),0,.7)<tone*.88;
  const locks = light>=100 && channel(hair,1)<channel(hair)*.8 ? [0x552435,0x9a4630,0xde7a3a,0xffcf71] :
    light>55 && !patch ? [0x321735,0x5b2b31,0x91442e,0xdb8151] : [0x191530,0x2f284a,0x484568,0x777a9b];
  // 볼의 중간 음영과 턱 색을 섞어 강한 조명으로 얼굴이 하얗게 뜨는 것을 줄인다.
  const shade = (channel(cheeks,0,.3)+channel(cheeks,1,.3)+channel(chin))/3;
  const skin = shade<130 ? [0x6e2c39,0x9d4736,0xc8693d,0xec9453] :
    shade<161 ? [0x84333c,0xba5439,0xe9894f,0xffaf65] :
    shade<178 ? [0x913941,0xd66d49,0xfba363,0xffc780] : [0x9a4445,0xe48252,0xffb972,0xffdb94];
  const white = 0xfffbf1;
  const pose = clamp(Math.round((center-17.5)*.5),-3,3);
  const cx = 18+pose, ey = clamp(15+Math.round((eye-13)*.4),14,16);
  const my = clamp(ey+Math.round((lip-eye)*.82),ey+6,23);
  const head = Array.from({length:29},()=>Array(36).fill(0));
  const dot = (x,y,c,w=1,h=1) => {
    for (let j=y;j<y+h;j++) head[j].fill(c,x,x+w);
  };
  const jaw = clamp(Math.round((pixels[lip].filter(p=>p[0]).length-20)*.33),-1,1);
  // 고개 방향에 따라 눈과 턱을 이동하고 먼 쪽 귀를 숨긴다.
  for (let y = 3;y<=26;y++) {
    const half = y<9?[4,6,8,9,10,10][y-3]:y<20?10:[10,9,9,8,7,6,4][y-20]+jaw;
    const jawCenter = 18+Math.round(pose*clamp((y-14)/13,0,.74));
    for (let x=jawCenter-half;x<jawCenter+half;x++) {
      const edge = half-Math.abs(x+.5-jawCenter);
      const dist = Math.abs(x+.5-cx);
      const level = edge<1.1 || y===26 ? 0 : dist>8.4||edge<2||y>24 ? 1 :
        (dist<6&&x<cx+4&&y<21)||(y<9&&x<18)||(y===24&&dist<2)?3:2;
      dot(x,y,skin[level]);
    }
  }
  for (const dir of [-1,1]) {
    if (dir*pose>2) continue;
    const x = dir===1?27:5;
    dot(x,ey,skin[0],4,4);
    dot(x,ey,skin[2],4,2);
    dot(x+1,ey+1,skin[0],2,2);
    dot(x+1,ey+3,skin[1],2,2);
  }
  // 각 열에서 이마와 머리카락의 경계를 찾아 원본 실루엣 안에 네 단계로 채색한다.
  if (patch) {
    dot(14+pose,4,locks[0],8,4); dot(13+pose,6,locks[0],10,2); dot(15+pose,5,locks[2],4);
  } else if (!bald) {
    for (let x = 2;x<=33;x++) {
      const edge = Math.abs(x+.5-cx);
      let fringe = 2;
      for (let y=eye-3;y>=2;y--) if (red(x,y)>0 && red(x,y)<tone*.62) { fringe = y; break; }
      const bottom = edge>=11?21:edge>=9?16:edge>7?13:ey-4;
      const cut = clamp(Math.round(fringe*ey/eye),edge>7 ? 8 : 6,bottom);
      for (let y = 2;y<=bottom;y++) {
        const sy = Math.max(1,Math.round((y-1)*(eye-1)/(ey-1)));
        const v = red(x,sy);
        if (!v || (y>12 && v>tone*.6)) continue;
        if (y>cut && (edge<9 || v>=tone*.55)) continue;
        const level = clamp(Math.floor((v-light)*2.1/Math.max(40,shine-light)+(y<7?1:.35)),0,3);
        dot(x,y,y===cut&&edge<9?INK:locks[level]);
      }
    }
  } else dot(13,6,white,3);
  if (beard) {
    for (let y = 20;y<=26;y++) for (let x = 8;x<=27;x++) {
      const d = Math.abs(x+.5-cx);
      if (head[y][x] && (y>=25 || d>=27-y)) head[y][x] = y===25?locks[1]:locks[0];
    }
  }
  if (mask) {
    dot(cx-10,ey-3,INK,20,7); dot(cx-9,ey-2,0xf12243,18,6);
    dot(cx-8,ey+3,INK,16,2); dot(cx-1,ey+3,skin[2],2,2);
  }
  // 눈썹 양 끝의 높이 차와 콧등 옆의 밝기로 기울기와 눈 사이 간격을 정한다.
  for (const dir of [-1,1]) {
    const x0 = center+(dir<0?-5:4);
    const darkest = x=>[eye-2,eye-1,eye,eye+1].sort((a,b)=>red(x,a)-red(x,b))[0];
    const slope = clamp(darkest(x0-dir*2)-darkest(x0+dir),-1,1);
    const far = dir*pose>=3;
    const gap = far || red(center+dir*2,eye)<tone*.55 ? 1 : 2;
    const w = far?5:6;
    const l = cx+(dir<0?-w-gap:gap);
    const brow = ey-3;
    for (let k = 0;k<w;k++) {
      const rise = dir<0?k:w-k-1;
      const dy = slope<0?Math.round(Math.abs(rise-3)/3):slope===0?Math.floor(rise/4):Math.floor((rise+1)/3);
      dot(l+k,brow+dy,INK,1,rise===0?1:2);
    }
    dot(l,ey,INK,w);
    dot(l,ey+1,white,w,2);
    dot(l+1,ey+3,0xe4c7aa,w-2);
    const iris = l+clamp((dir<0?2:1)+Math.sign(pose),0,w-3);
    dot(iris,ey+1,INK,3,2);
    dot(iris,ey+3,0x3b273d,2);
    dot(iris+1,ey+1,white);
    if (!mask) dot(l+1,ey+4,skin[1],3);
  }
  dot(cx-1+Math.sign(pose),ey+4,skin[0],2);
  dot(cx-1,ey+3,skin[3]);
  if (mouth>=10) {
    dot(cx-4,my-1,INK,8,3);
    dot(cx-3,my-2,INK,6,5);
    dot(cx-3,my-1,white,6);
    dot(cx-2,my+1,0xf1696c,4);
  } else if (mouth>=7) {
    dot(cx-3,my-1,INK,6,3); dot(cx-2,my,white,4);
    if (mouth===7) { dot(cx-4,my-1,INK,8); dot(cx-3,my,white,6); }
  } else {
    dot(cx-3,my,INK,6);
    if (mouth<=5) dot(cx+2,my-1,INK);
    dot(cx-2,my+1,skin[1],4);
  }
  return head;
}

// 얼굴을 읽지 못한 경우에만 기존 캐릭터 시트에서 머리와 표정을 선택한다.
function fallback(img, pid, sides, light) {
  let styles;
  if (img.src.includes("/players/")) styles = [3,5,9,2,4]; // 기본 증명사진은 상반신보다 얼굴 비중이 크다.
  else if (sides >= 75) styles = [13];
  else if (sides >= 50) styles = [5,6,11,10,7,4,9];
  else if (sides >= 30) styles = [5,10,4,12,9,2,7];
  else if (light > 150 && sides < 12) styles = [0,1];
  else if (light > 110) styles = [8,7,3];
  else if (sides < 15) styles = [1,2];
  else styles = [9,12,3,5,4,7,2];
  return [styles[pid % styles.length],[2,1,2,0,0,6,1,3][pid % 8]];
}

export function pixelPortrait(img, sheet, pid) {
  const head = drawHead(img);
  const cv = document.createElement("canvas");
  cv.width = cv.height = 36;
  const ctx = cv.getContext("2d", {willReadFrequently:true});
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img,0,0,36,36);
  const src = ctx.getImageData(0,0,36,36).data;
  const hair = [], face = [], shirt = [];
  let top = 36, sides = 0;
  for (let i=0; i<src.length; i+=4) {
    if (src[i+3] < 160) continue;
    const y = Math.floor(i/(cv.width*4)), r = src[i], g = src[i+1], b = src[i+2];
    top = Math.min(top,y);
    if (head && y < 23) continue;
    if (y-top < 4) hair.push(r);
    else if (y-top < 14) {
      if (r > g+6 && g > b && r-g < 95 && r > 45) face.push(r);
      if (r < 90) sides++;
    } else if (y >= 23) shirt.push([r,g,b]);
  }
  const light = quantile(hair,.4), tone = quantile(face,.59) || 185;
  const [r,g,b] = [0,1,2].map(k => quantile(shirt.map(p => p[k]),.55));
  ctx.clearRect(0,0,36,36);
  if (head) ctx.drawImage(sheet,0,27,36,9,0,27,36,9);
  else {
    const [style,expression] = fallback(img,pid,sides,light);
    ctx.drawImage(sheet,style*36,expression*36,36,36,0,0,36,36);
  }
  const sprite = ctx.getImageData(0,0,36,36), pixels = sprite.data;
  const skin = tone < 130 ? [0x54263a,0x7c3840,0xa9543b,0xd37b4c] :
    tone < 188 ? [0x702d39,0xa94d3d,0xd97b4a,0xf69f65] :
    tone < 200 ? [0x873540,0xd36a47,0xf59c60,0xffc384] : [0x994046,0xe48252,0xffb972,0xffdb94];
  const locks = light >= 180 ? [0x955134,0xe49943,0xffed8a] : light >= 115 ? [0x64313a,0xb65b32,0xffb755] :
    light >= 65 ? [0x40202a,0x80402e,0xc77642] : [0x201b37,0x393358,0x646492];
  const kit = g > r+20 && g > b ? [0x145159,0x008563,0x1bd679,0x96f095] :
    r > b+65 && g > r*.77 ? [0xa64b23,0xf3931b,0xffda27,0xfff789] :
    r > g+55 ? [0x8a1842,0xe41b40,0xff5451,0xff9875] :
    b > r+30 ? [0x192452,0x213bb6,0x3685fa,0x79deff] :
    Math.max(r,g,b) < 100 ? [0x17142b,0x292441,0x4a4969,0x827d98] : [0x6177ae,0xb5c9e2,0xf6f7ff,0xffffff];
  const colors = [...skin,...locks,...kit];
  const palette = new Map([0x994046,0xe48252,0xffb972,0xffdb94,0x221b34,0x41314a,0x716076,
    0x8a1842,0xe41b40,0xff5451,0xff9875].map((key,i) => [key,colors[i]]));
  for (let i=0;i<pixels.length;i+=4) {
    const color = palette.get(pixels[i]<<16 | pixels[i+1]<<8 | pixels[i+2]);
    if (color) { pixels[i]=color>>16; pixels[i+1]=color>>8&255; pixels[i+2]=color&255; }
  }
  if (head) {
    // 캐릭터 시트에서 유니폼만 살리고 얼굴 가장자리에 한 칸 외곽선을 두른다.
    for (let y=0;y<28;y++) for (let x=0;x<36;x++) {
      const edge = head[y-1]?.[x] || head[y+1][x] || head[y][x-1] || head[y][x+1];
      const rgb = head[y][x] || (edge ? INK : 0);
      if (rgb) pixels.set([rgb>>16,rgb>>8&255,rgb&255,255],4*(36*y+x));
    }
  }
  ctx.putImageData(sprite,0,0);
  return cv;
}

// 원본 미니페이스온을 작은 팔레트로 양자화한 뒤 불투명한 픽셀 주위에 1칸 외곽선을 둔다.
const PIXEL_PALETTE = [
  0x10112a,0x2a2033,0x583443,0x8b4a46,0xbe6350,0xec8761,0xffad77,0xffd49b,0xffefce,0xfffdf6,
  0x891744,0xcd1641,0xfa2847,0xff6262,0xffa08c,0x965117,0xe79226,0xffd12d,0xfffa70,
  0x234390,0x246cd5,0x41bcff,0x534482,0xa369ce,0x58586d,0x9197aa,0xcad2de,
  0x0c5349,0x0b9971,0x62d353,0xb5ef68,0x988373,0xcdbaa2,
].map(c => [c >> 16, c >> 8 & 255, c & 255]);

export function pixelPhoto(img, size) {
  const cv = document.createElement("canvas");
  cv.width = cv.height = size;
  const g = cv.getContext("2d");
  g.imageSmoothingQuality = "high";
  g.drawImage(img,1,1,size-2,size-2);
  const src = g.getImageData(0,0,size,size).data, out = g.createImageData(size,size);
  const stride = size*4;
  for (let i=0; i<src.length; i+=4) {
    if (src[i+3] < 128) {
      if (![i-4,i+4,i-stride,i+stride].some(j => src[j+3] >= 128)) continue;
      out.data.set(PIXEL_PALETTE[0],i);
    } else {
      let best = Infinity, chosen;
      for (const rgb of PIXEL_PALETTE) {
        const d = (src[i]-rgb[0])**2 + 1.5*(src[i+1]-rgb[1])**2 + (src[i+2]-rgb[2])**2;
        if (d < best) { best = d; chosen = rgb; }
      }
      out.data.set(chosen,i);
    }
    out.data[i+3] = 255;
  }
  g.putImageData(out,0,0);
  return cv;
}
