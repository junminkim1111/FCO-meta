// 포스터 부분만 다시 녹화: 저장해 둔 마지막 스쿼드(state-final.json)로 '기본' 시안을 고른다. 챗봇 호출 없음.
// 결과: public/real/poster.mp4 (+ out/rec/poster.json 마크)
import {chromium} from 'playwright';
import {recorder, CURSOR} from './rec.mjs';

const b = await chromium.launch({channel: 'chrome', headless: false, args: ['--window-size=1600,1100', '--hide-scrollbars']});
const ctx = await b.newContext({viewport: {width: 1600, height: 900}, deviceScaleFactor: 2, storageState: 'capture/state-final.json'});
await ctx.addInitScript(CURSOR);
const p = await ctx.newPage();
await p.goto('http://127.0.0.1:8010/', {waitUntil: 'networkidle'});
await p.evaluate(() => [...document.querySelectorAll('.sb-lb')].find(e => e.textContent === '스쿼드메이커').closest('button,a').click());
await p.waitForTimeout(2000);
await p.click('.sm-ai-fab'); await p.waitForTimeout(1500);
console.log(await p.evaluate(() => document.querySelector('.sm-stat-grid')?.innerText.replace(/\s+/g, ' ')));
await p.mouse.move(1150, 600);
const glide = async (sel, steps = 22) => { const bb = await p.locator(sel).first().boundingBox(); await p.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2, {steps}); return bb; };
const r = await recorder(p, 'out/rec/poster', {w: 3200, h: 1800});
await p.waitForTimeout(600);
await glide('.dm-head:has-text("⋯")'); r.mark('menu'); await p.mouse.down(); await p.mouse.up(); await p.waitForTimeout(700);
await glide('.dm-opt:has-text("스쿼드 이미지 저장하기")', 14); await p.mouse.down(); await p.mouse.up();
await p.waitForTimeout(1400); r.mark('poster_pick');
for (const t of ['Y2K', '픽셀 XI', '매거진']) { await glide(`.sp-tpl:has-text("${t}")`, 14); await p.waitForTimeout(350); }
await glide('.sp-tpl:has-text("기본")', 14); await p.waitForTimeout(300); r.mark('poster_basic'); await p.mouse.down(); await p.mouse.up();
await p.waitForTimeout(2200); r.mark('poster_faces');
await glide('button.sp-save:has-text("다음")', 18); await p.mouse.down(); await p.mouse.up(); r.mark('poster_next');
await p.waitForTimeout(3500); r.mark('poster_final');
const bb = await p.locator('.sp-stage canvas, .sp-stage img, [class*=sp-preview] canvas, [class*=sp-preview] img').first().boundingBox().catch(() => null);
console.log('poster rect', bb);
await p.mouse.move(1500, 860, {steps: 20});
await p.waitForTimeout(1500);
await r.stop('out/rec/poster.mp4');
await b.close();
