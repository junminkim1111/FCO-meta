import {chromium} from 'playwright';
const b = await chromium.launch({channel: 'chrome'});
const ctx = await b.newContext({viewport: {width: 1600, height: 900}, storageState: 'capture2/state.json'});
const p = await ctx.newPage();
await p.goto('http://127.0.0.1:8010/', {waitUntil: 'networkidle'});
await p.waitForTimeout(2000);
const r = await p.evaluate(() => {
  const btn = [...document.querySelectorAll('button')].find(x => x.textContent.includes('스쿼드메이커로 보내기'));
  let el = btn; for (let i = 0; i < 3 && el; i++) el = el.parentElement;
  return {found: !!btn, html: el ? el.outerHTML.slice(0, 3500) : document.body.innerText.slice(0, 500)};
});
console.log(r.found, r.html);
await b.close();
