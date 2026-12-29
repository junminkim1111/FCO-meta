// 차범근 팀 추천 → 모재현 교체 → 끌어다 묻기 → 비교 (영상 0~38박을 그대로 재생)
// node squad.mjs probe | node squad.mjs <plate 이름>...
import fs from 'node:fs';
import {open, recorder, setValue, strokes, caret, saveCaret} from './lib.mjs';
import {A, Q} from './script.mjs';
import {F, BG} from '../src/beats.js';
import {at} from '../src/cursor.js';

export const CSS = `body,html{background:${BG}!important} body::before,body::after{display:none!important}
header,header *,footer,.foot{visibility:hidden!important}
::highlight(mark){color:#3ee37f}
.sm-panel{background:${BG}!important;border-color:transparent!important;box-shadow:none!important}
.sm-chat-overlay{background:${BG}!important} .sm-chat-head,.sm-chat-bottom{background:${BG}!important}`;
export const CLIP = {pill: {x: 1183, y: 917, width: 694, height: 62}, chat: {x: 1177, y: 93, width: 706, height: 890}, left: {x: 98, y: 92, width: 1062, height: 892}, full: {x: 98, y: 92, width: 1786, height: 892}};
CLIP.wide = {x: 98, y: 60, width: 1786, height: 930};
const PLATE = { // 이름: [구역, 해상도 배율, 시작 박, 끝 박]
  type1: ['pill', 8, 0, 8.4], ask1: ['chat', 3, 7.9, 16.2], build: ['left', 3, 15.8, 20.1], build2: ['left', 3, 19.9, 24.4],
  type2: ['pill', 5, 23.8, 28], reply: ['chat', 3, 27.4, 34.1], type3: ['pill', 5, 33.6, 36.4], swap: ['left', 3, 36, 40.5],
  drag: ['full', 2.5, 40, 43.4], type4: ['pill', 5, 42.8, 45.7], review: ['chat', 3, 45.2, 50.1], compare: ['wide', 2.5, 49.8, 54], compare2: ['wide', 2.5, 53.8, 59.2],
};
const type = (text, a, b) => [a, b, strokes(text)];
const TYPING = [type(Q.squad, .6, 6.6), type(Q.swap, 24.4, 27), type(Q.go, 34.2, 35.7), type(Q.review, 43.5, 44.8)];
const INPUT = '.sm-chat-input', SEND = '.sm-send-btn', CHO = '.sm-choice-card';
const ms = (beats) => beats * 60000 / 124.005;
const slot = (name) => `.sm-slot:has-text("${name}")`;

