/* Node-run regression tests for the update module (no DOM needed).
   Run with:  node tests/update.test.mjs  */
import assert from 'node:assert/strict';
import { isNewer, stripV, parseVersion, summarizeNotes } from '../src/update.js';

let pass = 0;
let fail = 0;
const t = (name, fn) => {
  try {
    fn();
    pass++;
    console.log('  ok   ' + name);
  } catch (e) {
    fail++;
    console.log('  FAIL ' + name + ' -> ' + e.message);
  }
};

console.log('version compare');
t('newer major wins', () => assert.equal(isNewer('2.0.0', '1.99.99'), true));
t('older minor loses', () => assert.equal(isNewer('1.3.1', '1.4.0'), false));
t('equal is not newer', () => assert.equal(isNewer('1.3.2', '1.3.2'), false));
t('numeric not lexical (10 > 9)', () => assert.equal(isNewer('1.10.0', '1.9.9'), true));
t('numeric not lexical (3.10 > 3.9)', () => assert.equal(isNewer('1.3.10', '1.3.9'), true));
t('leading v tolerated', () => assert.equal(isNewer('v1.4.0', 'v1.3.1'), true));
t('garbage never claims newer', () => assert.equal(isNewer('garbage', '1.0.0'), false));
t('patch bump detected', () => assert.equal(isNewer('1.3.3', '1.3.2'), true));

console.log('parsing');
t('stripV removes leading v', () => assert.equal(stripV('v1.3.1'), '1.3.1'));
t('stripV leaves bare version', () => assert.equal(stripV('1.3.1'), '1.3.1'));
t('parseVersion splits numbers', () => assert.deepEqual(parseVersion('1.2.3'), [1, 2, 3]));
t('parseVersion rejects prose', () => assert.equal(parseVersion('latest'), null));

console.log('release notes summary');
t('drops heading markers', () => assert.equal(summarizeNotes('## 标题\n正文').split('\n')[0], '标题'));
t('drops table rows', () => {
  const s = summarizeNotes('第一行\n| a | b |\n| --- | --- |\n| 1 | 2 |');
  assert.equal(s.includes('|'), false);
});
t('drops code fences and their contents', () => {
  const s = summarizeNotes('前\n```\ncode\n```\n后');
  assert.equal(s.includes('code'), false);
});
t('unwraps bold and links', () => {
  const s = summarizeNotes('- **重点** 见 [文档](https://x/y)');
  assert.equal(s.includes('**'), false);
  assert.equal(s.includes('https://'), false);
});
t('skips late short headings', () => {
  const s = summarizeNotes('首行标题\n\n### 实测数据\n\n正文内容在这里说明');
  assert.equal(s.includes('实测数据'), false);
});
t('respects line limit', () => {
  const body = '第一行是完整的一句话\n第二行也是完整的一句话\n第三行同样是完整的一句话\n第四行还是完整的一句话\n第五行依然是完整的一句话';
  assert.equal(summarizeNotes(body, 3).split('\n').length, 3);
});
t('empty in empty out', () => assert.equal(summarizeNotes(''), ''));
t('null tolerated', () => assert.equal(summarizeNotes(null), ''));

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
