// 피치를 층으로 나눠 찍는다: 잔디(선·선수 없음) + 선수 11명 각각(투명 배경). node layers.mjs korea|noiz
import fs from 'node:fs';
import {open} from './lib.mjs';
import {CSS} from './squad.mjs';
const name = process.argv[2], OUT = new URL(`../public/layers/${name}/`, import.meta.url).pathname; fs.mkdirSync(OUT, {recursive: true});
const {b, p, step} = await open({dsf: 6, css: CSS + `html,body{background:transparent!important} .solo *{visibility:hidden!important} .solo .pick,.solo .pick *{visibility:visible!important}`, state: name}); await step(90);
const info = await p.evaluate(() => { const r = (e) => { const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; }, pitch = document.querySelector('.sm-pitch');
  return {pitch: r(pitch), radius: getComputedStyle(pitch).borderRadius, line: getComputedStyle(document.querySelector('.sm-pitch .circle')).border, parts: [...pitch.children].filter((e) => /mid|circle|box/.test(e.className)).map((e) => [e.className, ...r(e)]),
    slots: [...document.querySelectorAll('.sm-slot')].map((e, i) => { e.dataset.i = i; const all = [e, ...e.querySelectorAll('*')].map(r).filter((q) => q[2] && q[3]), x = Math.min(...all.map((q) => q[0])) - 28, y = Math.min(...all.map((q) => q[1])) - 28;
      return {name: e.innerText.replace(/\n/g, ' '), box: [x, y, Math.max(...all.map((q) => q[0] + q[2])) + 28 - x, Math.max(...all.map((q) => q[1] + q[3])) + 28 - y]}; })}; });
const clip = ([x, y, width, height]) => ({x, y, width, height});
await p.evaluate(() => document.body.classList.add('solo'));
for (let i = 0; i < 11; i++) { await p.evaluate((i) => { document.querySelector('.pick')?.classList.remove('pick'); document.querySelector(`.sm-slot[data-i="${i}"]`).classList.add('pick'); }, i);
  await p.screenshot({path: `${OUT}${i}.png`, clip: clip(info.slots[i].box), omitBackground: true}); }
await p.evaluate(() => { document.body.classList.remove('solo'); for (const e of document.querySelector('.sm-pitch').children) e.style.visibility = 'hidden'; }); await step(2);
await p.addStyleTag({content: '.sm-pitch *{visibility:hidden!important} .sm-pitch::before,.sm-pitch::after{display:none!important}'});
await p.screenshot({path: `${OUT}grass.jpg`, type: 'jpeg', quality: 95, clip: clip(info.pitch)});
fs.writeFileSync(new URL(`../src/layers-${name}.json`, import.meta.url), JSON.stringify(info)); console.log(JSON.stringify(info, null, 0));
b.close(); setTimeout(() => process.exit(), 1000);
