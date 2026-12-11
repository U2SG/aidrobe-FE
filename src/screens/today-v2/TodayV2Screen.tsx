import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useFocusEffect, useIsFocused } from '@react-navigation/native';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';

import { emitRecommendationEvent } from '@/api/events';
import {
  favoriteOutfit,
  getTodayRecommendation,
  refreshTodayRecommendation,
  unfavoriteOutfit,
  type ContextOverride,
} from '@/api/recommendations';
import { getUserSettings } from '@/api/settings';
import { getWardrobeItem, listWardrobeItems } from '@/api/wardrobe';
import { ErrorState } from '@/components/feedback/ErrorState';
import { resolveOutfitPieces } from '@/components/outfit/resolvePieces';
import { ContextOverrideBar, type ContextOverrideSuggestion } from '@/components/product/ContextOverrideBar';
import { DecisionOutfitCard } from '@/components/product/DecisionOutfitCard';
import { ResurfaceInsightCard, type ResurfaceInsight } from '@/components/product/ResurfaceInsightCard';
import { SlotGapEmptyState } from '@/components/product/SlotGapEmptyState';
import { AIOrb } from '@/components/ui/AIOrb';
import { CountdownRing } from '@/components/ui/CountdownRing';
import { SystemIcon } from '@/components/ui/SystemIcon';
import { useRecommendationImpression } from '@/hooks/useRecommendationImpression';
import { useT } from '@/hooks/useT';
import type { I18nKey } from '@/i18n';
import { useTrack } from '@/hooks/useTrack';
import { useOutfitWear, useWearScope } from '@/hooks/useOutfitWear';
import { useWearReadOnFocus } from '@/hooks/useWearReadOnFocus';
import { countByCategory, missingCoreSlots } from '@/screens/onboarding-v2/firstOutfit';
import { todayBoardMode } from '@/screens/today/todayBoard';
import { deriveTodayMode, isTomorrowOriented, wearLabelKeyForMode, type TodayMode } from '@/screens/today-v2/todayMode';
import { buildRecommendationReasons } from '@/screens/today-v2/todayReasons';
import { OVERRIDE_SUGGESTIONS, resolveTodayOverride, visibleTodayOverride, type SubmittedOverride } from './todayOverride';
import { useAuthStore } from '@/store/auth';
import { useDevUserStore } from '@/store/devUser';
import { useToastStore } from '@/store/toast';
import { colors, radius, type } from '@/theme/design';
import type { TodayRecommendation, WardrobeItem } from '@/types/api';
import type { TodayStackParamList } from '@/types/navigation';
import { httpStatus } from '@/utils/http';
import { toISODate } from '@/utils/date';

type Props = NativeStackScreenProps<TodayStackParamList, 'Today'>;

// Minutes until departure, clamped to the ring's [0, 90] range; null if unknown.
function remainingMinutes(departureTime: string | null): number | null {
  if (!departureTime) return null;
  const [h, m] = departureTime.split(':');
  const now = new Date();
  const dep = new Date(now);
  dep.setHours(Number(h ?? 8), Number(m ?? 30), 0, 0);
  const diff = Math.round((dep.getTime() - now.getTime()) / 60000);
  return Math.max(0, Math.min(90, diff));
}

const MODE_COPY: Record<TodayMode, { title: I18nKey; subtitle: I18nKey }> = {
  morning_today: { title: 'today.mode.morning.title', subtitle: 'today.mode.morning.subtitle' },
  daytime_today: { title: 'today.mode.daytime.title', subtitle: 'today.mode.daytime.subtitle' },
  evening_tomorrow: { title: 'today.mode.evening.title', subtitle: 'today.mode.evening.subtitle' },
  late_night_tomorrow: { title: 'today.mode.lateNight.title', subtitle: 'today.mode.lateNight.subtitle' },
  empty_or_cold_start: { title: 'today.mode.cold.title', subtitle: 'today.mode.cold.subtitle' },
};

