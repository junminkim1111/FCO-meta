// tools-view.js의 parseKoreanBp를 소스에서 꺼내 검사한다 (브라우저·API 없음). 실행: node tests/test_fee_parse.cjs
const assert = require('node:assert/strict');
const src = require('node:fs').readFileSync(__dirname + '/../fco_meta/web/static/tools-view.js', 'utf8');
const code = src.match(/^const MAX_CAP_BP[^]*?(?=^const fmtPrice)/m)[0];
const [parse, format] = new Function(code + '; return [parseKoreanBp, formatKoreanBp];')();
const cases = {
  '1.5억': 150000000n, '12.5억': 1250000000n, '2.3조': 2300000000000n, '0.5억': 50000000n,
  '10억5천': 1050000000n, '3억5천만': 350000000n, '1억 5백': 105000000n, '3조 5천': 3500000000000n, '1억 천만': 110000000n, '2천3백만': 23000000n, '30만': 300000n,
  '1억 2000만': 120000000n, '1조 2,345억 6,000만': 1234560000000n, '120000000': 120000000n, '1,040 BP': 1040n, '5천': 5000n,
  '999조 9999억': 999999900000000n, '1000조': 10n ** 15n, '1001조': 10n ** 15n, '5해': 10n ** 15n, ['9'.repeat(30)]: 10n ** 15n, // 1000조까지만
  '': 0n, '억': 0n, '.': 0n, '1.': 1n,
};
for (const [text, bp] of Object.entries(cases)) assert.equal(parse(text), bp, text);
for (const bp of [12345n, 150000000n, 1234560000000n]) assert.equal(parse(format(bp)), bp); // 칸을 벗어나면 이 글자로 바뀐다
console.log('ok');
