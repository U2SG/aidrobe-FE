import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import ts from 'typescript';

const source = (file: string) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
let focus!: () => (() => void);
let appChange: ((state: string) => void) | undefined;
const module = { exports: {} as Record<string, Function> };
runInNewContext(ts.transpileModule(source('src/hooks/useWearReadOnFocus.ts'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports: module.exports, require: (id: string) => {
  if (id === 'react') return { useCallback: (fn: Function) => fn };
  if (id === '@react-navigation/native') return { useFocusEffect: (fn: typeof focus) => { focus = fn; } };
  if (id === 'react-native') return { AppState: { addEventListener: (_: string, listener: typeof appChange) => {
    appChange = listener;
    return { remove: () => { appChange = undefined; } };
  } } };
  throw Error(id);
} });

const qc = new QueryClient();
const queryKey = ['outfitDetail', 'look', 'account', '2026-09-08'];
let wornOnServer = false;
let reads = 0;
qc.setQueryData(queryKey, false);
const observer = new QueryObserver(qc, {
  queryKey, queryFn: async () => { reads++; return wornOnServer; }, staleTime: 60_000,
});
const stop = observer.subscribe(() => {});
assert.equal(observer.getCurrentResult().isStale, false);
assert.equal(reads, 0);
let last: Promise<unknown>;
module.exports.useWearReadOnFocus((options: { cancelRefetch: boolean }) => last = observer.refetch(options), 'current');
const blur = focus();
await last!;
assert.equal(reads, 1, 'entry checks even a fresh same-day cache');
wornOnServer = true;
appChange!('background');
assert.equal(reads, 1);
appChange!('active');
await last!;
assert.equal(qc.getQueryData(queryKey), true, 'foreground sees the other device’s wear');
blur();
assert.equal(appChange, undefined);
focus()();
await last!;
assert.equal(reads, 3, 'reopening the route checks again');
stop();
qc.clear();

for (const screen of ['src/screens/today/TodayScreen.tsx', 'src/screens/today-v2/TodayV2Screen.tsx',
  'src/screens/today/OutfitDetailScreen.tsx']) assert.ok(source(screen).includes('useWearReadOnFocus('));
console.log('outfitWearFocus: fresh-cache mount, foreground and tab return passed');