function todayView(sessionVersion: number, devUserId: string | null, now = new Date()) {
  const wantTomorrow = isTomorrowOriented(deriveTodayMode({ now, departureTime: null, hasTodayRecommendation: true }));
  const targetDate = wantTomorrow ? toISODate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)) : undefined;
  const todayKey = ['todayRecommendation', sessionVersion, devUserId, toISODate(now), 'today'] as const;
  const queryKey = targetDate ? ['todayRecommendation', sessionVersion, devUserId, targetDate, 'preview'] : todayKey;
  return { wantTomorrow, targetDate, todayKey, queryKey, viewKey: JSON.stringify(queryKey) };
}

export function TodayV2Screen({ navigation }: Props) {
  const isFocused = useIsFocused();
  const { t, tEnum } = useT();
  const track = useTrack();
  const qc = useQueryClient();
  const showToast = useToastStore((s) => s.show);
  const wearScope = useWearScope();
  const [sessionVersion, devUserId] = wearScope;
  const [submittedOverride, setSubmittedOverride] = useState<SubmittedOverride | null>(null);
  const [overrideSheetOpen, setOverrideSheetOpen] = useState(false);

  const settingsQuery = useQuery({
    queryKey: ['userSettings'],
    queryFn: getUserSettings,
    staleTime: 5 * 60 * 1000,
  });

  // BE#77 — evening/late-night is tomorrow-oriented BY TIME (>= 18:00), so the
  // decision which date to fetch can't depend on the fetch result. deriveTodayMode
  // with hasTodayRecommendation:true is a pure time probe here; the real mode
  // (incl. cold start) is derived below from actual data.
  const { wantTomorrow, targetDate, todayKey, queryKey, viewKey } = todayView(sessionVersion, devUserId);
  useEffect(() => {
    setSubmittedOverride(null);
    setOverrideSheetOpen(false);
  }, [viewKey]);

  const todayQuery = useQuery({
    queryKey,
    queryFn: () => getTodayRecommendation('commute', targetDate),
    staleTime: 60 * 1000,
    retry: 1,
    // A subsequent GET owns its own presentation, even when it reads the same revision.
    structuralSharing: false,
  });
  // True only when the backend actually served tomorrow (flag on) — a flag-off
  // backend ignores target_date and this stays false → legacy preview framing.
  const serverTomorrowActive = todayQuery.data?.mode === 'tomorrow';

  useWearReadOnFocus(todayQuery.refetch, viewKey);
  useFocusEffect(useCallback(() => () => setSubmittedOverride(null), []));

  // One outfit only — the first the backend returned. No strategy selection.
  const outfit = todayQuery.data?.outfits?.[0];
  const wear = useOutfitWear(wearScope, outfit, wantTomorrow || serverTomorrowActive, navigation.isFocused,
    (outfitId) => navigation.navigate('FeedbackSheet', { outfitId }));
  const openDetail = () => {
    if (outfit) navigation.navigate('OutfitDetail', {
      outfitId: outfit.id, recommendationDate: targetDate ?? todayQuery.data?.date,
      previewDate: wantTomorrow ? targetDate : undefined,
    });
  };
  const currentViewKey = () => todayView(useAuthStore.getState().sessionVersion, useDevUserStore.getState().userId).viewKey;

  const itemIds = useMemo(() => (outfit ? outfit.items.map((i) => i.id) : []), [outfit]);
  const itemQueries = useQueries({
    queries: itemIds.map((id) => ({
      queryKey: ['wardrobeItem', id],
      queryFn: () => getWardrobeItem(id),
      staleTime: 60 * 1000,
    })),
  });
  const itemById = new Map<string, WardrobeItem>();
  for (const q of itemQueries) if (q.data) itemById.set(q.data.id, q.data);

  const refreshMutation = useMutation({
    // BE#78 — an optional context override rides along as a session-scoped
    // constraint on this one regeneration; plain swaps pass undefined.
    mutationFn: (override?: ContextOverride) => refreshTodayRecommendation('commute', override, { silentErrorToast: true }),
    onMutate: () => ({
      queryKey, todayKey, targetDate, viewKey, priorRecommendationId: todayQuery.data?.recommendationId ?? null,
      priorRevision: todayQuery.data?.revision ?? null, priorOutfitId: outfit?.id ?? null,
    }),
    onSuccess: (data, override, origin) => {
      if (!origin || origin.viewKey !== currentViewKey()) return;
      // Refresh regenerates TODAY only. Swap/override are permitted only while
      // the view is NOT a real tomorrow payload, so whatever key is active is
      // showing today's data (possibly under the flag-off evening preview key)
      // — write the ACTIVE key so the visible card updates, and the plain
      // 'today' key so a later daytime view isn't stale.
      const { priorRecommendationId, priorRevision, priorOutfitId } = origin;
      const cached = data.appliedContext?.overrideText
        ? { ...data, appliedContext: { ...data.appliedContext, overrideText: null } } : data;
      const response = qc.setQueryData<TodayRecommendation>(origin.queryKey, cached);
      if (origin.targetDate) qc.setQueryData(origin.todayKey, cached);
      if (!navigation.isFocused()) return;
      setSubmittedOverride(override && response
        ? { response, viewKey: origin.viewKey, selection: resolveTodayOverride(data.appliedContext, override) } : null);
      showToast({ message: t('today.swapped'), kind: 'success' });

      // FE#130 — a PLAIN swap (no override) attributed to the new revision.
      // A context override never emits this: the BE already emits
      // context_override_submitted server-side, and the new revision gets its
      // own impression via useRecommendationImpression naturally — emitting
      // outfit_swapped too would double-attribute the same change. Also skip
      // when the backend returned no usable identity (fallback response) or
      // the same already-active revision (a no-op refresh).
      const newOutfitId = data.outfits[0]?.id ?? null;
      const identityUnchanged =
        data.recommendationId != null &&
        data.recommendationId === priorRecommendationId &&
        data.revision === priorRevision;
      const isPlainSwap = override === undefined;
      const hasNewIdentity = Boolean(data.recommendationId) && data.revision != null && Boolean(newOutfitId);
      if (isPlainSwap && hasNewIdentity && !identityUnchanged && data.recommendationId && newOutfitId) {
        emitRecommendationEvent({
          eventType: 'outfit_swapped',
          signalStrength: 'medium',
          sourceSurface: 'today',
          recommendationId: data.recommendationId,
          outfitId: newOutfitId,
          metadata: { priorOutfitId, newOutfitId, revision: data.revision },
        });
      }
    },
    onError: (err, _override, origin) => {
      if (!origin || origin.viewKey !== currentViewKey() || !navigation.isFocused()) return;
      // Never fail silently — a ~25s regeneration that ends in nothing reads
      // as "the button doesn't work". Map the useful cases, generic otherwise.
      const status = httpStatus(err);
      const message =
        status === 429
          ? t('today.refreshExhausted')
          : status === 503
            ? t('today.swapUnavailable')
            : status == null
              ? t('today.swapNetwork')
              : t('today.swapFailed');
      showToast({ message, kind: 'error' });
    },
  });

  const boardMode = todayBoardMode({
    state: todayQuery.data?.state,
    hasApiOutfit: Boolean(outfit?.id),
  });
  const hasRecommendation = boardMode === 'real';

  // Only fetch the full wardrobe list when the recommendation is absent — so
  // normal days don't pay for the extra round-trip.
  const wardrobeQuery = useQuery({
    queryKey: ['wardrobeItems', 'coldStart'],
    queryFn: () => listWardrobeItems({ limit: 100 }),
    staleTime: 60 * 1000,
    enabled: todayQuery.isSuccess && !(hasRecommendation && outfit),
  });
  const coldStartMissingSlots = useMemo(() => {
    if (!wardrobeQuery.isSuccess) return null;
    const { items: fetched, total } = wardrobeQuery.data;
    // Only claim specific gaps when we've seen the WHOLE wardrobe — a partial
    // page could miss a category that exists past the page boundary, and a
    // fabricated "missing shoes" is worse than the generic copy.
    if (total > fetched.length) return null;
    return missingCoreSlots(countByCategory(fetched));
  }, [wardrobeQuery.isSuccess, wardrobeQuery.data]);

  // F7 — wardrobe larger than one page but no recommendation yet; honest copy.
  const paginationSuppressed =
    wardrobeQuery.isSuccess &&
    wardrobeQuery.data.total > wardrobeQuery.data.items.length;
  const departureTime = settingsQuery.data?.departureTime ?? null;
  // While the first fetch is still in flight we don't know whether a
  // recommendation exists — assume it does, so the header shows the normal
  // time-of-day title instead of flashing the cold-start "再加几件就能搭一套"
  // for the whole load (device screenshot 2026-07-17).
  const assumedRecommendation = todayQuery.isLoading ? true : hasRecommendation;
  const mode = deriveTodayMode({
    now: new Date(),
    departureTime,
    hasTodayRecommendation: assumedRecommendation,
    // In tomorrow mode the query result IS tomorrow's recommendation.
    hasTomorrowRecommendation: wantTomorrow ? assumedRecommendation : undefined,
  });

  const weather = todayQuery.data?.context?.weather ?? null;
  const hint = useMemo(() => {
    const parts: string[] = [];
    if (weather) parts.push(`${Math.round(weather.temperatureC)}° ${weather.condition}`);
    const prep = outfit?.scores?.prepMinutes;
    if (prep) parts.push(t('today.v2.prepHint', { minutes: prep }));
    return parts.join(' · ') || null;
  }, [weather, outfit, t]);

  // BE#80 — real resurface insight from the Today payload only; absent → the
  // card renders nothing (never a fabricated nudge). Viewing it feeds the BE's
  // same-item cooldown via a weak resurface_insight_viewed event, once per id.
  const serverInsight = todayQuery.data?.resurfaceInsight ?? null;
  const resurfaceInsight: ResurfaceInsight | null = serverInsight
    ? { id: serverInsight.id, text: serverInsight.text, itemId: serverInsight.itemId }
    : null;
  const lastViewedInsightId = useRef<string | null>(null);
  useEffect(() => {
    if (serverInsight && lastViewedInsightId.current !== serverInsight.id) {
      lastViewedInsightId.current = serverInsight.id;
      emitRecommendationEvent({
        eventType: 'resurface_insight_viewed',
        signalStrength: 'weak',
        sourceSurface: 'today',
        itemId: serverInsight.itemId,
      });
    }
  }, [serverInsight]);
  const openResurfaceItem = (insight: ResurfaceInsight) => {
    if (insight.itemId) {
      emitRecommendationEvent({
        eventType: 'resurface_item_opened',
        signalStrength: 'medium',
        sourceSurface: 'today',
        itemId: insight.itemId,
      });
      (
        navigation.getParent() as { navigate: (name: string, params?: object) => void } | undefined
      )?.navigate('WardrobeTab', { screen: 'ItemDetail', params: { itemId: insight.itemId } });
    }
  };

  const modeCopy = MODE_COPY[mode];
  // Evening / late-night request tomorrow through `target_date`. Date-aware
  // backends return `mode=tomorrow`; legacy/flag-off backends ignore the query,
  // in which case the UI keeps a neutral preview and drops today's reasons and
  // live-weather framing. A real tomorrow payload keeps its own context but
  // disables swap because the refresh endpoint currently regenerates today only
  // (brief §4.4).
  const tomorrowOriented = isTomorrowOriented(mode);

  // FE#130 — one weak outfit_impression per recommendation_id + revision +
  // outfit_id, for a REAL outfit card only (hasRecommendation gates out
  // insufficient/empty board states even if `outfit` incidentally exists).
  // No-ops on legacy/flag-off payloads (recommendationId/revision null).
  useRecommendationImpression({
    isVisible: isFocused,
    recommendationId: todayQuery.data?.recommendationId ?? null,
    revision: todayQuery.data?.revision ?? null,
    outfitId: hasRecommendation ? (outfit?.id ?? null) : null,
    sourceSurface: 'today',
    metadata: {
      mode: tomorrowOriented ? 'tomorrow' : 'today',
      generationSource: todayQuery.data?.generationSource ?? null,
    },
  });

  // A legacy/flag-off backend can ignore target_date and return today's payload
  // in an evening preview. Never visualize that live weather as tomorrow's.
  const displayWeather = tomorrowOriented && !serverTomorrowActive ? null : weather;

  const scene = tEnum('scene', todayQuery.data?.context?.scene) || t('today.scene.commute');
  const remaining = remainingMinutes(departureTime);
  const prepMinutes = outfit?.scores?.prepMinutes ?? null;
  // The departure countdown ring is a morning "getting ready" affordance only —
  // not after departure and not at night.
  const showRing = mode === 'morning_today' && remaining != null && remaining > 0;
  const headerSubtitle = showRing
    ? t('today.v2.departureCountdown', { minutes: remaining as number, scene })
    : t(modeCopy.subtitle);
  const compactWeatherMeta = showRing
    ? headerSubtitle
    : [scene, prepMinutes ? t('today.v2.prepHint', { minutes: prepMinutes }) : null]
        .filter(Boolean)
        .join(' · ');

  const selectedOverride = visibleTodayOverride(todayQuery.data, viewKey, submittedOverride);
  const appliedOverrideCaption = selectedOverride?.chip ? t(selectedOverride.chip.labelKey) : selectedOverride?.text;

  // Favorite (heart) — optimistic local state backed by the outfit API.
  const [favorited, setFavorited] = useState(false);
  useEffect(() => setFavorited(outfit?.isFavorited ?? false), [outfit?.id, outfit?.isFavorited]);
  const toggleFavorite = () => {
    if (!outfit?.id) return;
    const next = !favorited;
    setFavorited(next);
    (next ? favoriteOutfit(outfit.id) : unfavoriteOutfit(outfit.id)).catch(() => setFavorited(!next));
  };

  // Today impression tracking — parity with V1 TodayScreen (fires on mode change
  // too, so evening/tomorrow views aren't undercounted).
  useEffect(() => {
    if (hasRecommendation) track('today_viewed', { mode });
  }, [mode, hasRecommendation, track]);

  // BE#78 — chips carry chip identity (deterministic constraint mapping on the
  // BE); free text goes through the BE's LLM parse. The BE emits the
  // context_override_submitted learning event server-side — no client event.
  const submitChipOverride = (suggestion: ContextOverrideSuggestion) => {
    if (serverTomorrowActive) return;
    refreshMutation.mutate({ source: 'chip', chipId: suggestion.id, text: suggestion.payload });
  };
  const submitTextOverride = (text: string) => {
    if (serverTomorrowActive) return;
    refreshMutation.mutate({ source: 'free_text', text });
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={{
        paddingHorizontal: 20,
        paddingTop: displayWeather ? 32 : 64,
        paddingBottom: 120,
        gap: displayWeather ? 12 : 20,
      }}
      showsVerticalScrollIndicator={false}
    >
      {/* Header: mode-aware greeting + departure subtitle, with the countdown
          ring on the right (morning/today only). While a background refetch
          runs over EXISTING data (focus refetch), a small orb takes the ring
          slot — the old card stays put, no full-page flash. */}
      {displayWeather ? (
        <View
          style={{
            minHeight: 24,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <Text
            numberOfLines={1}
            style={{ flex: 1, ...type.footnote, color: colors.tertiaryLabel }}
          >
            <Text style={{ color: colors.label, fontWeight: '600', letterSpacing: 0.6 }}>
              {t('today.weather.eyebrow')}
            </Text>
            {compactWeatherMeta ? `  ·  ${compactWeatherMeta}` : ''}
          </Text>
          {todayQuery.isFetching && !todayQuery.isLoading ? (
            <AIOrb variant="thinking" size={18} />
          ) : null}
        </View>
      ) : (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <View style={{ flex: 1, gap: 6 }}>
            <Text style={{ ...type.largeTitle, color: colors.label }}>{t(modeCopy.title)}</Text>
            <Text style={{ ...type.footnote, color: colors.tertiaryLabel }}>{headerSubtitle}</Text>
          </View>
          {todayQuery.isFetching && !todayQuery.isLoading ? (
            <AIOrb variant="thinking" size={24} />
          ) : showRing && remaining != null ? (
            <CountdownRing minutes={remaining} />
          ) : null}
        </View>
      )}

      {todayQuery.isLoading ? (
        // The house AI-presence orb, not a bare spinner: cold-cache loads can
        // take tens of seconds and the tiny ActivityIndicator read as a dead
        // blank screen on device. Same motion language as the Ask thinking
        // state; text-scale (per feedback), caption keeps the wait honest.
        <View style={{ alignItems: 'center', paddingVertical: 56, gap: 14 }}>
          <AIOrb variant="thinking" size={32} />
          <Text style={{ ...type.callout, color: colors.tertiaryLabel }}>
            {t('today.loading')}
          </Text>
        </View>
      ) : todayQuery.isError ? (
        <ErrorState onRetry={() => todayQuery.refetch()} />
      ) : hasRecommendation && outfit ? (
        <>
          <DecisionOutfitCard
            outfit={outfit}
            pieces={resolveOutfitPieces(outfit, itemById)}
            weather={displayWeather}
            // BE#77 — with a REAL tomorrow payload the reasons/weather/quote are
            // tomorrow's own (forecast context), so show them; the neutral
            // preview framing remains only for flag-off backends.
            reasons={
              tomorrowOriented && !serverTomorrowActive ? [] : buildRecommendationReasons(outfit)
            }
            hint={tomorrowOriented && !serverTomorrowActive ? t('today.v2.tomorrowPreview') : hint}
            quote={
              tomorrowOriented && !serverTomorrowActive
                ? null
                : todayQuery.data?.guidanceText ?? null
            }
            isFavorited={favorited}
            onToggleFavorite={toggleFavorite}
            wearLabelKey={!tomorrowOriented && wear.worn ? 'outfitDetail.wornFeedback' : wearLabelKeyForMode(mode)}
            wearBusy={wear.busy}
            recommendationId={todayQuery.data?.recommendationId ?? null}
            temperatureC={displayWeather?.temperatureC ?? null}
            onWear={tomorrowOriented ? openDetail : wear.wear}
            onUndoWear={wear.canUndo && !tomorrowOriented ? wear.undo : undefined}
            // Refresh regenerates TODAY only (no tomorrow-swap contract), so
            // swapping is disabled while a real tomorrow payload is shown.
            onSwap={() => {
              if (serverTomorrowActive) return;
              refreshMutation.mutate(undefined);
            }}
            onViewDetail={openDetail}
            swapBusy={refreshMutation.isPending}
            swapDisabled={serverTomorrowActive}
          />

          <Pressable
            accessibilityRole="button"
            disabled={refreshMutation.isPending}
            onPress={() => navigation.getParent()?.navigate('AskTab', {
              screen: 'AskAidrobe', params: { scope: 'today', baseOutfitId: outfit.id, targetDate: todayQuery.data?.date },
            })}
            style={({ pressed }) => ({ opacity: pressed || refreshMutation.isPending ? 0.5 : 1 })}
          >
            <View style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
              <SystemIcon name="sparkle" size={16} color={colors.secondaryLabel} />
              <Text style={{ ...type.callout, color: colors.secondaryLabel }}>{t('ask.design.discussOutfit')}</Text>
              <SystemIcon name="chevronRight" size={14} color={colors.tertiaryLabel} />
            </View>
          </Pressable>

          <ResurfaceInsightCard insight={resurfaceInsight} onPress={openResurfaceItem} />

          {/* F1 — quiet applied-context caption shown after an override refresh. */}
          {appliedOverrideCaption ? (
            <Text
              style={{
                ...type.footnote,
                color: colors.tertiaryLabel,
                textAlign: 'center',
              }}
            >
              {t('today.appliedContext', { override: appliedOverrideCaption })}
            </Text>
          ) : null}

          {/* F6 — swap-disabled explanation when a real tomorrow payload is shown. */}
          {serverTomorrowActive ? (
            <Text
              style={{
                ...type.footnote,
                color: colors.tertiaryLabel,
                textAlign: 'center',
              }}
            >
              {t('today.swapDisabledTomorrow')}
            </Text>
          ) : null}

          {/* Compact entry row — opens the context override sheet. While a
              regeneration is in flight it becomes a progress row instead:
              opening a sheet whose every option is disabled reads as broken. */}
          <Pressable
            accessibilityRole="button"
            disabled={refreshMutation.isPending || serverTomorrowActive}
            accessibilityState={{ disabled: refreshMutation.isPending || serverTomorrowActive }}
            onPress={() => setOverrideSheetOpen(true)}
            style={{
              opacity: serverTomorrowActive ? 0.5 : 1,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
              paddingVertical: 14,
              paddingHorizontal: 16,
              borderRadius: radius.md,
              borderWidth: 1,
              borderColor: colors.separator,
              backgroundColor: colors.elevated,
            }}
          >
            {refreshMutation.isPending ? (
              // Text-only: the card's swap link already animates during the
              // same regeneration — two 24dp orbs on one screen read as noise
              // (#106 follow-up review). One primary animation, one status line.
              <Text style={{ flex: 1, ...type.callout, color: colors.tertiaryLabel }}>
                {t('today.override.pendingLabel')}
              </Text>
            ) : (
              <>
                <SystemIcon name="sparkle" size={16} color={colors.tertiaryLabel} strokeWidth={1.6} />
                <Text style={{ flex: 1, ...type.callout, color: colors.tertiaryLabel }}>
                  {t('today.override.entryLabel')}
                </Text>
                <SystemIcon name="chevronRight" size={16} color={colors.quaternaryLabel} strokeWidth={1.6} />
              </>
            )}
          </Pressable>

          <ContextOverrideBar
            key={JSON.stringify([viewKey, todayQuery.data?.recommendationId, todayQuery.data?.revision])}
            visible={overrideSheetOpen && !serverTomorrowActive}
            onClose={() => setOverrideSheetOpen(false)}
            suggestions={OVERRIDE_SUGGESTIONS}
            selectedChipId={selectedOverride?.chip?.id}
            onSelectSuggestion={submitChipOverride}
            onSubmitText={submitTextOverride}
            disabled={refreshMutation.isPending}
          />
        </>
      ) : coldStartMissingSlots && coldStartMissingSlots.length > 0 ? (
        // Wardrobe has real gaps — point at exactly what to add.
        <SlotGapEmptyState
          missingSlots={coldStartMissingSlots}
          onAddItem={() =>
            navigation.getParent()?.navigate('WardrobeTab', { screen: 'AddItem' } as never)
          }
        />
      ) : paginationSuppressed ? (
        // F7 — large wardrobe: items exist past page boundary, can't infer gaps.
        <View
          style={{
            borderRadius: radius.xl,
            backgroundColor: colors.secondaryElevated,
            borderWidth: 1,
            borderColor: colors.separatorSoft,
            padding: 24,
            alignItems: 'center',
            gap: 10,
          }}
        >
          <SystemIcon name="sparkle" size={22} color={colors.accent} strokeWidth={1.8} />
          <Text style={{ ...type.headline, color: colors.label, textAlign: 'center' }}>
            {t('today.cantBuild')}
          </Text>
          <Text style={{ ...type.callout, color: colors.tertiaryLabel, textAlign: 'center' }}>
            {t('today.largeWardrobeHint')}
          </Text>
        </View>
      ) : (
        // Wardrobe adequate (or query loading/failed) — keep honest generic copy.
        <View
          style={{
            borderRadius: radius.xl,
            backgroundColor: colors.secondaryElevated,
            borderWidth: 1,
            borderColor: colors.separatorSoft,
            padding: 24,
            alignItems: 'center',
            gap: 10,
          }}
        >
          <SystemIcon name="sparkle" size={22} color={colors.accent} strokeWidth={1.8} />
          <Text style={{ ...type.headline, color: colors.label, textAlign: 'center' }}>
            {t('today.cantBuild')}
          </Text>
          <Text style={{ ...type.callout, color: colors.tertiaryLabel, textAlign: 'center' }}>
            {t('today.notEnoughData.hint')}
          </Text>
        </View>
      )}
    </ScrollView>
  );
}
