import {open} from './lib.mjs';
const {b, ctx, p} = await open();
await p.evaluate(() => [...document.querySelectorAll('.sb-lb')].find(e => e.textContent === '스쿼드메이커').closest('button,a').click());
await p.waitForTimeout(2000);
await p.click('.sm-ai-fab'); await p.waitForTimeout(1000);
const sbusy = () => p.evaluate(() => { const s = document.querySelector('.sm-send-btn .i-stop'); return s && getComputedStyle(s).display !== 'none'; });
await p.fill('.sm-chat-input', '레알 좋아하는데, 600억으로 나한테 맞는 팀 없을까?'); await p.click('.sm-send-btn'); await p.waitForTimeout(1500);
for (let i = 0; i < 120 && await sbusy(); i++) await p.waitForTimeout(500);
await p.waitForTimeout(1000);
await ctx.storageState({path: 'capture/state-squad.json'});
await p.click('.sm-act >> text=⋯').catch(async () => { await p.locator('.dm-head', {hasText: '⋯'}).click(); });
await p.waitForTimeout(600);
await p.locator('.dm-opt', {hasText: '스쿼드 이미지 저장하기'}).click();
for (let s = 0; s < 6; s++) {
  await p.waitForTimeout(2500);
  await p.screenshot({path: `out/shots/e6_p${s}.png`});
  const btns = await p.evaluate(() => [...document.querySelectorAll('dialog[open] button, .sp-modal button, [class*=poster] button')].filter(e => e.offsetParent).map(e => e.innerText.trim() || e.getAttribute('aria-label')));
  console.log(s, btns.join(' | '));
  const next = p.locator('dialog[open] button, [class*=poster] button').filter({hasText: /^(다음|건너뛰기|만들기|완료)/}).first();
  if (!(await next.count())) break;
  await next.click();
}
await b.close();
