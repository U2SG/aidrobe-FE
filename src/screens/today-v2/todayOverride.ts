import type { ContextOverride } from '@/api/recommendations';
import type { ContextOverrideSuggestion } from '@/components/product/ContextOverrideBar';
import type { AppliedContext, TodayRecommendation } from '@/types/api';

export const OVERRIDE_SUGGESTIONS: ContextOverrideSuggestion[] = [
  { id: 'meeting', labelKey: 'today.override.chip.meeting', payload: '今天有会', iconName: 'suitcase' },
  { id: 'comfy', labelKey: 'today.override.chip.comfy', payload: '想舒服一点' },
  { id: 'noSkirt', labelKey: 'today.override.chip.noSkirt', payload: '不想穿裙子' },
  { id: 'walk', labelKey: 'today.override.chip.walk', payload: '要走很多路', iconName: 'compass' },
  { id: 'lowKey', labelKey: 'today.override.chip.lowKey', payload: '想低调一点' },
  { id: 'coldOffice', labelKey: 'today.override.chip.coldOffice', payload: '办公室有点冷' },
  { id: 'stayIn', labelKey: 'today.override.chip.stayIn', payload: '不怎么出门' },
];

export function resolveTodayOverride(applied?: AppliedContext | null, submitted?: ContextOverride) {
  if (!applied) return null;
  const source = applied.source ?? submitted?.source;
  if (source === 'chip') {
    const id = applied.source === 'chip' ? applied.chipId : submitted?.chipId;
    const chip = OVERRIDE_SUGGESTIONS.find((suggestion) => suggestion.id === id);
    return chip ? { chip, text: null } : null;
  }
  if (source === 'free_text' && submitted?.source === 'free_text') {
    const text = submitted.text?.trim();
    if (text && applied.overrideText === text) return { chip: null, text };
  }
  return null;
}

export type SubmittedOverride = {
  response: TodayRecommendation;
  viewKey: string;
  selection: ReturnType<typeof resolveTodayOverride>;
};

export function visibleTodayOverride(
  response: TodayRecommendation | undefined, viewKey: string, submitted?: SubmittedOverride | null,
) {
  return submitted && submitted.viewKey === viewKey && submitted.response === response
    ? submitted.selection : resolveTodayOverride(response?.appliedContext);
}