export async function play(dsf, onFrame, last) {
  const s = await open({dsf, css: CSS, state: 'empty424'}); const {p, step} = s;
  await p.click('.sm-ai-fab'); await step(200);
  await p.evaluate((x) => window.__script.push(...x), [A.squad1(ms(.6)), A.squad2(ms(.3), ms(1.4) - 60, ms(3)), A.swap(ms(.2)), A.go(ms(.4), ms(1)), A.review(ms(.2))]);
  await p.mouse.move(1000, 990);
  const send = () => p.click(SEND, {noWaitAfter: true});
  const EV = [[8, send], [12.8, () => p.click(`${CHO} .sm-cc-opt >> nth=0`)], [14.3, () => p.click(`${CHO} .sm-cc-go`)],
    [27.6, send], [36.2, send], [40.6, () => p.mouse.down()], [42.6, () => p.mouse.up()], [45.4, send],
    [50.3, () => p.mouse.down()], [51.2, () => p.mouse.up()], [52, () => p.mouse.down()], [52.05, () => p.mouse.up()], [53.6, () => p.mouse.down()], [53.65, () => p.mouse.up()]];
  // 답변에서 이 말만 남기고 나머지는 어둡게: [시작 박, 끝 박, 말들]
  const MARK = [[29.8, 31.1, ['모재현(26KB)']], [31.1, 32.3, ['모재현(26KB)', '랭커 33명']], [32.3, 34.1, ['모재현(26KB)', '랭커 33명', '사용률 16.1%']], [47.4, 50.1, ['스피드와 크로스가 강하고']]];
  let ei = 0, typed = '';
  for (let f = 0; f < last; f++) {
    for (const [a, b, st] of TYPING) if (f >= F(a) && f <= F(b)) { const v = st[Math.min(st.length - 1, Math.floor((f - F(a)) / (F(b) - F(a)) * st.length))]; if (v !== typed) { typed = v; await setValue(p, INPUT, v); } }
    const c = at(f); if (c && c.mouse) await p.mouse.move(c.x, c.y);
    while (ei < EV.length && F(EV[ei][0]) <= f) await EV[ei++][1]();
    const m = MARK.find(([a, b]) => f >= F(a) && f < F(b));
    if (m) await p.evaluate(([words, k]) => {
      const msg = [...document.querySelectorAll('.sm-msg.ai')].reverse().find((e) => e.textContent.includes(words[0])); if (!msg) return;
      const w = document.createTreeWalker(msg, 4), map = []; let all = '';
      while (w.nextNode()) for (let i = 0; i < w.currentNode.length; i++) { map.push([w.currentNode, i]); all += w.currentNode.data[i]; }
      CSS.highlights.set('mark', new Highlight(...words.map((t) => { const i = all.indexOf(t), r = new Range(), e = map[i + t.length - 1]; r.setStart(...map[i]); r.setEnd(e[0], e[1] + 1); return r; })));
      msg.style.color = `rgba(236,237,240,${1 - .72 * k})`;
    }, [m[2], Math.min(1, (f - F(m[0])) / 8 + (m[2].length > 1 ? 1 : 0))]);
    // 새 답이 입력칸 뒤에 가려진 시간을 줄인다: 사이트가 내려갈 자리까지 조금 빨리 내린다
    if ((f >= F(28) && f < F(34.1)) || (f >= F(45.8) && f < F(50.1))) await p.evaluate(() => { const l = document.querySelector('.sm-chat-log'); l.style.scrollBehavior = 'auto'; l.scrollTop += Math.ceil((l.scrollHeight - l.clientHeight - l.scrollTop) * .22); });
    if (f >= F(55.8) && f <= F(58.8)) await p.evaluate((t) => { const e = [...document.querySelectorAll('dialog[open] *')].find((e) => e.scrollHeight > e.clientHeight + 40 && getComputedStyle(e).overflowY !== 'visible'); if (e) e.scrollTop = t * (e.scrollHeight - e.clientHeight); }, (1 - Math.cos(Math.PI * (f - F(55.8)) / (F(58.8) - F(55.8)))) * .3);
    await step(); await onFrame(f, s);
  }
  return s;
}
if (!process.argv[1].endsWith("squad.mjs")) {} else if (process.argv[2] === "probe") {
  const shots = (process.argv[3] || '6,7.6,8.6,9.6,11,12.5,13.2,14,16,21.5,23.2,24.2,25,27.5,28.5,30,30.4,31,31.6,32.4,33.4,34.7,35.5,36.2,37.2').split(',').map(Number), boxes = {};
  const s = await play(1, async (f, {p}) => { const b = shots.find((b) => F(b) === f); if (b === undefined) return;
    await p.screenshot({path: `/tmp/refweb/p_${String(b).padStart(5, '0')}.jpg`, type: 'jpeg', quality: 80});
    boxes[b] = await p.evaluate(() => Object.fromEntries([...document.querySelectorAll('.sm-msg,.sm-cc-opt,.sm-cc-go,.sm-choice-card,.sm-slot,.sm-send-btn,.sm-composer-pill,.sm-dyn,[role=menu],[role=option],[role=menuitem],dialog[open],.drag-player-ghost')].map((e) => { const r = e.getBoundingClientRect(); return [`${e.className} ${e.textContent.trim().slice(0, 26)}`, [r.x, r.y, r.width, r.height].map(Math.round).join()]; }).filter(([, v]) => !v.endsWith('0,0')))); }, F(Math.max(...shots)) + 1);
  fs.writeFileSync('/tmp/refweb/boxes.json', JSON.stringify(boxes, null, 1)); await s.b.close();
} else if (process.argv[2]) {
  const [zone, dsf, a, b] = PLATE[process.argv[2]];
  const rec = recorder(process.argv[2]), pos = [];
  const s = await play(dsf, async (f, {p}) => { if (f < F(a) || f >= F(b)) return; await rec.shot(p, CLIP[zone]); if (zone === 'pill') pos.push([f, ...await caret(p, INPUT)]); }, F(b));
  if (pos.length) saveCaret(process.argv[2], pos);
  await rec.end(); s.b.close(); setTimeout(() => process.exit(), 1500);
}
