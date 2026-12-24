import {chromium} from 'playwright';
const b = await chromium.launch({channel: 'chrome'});
const ctx = await b.newContext({viewport: {width: 1600, height: 900}});
await ctx.addInitScript(() => { try { localStorage.setItem('fclm-guide-seen', '1'); } catch {} });
const p = await ctx.newPage();
await p.goto('http://127.0.0.1:8010/', {waitUntil: 'networkidle'});
await p.fill('#msg', '레알 좋아하는데, 600억으로 나한테 맞는 팀 없을까?');
await p.click('#send');
const t0 = Date.now();
for (let i = 0; i < 90; i++) {
  await p.waitForTimeout(2000);
  const busy = await p.evaluate(() => document.querySelector('#send')?.classList.contains('stop') || document.querySelector('#chat')?.classList.contains('busy') || !!document.querySelector('.streaming, .thinking, [aria-busy="true"]'));
  if (i % 5 === 0) await p.screenshot({path: `out/shots/ask_${i}.png`});
  if (!busy && i > 3) break;
}
console.log('secs', (Date.now() - t0) / 1000);
await p.screenshot({path: 'out/shots/ask_done.png'});
await p.screenshot({path: 'out/shots/ask_full.png', fullPage: true});
console.log(await p.evaluate(() => document.querySelector('#chat')?.innerText.slice(0, 3000)));
await ctx.storageState({path: 'capture/state.json'});
await b.close();
