import {chromium} from 'playwright';
import {recorder} from './rec.mjs';
const dsf = +process.argv[2];
const b = await chromium.launch({channel: 'chrome'});
const ctx = await b.newContext({viewport: {width: 1600, height: 900}, deviceScaleFactor: dsf, storageState: 'capture/state-squad.json'});
const p = await ctx.newPage();
await p.goto('http://127.0.0.1:8010/', {waitUntil: 'networkidle'});
const r = await recorder(p, `out/rec/fps${dsf}`, {w: 1600 * dsf, h: 900 * dsf});
for (let i = 0; i < 20; i++) { await p.mouse.wheel(0, i < 10 ? 120 : -120); await p.waitForTimeout(150); }
await r.stop(`out/rec/fps${dsf}.mp4`);
await b.close();
