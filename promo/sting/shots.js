// FCLM 스팅 — 장면(S1–S8). index.html의 helpers(kf·mc·dblur·cursor·ic…) 위에서 돈다.
// 실제 FCLM 내용: 질문·답변·추천 스쿼드는 로컬 FCLM에 실제로 물어본 결과(2026-12-22), 아이콘은 sidebar.js, 아바타는 bot-avatar.js.

// 사이트 사이드바 아이콘 (24 viewBox, stroke 1.9)
const SB={
  home:'<path d="M4 10.5 12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1z"/>',
  record:'<circle cx="11" cy="11" r="6"/><path d="m20 20-4.2-4.2"/><path d="M11 8.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4z"/>',
  tools:'<rect x="5" y="3.5" width="14" height="17" rx="2.5"/><path d="M8.5 8h7M8.5 12.5h2M13.5 12.5h2M8.5 16.5h2M13.5 16.5h2"/>',
  efficiency:'<path d="M4 17 9.5 11.5l4 4L20 9"/><path d="M15 9h5v5"/>',
  squad:'<rect x="4" y="3.5" width="16" height="17" rx="2"/><path d="M4 12h16M8.5 3.5v3h7v-3M8.5 20.5v-3h7v3"/><circle cx="12" cy="12" r="2.2"/>',
};
const sbi=(d,s,sw=1.9)=>`<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;

const Q='레알 좋아하는데, 600억으로 나한테 맞는 팀 없을까?';
const PLACEHOLDER='레알이랑 바르샤 중에 랭커 승률이 더 높은 팀컬러는 어디야?';
const FORMS=[['4-2-2-2',35.3],['4-2-2-1-1',27.0],['4-2-3-1',20.4],['4-1-4-1',6.2],['4-1-2-3',3.6]];
// 추천 스쿼드 (4-2-2-2, 공격 방향 →): spid, x, y (0–1)
const XI=[[268005479,.05,.5],[863239231,.25,.08],[866241637,.21,.36],[852205452,.21,.64],[886228618,.25,.92],
  [868045674,.42,.32],[848239053,.42,.68],[867001040,.63,.1],[856238794,.63,.9],[877138449,.86,.3],[863231747,.86,.7]];
const XL=[[0,2],[0,3],[1,2],[2,3],[3,4],[2,5],[3,6],[5,6],[1,7],[4,8],[5,7],[6,8],[5,9],[6,10],[9,10],[7,9],[8,10]];

// ───────── art for the S6 cards (no text inside) ─────────
function artSquad(id,w,h){
  const P=([,x,y])=>[34+x*(w-68),92+y*(h-150)];
  let s=`<defs><linearGradient id="${id}g" x1="0" y1="0" x2=".7" y2="1"><stop offset="0" stop-color="#111827"/><stop offset=".55" stop-color="#1E2F52"/><stop offset="1" stop-color="#294376"/></linearGradient>
  <radialGradient id="${id}t" cx=".95" cy="0" r=".8"><stop offset="0" stop-color="#3CC8F0" stop-opacity=".5"/><stop offset="1" stop-color="#3CC8F0" stop-opacity="0"/></radialGradient>
  ${XI.map((p,i)=>{const[x,y]=P(p);return`<clipPath id="${id}c${i}"><circle cx="${x}" cy="${y}" r="29"/></clipPath>`}).join('')}</defs>
  <rect width="${w}" height="${h}" fill="url(#${id}g)"/><rect width="${w}" height="${h}" fill="url(#${id}t)"/>`;
  for(let i=0;i<7;i++)s+=`<rect x="${w*i/7}" width="${w/14}" height="${h}" fill="#fff" opacity=".025"/>`;
  s+=`<g fill="none" stroke="#fff" stroke-opacity=".2" stroke-width="2"><rect x="18" y="18" width="${w-36}" height="${h-36}" rx="6"/><path d="M${w/2} 18V${h-18}"/><circle cx="${w/2}" cy="${h/2}" r="46"/>
  <path d="M18 ${h*.3}h56v${h*.4}h-56M${w-18} ${h*.3}h-56v${h*.4}h56"/></g><g stroke="#fff" stroke-opacity=".22" stroke-width="2">`;
  for(const[a,b]of XL){const A=P(XI[a]),B=P(XI[b]);s+=`<path d="M${A[0]} ${A[1]}L${B[0]} ${B[1]}"/>`;}
  s+='</g>';
  XI.forEach((p,i)=>{const[x,y]=P(p);
    s+=`<circle cx="${x}" cy="${y}" r="31" fill="#1B1C22" stroke="#fff" stroke-opacity=".45" stroke-width="1.5"/>
    <image href="assets/p/${p[0]}.png" x="${x-36}" y="${y-33}" width="72" height="72" clip-path="url(#${id}c${i})"/>`;});
  return s;
}
function artMeta(id,w,h){
  let s=`<defs><linearGradient id="${id}g" x1="0" y1="0" x2=".8" y2="1"><stop offset="0" stop-color="#111827"/><stop offset=".6" stop-color="#1E2F52"/><stop offset="1" stop-color="#2B4C80"/></linearGradient>
  <radialGradient id="${id}t" cx=".9" cy=".05" r=".8"><stop offset="0" stop-color="#3CC8F0" stop-opacity=".45"/><stop offset="1" stop-color="#3CC8F0" stop-opacity="0"/></radialGradient></defs>
  <rect width="${w}" height="${h}" fill="url(#${id}g)"/><rect width="${w}" height="${h}" fill="url(#${id}t)"/>
  <g fill="none" stroke="#fff" stroke-opacity=".12" stroke-width="2">${[.4,.6,.8,1].map(r=>`<circle cx="${w*.95}" cy="${h*1.15}" r="${w*r}"/>`).join('')}</g>`;
  const x0=36,full=w-72,y0=92,bh=24,gap=20;
  FORMS.forEach(([,v],i)=>{const y=y0+i*(bh+gap),bw=Math.max(18,full*v/35.3);
    s+=`<rect x="${x0}" y="${y}" width="${full}" height="${bh}" rx="${bh/2}" fill="#fff" opacity=".06"/>
    <rect x="${x0}" y="${y}" width="${bw}" height="${bh}" rx="${bh/2}" fill="${i?'#2F6BFF':'#3CC8F0'}" opacity="${i?.85:1}"/>`;});
  s+=`<rect x="${x0-8}" y="${y0-8}" width="${full+16}" height="${bh+16}" rx="${(bh+16)/2}" fill="none" stroke="#fff" stroke-opacity=".8" stroke-width="2"/>`;
  return s;
}

// ───────── layout measured after fonts load ─────────
const M={};
const WORD_AR=494/94, LOGO_AR=759/160;
function init(){
  const c=document.createElement('canvas').getContext('2d');
  const tw=(font,t)=>{c.font=font;return c.measureText(t).width};
  // header lockup: disc 132 + gap 34 + wordmark + gap + pill = 589 (x474–1063)
  const b=tw('500 100px Inter','fclm.kr')/100;
  const hw=(589-132-34)/(WORD_AR+.34+.5*b+.76);
  Object.assign(M,{hw,ww:hw*WORD_AR,px:166+hw*WORD_AR+.34*hw,pf:.5*hw,pp:.38*hw,ph:1.0*hw});
  // typing: 2–3 quick keys (half-frame apart), then a short hold; f119 → f150
  M.prompt=[...Q];
  const groups=[2,3,2,3,3,2,3,3,3,3,3],t=[];let k=119;
  const inner=.5,between=(150-119-inner*(M.prompt.length-groups.length))/(groups.length-1);
  groups.forEach((g,gi)=>{for(let i=0;i<g;i++){t.push(k);if(i<g-1)k+=inner;}k+=between;});
  M.ptimes=t;
  if(groups.reduce((a,b)=>a+b)!==M.prompt.length)throw new Error('typing groups ≠ prompt length');
  const wq=Math.max(tw('700 100px InterB','Squad'),tw('700 100px InterB','Meta'))/100;
  M.tf=(538-52)/wq;
  const host=document.createElement('div');host.className='full';host.style.visibility='hidden';
  host.innerHTML=pageHTML(0);document.getElementById('stage').appendChild(host);
  const r=host.querySelector('#kp').getBoundingClientRect(),s=document.getElementById('stage').getBoundingClientRect();
  const rects=[...host.querySelector('#kp').getClientRects()],last=rects[rects.length-1];
  M.kx=last.left-s.left+last.width*.5;M.ky=last.bottom-s.top;
  M.shift=clamp(585-M.ky,-160,160);
  host.remove();
}

// ───────── S1 header + window + click (f0–71) ─────────
const LY=[[0,932],[2,776],[5,683],[10,608],[24,546],[37,536],[71,502]];
const CX=[[27,891],[36,808],[44,770],[50,705],[56,629],[59,587],[65,566],[71,555]];
const CY=[[27,393],[36,386],[44,383],[48,402],[52,478],[56,564],[59,546],[65,536],[71,531]];
const CR=[[27,-22],[38,-30],[44,-32],[47,-52],[51,-118],[54,-110],[57,-62],[61,-14],[66,0],[71,0]];
const zoom1=f=>f<46?1:f<60?lerp(1,1.2,E.io3((f-46)/14)):f<61?1.2:lerp(1.2,1.04,E.in3((f-61)/10));
function formationCard(){ // 홈 '공식경기 · 포메이션 분포' 카드 (실제 수치)
  const rows=FORMS.map(([n,v],i)=>`<div style="position:relative;display:flex;align-items:center;height:38px;padding:0 12px;border-radius:12px;${i?'':'box-shadow:inset 0 0 0 1.5px rgba(255,255,255,.85);'}">
     <span style="width:96px;font:500 17px Inter;color:#E6E8EE">${n}</span>
     <span style="flex:1;height:12px;margin-right:10px"><span style="display:block;height:100%;width:${v/35.3*100}%;border-radius:3px;background:#2F7FF0"></span></span>
     <span style="width:56px;text-align:right;font:500 17px Inter;color:#C9CED8">${v.toFixed(1)}%</span></div>`).join('');
  return`<div style="position:absolute;left:356px;top:295px;width:344px;height:560px;border-radius:34px;background:#17181D;box-shadow:0 0 0 1px rgba(255,255,255,.06),0 18px 44px rgba(17,24,39,.22);padding:24px 18px">
    <div style="display:flex;gap:18px;font:600 18px Pret;white-space:nowrap;color:#8C92A0;margin:2px 4px 18px"><span style="color:#fff">공식경기</span><span>감독모드</span><span>오늘의 메타</span></div>
    <div style="display:inline-flex;gap:4px;padding:4px;border-radius:12px;background:#22242B;font:600 16px Pret;margin-bottom:16px"><span style="padding:7px 12px;border-radius:9px;background:#33363F;color:#fff">포메이션 분포</span><span style="padding:7px 12px;color:#9AA0AC">팀컬러 분포</span></div>
    <div style="display:flex;flex-direction:column;gap:6px">${rows}</div></div>`;
}
function hubWindow(f){
  const op=kf(f,[[0,0],[14,0],[15,.53],[19,.7],[24,1]]);
  if(op<=0)return'';
  const wy=-.5*f+14*(1-kf(f,[[14,0],[26,1]],E.out3));
  const tile=(x,y,icon,label,o,on)=>`<div style="position:absolute;left:${x-50}px;top:${y-34}px;width:100px;opacity:${o};text-align:center">
    <div style="margin:0 auto;width:68px;height:68px;border-radius:20px;background:${on?'#E6F0FA':'#F1F4F8'};color:${on?'#2F6BFF':'#5D6B82'};display:flex;align-items:center;justify-content:center">${sbi(icon,32,2)}</div>
    <div style="margin-top:9px;font:600 17px Pret;color:${on?'#2F6BFF':'#5D6B82'};white-space:nowrap">${label}</div></div>`;
  return`<div style="position:absolute;left:408px;top:${405+wy}px;width:820px;height:860px;border-radius:93px;background:#FCFDFF;opacity:${op};overflow:hidden;box-shadow:0 0 0 1px rgba(30,47,82,.07),0 40px 90px rgba(41,67,118,.14)">
    <div class="a" style="width:100%;height:64px;background:#F1F6FF;border-bottom:1px solid #E4ECF8"></div>
    <div style="position:absolute;left:206px;top:14px;width:380px;height:36px;border-radius:18px;background:#fff;border:1px solid #DFE7F3;color:#9AA6B8;display:flex;align-items:center;gap:8px;padding-left:12px;font:500 17px Pret">${sbi(SB.record,20,2.2)}구단주명으로 전적검색</div>
    <div class="a" style="width:100%;height:100%;background:radial-gradient(ellipse 560px 260px at 360px 860px,rgba(183,207,235,.6),rgba(183,207,235,0))"></div>
    <div style="position:absolute;left:236px;top:64px;width:1px;height:800px;background:#EDF1F7"></div>
    ${tile(129,334,SB.home,'홈',1,true)}${tile(129,495,SB.squad,'스쿼드메이커',.42,false)}
    ${formationCard()}</div>`;
}
function lockup(f){
  const Y=mc(f,LY),vy=vel(t=>mc(t,LY),f);
  const nop=kf(f,[[1.5,0],[3,1]]),nbl=kf(f,[[2,12],[5,6],[9,1.5],[12,0]]);
  const pop=kf(f,[[4,0],[5,1]]),pbl=kf(f,[[4,18],[5,14],[8,6],[12,1.5],[15,0]]),pdx=f<4?15:15*Math.pow(.8,f-4);
  const ring=kf(f,[[53,0],[58,1]],E.out2),rs=kf(f,[[53,.9],[60,1]],E.out3);
  const fl=dblur(0,Math.min(22,Math.abs(vy)*.3));
  return`<div style="position:absolute;left:474px;top:${Y-110}px;width:640px;height:220px;${flt(fl)}">
    ${ring>0?`<div style="position:absolute;left:-21px;top:23px;width:174px;height:174px;border-radius:50%;opacity:${ring};transform:scale(${rs});background:radial-gradient(circle closest-side,#D5F3FF 72%,#F7FEFF 92%,rgba(247,254,255,0) 100%)"></div>`:''}
    <div style="position:absolute;left:0;top:44px;width:132px;height:132px;border-radius:50%;background:#FBFCFE;box-shadow:0 0 0 1px #E8E8EA,0 8px 22px rgba(30,47,82,.08)">${img('mark-dark',26,66-80*MARK_AR/2,80)}</div>
    ${nop>0?img('word-dark',166,110-M.hw/2,M.ww,`opacity:${nop};${flt(rb(nbl))}`):''}
    ${pop>0?`<div style="position:absolute;left:${M.px+pdx}px;top:${110-M.ph/2}px;height:${M.ph}px;padding:0 ${M.pp}px;border-radius:999px;background:#2F2E2F;color:#fff;font:500 ${M.pf}px/${M.ph}px Inter;opacity:${pop};white-space:nowrap;${flt(rb(pbl))}">fclm.kr</div>`:''}
  </div>`;
}
const S1={f0:0,f1:71,render(f){
  const bg=mix('#B7CFEB','#FDFDFB',E.io2(clamp(f/28)));
  const z=zoom1(f),zb=Math.abs(vel(zoom1,f))*45;
  let h=`<div class="full" style="background:${bg}"></div>
    <div class="full" style="background:radial-gradient(ellipse 820px 300px at 540px 1130px,#DBEEFD,rgba(219,238,253,0))"></div>
    <div class="full" style="opacity:${1-E.io2(clamp(f/28))};background:radial-gradient(ellipse 620px 420px at 540px ${mc(f,LY)+60}px,rgba(150,188,232,.75),rgba(150,188,232,0))"></div>
    <div class="full" style="transform-origin:540px 540px;transform:scale(${z});${flt(rb(zb))}">${hubWindow(f)}${lockup(f)}</div>`;
  if(f>=27){
    const x=mc(f,CX),y=mc(f,CY);
    const sc=kf(f,[[56,1],[62,1.55]],E.out3)*kf(f,[[69,1],[71,.85]],E.io2);
    h+=cursor(x,y,{rot:mc(f,CR),sc,op:kf(f,[[27,0],[28.5,1]]),vx:vel(t=>mc(t,CX),f),vy:vel(t=>mc(t,CY),f)});
  }
  return h;
}};

// ───────── S2 icon + orbit (f72–100): 네 사각형 = 사이트의 네 기능 ─────────
const SQ=[['#FFFFFF',180,SB.record,'#1E2F52'],['#2F6BFF',270,SB.tools,'#fff'],['#3CC8F0',0,SB.efficiency,'#fff'],['#4ED6A0',90,SB.squad,'#fff']];
const ROW=[[557,507],[612,507],[661,507],[709,507]];
function s2geo(f){
  const t=clamp((f-72)/14),k4=Math.pow(1-t,4);
  const li=E.in3(clamp((f-88)/12));
  const size=f<86?lerp(276,178,E.out5(t)):f<88?lerp(178,174,(f-86)/2):lerp(174,40,li);
  const cx=lerp(540,557,li),cy=lerp(540,507,li),drift=-.3*Math.max(0,f-86);
  const sq=SQ.map(([c,a],i)=>{
    const ang=(a+230*k4+drift)*Math.PI/180,r=216+330*Math.pow(1-t,3);
    let x=540+r*Math.cos(ang),y=540+r*Math.sin(ang),s=92,rot=230*k4+drift,rad=26;
    if(f>88){x=lerp(x,ROW[i][0],li);y=lerp(y,ROW[i][1],li);s=lerp(92,i?36:30,li);rot=lerp(rot,0,li);rad=lerp(26,s/2,li);}
    return{c,x,y,s,rot,rad};
  });
  return{size,cx,cy,sq};
}
const S2={f0:72,f1:100,render(f){
  const g=s2geo(f);
  const halo=(f<86?kf(f,[[72,180],[75,240],[86,326]],E.out2):326)*(f>88?g.size/174:1);
  const hop=kf(f,[[72,0],[74,1]])*(1-E.in2(clamp((f-90)/8)));
  const gb=f>=88?kf(f,[[88,.3],[100,6]],E.in2):0;
  const sv=Math.abs(vel(t=>s2geo(t).size,f));
  let h=`<div class="full" style="background:#FDFDFB"></div><div class="full" style="${flt(rb(gb))}">`;
  h+=`<div style="position:absolute;left:${g.cx-halo/2}px;top:${g.cy-halo/2}px;width:${halo}px;height:${halo}px;border-radius:50%;background:#E9E9E7;opacity:${hop}"></div>`;
  g.sq.forEach((q,i)=>{
    const vx=vel(t=>s2geo(t).sq[i].x,f),vy=vel(t=>s2geo(t).sq[i].y,f);
    const fl=dblur(Math.min(14,Math.abs(vx)*.22),Math.min(14,Math.abs(vy)*.22));
    const iop=1-clamp((f-90)/6);
    h+=`<div style="position:absolute;left:${q.x-q.s/2}px;top:${q.y-q.s/2}px;width:${q.s}px;height:${q.s}px;border-radius:${q.rad}px;background:${q.c};color:${SQ[i][3]};display:flex;align-items:center;justify-content:center;transform:rotate(${q.rot}deg);${i===0?'box-shadow:0 0 0 1px #E3E8EF,0 4px 14px rgba(30,47,82,.10);':'box-shadow:0 6px 16px rgba(30,47,82,.10);'}${flt(fl)}"><div style="opacity:${iop};display:flex">${sbi(SQ[i][2],q.s*.5,2)}</div></div>`;
  });
  const s=g.size;
  h+=`<div style="position:absolute;left:${g.cx-s/2}px;top:${g.cy-s/2}px;width:${s}px;height:${s}px;border-radius:28%;background:linear-gradient(160deg,#294376,#1E2F52);box-shadow:inset 0 1px 0 rgba(255,255,255,.18),0 ${s*.07}px ${s*.16}px rgba(30,47,82,.28);${flt(rb(Math.min(6,sv*.25)))}">${img('mark-white',s*.18,s/2-s*.64*MARK_AR/2,s*.64)}</div>`;
  return h+'</div>';
}};

// ───────── S3 browser + FCLM chat + glass prompt (f101–158) ─────────
const PAN=[[115,0,0],[117,9],[118,22],[119,38],[120,54],[121,68],[123,90],[126,110],[130,125,0]];
const BW=[[115,726,0],[117,716],[120,736],[123,748],[126,744],[129,733],[132,722],[135,727],[138,726,0]];
const BH=[[115,80,0],[116,82],[118,124],[120,172],[123,218],[126,240],[129,226],[132,227],[135,229],[138,228,0]];
const lift3=f=>f<=136?0:-.000587*Math.pow(f-136,4);
function wallpaper(x,y,extra=''){
  const w=1480,h=1300,ox=200,oy=538,id='w'+Math.round(x)+'_'+Math.round(y);
  return`<svg style="position:absolute;left:${x}px;top:${y}px;${extra}" width="${w}" height="${h}">
  <defs><linearGradient id="${id}g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1E2F52"/><stop offset=".35" stop-color="#294376"/><stop offset="1" stop-color="#769CC2"/></linearGradient>
  <radialGradient id="${id}t" cx="${(1010+ox)/w}" cy="${(600-oy)/h}" r=".4"><stop offset="0" stop-color="#3CC8F0" stop-opacity=".5"/><stop offset="1" stop-color="#3CC8F0" stop-opacity="0"/></radialGradient></defs>
  <rect width="${w}" height="${h}" fill="url(#${id}g)"/><rect width="${w}" height="${h}" fill="url(#${id}t)"/>
  <g fill="none" stroke="#fff" stroke-width="2"><circle cx="${780+ox}" cy="${1010-oy}" r="330" stroke-opacity=".4"/>
  <path d="M0 ${760-oy}H${w}M0 ${1150-oy}H${w}" stroke-opacity=".28" stroke-width="1.6"/><path d="M${150+ox} 0V${h}" stroke-opacity=".28" stroke-width="1.6"/></g>
  <path transform="translate(${150+ox} ${760-oy})" d="M0 -24C2 -6 6 -2 24 0C6 2 2 6 0 24C-2 6 -6 2 -24 0C-6 -2 -2 -6 0 -24Z" fill="#fff"/></svg>`;
}
function browserBar(){
  const nav=(d,x)=>`<div style="position:absolute;left:${x}px;top:14px;color:rgba(255,255,255,.55)">${sbi(d,34,2)}</div>`;
  return`<div style="position:absolute;left:-200px;top:425px;width:1480px;height:50px;background:linear-gradient(#1b1b1c,#060607);border-top:2px solid #686866"></div>
  <div style="position:absolute;left:-200px;top:475px;width:1480px;height:2px;background:#000"></div>
  <div style="position:absolute;left:-200px;top:477px;width:1480px;height:61px;background:#121A2B;border-bottom:1px solid rgba(255,255,255,.08)"></div>
  <div style="position:absolute;left:0;top:477px;width:1080px;height:61px;color:#fff">
    ${nav('<path d="m14.5 6-6 6 6 6"/>',300)}${nav('<path d="m9.5 6 6 6-6 6"/>',350)}${nav('<path d="M19 12a7 7 0 1 1-2.1-5M19 4.5V9h-4.5"/>',412)}
    <div style="position:absolute;left:500px;top:8px;width:640px;height:45px;border-radius:23px;background:rgba(255,255,255,.10)"></div>
    ${img('mark-white',531,30.5-53*MARK_AR/2,53)}
    <div style="position:absolute;left:600px;top:0;height:61px;font:500 32px/61px Inter;white-space:nowrap;letter-spacing:-.01em">fclm.kr<span style="color:rgba(255,255,255,.45);font:500 26px/61px Pret;margin-left:16px">FC Online 랭커 데이터 기반 AI</span></div>
  </div>`;
}
function hero(f){
  const ty=kf(f,[[116,0],[126,-14]],E.out3);
  return`<div style="position:absolute;left:0;top:${ty}px;width:1080px">
    ${img('bot',540-42,580,84)}
    <div style="position:absolute;left:0;top:676px;width:1080px;text-align:center;font:700 44px Pret;color:#fff;letter-spacing:-.02em">구단주님, 처음 뵙네요!</div></div>`;
}
function hangulPartial(ch){
  const c=ch.charCodeAt(0)-0xAC00;
  if(c<0||c>=11172)return'';
  const jong=c%28;
  return jong?String.fromCharCode(ch.charCodeAt(0)-jong):'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'[Math.floor(c/588)];
}
function promptText(f){
  const n=M.ptimes.filter(t=>t<=f+1e-6).length;
  let s=M.prompt.slice(0,n).join('');
  const nx=M.ptimes[n];
  if(n<M.prompt.length&&nx-f<=.5+1e-6&&(n===0||nx-M.ptimes[n-1]>=1))s+=hangulPartial(M.prompt[n]);
  return s;
}
function promptBox(f,panY,ey){
  const w=mc(f,BW),h=mc(f,BH);
  const inTop=790+panY+ey,top=f<115?inTop:lerp(inTop,600,E.out3(clamp((f-115)/11))),left=540-w/2;
  const k=kf(f,[[116,0],[121,1]],E.io2);
  const text=promptText(f),typing=text.length>0;
  const tool=(d,x)=>`<div style="position:absolute;left:${x}px;top:162px;color:#fff;opacity:.95">${ic(d,32,2.4)}</div>`;
  return`<div style="position:absolute;left:${left}px;top:${top}px;width:${w}px;height:${h}px;border-radius:${Math.min(60,h/2)}px;overflow:hidden;box-shadow:0 24px 60px rgba(12,24,52,.32),inset 0 0 0 1.5px rgba(255,255,255,.42)">
    ${wallpaper(-200-left,538+panY+ey-top,'filter:blur(26px) brightness(1.2) saturate(1.15)')}
    <div class="a" style="width:100%;height:100%;background:linear-gradient(180deg,rgba(255,255,255,.30),rgba(214,232,250,.14) 60%,rgba(214,232,250,.22))"></div>
    <div class="a" style="width:100%;height:100%;border-radius:inherit;box-shadow:inset 0 2px 0 rgba(255,255,255,.95),inset 0 0 0 1px rgba(255,255,255,.5)"></div>
    <div style="position:absolute;left:0;top:0;width:${w}px;height:80px;opacity:${1-k}">
      <div style="position:absolute;left:18px;top:18px;width:44px;height:44px;border-radius:50%;background:rgba(255,255,255,.16);color:#fff;display:flex;align-items:center;justify-content:center">${ic(I.plus,26,2.6)}</div>
      <div style="position:absolute;left:80px;top:0;height:80px;font:500 25px/80px Pret;color:rgba(255,255,255,.62);white-space:nowrap">${PLACEHOLDER}</div>
      <div style="position:absolute;right:18px;top:18px;width:44px;height:44px;border-radius:50%;background:rgba(255,255,255,.22);color:#fff;display:flex;align-items:center;justify-content:center">${ic('<path d="M16 25V8M9 14.5L16 7.5L23 14.5"/>',24,3)}</div>
    </div>
    <div style="position:absolute;left:${w/2-363}px;top:0;width:726px;height:228px;transform-origin:363px 0;transform:scale(${w/726});opacity:${k}">
      <div style="position:absolute;left:46px;top:38px;width:634px;font:500 38px/50px Inter,Pret;color:#fff;letter-spacing:-.015em;word-break:keep-all">${typing?text:`<span style="color:rgba(255,255,255,.6)">${PLACEHOLDER.slice(0,18)}…</span>`}<span style="display:inline-block;width:3px;height:42px;margin-left:3px;vertical-align:-8px;background:#fff;border-radius:2px"></span></div>
      ${tool(I.plus,42)}${tool(I.image,96)}${tool(I.mic,150)}
      <div style="position:absolute;left:${726-44-51}px;top:${228-36-51}px;width:51px;height:51px;border-radius:50%;background:#2F6BFF;color:#fff;display:flex;align-items:center;justify-content:center;box-shadow:0 4px 12px rgba(20,60,160,.35)">${ic('<path d="M16 25V8M9 14.5L16 7.5L23 14.5"/>',28,3)}</div>
    </div></div>`;
}
const S3={f0:101,f1:158,render(f){
  const panY=-mc(f,PAN),vpy=vel(t=>-mc(t,PAN),f);
  const es=1+.035*Math.pow(.82,f-101),ey=16*Math.pow(.82,f-101);
  const eb=kf(f,[[101,3],[105,1.2],[110,0]],E.out2);
  const sy=lift3(f),vsy=Math.abs(vel(lift3,f));
  const lb=dblur(Math.min(8,vsy*.08),vsy*.29*(vsy/25));
  let h=`<div class="full" style="background:#FDFDFB"></div>
  <div class="full" style="transform:translateY(${sy}px);${flt(lb)}">
   <div class="full" style="transform-origin:557px 507px;transform:translate(0,${panY+ey}px) scale(${es});${flt(rb(eb),dblur(0,Math.abs(vpy)*.25))}">
    ${wallpaper(-200,538)}${browserBar()}${hero(f)}
   </div>
   ${promptBox(f,panY,ey)}`;
  if(f>=102){
    const cy=t=>lerp(1130,842,E.out5(clamp((t-102)/10)))-mc(t,PAN)+(t>119?1.6*(t-119):0);
    const cx=t=>lerp(430,322,E.out3(clamp((t-102)/10)))+(t>119?.8*(t-119):0);
    const sc=kf(f,[[113,1],[115,.84],[117,1]],E.io2);
    h+=cursor(cx(f),cy(f)+ey,{sc,op:kf(f,[[102,0],[103,1],[121,1],[125,0]]),vx:vel(cx,f),vy:vel(cy,f)});
  }
  h+=`</div><div class="full" style="background:#E6F4FE;opacity:${kf(f,[[154,0],[158,.9]],E.in2)}"></div>`;
  return h;
}};

// ───────── S4 answer page (f159–186): 실제 답변 ─────────
function pageHTML(sh){
  const row=(cells,head)=>`<div style="display:grid;grid-template-columns:70px 230px 150px 90px 80px 1fr;align-items:center;height:56px;border-bottom:1px solid #ECEEF2;font:${head?'600 22px':'500 25px'} Inter,Pret;color:${head?'#9AA3B2':'#1C1F26'}">${cells.map(c=>`<span style="white-space:nowrap">${c}</span>`).join('')}</div>`;
  const ss=(s,t)=>`${img('p/s_'+s,0,0,30,'position:static;vertical-align:-4px;margin-right:8px')}${t}`;
  return`<div style="position:absolute;left:120px;top:${sh}px;width:840px;height:1400px">
    <div style="position:absolute;top:200px;font:500 25px Pret;color:#9AA3B2;white-space:nowrap;display:flex;align-items:center;gap:12px">${img('bot',0,0,40,'position:static')}24.0초 동안 작업 · 4단계</div>
    <div style="position:absolute;top:262px;font:700 58px/1.15 Inter,Pret;letter-spacing:-.03em;color:#0F1115;white-space:nowrap">레알 마드리드 4-2-2-2로 짰어요.</div>
    <div style="position:absolute;top:356px;width:840px;font:400 47px/58px Inter,Pret;color:#BCBCBA;word-break:keep-all;letter-spacing:-.015em">레알 랭커들이 가장 많이 쓰는 포메이션이고, 그 포메이션으로 실제 경기한 <span id="kp" style="font-weight:600;color:#0B0B0C;white-space:nowrap">랭커 스쿼드 209개</span>를 기준으로 자리별 사용률이 높은 카드를 골랐어요.</div>
    <div style="position:absolute;top:730px;font:700 27px Inter,Pret;color:#0F1115;white-space:nowrap;letter-spacing:-.01em">총 급여 314 / 315 · 총액 544억 4,000만 · 예산 600억 중 55억 6,000만 남음</div>
    <div style="position:absolute;top:790px;width:840px">
      ${row(['자리','선수','시즌','강화','급여','사용률'],true)}
      ${row(['GK','카시야스',ss('ln','LN'),'12강','20','12.9%'])}
      ${row(['CB','안토니오 뤼디거',ss('fac','FAC'),'10강','27','26.8%'])}
      ${row(['CB','A. 추아메니',ss('26tots','26 TOTS'),'10강','31','23.9%'])}
      ${row(['RB','페를랑 멘디',ss('evo_cu','EVO-CU'),'12강','26','20.1%'])}
    </div>
  </div>`;
}
const OFF=[[159,420],[160,315],[161,210],[162,170],[163,140],[164,116],[165,96],[166,81],[167,66.7],[168,54.9],[169,45.2],[170,37.2],[171,30.6],[172,25.2],[173,20.7],[174,17],[175,14],[176,10.6],[177,7.4],[178,4.6],[179,2.2],[180,0],[181,-1.1],[182,-2.2],[183,-3.2],[184,-4.2],[185,-5.1],[186,-6],[214,-34]];
const off4=f=>mc(f,OFF);
function page(f,extraFilter=''){
  const o=off4(f),b=kf(f,[[159,24],[160,15],[161,8],[162,4.5],[163,3],[165,1.5],[168,0]]);
  return`<div class="full" style="transform:translateY(${o}px);${flt(dblur(b*.25,b),extraFilter)}">${pageHTML(M.shift)}</div>`;
}
const S4={f0:159,f1:186,render(f){
  const bg=mix('#E2F4FE','#FDFDFB',E.out2(clamp((f-159)/6)));
  let h=`<div class="full" style="background:${bg}"></div>${page(f)}`;
  const cx=t=>M.kx+(t>180?2.4*Math.pow(t-180,1.25):0),cy=t=>M.ky+M.shift+6+off4(t);
  h+=cursor(cx(f),cy(f),{rot:22,vx:vel(cx,f),vy:vel(cy,f)});
  return h;
}};

// ───────── S5 card (f187–214): 실제 '추천 스쿼드' 패널 ─────────
const CT=[[187,642],[191,456],[196,395],[200,369],[205,348],[214,312]];
const cardTop=f=>mc(f,CT)+kf(f,[[207,0],[214,-70]],E.in3);
const S5={f0:187,f1:214,render(f){
  const top=cardTop(f)-24,vy=vel(cardTop,f);
  const sc=kf(f,[[207,1],[214,.95]],E.in2);
  const cb=kf(f,[[187,2.6],[189,3.8],[193,1.8],[197,.6],[201,0]],E.io2);
  const gb=f>=207?kf(f,[[207,1],[214,7]],E.in2):0;
  const pb=kf(f,[[187,.3],[195,2.5]],E.out2);
  let h=`<div class="full" style="background:#FDFDFB"></div><div class="full" style="${flt(rb(gb))}">`;
  h+=page(f,rb(pb));
  h+=`<div class="full" style="background:#1E2F52;opacity:${kf(f,[[187,0],[196,.06]])}"></div>`;
  h+=`<div style="position:absolute;left:203px;top:${top}px;width:675px;height:900px;border-radius:64px 64px 0 0;overflow:hidden;background:#1B1C22;box-shadow:0 -6px 50px rgba(17,24,39,.28),0 0 0 1px rgba(255,255,255,.06);transform-origin:337px 0;transform:scale(${sc});${flt(dblur(cb*.3+Math.abs(vy)*.02,cb+Math.abs(vy)*.04))}">
    ${img('squad-panel',-4,6,683)}
    <div style="position:absolute;left:301px;top:9px;width:74px;height:7px;border-radius:4px;background:rgba(255,255,255,.32)"></div>
  </div>`;
  return h+'</div>';
}};

// ───────── S6 two cards (f215–244): 스쿼드메이커 · 오늘의 메타 ─────────
function glassCard(id,art,title,pill){
  const W=538,H=348,F=M.tf,base=H+F*.1;
  const pw=pill.length*19+44;
  const txt=(extra)=>`<text x="22" y="${base}" font-family="InterB" font-weight="700" font-size="${F}" letter-spacing="${-F*.035}" ${extra}>${title}</text>`;
  return`<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" style="display:block">
   <defs><clipPath id="${id}c"><rect width="${W}" height="${H}" rx="57"/></clipPath>
   <filter id="${id}f" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="14"/></filter>
   <filter id="${id}h" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="7"/></filter>
   <clipPath id="${id}t">${txt('')}</clipPath>
   <clipPath id="${id}p"><rect x="22" y="22" width="${pw}" height="44" rx="22"/><circle cx="${W-46}" cy="44" r="24"/></clipPath>
   <linearGradient id="${id}l" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".62"/><stop offset=".7" stop-color="#fff" stop-opacity=".3"/></linearGradient>
   <g id="${id}a">${art}</g></defs>
   <g clip-path="url(#${id}c)">
    <use href="#${id}a"/>
    ${txt(`fill="#0A1630" opacity=".25" transform="translate(0 6)" filter="url(#${id}h)"`)}
    <g clip-path="url(#${id}t)"><use href="#${id}a" filter="url(#${id}f)"/><rect width="${W}" height="${H}" fill="url(#${id}l)"/></g>
    ${txt('fill="none" stroke="#fff" stroke-opacity=".75" stroke-width="1.4"')}
    <g clip-path="url(#${id}p)"><use href="#${id}a" filter="url(#${id}f)"/><rect width="${W}" height="${H}" fill="#fff" opacity=".26"/></g>
    <rect x="22.5" y="22.5" width="${pw-1}" height="43" rx="21.5" fill="none" stroke="#fff" stroke-opacity=".55"/>
    <circle cx="${W-46}" cy="44" r="23.5" fill="none" stroke="#fff" stroke-opacity=".55"/>
    <text x="${22+pw/2}" y="51" text-anchor="middle" font-family="Pret" font-weight="600" font-size="19" fill="#fff">${pill}</text>
    <g fill="#fff">${[-9,0,9].map(d=>`<circle cx="${W-46+d}" cy="44" r="2.8"/>`).join('')}</g>
   </g></svg>`;
}
let CARDS=null;
function s6y(f,top){
  const exit=f>238?-1.1*Math.pow(f-238,2.2):0,drift=-3*Math.max(0,f-228);
  if(top)return lerp(264,168,E.out5(clamp((f-215)/15)))+drift+exit;
  return lerp(927,552,E.out5(clamp((f-217)/15)))+drift+exit*1.05;
}
const S6={f0:215,f1:244,render(f){
  if(!CARDS)CARDS=[glassCard('k1',artSquad('k1s',538,348),'Squad','스쿼드메이커'),glassCard('k2',artMeta('k2m',538,348),'Meta','오늘의 메타')];
  let h=`<div class="full" style="background:#FDFDFB"></div>`;
  [1,0].forEach(i=>{
    const top=i===0,y=s6y(f,top),vy=Math.abs(vel(t=>s6y(t,top),f));
    const sc=top?lerp(1.08,1,E.out5(clamp((f-215)/15))):1;
    const eb=kf(f,[[top?215:217,12],[top?224:225,0]],E.out2);
    h+=`<div style="position:absolute;left:271px;top:${y}px;width:538px;height:348px;border-radius:57px;box-shadow:0 18px 44px rgba(17,24,39,.2);transform-origin:269px 174px;transform:scale(${sc});${flt(dblur(eb*.6+vy*.03,eb+Math.min(16,vy*.3)))}">${CARDS[i]}</div>`;
  });
  return h;
}};

// ───────── S7 logo disc (f245–300) ─────────
const DT=[[245,569],[250,491],[255,468],[269,456,0]];
const S7={f0:245,f1:300,render(f){
  const D=f<287?168:lerp(168,123,E.in3(clamp((f-287)/13)));
  const cy=f<269?mc(f,DT)+84:540,v=Math.abs(vel(t=>t<269?mc(t,DT)+84:540,f));
  const sm=Math.max(kf(f,[[245,14],[246,7],[248,2.5],[252,0]]),v*.3);
  const zb=f>287?Math.abs(vel(t=>lerp(168,123,E.in3(clamp((t-287)/13))),f))*.18:0;
  return`<div class="full" style="background:#FDFDFB"></div>
  <div style="position:absolute;left:${540-D/2}px;top:${cy-D/2}px;width:${D}px;height:${D}px;border-radius:50%;background:#F6F6F6;box-shadow:0 0 0 1px #E8E8EA,0 10px 30px rgba(30,47,82,.07);${flt(dblur(sm*.12,sm),rb(zb))}">${img('mark-dark',D*.2,D/2-D*.6*MARK_AR/2,D*.6)}</div>`;
}};

// ───────── S8 end card (f301–359): 실제 FCLM 로고 ─────────
const WW=[[301,1650],[302,1350],[303,1110],[304,1049],[309,734],[311,678],[320,563],[342,516],[350,492],[355,450],[359,267],[359.5,225]];
const S8={f0:301,f1:359,render(f){
  const w=mc(f,WW),dw=vel(t=>mc(t,WW),f);
  const rs=clamp(-dw/w,0,.4);
  const xb=Math.min(16,Math.abs(dw)*.04),cb=kf(f,[[350,0],[355,.5],[359,3.5]],E.in2);
  const logo=(ww,op,extra='')=>img('logo-white',540-ww/2,540-ww/LOGO_AR/2,ww,`opacity:${op};${extra}`);
  let h=`<div class="full" style="background:radial-gradient(circle at 540px 540px,#272729 0%,#161618 32%,#020204 78%)"></div>`;
  if(rs>.004){const n=24;for(let i=1;i<=n;i++){const k=i/n;h+=logo(w*(1+rs*2.2*k),.22*Math.pow(1-k,1.6));}}
  h+=logo(w,1,`filter:drop-shadow(0 0 ${5*w/516}px rgba(255,255,255,.55)) drop-shadow(0 0 ${60*w/516}px rgba(190,220,255,.35)) ${dblur(xb,xb*.08)} ${rb(cb)};`);
  const uop=kf(f,[[316,0],[326,1],[351,1],[356,0]]);
  if(uop>0)h+=`<div style="position:absolute;left:0;top:${540+w/LOGO_AR/2+44}px;width:1080px;text-align:center;font:500 34px Inter;letter-spacing:.04em;color:#A7ADB8;opacity:${uop};${flt(rb(cb))}">fclm.kr</div>`;
  return h;
}};

const SHOTS=[S1,S2,S3,S4,S5,S6,S7,S8];
const PRELOAD=['mark-dark','mark-white','word-dark','logo-white','bot','squad-panel',...XI.map(p=>'p/'+p[0]),...['ln','fac','26tots','evo_cu'].map(s=>'p/s_'+s)];
