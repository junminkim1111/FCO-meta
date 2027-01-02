// 뒤로 가기·새로고침·공유 주소가 화면과 맞는지, 실패한 질문을 다시 보낼 수 있는지. 켜 둔 로컬 웹이 필요하다 (POST는 모두 막아 모델·통계를 건드리지 않는다)
// NODE_PATH=promo/node_modules node tests/test_navigation.cjs
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const BASE = process.env.FCO_TEST_URL || 'http://127.0.0.1:8000';
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const open = async (path, narrow = true) => {
    const ctx = await browser.newContext(narrow ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
    await ctx.addInitScript(() => { localStorage.setItem('fclm-sm-news', '1'); localStorage.setItem('fclm-guide-hint', '1'); });
    await ctx.route(/googlesyndication|doubleclick/, (r) => r.abort());
    await ctx.route('**/api/**', (r) => (r.request().method() === 'GET' ? r.fallback() : r.abort()));
    const page = await ctx.newPage();
    page.errors = [];
    page.on('pageerror', (e) => page.errors.push(e.message));
    await page.goto(BASE + path, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
    return page;
  };
  const at = async (page, url, sel) => {
    await page.waitForFunction((u) => decodeURIComponent(location.pathname + location.search) === u, url, { timeout: 5000 })
      .catch(async () => assert.equal(decodeURIComponent(await page.evaluate(() => location.pathname + location.search)), url));
    if (sel) await page.waitForSelector(sel, { timeout: 8000 });
  };
  const nav = (page, id) => page.click(`.mnav-btn[data-id="${id}"]`);
  const LIST = '#view-efficiency tr.shop-row', DETAIL = '#view-efficiency .shop-back';

  const shop = async () => {
    const page = await open('/');
    await nav(page, 'efficiency');
    await page.click(`${LIST} >> nth=0`);
    await page.waitForSelector(DETAIL);
    const url = await page.evaluate(() => location.search);
    assert.match(url, /^\?item=\d+$/);
    await page.goBack(); await at(page, '/efficiency', LIST); // 홈이 아니라 목록으로
    await page.goForward(); await page.waitForSelector(DETAIL);
    await page.click(DETAIL); await at(page, '/efficiency', LIST); // 화면의 ← 도 같은 기록으로
    await page.goBack(); await at(page, '/');
    const shared = await open('/efficiency' + url); // 공유받은 주소
    await shared.waitForSelector(DETAIL);
    await shared.click(DETAIL); await at(shared, '/efficiency', LIST);
    const gone = await open('/efficiency?item=1'); // 내려간 상품은 목록으로
    await at(gone, '/efficiency', LIST);
    for (const p of [page, shared, gone]) assert.deepEqual(p.errors, []);
  };
  const part = async () => {
    const page = await open('/efficiency');
    await page.click(`${LIST} >> nth=0`);
    await page.click('#view-efficiency button.shop-comp-link, #view-efficiency .shop-detail-section button:has-text("상자") >> nth=0');
    await page.waitForFunction(() => location.search.includes('part='));
    const url = await page.evaluate(() => location.search);
    await page.goBack(); await page.waitForFunction(() => /^\?item=\d+$/.test(location.search));
    await page.waitForSelector(DETAIL);
    await page.goBack(); await at(page, '/efficiency', LIST);
    const shared = await open('/efficiency' + url);
    await shared.waitForSelector('.shop-item-page');
    assert.equal(await shared.evaluate(() => location.search), url);
    await shared.click(DETAIL); await shared.waitForFunction(() => /^\?item=\d+$/.test(location.search));
    assert.deepEqual([...page.errors, ...shared.errors], []);
  };
  const tabs = async () => {
    const page = await open('/efficiency');
    await page.click('#view-efficiency .rubber-segment__item:has-text("강화 효율")');
    await at(page, '/efficiency?tab=upgrade');
    await page.reload(); await page.waitForSelector('.eff-rank-row');
    await at(page, '/efficiency?tab=upgrade');
    await page.click('.eff-rank-row >> nth=0'); await at(page, '/efficiency?tab=upgrade&sub=sim');
    await page.goBack(); await at(page, '/efficiency?tab=upgrade', '.eff-rank-row');
    const mileage = await open('/efficiency?shop=mileage');
    await mileage.waitForSelector(LIST);
    assert.equal(await mileage.locator('#view-efficiency .rubber-segment__item[aria-checked=true]', { hasText: '마일리지' }).count() > 0, true);
    const tools = await open('/tools?tab=training');
    assert.equal(await tools.locator('#view-tools .rubber-segment__item[aria-checked=true]', { hasText: '집중훈련' }).count() > 0, true);
    for (const p of [page, mileage, tools]) assert.deepEqual(p.errors, []);
  };
  const record = async () => {
    const page = await open('/');
    await nav(page, 'record');
    await page.click('.rec-ranker-row >> nth=1');
    await page.waitForFunction(() => location.search.startsWith('?coach='));
    const url = await page.evaluate(() => location.search);
    await nav(page, 'tools'); await nav(page, 'record'); // 메뉴를 다녀와도 보던 구단주의 주소
    assert.equal(await page.evaluate(() => location.search), url);
    await page.goBack(); await page.goBack(); await page.waitForFunction((u) => location.search === u, url);
    await page.click('.rec-back'); await at(page, '/record', '.rec-ranker-row');
    await page.goBack(); await at(page, '/');
    const shared = await open('/record' + url);
    assert.equal(await shared.inputValue('.rec-input'), new URLSearchParams(url).get('coach'));
    await shared.waitForSelector('.rec-coach-top');
    assert.deepEqual([...page.errors, ...shared.errors], []);
  };
  const picker = async () => {
    const page = await open('/');
    await nav(page, 'squad-maker');
    const slot = page.locator('.sm-slot').nth(3), dlg = page.locator('dialog.sm-picker');
    await slot.click({ force: true }); await dlg.waitFor({ state: 'visible' });
    await page.goBack(); await dlg.waitFor({ state: 'hidden' }); await at(page, '/squad-maker'); // 창만 닫힌다
    await slot.click({ force: true }); await dlg.waitFor({ state: 'visible' });
    await page.click('.sm-modal-close'); await dlg.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => !history.state?.sheet);
    await page.goBack(); await at(page, '/'); // 닫은 창이 기록에 남지 않는다
    assert.deepEqual(page.errors, []);
  };
  const retry = async () => { // /api/chat은 위에서 막혀 있어 늘 연결 실패가 난다
    const page = await open('/');
    let sent = 0;
    page.on('request', (r) => { if (r.url().endsWith('/api/chat')) { sent++; assert.equal(r.postDataJSON().message, '테스트 질문'); } });
    await page.fill('#msg', '테스트 질문'); await page.press('#msg', 'Enter');
    const again = page.locator('#log button', { hasText: '다시 시도' });
    await again.click(); await page.waitForFunction(() => document.querySelectorAll('#log .msg.me').length === 2);
    await again.waitFor();
    assert.deepEqual([sent, await again.count(), page.errors.length], [2, 1, 0]);
  };
  const calc = async () => { // 계산기: 범위를 넘으면 알려 주고, 못 읽은 금액을 0으로 넘기지 않고, 누른 버튼이 포커스를 잃지 않는다
    const page = await open('/tools');
    const net = () => page.evaluate(() => { const t = document.querySelector('.fee-total'); return `${t.textContent} ${t.querySelector('.shop-coin.bp').ariaLabel}`; }); // BP는 동전 그림으로 나온다
    const shown = () => page.evaluate(() => [...document.querySelector('.fee-card').children].filter((n) => n.offsetHeight).length);
    await page.fill('.fee-price-in', 'abc');
    assert.equal(await shown(), 1); // 금액을 치기 전에는 판매 금액 칸만 보인다
    await page.fill('.fee-price-in', '');
    await page.locator('.fee-price-in').pressSequentially('1' + '0'.repeat(20));
    assert.deepEqual([await page.inputValue('.fee-price-in'), await page.textContent('.fee-hint'), await net()], ['1,000조', '1,000조까지만 계산할 수 있어요', '600조 BP']);
    await page.fill('.fee-price-in', '');
    assert.ok(await shown() > 1); // 지우고 다시 쳐도 접히지 않는다
    await page.fill('.fee-price-in', '5억');
    await page.fill('.fee-qty >> nth=0 >> input', '500');
    assert.deepEqual([await page.inputValue('.fee-qty >> nth=0 >> input'), await page.textContent('.fee-line small >> nth=0'), await net()], ['100', '100개까지만 계산할 수 있어요', '300억 BP']);
    await page.fill('.fee-qty >> nth=0 >> input', '1');
    const coupon = page.locator('.fee-qty >> nth=1');
    assert.deepEqual([await coupon.isVisible(), await net()], [false, '3억 BP']); // 쿠폰은 꺼진 채로 시작한다
    await page.click('.fee-tog:has-text("쿠폰")');
    await coupon.locator('input').fill('0');
    await coupon.locator('button', { hasText: '+' }).click();
    await coupon.locator('input').click();
    await page.keyboard.type('33', { delay: 20 }); // 있던 5%를 지우지 않고 쳐도 바뀌고, 5% 단위로 맞춘다
    await coupon.locator('button', { hasText: '+' }).click();
    assert.deepEqual([await coupon.locator('input').inputValue(), await net(), await page.evaluate(() => document.activeElement.textContent)], ['40%', '3억 8,000만 BP', '+']);
    const seen = () => page.evaluate(() => { const r = document.querySelector('.fee-total').getBoundingClientRect(); return r.top >= 0 && r.bottom <= document.querySelector('.mobile-nav').getBoundingClientRect().top; });
    assert.equal(await seen(), true);
    await page.locator('.fee-perks .fee-switch').first().click({ position: { x: 40, y: 13 }, delay: 150 }); // 스위치 오른쪽 끝을 사람처럼 눌렀다 떼도 바뀐다. TOP CLASS는 다음에 와도 켜져 있다
    await page.click('.fee-add-btn');
    await page.fill('.fee-price-in >> nth=1', '1억');
    assert.deepEqual([await net(), await seen()], ['5억 400만 BP', true]); // 둘째 선수를 채우는 동안에도 합계가 보인다
    assert.equal(await page.evaluate(() => document.querySelector('.fee-card').lastElementChild.className), 'fee-out'); // 받는 돈은 맨 아래
    await page.reload(); await page.waitForSelector('.fee-perks .fee-tog', { state: 'attached' });
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.fee-perks .fee-tog')].map((b) => b.ariaPressed)), ['true', 'false']);
    await page.fill('.fee-price-in', 'abc');
    assert.equal(await page.getAttribute('.fee-price-in', 'aria-invalid'), 'true');

    const upg = await open('/efficiency?tab=upgrade');
    await upg.waitForSelector('.eff-rank-row');
    await upg.click('.eff-top-wrap .eff-steps button >> nth=2');
    assert.ok(await upg.locator('.eff-rank-row').count() > 0); // 새 목록을 기다리는 동안 지금 목록이 남는다
    assert.deepEqual(await upg.evaluate(() => [document.activeElement.textContent, document.activeElement.ariaPressed]), ['3→4', 'true']);
    for (const p of [page, upg]) assert.deepEqual(p.errors, []);
  };
  const press = async () => { // PC: 줄 전체가 버튼이면 누르는 동안 줄어들지 않아야 끝을 눌러도 클릭이 된다
    await Promise.all([['/record', '.rec-ranker-row'], ['/efficiency?tab=upgrade', '.eff-rank-row'], ['/efficiency', '.shop-row'], ['/squad-maker', '.sm-adv-btn']].map(async ([path, sel]) => {
      const page = await open(path, false);
      const btn = page.locator(`${sel}:visible`).first();
      await btn.scrollIntoViewIfNeeded(); await page.waitForTimeout(500);
      const before = await btn.boundingBox();
      await page.mouse.move(before.x + before.width - 3, before.y + before.height / 2);
      await page.mouse.down(); await page.waitForTimeout(160);
      const during = await btn.boundingBox();
      await page.mouse.move(2, 2); await page.mouse.up(); // 버튼이 하는 일은 시키지 않는다
      assert.equal(Math.round(during.width), Math.round(before.width), sel);
    }));
  };
  let failed = 0;
  await Promise.all(Object.entries({ shop, part, tabs, record, picker, retry, calc, press }).map(async ([name, run]) => {
    try { await run(); console.log('ok  ', name); } catch (e) { failed++; console.log('FAIL', name, e.message.split('\n').slice(0, 6).join('\n     ')); }
  }));
  await browser.close();
  process.exit(failed ? 1 : 0);
})();
