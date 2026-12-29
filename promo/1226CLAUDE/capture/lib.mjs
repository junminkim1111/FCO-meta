// 사이트를 가상 시계로 한 프레임씩 움직이며 고해상도로 찍는다. 채팅은 브라우저 안에서 녹화본의 글로 답한다(서버·모델로 안 나감).
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire(import.meta.url);
const {chromium} = require('playwright');
export const NAME = '구단주명'; // 실제 닉네임 대신 보여줄 이름
export const HERE = path.dirname(new URL(import.meta.url).pathname);
export const BASE = 'http://127.0.0.1:8010';
export const squads = JSON.parse(fs.readFileSync(`${HERE}/squads.json`));
export const PLATES = path.join(HERE, '../public/plates');

const INIT = `(() => {
  Date.prototype.getMonth = function () { return 9; };        // 산타 모자(12월)와 눈(12·1월)을 끈다
  const real = window.fetch.bind(window);
  window.__pend = 0;                                          // 로컬 서버 응답을 기다리는 수: 0이 될 때까지 다음 프레임을 찍지 않는다
  const net = (url, opt) => { window.__pend++; return real(url, opt).finally(() => window.__pend--); };
  window.__script = [];                                       // 다음 질문들의 답: [[지연 ms, 이벤트], ...]
  window.fetch = (url, opt) => {
    const u = String(url?.url || url);
    if (/\\/api\\/team$/.test(u) && window.__team) return new Promise((r) => setTimeout(() => r(new Response(JSON.stringify(window.__team), {status: 200, headers: {'content-type': 'application/json'}})), 100));
    if (!/\\/api\\/(squad-maker\\/)?chat$/.test(u.split('?')[0])) return net(url, opt);
    const steps = window.__script.shift() || [[0, {type: 'done'}]], enc = new TextEncoder();
    const body = new ReadableStream({start(c) { let t = 0; steps.forEach(([d, ev], i) => { t += d;
      setTimeout(() => { c.enqueue(enc.encode(JSON.stringify(ev) + '\\n')); if (i === steps.length - 1) c.close(); }, t); }); }});
    return Promise.resolve(new Response(body, {status: 200, headers: {'content-type': 'application/x-ndjson'}}));
  };
  // CSS 애니메이션·전환을 가상 시계에 맞춘다
  const seen = new WeakMap();
  window.__sync = (now) => { for (const a of document.getAnimations()) {
    let s = seen.get(a); if (s === undefined) { s = now - (a.playState === 'finished' ? 1e9 : 0); seen.set(a, s); a.pause(); }
    if (a.playState === 'idle') continue;
    const end = a.effect?.getComputedTiming().endTime ?? 0, t = now - s;
    if (t >= end) { if (a.playState !== 'finished') a.finish(); } else a.currentTime = t;
  } return window.__pend; };
})()`;

