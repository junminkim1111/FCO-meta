import {open} from './lib.mjs';
const {b, p} = await open();
await p.evaluate(() => [...document.querySelectorAll('.sb-lb')].find(e => e.textContent === '스쿼드메이커').closest('button,a').click());
await p.waitForTimeout(2000);
await p.click('.sm-ai-fab');
await p.waitForTimeout(1500);
await p.screenshot({path: 'out/shots/e5_bot.png'});
const sbusy = () => p.evaluate(() => { const s = document.querySelector('.sm-send-btn .i-stop'); return s && getComputedStyle(s).display !== 'none'; });
async function say(t, name) {
  await p.fill('.sm-chat-input', t); await p.click('.sm-send-btn'); await p.waitForTimeout(1500);
  for (let i = 0; i < 120 && await sbusy(); i++) await p.waitForTimeout(500);
  await p.waitForTimeout(1500); await p.screenshot({path: `out/shots/e5_${name}.png`});
}
await say('레알 좋아하는데, 600억으로 나한테 맞는 팀 없을까?', 'a');
console.log((await p.evaluate(() => document.querySelector('.sm-chat-log, [class*=chat-log]')?.innerText || '')).slice(-1200));
console.log(await p.evaluate(() => [...document.querySelectorAll('#view-squad-maker button')].filter(e => e.offsetParent).map(e => e.innerText.trim()).filter(t => t && t.length < 20).slice(-15).join(' | ')));
await b.close();
