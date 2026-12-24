import {chromium} from 'playwright';
export async function open({w = 1600, h = 900, dsf = 1} = {}) {
  const b = await chromium.launch({channel: 'chrome'});
  const ctx = await b.newContext({viewport: {width: w, height: h}, deviceScaleFactor: dsf});
  const p = await ctx.newPage();
  await p.goto('http://127.0.0.1:8010/', {waitUntil: 'networkidle'});
  return {b, ctx, p};
}
export const busy = (p) => p.evaluate(() => !!document.querySelector('#send .i-stop') && getComputedStyle(document.querySelector('#send .i-stop')).display !== 'none');
export async function ask(p, text, {typeDelay = 0} = {}) {
  if (typeDelay) await p.type('#msg', text, {delay: typeDelay}); else await p.fill('#msg', text);
  await p.click('#send');
  await p.waitForTimeout(1500);
  for (let i = 0; i < 120 && await busy(p); i++) await p.waitForTimeout(500);
  await p.waitForTimeout(800);
}
