// Regression coverage for the Today v2 reason builder. RN-free, import-free
// module (type-only import erased by type-stripping) so Node runs it directly.
// Run:  node scripts/todayReasons.test.ts   (Node >= 22 type-stripping)
import assert from 'node:assert/strict';

import { buildRecommendationReasons } from '../src/screens/today-v2/todayReasons.ts';

// Primary reason only → one entry, no fabricated source.
const one = buildRecommendationReasons({ reason: '延续你常穿的通勤风格。', prepNotes: null });
assert.equal(one.length, 1, 'primary reason yields one entry');
assert.equal(one[0].text, '延续你常穿的通勤风格。');
assert.equal(one[0].source, undefined, 'source is undefined until the BE provides it');

// A multi-sentence reason paragraph is split into one row per sentence.
const split = buildRecommendationReasons({
  reason: '延续了你常穿的黑白通勤风格。所有单品都在主衣柜，无需熨烫。',
  prepNotes: null,
});
assert.equal(split.length, 2, 'two sentences → two reason rows');
assert.equal(split[0].text, '延续了你常穿的黑白通勤风格。');
assert.equal(split[1].text, '所有单品都在主衣柜，无需熨烫。');

// Primary reason + prep notes are all surfaced as reasons.
const many = buildRecommendationReasons({
  reason: '天气偏热，选了透气的一套。',
  prepNotes: [
    { key: 'x', fallbackText: '出门套一件薄外套。' },
    { key: 'y', fallbackText: '午后可能变凉。' },
  ],
});
assert.equal(many.length, 3, 'primary + 2 prep notes → 3 reasons');
assert.equal(many[1].text, '出门套一件薄外套。');

// maxReasons caps the list.
const capped = buildRecommendationReasons(
  { reason: 'a', prepNotes: [{ key: 'k', fallbackText: 'b' }, { key: 'k2', fallbackText: 'c' }] },
  2,
);
assert.equal(capped.length, 2, 'maxReasons=2 caps the list');

// Empty / whitespace reasons are dropped — never render a blank reason row.
const empty = buildRecommendationReasons({ reason: '   ', prepNotes: [{ key: 'k', fallbackText: '' }] });
assert.equal(empty.length, 0, 'blank reason + blank note → no reasons');


// Structured BE reasoning is preferred to the legacy summary and preserves
// indoor-climate provenance plus referenced wardrobe-item attribution.
const structured = buildRecommendationReasons({
  reason: '旧版摘要不应覆盖结构化理由。',
  reasoning: [
    {
      text: '室内容易偏热，这件外层能随手脱掉，方便调节',
      source: 'indoor_climate_inference',
      referencedItemIds: ['outerwear-item'],
    },
    {
      text: '这件你最近没怎么穿，换个新鲜感',
      source: 'wardrobe_history',
      referencedItemIds: ['main-item'],
    },
  ],
  prepNotes: [{ key: 'prep', fallbackText: '出门前检查天气。' }],
});
assert.equal(structured.length, 3, 'structured reasoning + prep note are surfaced');
assert.equal(structured[0].source, 'indoor_climate_inference');
assert.deepEqual(structured[0].referencedItemIds, ['outerwear-item']);
assert.equal(structured[1].source, 'wardrobe_history');
assert.equal(structured[2].text, '出门前检查天气。');
assert.ok(!structured.some((reason) => reason.text.includes('旧版摘要')));

// Empty structured reasoning keeps the backward-compatible plain-text fallback.
const emptyStructured = buildRecommendationReasons({
  reason: '仍可兼容旧版本推荐理由。',
  reasoning: [],
  prepNotes: null,
});
assert.equal(emptyStructured.length, 1);
assert.equal(emptyStructured[0].text, '仍可兼容旧版本推荐理由。');

console.log('todayReasons: structured + legacy cases passed');
