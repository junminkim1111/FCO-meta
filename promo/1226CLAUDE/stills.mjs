// 박 번호들을 정지 화면으로: node stills.mjs <출력 폴더> 5,9.8,...
import {bundle} from '@remotion/bundler';
import {selectComposition, renderStill, openBrowser} from '@remotion/renderer';
import path from 'node:path';
import {F} from './src/beats.js';
const here = import.meta.dirname, [dir, list] = process.argv.slice(2);
const outDir = path.resolve(dir); process.chdir(path.join(here, '..')); // promo/node_modules에 이미 있는 브라우저를 쓴다
const serveUrl = await bundle({entryPoint: path.join(here, 'src/index.jsx'), publicDir: path.join(here, 'public')});
const browser = await openBrowser('chrome', {chromiumOptions: {gl: 'angle'}}), composition = await selectComposition({serveUrl, id: 'Film', puppeteerInstance: browser});
const beats = list.split(',').map(Number);
const one = async () => { for (let b; (b = beats.shift()) !== undefined;) await renderStill({serveUrl, composition, puppeteerInstance: browser, frame: F(b), output: path.join(outDir, `b${b.toFixed(1).padStart(4, '0')}.png`), timeoutInMilliseconds: 60000}); };
await Promise.all([one(), one(), one(), one()]); await browser.close({silent: true}); process.exit();
