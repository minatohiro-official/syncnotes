const { test } = require('node:test');
const assert = require('node:assert/strict');
const { phrases, buildDictionary, suggest } = require('../prediction.js');
const notes = [
  {title:'大府柊山校', content:'いつもお世話になっております。\n来週の授業について確認します。'},
  {title:'大府柊山校', content:'いつもお世話になっております。\n来週の授業について確認します。'},
];
const dictionary = buildDictionary(notes);
test('learns repeated personal phrases and completes the suffix at the caret', () => {
  const value = '連絡：いつもお世';
  const result = suggest(dictionary, {}, value, value.length, value.length);
  assert.equal(result[0].text, 'いつもお世話になっております');
  assert.equal(result[0].start, 3);
  assert.equal(result.filter(x=>x.text.startsWith('いつも')).length, 1);
  assert.equal(suggest(dictionary, {}, '大府', 2, 2)[0].text, '大府柊山校');
});
test('one occurrence is not learned, repeated snapshots do not inflate scores', () => {
  assert.deepEqual(buildDictionary([{content:'大府柊山校'}]), []);
  assert.deepEqual(buildDictionary(notes), buildDictionary(notes));
  assert.equal(phrases('hello').get('hello'), 1);
});
test('selected candidates grow in priority and survive removal from the corpus', () => {
  const d = [{text:'来週の授業', count:2}, {text:'来週の面談', count:2}];
  const h = {'来週の面談':5};
  assert.equal(suggest(d,h,'来週',2,2)[0].text,'来週の面談');
  assert.equal(suggest([],h,'来週',2,2)[0].text,'来週の面談');
});
test('does not replace selections, single-character input, or middle of an English word', () => {
  assert.deepEqual(suggest(dictionary, {}, '大府', 0, 2), []);
  assert.deepEqual(suggest(dictionary, {}, '大', 1, 1), []);
  assert.deepEqual(suggest([{text:'hello world',count:2}], {}, 'shell',5,5), []);
});
test('inserting in the middle preserves the following content', () => {
  const value = '大府\n続き'; const result = suggest(dictionary,{},value,2,2)[0];
  assert.equal(value.slice(0,result.start)+result.text+value.slice(result.end), '大府柊山校\n続き');
});
test('untrusted text remains plain data and large corpus is bounded', () => {
  assert.doesNotThrow(()=>buildDictionary([{content:'<img src=x onerror=alert(1)>\n'.repeat(2)}]));
  assert.ok(buildDictionary([{content:'よく使う言葉。'.repeat(40000)}]).length <= 6000);
  assert.deepEqual(suggest(dictionary, {'bad':NaN}, '',0,0),[]);
});
