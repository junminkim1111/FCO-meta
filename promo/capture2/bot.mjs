import {chromium} from 'playwright';
const b = await chromium.launch({channel: 'chrome'});
const p = await (await b.newContext({viewport: {width: 800, height: 600}, deviceScaleFactor: 2})).newPage();
await p.goto('http://127.0.0.1:8010/', {waitUntil: 'networkidle'});
await p.evaluate(async () => {
  const {botAvatar} = await import('/static/bot-avatar.js');
  document.body.innerHTML = '<div id="h" style="position:fixed;left:100px;top:100px;width:400px;height:400px;display:grid;place-items:center;background:transparent"></div>';
  const st=document.createElement('style'); st.textContent='html,body,*{background:transparent!important;box-shadow:none!important} body::before,body::after,html::before,html::after{display:none!important;content:none!important}'; document.head.appendChild(st);
  const a = botAvatar({size: 240, hat: 'none'});
  document.getElementById('h').appendChild(a);
});
await p.waitForTimeout(2500);
await p.locator('#h').screenshot({path: 'sting/assets/bot.png', omitBackground: true});
await b.close();
