// 내 팀 불러오기(59~76박) · AI 코칭(76~88박) · 홈 문구(96~102박) · 포스터 6장. node etc.mjs <plate>|posters|coachline
import fs from 'node:fs';
import {open, recorder, setValue, strokes, squads, caret, saveCaret} from './lib.mjs';
import {NAME, coach, COACH_Q} from './script.mjs';
import {CSS, CLIP} from './squad.mjs';
import {F, BG} from '../src/beats.js';
import {at} from '../src/cursor.js';

const ms = (beats) => beats * 60000 / 124.005, OUT = new URL('../public/', import.meta.url).pathname;
const [name, probe] = process.argv.slice(2), dbg = probe === 'probe';
const HOME = `body,html{background:${BG}!important} body::before,body::after{display:none!important} header,header *{visibility:hidden!important}
#chat{background:${BG}!important;border-color:transparent!important;box-shadow:none!important} .trace-time{visibility:hidden} #log::-webkit-scrollbar{display:none} #log{scrollbar-width:none}`;
const PLATE = {
  menu: ['noiz', {x: 1177, y: 740, width: 520, height: 243}, 5, 58.8, 64.6], card: ['noiz', CLIP.chat, 3, 63, 69.9], noiz: ['noiz', CLIP.left, 3, 69.1, 76.2],
  coach: ['coach', {x: 912, y: 92, width: 972, height: 890}, 2.5, 75.8, 82.7], coach2: ['coach', {x: 912, y: 92, width: 972, height: 890}, 2.5, 82.5, 88.2],
  coachline: ['coach', {x: 940, y: 582, width: 620, height: 92}, 6, 75, 86],
  home: ['home', {x: 990, y: 300, width: 816, height: 380}, 4, 95.9, 101.6],
};
const typed = (f, text, a, b) => { const st = strokes(text); return f >= F(a) && f <= F(b) ? st[Math.min(st.length - 1, Math.floor((f - F(a)) / (F(b) - F(a)) * st.length))] : null; };

