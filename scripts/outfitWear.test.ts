import assert from 'node:assert/strict';

import { performOutfitWear } from '../src/screens/today/outfitWear.ts';

const day = '2026-09-08';
const ack = { success: true, wornDate: day, recorded: true };
let calls = 0;
let current = true;
let confirmed = false;
const input = {
  key: 'user-a/outfit-a/' + day, readDate: day, preview: false,
  isCurrent: () => current, isWorn: () => confirmed,
  post: async () => { calls++; return ack; }, confirm: () => { confirmed = true; },
};

assert.equal(await performOutfitWear({ ...input, preview: true }), 'inactive');
assert.equal(await performOutfitWear({ ...input, isWorn: () => true }), 'feedback');
assert.equal(calls, 0, 'preview and an authoritative existing wear never POST');
let finish!: (receipt: typeof ack) => void;
const delayed = () => new Promise<typeof ack>((resolve) => { calls++; finish = resolve; });
const first = performOutfitWear({ ...input, post: delayed });
assert.equal(await performOutfitWear(input), 'inactive');
finish(ack);
assert.equal(await first, 'recorded');
assert.equal(await performOutfitWear(input), 'feedback');
assert.equal(calls, 1, 'one tap records, later feedback does not count another wear');

confirmed = false;
const stale = performOutfitWear({ ...input, post: delayed });
current = false;
finish(ack);
assert.equal(await stale, 'inactive');
assert.equal(confirmed, false, 'a reply after switching user, outfit or day cannot confirm the new view');
current = true;
assert.equal(await performOutfitWear({ ...input, post: async () => { throw new Error('offline'); } }), 'failed');
assert.equal(await performOutfitWear({ ...input, post: async () => ({ ...ack, success: false }) }), 'failed');
assert.equal(await performOutfitWear({ ...input, post: async () => ({ ...ack, wornDate: '2026-09-09' }) }), 'changed_day');
assert.equal(confirmed, false);
assert.equal(await performOutfitWear({ ...input, post: async () => ({ ...ack, recorded: false }) }), 'feedback');
assert.equal(confirmed, true, 'another device recorded it first and the feedback link still works');
confirmed = false;
assert.equal(await performOutfitWear({ ...input, post: async () => ({ success: true, wornDate: null, recorded: null }) }), 'recorded');
assert.equal(await performOutfitWear(input), 'feedback', 'legacy acknowledgement prevents repeated taps');

console.log('outfitWear: date, receipt, retry and concurrent action regressions passed');
