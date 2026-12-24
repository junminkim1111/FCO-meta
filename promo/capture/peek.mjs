// 사용: node capture/peek.mjs <url> <out.png> [js to run before shot]
import {chromium} from 'playwright';
const [url, out, js] = process.argv.slice(2);
const b = await chromium.launch({channel: 'chrome'});
const p = await b.newPage({viewport: {width: 1600, height: 900}, deviceScaleFactor: 1});
await p.goto(url, {waitUntil: 'networkidle'});
await p.waitForTimeout(1500);
if (js) { console.log(await p.evaluate(js)); await p.waitForTimeout(1500); }
await p.screenshot({path: out});
await b.close();
