// FE #160: execute the shipped mapper without React Native, then guard the merge seams.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { resolveTodayOverride, visibleTodayOverride } from '../src/screens/today-v2/todayOverride.ts';
import { httpReason, httpStatus } from '../src/utils/http.ts';
import { enUS } from '../src/i18n/en-US.ts';
import { zhCN } from '../src/i18n/zh-CN.ts';
const source = (file: string) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
let response: unknown;
const calls: unknown[][] = [];
const request = async (...args: unknown[]) => { calls.push(args); return response; };
const deletes: unknown[][] = [];
const module = { exports: {} as Record<string, (...args: unknown[]) => Promise<any>> };
runInNewContext(ts.transpileModule(source('src/api/recommendations.ts'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports: module.exports, require: (id: string) => {
  if (id === './client') return { apiGet: request, apiPost: request, apiDelete: async (...args: unknown[]) => {
    deletes.push(args); return request(...args);
  } };
  if (id === '@/utils/i18n') return { toI18nMessage: (value: unknown) => value };
  throw new Error('Unexpected dependency: ' + id);
}});
const api = module.exports;
const identity = { recommendation_id: 'rec-1', revision: 0, generated_at: '2026-09-08T00:00:00Z', generation_source: 'refresh', trace_id: 'trace-1' };
const outfit = { outfit_id: 'outfit-1', type: 'safe', title: 'fixture', reason: 'Existing structured explanation.', items: [] };
response = { ...identity, recommendation_date: '2026-09-08', status: 'ready', outfits: [outfit], mode: 'tomorrow', applied_context: { override_text: 'fixture', constraints: [] } };
const today = await api.getTodayRecommendation('commute', '2026-09-09');
assert.equal(today.recommendationId, identity.recommendation_id);
assert.equal(today.revision, 0);
assert.equal(today.generatedAt, identity.generated_at);
assert.equal(today.generationSource, identity.generation_source);
assert.equal(today.traceId, identity.trace_id);
assert.equal(today.mode, 'tomorrow');
assert.equal(today.outfits[0].reason, outfit.reason);
assert.equal(today.appliedContext.overrideText, null, 'GET cannot restore submission text');
assert.equal((calls[0][1] as any).target_date, '2026-09-09');
const refreshed = await api.refreshTodayRecommendation('commute');
assert.equal(refreshed.recommendationId, identity.recommendation_id);
// Today, detail and Ask styling all use this mapping.
const wornOutfit = { ...outfit, wear_state: { worn_date: '2026-09-08', is_worn: true } };
response = { ...identity, recommendation_date: '2026-09-08', status: 'ready', outfits: [wornOutfit] };
const wornToday = await api.getTodayRecommendation();
assert.equal(wornToday.outfits[0].wearState.isWorn, true);
response = wornOutfit;
assert.equal((await api.getOutfitDetail(outfit.outfit_id)).wearState.wornDate, '2026-09-08');
response = outfit;
assert.equal((await api.getOutfitDetail(outfit.outfit_id)).wearState, null);
response = { success: true, worn_date: '2026-09-08', recorded: false };
const wearAck = await api.markOutfitWorn(outfit.outfit_id);
assert.equal(wearAck.recorded, false);
assert.equal(wearAck.wornDate, '2026-09-08');
assert.equal((calls.at(-1)?.[1] as any).worn_date, undefined, 'server supplies the local day');
response = { success: true };
assert.equal((await api.markOutfitWorn(outfit.outfit_id)).recorded, null);
response = { success: true, worn_date: '2026-09-08', removed: false };
const undoAck = await api.undoOutfitWear(outfit.outfit_id, '2026-09-08');
assert.equal(undoAck.removed, false);
assert.equal(undoAck.wornDate, '2026-09-08');
assert.equal(deletes.at(-1)?.[0], '/v1/recommendations/outfits/outfit-1/wear');
assert.equal((deletes.at(-1)?.[1] as any).params.worn_date, '2026-09-08');
const wire = { ...identity, recommendation_date: '2026-09-08', status: 'ready', outfits: [outfit] };
for (const [id, zh, en] of [['walk', '要走很多路', 'Lots of walking'], ['comfy', '想舒服一点', 'Want comfort']]) {
  response = { ...wire, applied_context: { source: 'chip', chip_id: id, constraints: ['comfort'] } };
  const current = await api.getTodayRecommendation();
  const selection = visibleTodayOverride(current, 'today');
  assert.equal(selection?.chip?.id, id);
  assert.equal(zhCN[selection!.chip!.labelKey], zh);
  assert.equal(enUS[selection!.chip!.labelKey], en);
}
for (const raw of [null, { constraints: ['comfort'] }, { source: 'chip', constraints: ['comfort'] },
  { source: 'chip', chip_id: 'future' }, { source: 'free_text', chip_id: 'walk', override_text: 'private' }]) {
  response = { ...wire, applied_context: raw };
  assert.equal(visibleTodayOverride(await api.getTodayRecommendation(), 'today'), null);
}
const chip = { source: 'chip' as const, chipId: 'walk' };
response = { ...wire, applied_context: { constraints: ['comfort'] } };
const oldPost = await api.refreshTodayRecommendation('commute', chip);
assert.equal(resolveTodayOverride(oldPost.appliedContext, chip)?.chip?.id, 'walk');
response = { ...wire, applied_context: { source: 'chip', chip_id: 'comfy', constraints: ['comfort'] } };
const explicit = await api.refreshTodayRecommendation('commute', chip);
assert.equal(resolveTodayOverride(explicit.appliedContext, chip)?.chip?.id, 'comfy');
const submitted = { source: 'free_text' as const, text: ' 临时安排 ' };
response = { ...wire, applied_context: { source: 'free_text', override_text: '临时安排', constraints: ['comfort'] } };
const post = await api.refreshTodayRecommendation('commute', submitted);
const selection = resolveTodayOverride(post.appliedContext, submitted);
assert.equal(selection?.text, '临时安排');
assert.equal(resolveTodayOverride(post.appliedContext, { ...submitted, text: '其他安排' }), null);
assert.equal(resolveTodayOverride({ ...post.appliedContext, overrideText: null }, submitted), null);
const local = { viewKey: 'today', response: post, selection };
assert.equal(visibleTodayOverride(post, 'today', local)?.text, '临时安排');
for (const view of ['tomorrow', 'another-account']) assert.equal(visibleTodayOverride(post, view, local), null);
assert.equal(visibleTodayOverride(await api.getTodayRecommendation(), 'today', local), null);
response = { ...wire, applied_context: null, revision: 2 };
assert.equal(visibleTodayOverride(await api.refreshTodayRecommendation(), 'today', local), null);
const sameItem = { response: { status: 422, data: { data: { reason: 'same_replacement_item' } } } };
assert.equal(httpStatus(sameItem), 422);
assert.equal(httpReason(sameItem), 'same_replacement_item');
assert.equal(httpReason({ response: { status: 409, data: { message: 'changed' } } }), undefined);
response = { recommendation_date: '2026-09-08', status: 'insufficient_items', outfits: [] };
const legacy = await api.getTodayRecommendation();
for (const key of ['recommendationId', 'revision', 'generatedAt', 'generationSource', 'traceId']) assert.equal(legacy[key], null);
response = { ...identity, state: 'single_outfit', feasible_outfit_count: 1, missing_slots: [], first_outfit: outfit, gate_failures: [] };
const first = await api.getFirstOutfitGate();
assert.equal(first.recommendationId, identity.recommendation_id);
assert.equal(first.revision, 0);
assert.equal(first.firstOutfit.id, 'outfit-1');
response = { state: 'no_outfit', feasible_outfit_count: 0, missing_slots: ['top'], first_outfit: null, gate_failures: [] };
const empty = await api.getFirstOutfitGate();
assert.equal(empty.recommendationId, null);
assert.equal(empty.firstOutfit, null);
// Both input modes survive this reconciliation, and navigation retains the type
// (only outfit_image may offer an independently consented avatar candidate).
const input = source('src/screens/wardrobe/AddItemScreen.tsx');
assert.ok(input.includes("handlePicked(asset.uri, 'album', 'outfit_image')"));
assert.ok(input.includes("handlePicked(result.assets[0].uri, 'album', 'order_screenshot')"));
assert.ok(input.includes("navigation.replace('ImportConfirm', { taskId: task.id, inputType });"));
assert.ok(input.includes('onShoppingScreenshot='));
const screen = source('src/screens/today-v2/TodayV2Screen.tsx');
for (const text of ['useRecommendationImpression({', 'override === undefined', '!identityUnchanged', 'visibleTodayOverride(todayQuery.data, viewKey, submittedOverride)', 'swapDisabled={serverTomorrowActive}', 'httpStatus(err)']) assert.ok(screen.includes(text), text);
console.log('v3ReleaseBaseline: mapper runtime and V3 integration seams passed');