export async function open({path: url = '/squad-maker', w = 1920, h = 1000, dsf = 3, state = 'empty424', css = '', storage = {}, team = false} = {}) {
  const b = await chromium.launch({channel: 'chrome', args: ['--force-color-profile=srgb', '--hide-scrollbars']});
  const ctx = await b.newContext({viewport: {width: w, height: h}, deviceScaleFactor: dsf, locale: 'ko-KR'});
  await ctx.addInitScript(INIT);
  await ctx.addInitScript(([sq, extra]) => { if (location.protocol !== 'http:' || top !== window) return; localStorage.setItem('fclm-guide-hint', '1'); if (sq) localStorage.setItem('fclm-squad-maker-v1', sq); for (const k in extra) localStorage.setItem(k, extra[k]); },
    [state ? JSON.stringify(squads[state]) : null, storage]);
  const p = await ctx.newPage();
  await p.route(/\/api\/(squad-maker\/)?chat|meta-briefing|\/api\/visit|\/api\/feature|googletagmanager|doubleclick|google-analytics/, (r) => r.abort()); // 모델·통계로 나가는 길 차단
  await p.route('**/api/squad-maker/evaluate', (r) => { // 로컬 DB의 옛 시세로 다시 계산하지 않게, 녹화 시각 가격이 담긴 squads.json으로 답한다
    const ids = (q) => q.slots.map((x) => x.player?.sp_id ?? 0).join(), hit = Object.values(squads).find((q) => ids(q) === ids(r.request().postDataJSON()));
    return hit ? r.fulfill({json: hit}) : r.abort();
  });
  // 전적검색 화면은 넥슨 API 대신 최소한의 값만 (왼쪽 패널은 찍지 않는다)
  if (team) await p.route(/\/api\/coach\?/, (r) => r.fulfill({json: {nickname: NAME}}));
  p.on('pageerror', (e) => console.error('pageerror', e.message));
  await p.clock.install({time: new Date('2026-10-26T19:45:00+09:00')}); // 불러오는 동안은 시간이 흐르고, 아래 pauseAt부터 멈춘다
  await p.goto(BASE + url, {waitUntil: 'load'});
  await p.addStyleTag({content: '*{caret-color:transparent!important}' + css});
  await p.waitForTimeout(3500);
  let now = 0;
  await p.clock.pauseAt(await p.evaluate(() => Date.now() + 200));
  return {b, p, step: async (n = 1) => { for (let i = 0; i < n; i++) { const d = (now % 50 === 34) ? 16 : 17; now += d;
    await p.evaluate((t) => window.__sync(t), now); await p.clock.runFor(d); // 브라우저처럼 진행 중인 전환을 먼저 옮기고 스크립트를 돌린다

    for (let k = 0; await p.evaluate((t) => window.__sync(t), now) > 0 && k < 60; k++) await new Promise((r) => setTimeout(r, 25)); } }};
}
// clip 구역을 프레임마다 찍어 60fps mp4로 잇는다
export function recorder(name) {
  fs.mkdirSync(PLATES, {recursive: true});
  const ff = spawn('ffmpeg', ['-y', '-v', 'error', '-f', 'image2pipe', '-framerate', '60', '-c:v', 'mjpeg', '-i', '-', '-vf', 'crop=trunc(iw/2)*2:trunc(ih/2)*2,scale=in_color_matrix=bt601:in_range=pc:out_color_matrix=bt709:out_range=tv,format=yuv420p', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '12', '-g', '15', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv', `${PLATES}/${name}.mp4`], {stdio: ['pipe', 'inherit', 'inherit']});
  let n = 0, t0 = 0;
  return {
    async shot(p, clip) { t0 ||= Date.now(); n++;
      const buf = await p.screenshot({clip, type: 'jpeg', quality: 96, caret: 'initial'});
      if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r)); },
    async end() { ff.stdin.end(); await new Promise((r) => ff.on('close', r)); console.log(name, n, 'f', ((Date.now() - t0) / n).toFixed(0), 'ms/f'); },
  };
}
// 한글을 치는 순서대로: 차 → ㅊ,차 / 범 → ㅂ,버,범
const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
export function strokes(text) {
  const out = []; let done = '';
  for (const ch of text) { const c = ch.charCodeAt(0) - 0xac00;
    if (c >= 0 && c < 11172) { const j = c % 28; out.push(done + CHO[Math.floor(c / 588)]); if (j) out.push(done + String.fromCharCode(0xac00 + c - j)); }
    done += ch; out.push(done); }
  return out;
}
export const setValue = (p, sel, v) => p.evaluate(([s, v]) => { const e = document.querySelector(s); e.value = v; e.dispatchEvent(new Event('input', {bubbles: true})); }, [sel, v]);
// 입력칸에서 글 끝(깜빡이는 막대)이 놓일 자리 [x, 가운데 y, 글자 크기]
export const caret = (p, sel) => p.evaluate((s) => { const e = document.querySelector(s), c = getComputedStyle(e), r = e.getBoundingClientRect(), g = document.createElement('canvas').getContext('2d');
  g.font = `${c.fontWeight} ${c.fontSize} ${c.fontFamily}`; g.letterSpacing = c.letterSpacing;
  return [r.x + parseFloat(c.paddingLeft) + parseFloat(c.borderLeftWidth) + g.measureText(e.value).width, r.y + r.height / 2, parseFloat(c.fontSize)]; }, sel);
export const saveCaret = (name, list) => { const dir = path.join(HERE, '../src/caret'); fs.mkdirSync(dir, {recursive: true}); fs.writeFileSync(`${dir}/${name}.json`, JSON.stringify(list)); };
export const box = (p, sel) => p.locator(sel).first().boundingBox();
