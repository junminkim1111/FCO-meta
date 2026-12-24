// 실제 FCLM 화면을 녹화한다: 스쿼드 봇 질문 → 수정 2번 → 포스터. 결과: out/rec/main.mp4 + main.json(마크·영역)
import {chromium} from 'playwright';
import fs from 'node:fs';
import {recorder, CURSOR} from './rec.mjs';

const Q = process.env.Q || '레알 좋아하는데, 600억으로 나한테 맞는 팀 없을까?';
const E1 = process.env.E1 || '골키퍼는 쿠르투아로 바꿔줘';
const E2 = process.env.E2 || '예산 500억 안으로 줄여줘';

const b = await chromium.launch({channel: 'chrome', headless: false, args: ['--window-size=1600,1100', '--hide-scrollbars']});
const ctx = await b.newContext({viewport: {width: 1600, height: 900}, deviceScaleFactor: 2, acceptDownloads: true});
await ctx.addInitScript(CURSOR);
const p = await ctx.newPage();
await p.goto('http://127.0.0.1:8010/', {waitUntil: 'networkidle'});
await p.evaluate(() => [...document.querySelectorAll('.sb-lb')].find(e => e.textContent === '스쿼드메이커').closest('button,a').click());
await p.waitForTimeout(2000);
await p.click('.sm-ai-fab'); await p.waitForTimeout(1500);
await p.mouse.move(1250, 500);

const rects = {};
const rect = async (name, sel) => { const r = await p.locator(sel).first().boundingBox().catch(() => null); if (r) rects[name] = r; return r; };
await rect('input', '.sm-chat-input'); await rect('form', 'form:has(.sm-chat-input)');
await rect('pitch', '.sm-pitch-wrap'); await rect('stats', '.sm-stat-grid');
await rect('chat', '.sm-chat-input >> xpath=ancestor::*[contains(@class,"sm-chat") or contains(@class,"chat")][last()]');

const r = await recorder(p, 'out/rec/main', {w: 3200, h: 1800});
const sbusy = () => p.evaluate(() => { const s = document.querySelector('.sm-send-btn .i-stop'); return !!s && getComputedStyle(s).display !== 'none'; });
const glide = async (sel, steps = 22) => { const bb = await p.locator(sel).first().boundingBox(); await p.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2, {steps}); return bb; };
async function say(text, tag) {
  await glide('.sm-chat-input', 18); await p.mouse.down(); await p.mouse.up(); await p.waitForTimeout(250);
  r.mark(`${tag}_type`);
  await p.keyboard.type(text, {delay: 55});
  await p.waitForTimeout(300);
  await glide('.sm-send-btn', 10); r.mark(`${tag}_send`); await p.mouse.down(); await p.mouse.up();
  await p.waitForTimeout(1200);
  for (let i = 0; i < 240 && await sbusy(); i++) await p.waitForTimeout(250);
  r.mark(`${tag}_done`);
  await p.waitForTimeout(1200);
  const apply = p.getByRole('button', {name: '적용하기'}).last();
  if (await apply.isVisible().catch(() => false)) { await glide('button:has-text("적용하기") >> nth=-1'); r.mark(`${tag}_apply`); await apply.click(); await p.waitForTimeout(1800); }
  console.log(tag, (await p.evaluate(() => document.querySelector('.sm-stat-grid')?.innerText.replace(/\s+/g, ' '))));
}
await p.waitForTimeout(800);
await say(Q, 'q');
await say(E1, 'e1');
await say(E2, 'e2');
// 포스터
await glide('.dm-head:has-text("⋯")'); r.mark('menu'); await p.mouse.down(); await p.mouse.up(); await p.waitForTimeout(700);
await glide('.dm-opt:has-text("스쿼드 이미지 저장하기")', 14); await p.mouse.down(); await p.mouse.up();
await p.waitForTimeout(1400); r.mark('poster_pick');
for (const t of ['기본', '매거진', '픽셀 XI']) { await glide(`.sp-tpl:has-text("${t}")`, 14); await p.waitForTimeout(350); }
await glide('.sp-tpl:has-text("Y2K")', 14); await p.waitForTimeout(300); r.mark('poster_y2k'); await p.mouse.down(); await p.mouse.up();
await p.waitForTimeout(2200); r.mark('poster_faces');
await glide('button.sp-save:has-text("다음")', 18); await p.mouse.down(); await p.mouse.up(); r.mark('poster_next');
await p.waitForTimeout(3500); r.mark('poster_final');
await rect('poster', '.sp-stage canvas, .sp-stage img, [class*=sp-preview] canvas, [class*=sp-preview] img');
await p.mouse.move(1500, 860, {steps: 20});
await p.waitForTimeout(1500);
await r.stop('out/rec/main.mp4');
const meta = JSON.parse(fs.readFileSync('out/rec/main.json'));
fs.writeFileSync('out/rec/main.json', JSON.stringify({...meta, rects}, null, 1));
await ctx.storageState({path: 'capture/state-final.json'});
// 포스터 4종 PNG 저장
fs.mkdirSync('public/real', {recursive: true});
for (const [t, name] of [['Y2K', 'y2k'], ['기본', 'basic'], ['매거진', 'magazine'], ['픽셀 XI', 'pixel']]) {
  if (t !== 'Y2K') {
    await p.getByRole('button', {name: '이전'}).click(); await p.waitForTimeout(600);
    await p.getByRole('button', {name: '이전'}).click(); await p.waitForTimeout(600);
    await p.locator(`.sp-tpl:has-text("${t}")`).click(); await p.waitForTimeout(1500);
    await p.getByRole('button', {name: '다음', exact: true}).click(); await p.waitForTimeout(3500);
  }
  const [dl] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', {name: 'PNG 저장'}).click()]);
  await dl.saveAs(`public/real/poster-${name}.png`); console.log('saved', name);
}
await b.close();