const RUN = {
  async noiz(dsf) {
    const s = await open({dsf, css: CSS, state: 'empty4222'}), {p, step} = s;
    await p.click('.sm-ai-fab'); await step(200);
    await p.evaluate((team) => { window.__team = team; }, {session_id: 'x', mention: `@${NAME}`, formation: '4-2-2-1-1', squad_state: squads.noiz});
    return [s, 58.5, async (f) => {
      const n = typed(f, NAME, 66.4, 68.2), c = at(f);
      if (n) await setValue(p, '.sm-ic-input', n); if (c?.mouse) await p.mouse.move(c.x, c.y);
      if (f === F(63.1)) await p.evaluate(() => { const st = window.setTimeout, cut = {500: 250, 1500: 350}; window.setTimeout = (fn, t, ...a) => { const d = cut[t] ?? t; delete cut[t]; return st(fn, d, ...a); }; }); // 카드가 열리기까지의 기다림만 줄인다
      for (const b of [60.6, 63.2]) { if (f === F(b)) await p.mouse.down(); if (f === F(b + .05)) await p.mouse.up(); } // + → @
      if (f === F(69)) await p.click('.sm-ic-go', {noWaitAfter: true});
    }];
  },
  async coach(dsf) {
    const s = await open({dsf, css: HOME, state: null, path: '/record', team: true}), {p, step} = s;
    await p.evaluate(([a, team]) => { window.__script.push(a); window.__team = team; }, [coach(ms(1)), {session_id: 'x', mention: `@${NAME}`, nickname: NAME, mode: 'official', label: NAME, view: null}]);
    await p.fill('.rec-input', NAME); await p.click('.rec-submit'); await step(30); await p.waitForTimeout(500); await step(30);
    await p.click('.is-ai-coach'); await step(60);
    if (await p.inputValue('#msg') !== COACH_Q) throw new Error('코칭 질문이 녹화본과 다르다: ' + await p.inputValue('#msg'));
    return [s, 75, async (f) => {
      if (f === F(75.2)) await p.click('#send');
      await p.evaluate((mark) => { // 줄인 시간 대신 녹화본의 생각 시간을 그대로 보인다
        let i = 0; for (const e of document.querySelectorAll('.trace-steps *, [class*=trace] *')) if (!e.children.length && /^\d+\.\d초 동안 생각함$/.test(e.textContent)) e.textContent = ['8.0', '16.2'][i++] + '초 동안 생각함';
        const li = [...document.querySelectorAll('#log li')].find((e) => e.textContent.startsWith('수비 라인 좌우가')); if (!li || !mark) return;
        const b = li.querySelector('strong'), log = document.querySelector('#log'); b.style.color = '#3ee37f';
        for (const e of log.querySelectorAll('.msg.bot > *')) if (!e.contains(li)) e.style.opacity = 1 - .75 * mark;
        for (const e of li.parentElement.children) if (e !== li) e.style.opacity = 1 - .75 * mark;
        li.style.color = `rgba(236,237,240,${1 - .7 * mark})`;
      }, Math.min(1, Math.max(0, (f - F(83.2)) / 12)));
    }];
  },
  async home(dsf) {
    const s = await open({dsf, css: HOME, state: null, path: '/'}), {p, step} = s; await step(60); await p.evaluate(() => { document.querySelector('#chat-greeting').textContent = '구단주님, 안녕하세요!'; }); // 사이트 인사말 목록 중 하나로 고정
    return [s, 95, async (f) => { for (let i = 0; i < 3; i++) if (f === F(96.9 + i * .75)) await p.click('#chat-word-roll'); }];
  },
};
if (name === 'posters') { // node etc.mjs posters <0~5>
  const s = await open({dsf: 1, state: 'noiz'}), {p, step} = s; await step(30); fs.mkdirSync(OUT + 'posters', {recursive: true});
  const busy = async (n) => { for (let i = 0; i < n; i++) { await step(6); await p.waitForTimeout(60); } };
  for (const i of [+probe]) {
    await p.locator('button', {hasText: '저장'}).first().click(); await step(40);
    await p.locator('button', {hasText: '이미지'}).first().click(); await busy(15);
    await p.locator('.sp-tpl').nth(i).click(); await busy(25);
    await p.locator('.sp-save:visible', {hasText: '다음'}).click(); await busy(6);
    if (await p.locator('.sm-confirm-yes:visible').count()) await p.locator('.sm-confirm-yes:visible').click();
    for (let k = 0; k < 40 && await p.locator('.sp-save:visible', {hasText: 'PNG'}).isDisabled().catch(() => true); k++) await busy(5);
    await busy(10);
    const url = await p.evaluate(() => document.querySelector('.sp-stage canvas').toDataURL('image/png'));
    fs.writeFileSync(`${OUT}posters/${i}.png`, Buffer.from(url.split(',')[1], 'base64')); console.log('poster', i);
  }
  await s.b.close();
} else {
  const [scene, clip, dsf, a, b] = PLATE[name], [s, from, act] = await RUN[scene](dbg ? 1 : dsf), rec = dbg || name === 'coachline' ? null : recorder(name), pos = [];
  for (let f = F(from); f < F(b); f++) {
    await act(f); await s.step();
    if (dbg) { if ((f - F(from)) % 15 === 0) await s.p.screenshot({path: `/tmp/refweb/e_${name}_${String(f).padStart(4, '0')}.jpg`, type: 'jpeg', quality: 70, clip}); }
    else if (rec && f >= F(a)) { await rec.shot(s.p, clip); if (name === 'card') pos.push([f, ...await caret(s.p, '.sm-ic-input').catch(() => [0, 0, 0])]); }
  }
  await rec?.end(); if (pos.length) saveCaret(name, pos);
  if (name === 'coachline') await s.p.screenshot({path: OUT + 'coachline.png', clip}); // 크게 당겨 볼 한 줄
  s.b.close(); setTimeout(() => process.exit(), 1500);
}
