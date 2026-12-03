import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { markOutfitWorn, undoOutfitWear } from '@/api/recommendations';
import { useT } from '@/hooks/useT';
import { useTrack } from '@/hooks/useTrack';
import { performOutfitWear } from '@/screens/today/outfitWear';
import { invalidateAfterWearOutfit } from '@/state/invalidation';
import { useAuthStore } from '@/store/auth';
import { useDevUserStore } from '@/store/devUser';
import { useToastStore } from '@/store/toast';
import type { OutfitSummary, TodayRecommendation } from '@/types/api';
import { todayISO } from '@/utils/date';
import { httpReason } from '@/utils/http';

export function useWearScope() {
  const auth = useAuthStore((s) => s.sessionVersion);
  const dev = useDevUserStore((s) => s.userId);
  const day = todayISO();
  const [, setDay] = useState(day);
  useEffect(() => {
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const update = () => setDay(todayISO());
    const timer = setTimeout(update, midnight.getTime() - now.getTime() + 1);
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') update(); });
    return () => { clearTimeout(timer); subscription.remove(); };
  }, [day]);
  return [auth, dev, day] as const;
}

type WearScope = ReturnType<typeof useWearScope>;

export function outfitDetailKey(id: string, scope: WearScope) {
  return ['outfitDetail', id, ...scope] as const;
}

export function useOutfitWear(
  scope: WearScope, outfit: OutfitSummary | undefined, preview: boolean,
  isFocused: () => boolean, feedback: (id: string) => void,
) {
  const qc = useQueryClient();
  const track = useTrack();
  const { t } = useT();
  const showToast = useToastStore((state) => state.show);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const inFlight = useRef<string | null>(null);
  const readDate = outfit?.wearState?.wornDate;
  const date = readDate ?? scope[2];
  const receiptKey = ['outfitWearReceipt', ...scope, outfit?.id, date] as const;
  const key = JSON.stringify(receiptKey);
  const active = useRef<string | null>(null);
  active.current = preview ? null : key;
  useEffect(() => {
    active.current = preview ? null : key;
    return () => { active.current = null; };
  }, [key, preview]);
  const receipt = useQuery({ queryKey: receiptKey, queryFn: () => false, enabled: false });
  const worn = outfit?.wearState?.isWorn ?? Boolean(receipt.data);

  const submit = async (action: 'mark' | 'undo') => {
    if (!outfit || preview || inFlight.current === key) return;
    if (action === 'undo' && !readDate) return;
    const isCurrent = () => active.current === key && isFocused() && scope[2] === todayISO()
      && scope[0] === useAuthStore.getState().sessionVersion && scope[1] === useDevUserStore.getState().userId;
    if (!isCurrent()) return;
    inFlight.current = key;
    setBusyKey(key);
    const marking = action === 'mark';
    const result = await performOutfitWear({
      key, readDate, preview, isCurrent,
      isWorn: () => worn || (!outfit.wearState && qc.getQueryData(receiptKey) === true),
      ...(action === 'mark'
        ? { action, submit: () => markOutfitWorn(outfit.id) }
        : { action, readDate: date, submit: () => undoOutfitWear(outfit.id, date) }),
      confirm: (actualDate) => {
        qc.setQueryData(receiptKey, marking);
        if (actualDate) {
          const update = (look: OutfitSummary) => look.id === outfit.id
            ? { ...look, wearState: { wornDate: actualDate, isWorn: marking } } : look;
          qc.setQueryData<OutfitSummary>(outfitDetailKey(outfit.id, scope), (old) => old && update(old));
          qc.setQueriesData<TodayRecommendation>(
            { queryKey: ['todayRecommendation', ...scope, 'today'] },
            (old) => old && { ...old, outfits: old.outfits.map(update) },
          );
        }
        invalidateAfterWearOutfit(qc);
        void qc.invalidateQueries({ queryKey: ['outfitDetail', outfit.id] });
      },
    }).catch((error: unknown) => httpReason(error) === 'wear_date_mismatch' ? 'changed_day' : 'failed');
    if (result !== 'inactive' && isCurrent()) {
      if (result === 'changed_day') {
        showToast({ message: t('outfitDetail.wearDayChanged'), kind: 'info' });
        void qc.invalidateQueries({ queryKey: ['todayRecommendation'] });
        void qc.invalidateQueries({ queryKey: ['outfitDetail', outfit.id] });
      } else if (result === 'failed') {
        showToast({ message: t(marking ? 'outfitDetail.wearFailed' : 'outfitDetail.undoWearFailed'), kind: 'error' });
      } else if (marking) {
        if (result === 'recorded') track('outfit_worn', { outfitId: outfit.id });
        feedback(outfit.id);
      } else if (result === 'removed') {
        track('outfit_wear_undone', { outfitId: outfit.id });
      }
    }
    if (inFlight.current === key) inFlight.current = null;
    setBusyKey((value) => value === key ? null : value);
  };

  return {
    wear: () => submit('mark'),
    undo: () => submit('undo'),
    canUndo: !preview && worn && Boolean(readDate),
    worn,
    busy: key === busyKey,
  };
}
