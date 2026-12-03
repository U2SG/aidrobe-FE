import assert from 'node:assert/strict';

import { performOutfitWear } from '../src/screens/today/outfitWear.ts';

const day = '2026-09-08';
const ack = { success: true, wornDate: day, recorded: true };
let calls = 0;
let current = true;
let confirmed = false;
const input = {
  action: 'mark' as const, key: 'user-a/outfit-a/' + day, readDate: day, preview: false,
  isCurrent: () => current, isWorn: () => confirmed,
  submit: async () => { calls++; return ack; }, confirm: () => { confirmed = true; },
};

assert.equal(await performOutfitWear({ ...input, preview: true }), 'inactive');
assert.equal(await performOutfitWear({ ...input, isWorn: () => true }), 'feedback');
assert.equal(calls, 0, 'preview and an authoritative existing wear never POST');
let finish!: (receipt: typeof ack) => void;
const delayed = () => new Promise<typeof ack>((resolve) => { calls++; finish = resolve; });
const first = performOutfitWear({ ...input, submit: delayed });
assert.equal(await performOutfitWear(input), 'inactive');
finish(ack);
assert.equal(await first, 'recorded');
assert.equal(await performOutfitWear(input), 'feedback');
assert.equal(calls, 1, 'one tap records, later feedback does not count another wear');

confirmed = false;
const stale = performOutfitWear({ ...input, submit: delayed });
current = false;
finish(ack);
assert.equal(await stale, 'inactive');
assert.equal(confirmed, false, 'a reply after switching user, outfit or day cannot confirm the new view');
current = true;
await assert.rejects(performOutfitWear({ ...input, submit: async () => { throw new Error('offline'); } }), /offline/);
assert.equal(await performOutfitWear({ ...input, submit: async () => ({ ...ack, success: false }) }), 'failed');
assert.equal(await performOutfitWear({ ...input, submit: async () => ({ ...ack, wornDate: '2026-09-09' }) }), 'changed_day');
assert.equal(confirmed, false);
assert.equal(await performOutfitWear({ ...input, submit: async () => ({ ...ack, recorded: false }) }), 'feedback');
assert.equal(confirmed, true, 'another device recorded it first and the feedback link still works');
confirmed = false;
assert.equal(await performOutfitWear({ ...input, submit: async () => ({ success: true, wornDate: null, recorded: null }) }), 'recorded');
assert.equal(await performOutfitWear(input), 'feedback', 'legacy acknowledgement prevents repeated taps');

const removed = { success: true, wornDate: day, removed: true };
const undo = {
  ...input, action: 'undo' as const, submit: async () => removed, confirm: () => { confirmed = false; },
};
let finishUndo!: (receipt: typeof removed) => void;
const undoing = performOutfitWear({
  ...undo, submit: () => new Promise<typeof removed>((resolve) => { finishUndo = resolve; }),
});
assert.equal(await performOutfitWear(undo), 'inactive', 'two undo taps share a single write');
assert.equal(await performOutfitWear(input), 'inactive', 'another surface cannot mark during undo');
finishUndo(removed);
assert.equal(await undoing, 'removed');
assert.equal(confirmed, false);
assert.equal(await performOutfitWear(input), 'recorded', 'can wear again after undo');
assert.equal(await performOutfitWear({ ...undo, submit: async () => ({ ...removed, removed: false }) }), 'already_removed');
assert.equal(confirmed, false, 'another device already undid it; reconcile without an undo event');
confirmed = true;
assert.equal(await performOutfitWear({ ...undo, submit: async () => ({ ...removed, wornDate: '2026-09-09' }) }), 'changed_day');
assert.equal(confirmed, true);
assert.equal(await performOutfitWear({ ...undo, preview: true }), 'inactive');

console.log('outfitWear: date, receipt, retry and concurrent wear/undo regressions passed');
