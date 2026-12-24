import {chromium} from 'playwright';
const b = await chromium.launch({channel: 'chrome'});
const p = await (await b.newContext({viewport: {width: 1600, height: 900}, deviceScaleFactor: 1})).newPage();
await p.goto('http://127.0.0.1:8010/', {waitUntil: 'networkidle'});
await p.waitForTimeout(1500);
await p.screenshot({path: 'out/c2/home.png'});
console.log(await p.evaluate(() => [...document.querySelectorAll('.sb-lb')].map(e => e.textContent).join(' | ')));
console.log(await p.evaluate(() => document.querySelector('textarea, #msg')?.outerHTML.slice(0, 300)));
await b.close();
