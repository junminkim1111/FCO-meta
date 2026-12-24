// node render.mjs stills 40,86,150,230   → stills/f040.png …
// node render.mjs all                    → frames/0000.png … (720 half-frames, f = i/2)
import {chromium} from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const root = path.dirname(new URL(import.meta.url).pathname);
const types = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.woff2': 'font/woff2', '.png': 'image/png'};
const srv = http.createServer((q, r) => {
  const p = path.join(root, decodeURIComponent(q.url.split('?')[0]));
  fs.readFile(p, (e, d) => {
    if (e) { r.writeHead(404); return r.end(); }
    r.writeHead(200, {'content-type': types[path.extname(p)] || 'application/octet-stream'});
    r.end(d);
  });
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/index.html`;

const [mode, arg] = process.argv.slice(2);
const jobs = mode === 'all'
  ? Array.from({length: 720}, (_, i) => [i / 2, `frames/${String(i).padStart(4, '0')}.png`])
  : arg.split(',').map(Number).map(f => [f, `stills/f${String(f).padStart(3, '0')}.png`]);
fs.mkdirSync(path.join(root, mode === 'all' ? 'frames' : 'stills'), {recursive: true});

const browser = await chromium.launch({channel: 'chrome'});
const W = mode === 'all' ? 6 : 1;
await Promise.all(Array.from({length: W}, async (_, k) => {
  const page = await browser.newPage({viewport: {width: 1080, height: 1080}, deviceScaleFactor: 1});
  page.on('pageerror', e => console.error('pageerror', e.message));
  await page.goto(url);
  await page.evaluate(() => window.ready);
  for (let j = k; j < jobs.length; j += W) {
    const [f, out] = jobs[j];
    await page.evaluate(f => { window.seek(f); return new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); }, f);
    await page.screenshot({path: path.join(root, out), clip: {x: 0, y: 0, width: 1080, height: 1080}});
  }
}));
await browser.close();
srv.close();
console.log('done', jobs.length);
