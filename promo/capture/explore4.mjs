import {open} from './lib.mjs';
const {b, p} = await open();
await p.evaluate(() => [...document.querySelectorAll('.sb-lb')].find(e => e.textContent === '스쿼드메이커').closest('button,a').click());
await p.waitForTimeout(2500);
await p.screenshot({path: 'out/shots/e4_sm.png'});
console.log(await p.evaluate(() => [...document.querySelectorAll('#view-squad-maker input, #view-squad-maker textarea, #view-squad-maker button')].filter(e => e.offsetParent).map(e => (e.id || e.className) + ':' + (e.placeholder || e.innerText.trim() || e.getAttribute('aria-label'))).join('\n')));
await b.close();
