import {chromium} from 'playwright';
const [vw, vh, dsf, headless] = process.argv.slice(2);
const b = await chromium.launch({channel: 'chrome', headless: headless !== 'headed', args: [`--window-size=${vw},${+vh + 200}`]});
const ctx = await b.newContext({viewport: {width: +vw, height: +vh}, deviceScaleFactor: +dsf});
const p = await ctx.newPage();
await p.goto('http://127.0.0.1:8010/', {waitUntil: 'networkidle'});
const cdp = await ctx.newCDPSession(p);
let n = 0, size = '';
cdp.on('Page.screencastFrame', async ({data, metadata, sessionId}) => { n++; const buf = Buffer.from(data, 'base64'); if (n === 1) { const sof = buf.indexOf(Buffer.from([0xff, 0xc0])); size = `${buf.readUInt16BE(sof + 7)}x${buf.readUInt16BE(sof + 5)}`; } await cdp.send('Page.screencastFrameAck', {sessionId}); });
await cdp.send('Page.startScreencast', {format: 'jpeg', quality: 90, maxWidth: vw * dsf, maxHeight: vh * dsf});
const t = Date.now();
for (let i = 0; i < 16; i++) { await p.mouse.wheel(0, i < 8 ? 150 : -150); await p.waitForTimeout(120); }
console.log(process.argv.slice(2).join(' '), '→', size, 'fps', (n / ((Date.now() - t) / 1000)).toFixed(1));
await b.close();
