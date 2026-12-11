import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';

import {
  favoriteOutfit,
  getOutfitDetail,
  getOutfitItemReplacements,
  getTodayRecommendation,
  unfavoriteOutfit,
} from '@/api/recommendations';
import { createOutfitShareAsset, getOutfitVisualAsset } from '@/api/outfitVisual';
import { waitForOutfitVisualAsset } from '@/api/outfitVisualPolling';
import { getAskConversation, reviseOutfit } from '@/api/styling';
import { getWardrobeItem } from '@/api/wardrobe';
import { ErrorState } from '@/components/feedback/ErrorState';
import { LoadingBlock } from '@/components/feedback/LoadingBlock';
import { RecommendationFeedback } from '@/components/feedback/RecommendationFeedback';
import { type GarmentPiece } from '@/components/outfit/garments';
import { RecommendationReasonList } from '@/components/product/RecommendationReasonList';
import { BottomSheet } from '@/components/ui/BottomSheet';
import { Button } from '@/components/ui/Button';
import { GarmentSvg } from '@/components/ui/GarmentSvg';
import { ImageThumb } from '@/components/ui/ImageThumb';
import { SystemIcon } from '@/components/ui/SystemIcon';
import { Tag } from '@/components/ui/Tag';
import { useT } from '@/hooks/useT';
import { useTrack } from '@/hooks/useTrack';
import { outfitDetailKey, useOutfitWear, useWearScope } from '@/hooks/useOutfitWear';
import { useWearReadOnFocus } from '@/hooks/useWearReadOnFocus';
import { enableMvpV2Ui } from '@/lib/featureFlags';
import { useToastStore } from '@/store/toast';
import { buildRecommendationReasons } from '@/screens/today-v2/todayReasons';
import { colors, radius, shadow, type } from '@/theme/design';
import type {
  ItemCategory,
  OutfitDetail,
  OutfitObstacle,
  OutfitReplacementCandidate,
  TodayRecommendation,
  WardrobeItem,
} from '@/types/api';
import type { TodayStackParamList } from '@/types/navigation';
import { renderI18n } from '@/utils/i18n';
import { shareWithAsset } from '@/utils/share';
import { shareBoardImage } from '@/utils/shareBoard';
import { httpReason, httpStatus } from '@/utils/http';
import { newFlowId } from '@/utils/v3AnalyticsEvents';

type Props = NativeStackScreenProps<TodayStackParamList, 'OutfitDetail'>;

const T = {
  bg: colors.groupedBackground,
  bgAlt: colors.background,
  card: colors.elevated,
  cardSoft: colors.secondaryElevated,
  cardInner: colors.background,
  ink: colors.label,
  ink2: colors.secondaryLabel,
  ink3: colors.tertiaryLabel,
  ink4: colors.quaternaryLabel,
  divider: colors.separator,
  accent: colors.accent,
  accentBg: colors.accentSoft,
  ok: colors.success,
  warn: colors.warning,
  warnBg: colors.warningBg,
  warnBorder: colors.warningBorder,
  warnBorderStrong: colors.warningBorderStrong,
  warnInk: colors.warningInk,
  warnInk2: colors.warningInkMuted,
  red: colors.danger,
  shadowSm: shadow.soft,
  shadowMd: shadow.elevated,
};

function categoryToGarment(cat?: ItemCategory | string | null): GarmentPiece['kind'] {
  switch (cat) {
    case 'top':
      return 'shirt';
    case 'bottom':
      return 'trousers';
    case 'outerwear':
      return 'blazer';
    case 'dress':
      return 'dress';
    case 'shoes':
      return 'loafer';
    case 'accessory':
      return 'bag';
    default:
      return 'shirt';
  }
}

type DisplayItem = {
  id: string;
  slotItemId: string;
  name: string;
  category: ItemCategory | null;
  color: string;
  imageUrl: string | null;
  status: WardrobeItem['status'];
  location?: string | null;
  sizeLabel?: string | null;
  fitIntent?: string | null;
  fitStatus?: WardrobeItem['fitStatus'];
};

type ReplacementTarget = {
  slotItemId: string;
  itemId: string;
  name: string;
};

export function OutfitDetailScreen({ navigation, route }: Props) {
  const { outfitId } = route.params;
  const targetDate = route.params.recommendationDate;
  const wearScope = useWearScope();
  const isLocal = outfitId === 'local-showcase';
  const track = useTrack();
  const qc = useQueryClient();
  const { t, tEnum } = useT();
  const [bottomBarHeight, setBottomBarHeight] = useState(120);
  const showToast = useToastStore((state) => state.show);
  const [replacementBusy, setReplacementBusy] = useState<string | null>(null);
  const [revisionConflict, setRevisionConflict] = useState(false);
  const [designNeedsUpdate, setDesignNeedsUpdate] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const replacementInFlight = useRef(false);
  const replacementRequest = useRef<{ key: string; id: string } | null>(null);
  const activeOutfitId = useRef<string | null>(outfitId);
  const [ignoredObstacleItemIds, setIgnoredObstacleItemIds] = useState<Set<string>>(() => new Set());
  const [replacementTarget, setReplacementTarget] = useState<ReplacementTarget | null>(null);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [autoReplacingItemId, setAutoReplacingItemId] = useState<string | null>(null);
  const [showFeedback, setShowFeedback] = useState(false);

  useEffect(() => {
    activeOutfitId.current = outfitId;
    setIgnoredObstacleItemIds(new Set());
    setRevisionConflict(false);
    setDesignNeedsUpdate(false);
    return () => { activeOutfitId.current = null; };
  }, [outfitId]);

  const outfitQuery = useQuery({
    queryKey: outfitDetailKey(outfitId, wearScope),
    queryFn: () => getOutfitDetail(outfitId),
    enabled: !isLocal,
    retry: 1,
  });
  const isFutureOutfit = Boolean(
    (route.params.previewDate && route.params.previewDate > wearScope[2]) ||
    (targetDate && targetDate > (outfitQuery.data?.wearState?.wornDate ?? wearScope[2])),
  );
  const wear = useOutfitWear(wearScope, isLocal ? undefined : outfitQuery.data, isFutureOutfit,
    navigation.isFocused, (id) => navigation.navigate('FeedbackSheet', { outfitId: id }));
  useWearReadOnFocus(outfitQuery.refetch, isLocal ? null : JSON.stringify(outfitDetailKey(outfitId, wearScope)));

  const itemBriefs = useMemo(() => outfitQuery.data?.items ?? [], [outfitQuery.data?.items]);
  const itemQueries = useQueries({
    queries: itemBriefs.map((b) => ({
      queryKey: ['wardrobeItem', b.id],
      queryFn: () => getWardrobeItem(b.id),
      staleTime: 60 * 1000,
    })),
  });
  const fullItems: WardrobeItem[] = itemQueries
    .map((q) => q.data)
    .filter((x): x is WardrobeItem => Boolean(x));

  const replacementQuery = useQuery({
    queryKey: ['outfitReplacements', outfitId, replacementTarget?.itemId],
    queryFn: () => getOutfitItemReplacements(outfitId, replacementTarget!.itemId),
    enabled: !isLocal && Boolean(replacementTarget),
    retry: 1,
  });

  const favoriteMutation = useMutation({
    mutationFn: ({ id, nextFavorited }: { id: string; nextFavorited: boolean }) =>
      nextFavorited ? favoriteOutfit(id) : unfavoriteOutfit(id),
    onMutate: async ({ id, nextFavorited }) => {
      await qc.cancelQueries({ queryKey: ['outfitDetail', id] });
      const key = outfitDetailKey(id, wearScope);
      const previous = qc.getQueryData<OutfitDetail>(key);
      qc.setQueryData<OutfitDetail>(key, (old) =>
        old ? { ...old, isFavorited: nextFavorited } : old,
      );
      return { previous, id, key };
    },
    onSuccess: (_data, { id, nextFavorited }) => {
      void qc.invalidateQueries({ queryKey: ['todayRecommendation'] });
      if (activeOutfitId.current !== id) return;
      showToast({
        message: nextFavorited
          ? t('outfitDetail.favorite.added')
          : t('outfitDetail.favorite.removed'),
        kind: 'success',
      });
    },
    onError: (_error, _nextFavorited, context) => {
      if (activeOutfitId.current !== context?.id) return;
      if (context?.previous) qc.setQueryData(context.key, context.previous);
      showToast({ message: t('outfitDetail.favorite.failed'), kind: 'error' });
    },
  });

  const fullItemById = useMemo(() => {
    const map = new Map<string, WardrobeItem>();
    for (const item of fullItems) map.set(item.id, item);
    return map;
  }, [fullItems]);

  const displayItems = useMemo<DisplayItem[]>(() => {
    return itemBriefs.map((brief) => {
      const fullItem = fullItemById.get(brief.id);
      return {
        id: brief.id,
        slotItemId: brief.id,
        name: fullItem?.name ?? brief.name ?? '—',
        category: fullItem?.category ?? brief.category ?? null,
        color: fullItem?.color ?? brief.color ?? '',
        imageUrl: fullItem?.imageUrl ?? brief.thumbUrl ?? null,
        status: fullItem?.status ?? 'wearable',
        location: fullItem?.location ?? null,
        sizeLabel: fullItem?.sizeLabel ?? null,
        fitIntent: fullItem?.fitIntent ?? null,
        fitStatus: fullItem?.fitStatus ?? 'unknown',
      };
    });
  }, [fullItemById, itemBriefs]);

  const handleWear = async () => {
    if (replacementInFlight.current || revisionConflict || recovering || isLocal || isFutureOutfit) return;
    await wear.wear();
  };

  async function applyReplacement(
    slotItemId: string,
    candidate: OutfitReplacementCandidate,
    source: 'auto' | 'sheet',
  ) {
    if (replacementInFlight.current || revisionConflict || recovering) return;
    replacementInFlight.current = true;
    setReplacementBusy(candidate.itemId);
    const key = [outfitId, slotItemId, candidate.itemId].join(':');
    if (replacementRequest.current?.key !== key) {
      replacementRequest.current = { key, id: newFlowId() };
    }
    try {
      const result = await reviseOutfit(outfitId, slotItemId, candidate.itemId, replacementRequest.current.id);
      if (activeOutfitId.current !== outfitId) return;
      qc.setQueryData(outfitDetailKey(result.outfit.id, wearScope), result.outfit);
      void qc.invalidateQueries({ queryKey: ['todayRecommendation'] });
      void qc.invalidateQueries({ queryKey: ['askConversation'] });
      activeOutfitId.current = result.outfit.id;
      navigation.setParams({
        outfitId: result.outfit.id,
        conversationId: result.conversationId,
        stylingStatus: result.status,
        recommendationDate: result.recommendationDate ?? result.constraints.targetDate ?? undefined,
      });
      setReplacementTarget(null);
      replacementRequest.current = null;
      showToast({ message: t('outfitDetail.replacementApplied', { name: candidate.title }), kind: 'success' });
      track('outfit_item_replaced', {
        outfitId: result.outfit.id,
        source,
        originalItemId: slotItemId,
        replacementItemId: candidate.itemId,
      });
    } catch (error) {
      if (activeOutfitId.current !== outfitId) return;
      const status = httpStatus(error);
      if (status === 409) {
        setRevisionConflict(true);
        setReplacementTarget(null);
      }
      showToast({
        message: t(status === 409 ? 'outfitDetail.replacementConflict'
          : status === 422 && httpReason(error) === 'same_replacement_item' ? 'outfitDetail.replacementSameItem'
          : 'outfitDetail.replacementUnavailable'),
        kind: 'error',
      });
    } finally {
      replacementInFlight.current = false;
      setReplacementBusy(null);
    }
  }

  const recoverCurrentOutfit = async () => {
    if (recovering) return;
    setRecovering(true);
    try {
      const conversation = route.params.stylingStatus === 'draft' && route.params.conversationId
        ? await getAskConversation(route.params.conversationId) : null;
      if (activeOutfitId.current !== outfitId) return;
      if (conversation?.designBrief?.needsOutfitUpdate) {
        setDesignNeedsUpdate(true);
        setRevisionConflict(true);
        return;
      }
      const design = conversation?.styling;
      const current = design?.outfit
        ?? (route.params.stylingStatus === 'draft' ? undefined
          : (await getTodayRecommendation('commute', route.params.recommendationDate)).outfits[0]);
      if (activeOutfitId.current !== outfitId) return;
      if (!current) throw new Error('Current outfit is unavailable');
      qc.setQueryData(outfitDetailKey(current.id, wearScope), current);
      activeOutfitId.current = current.id;
      navigation.setParams({
        outfitId: current.id,
        conversationId: design?.conversationId,
        stylingStatus: design?.status ?? 'adopted',
        recommendationDate: design?.recommendationDate ?? design?.constraints.targetDate ?? route.params.recommendationDate,
      });
      replacementRequest.current = null;
      setRevisionConflict(false);
      setDesignNeedsUpdate(false);
      void qc.invalidateQueries({ queryKey: ['todayRecommendation'] });
    } catch {
      if (activeOutfitId.current === outfitId) {
        showToast({ message: t('outfitDetail.recoveryFailed'), kind: 'error' });
      }
    } finally {
      setRecovering(false);
    }
  };

  const handleFavorite = () => {
    if (replacementInFlight.current || revisionConflict || recovering) return;
    if (isLocal) {
      showToast({ message: t('outfitDetail.favorite.unavailable'), kind: 'info' });
      return;
    }
    favoriteMutation.mutate({ id: outfitId, nextFavorited: !isFavorited });
  };

  const shareInFlight = useRef(false);

  // Share the persisted version; a late render must never replace a newer look.
  const shareOutfitSummary = async (source: 'download' | 'overflow') => {
    if (shareInFlight.current || replacementInFlight.current || revisionConflict || recovering) return;
    shareInFlight.current = true;
    try {
      const items = displayItems.map((item) => item.name).filter(Boolean).join(' / ') || t('outfitDetail.noItems');
      const message = t('outfitDetail.shareMessage', { title: heroTitle, items });
      if (!isLocal) {
        try {
          const asset = await createOutfitShareAsset(outfitId);
          const imageUrl = await waitForOutfitVisualAsset(asset, {
            fetchAsset: (assetId) => getOutfitVisualAsset(assetId, { silentErrorToast: true }),
          });
          if (activeOutfitId.current !== outfitId) return;
          if (imageUrl && (await shareBoardImage(imageUrl, message))) {
            track('outfit_shared', { outfitId, source, format: 'image' });
            return;
          }
        } catch {
          // Producer / poll failed: fall through to the text summary.
        }
      }
      if (activeOutfitId.current !== outfitId) return;
      await shareWithAsset(message);
      track('outfit_shared', { outfitId, source, format: 'text' });
    } finally {
      shareInFlight.current = false;
    }
  };

  const handleDownload = async () => {
    await shareOutfitSummary('download');
  };

  const openReplacementSheet = (item: DisplayItem) => {
    if (revisionConflict || recovering) return;
    if (isLocal) {
      showToast({ message: t('outfitDetail.replacementUnavailable'), kind: 'info' });
      return;
    }
    setReplacementTarget({ slotItemId: item.slotItemId, itemId: item.id, name: item.name });
  };

  const handleAutoReplace = async (obstacle: OutfitObstacle) => {
    if (isLocal || autoReplacingItemId || revisionConflict || recovering) {
      showToast({ message: t('outfitDetail.replacementUnavailable'), kind: 'info' });
      return;
    }
    setAutoReplacingItemId(obstacle.itemId);
    try {
      const replacements = await qc.fetchQuery({
        queryKey: ['outfitReplacements', outfitId, obstacle.itemId],
        queryFn: () => getOutfitItemReplacements(outfitId, obstacle.itemId),
      });
      const top = replacements[0];
      if (!top) {
        showToast({ message: t('outfitDetail.replacementNone'), kind: 'info' });
        return;
      }
      await applyReplacement(obstacle.itemId, top, 'auto');
    } catch {
      showToast({ message: t('outfitDetail.replacementUnavailable'), kind: 'error' });
    } finally {
      setAutoReplacingItemId(null);
    }
  };

  const handleIgnoreObstacle = (obstacle: OutfitObstacle) => {
    setIgnoredObstacleItemIds((prev) => {
      const next = new Set(prev);
      next.add(obstacle.itemId);
      return next;
    });
    showToast({ message: t('outfitDetail.obstacleIgnored'), kind: 'success' });
    track('outfit_obstacle_ignored', { outfitId, itemId: obstacle.itemId, kind: obstacle.kind });
  };

  const handleSelectReplacement = (candidate: OutfitReplacementCandidate) => {
    if (!replacementTarget) return;
    void applyReplacement(replacementTarget.slotItemId, candidate, 'sheet');
  };

  if (!isLocal && outfitQuery.isLoading) {
    return (
      <View style={{ flex: 1, backgroundColor: T.bg, alignItems: 'center', justifyContent: 'center' }}>
        <LoadingBlock />
      </View>
    );
  }
  if (!isLocal && (outfitQuery.isError || !outfitQuery.data)) {
    return (
      <View style={{ flex: 1, backgroundColor: T.bg, padding: 24 }}>
        <ErrorState onRetry={() => outfitQuery.refetch()} />
      </View>
    );
  }

  const heroTitle = outfitQuery.data?.title ?? '通勤 · 黑白经典';
  const isFavorited = outfitQuery.data?.isFavorited ?? false;

  // V3+ B — server-provided. Null when flags off.
  const apiObstacles = outfitQuery.data?.obstacles ?? null;
  const apiPrepSteps = outfitQuery.data?.prepSteps ?? null;
  const apiPrepNotes = outfitQuery.data?.prepNotes ?? null;

  // Pick the most severe obstacle for the top banner.
  const activeObstacles =
    apiObstacles?.filter(
      (o) => !ignoredObstacleItemIds.has(o.itemId),
    ) ?? [];
  const primaryObstacle =
    activeObstacles.find((o) => o.severity === 'blocking') ??
    activeObstacles.find((o) => o.severity === 'warning') ??
    activeObstacles[0] ??
    null;

  const reasons = outfitQuery.data
    ? buildRecommendationReasons(outfitQuery.data)
    : [];

  return (
    <View style={{ flex: 1, backgroundColor: T.bg }}>
      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <View
        style={{
          paddingTop: 52,
          paddingHorizontal: 16,
          paddingBottom: 8,
          flexDirection: 'row',
          alignItems: 'center',
        }}
      >
        <Pressable
          onPress={() => navigation.goBack()}
          accessibilityRole="button"
          hitSlop={8}
          style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
        >
          <SystemIcon name="chevronLeft" size={22} color={T.ink} />
        </Pressable>
        {/* Centered title — absolute so side buttons don't shift it */}
        <View
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: 52,
            height: 52,
            alignItems: 'center',
            justifyContent: 'center',
            pointerEvents: 'none',
          }}
        >
          <Text style={{ ...type.headline, color: T.ink, fontWeight: '600' }}>
            {t('outfitDetail.screenTitle')}
          </Text>
        </View>
        <View style={{ flex: 1 }} />
        <Pressable
          onPress={() => setOverflowOpen(true)}
          accessibilityRole="button"
          accessibilityLabel={t('outfitDetail.moreActions')}
          hitSlop={8}
          style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
        >
          <SystemIcon name="more" size={20} color={T.ink2} />
        </Pressable>
      </View>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: bottomBarHeight + 16 }}
        showsVerticalScrollIndicator={false}
      >
        {/* ── Obstacle banner ─────────────────────────────────────────────── */}
        {revisionConflict ? (
          <View style={{ margin: 16, padding: 14, gap: 12, borderRadius: radius.md, backgroundColor: T.card }}>
            <Text style={{ ...type.body, color: T.ink2 }}>{t(designNeedsUpdate ? 'ask.design.needsUpdate' : 'ask.design.conflict')}</Text>
            <Button
              label={t(designNeedsUpdate ? 'ask.history.continue' : 'ask.design.reviewCurrent')}
              loading={recovering}
              onPress={() => {
                if (designNeedsUpdate && route.params.conversationId) {
                  navigation.getParent()?.navigate(enableMvpV2Ui ? 'AskTab' : 'DiscoverTab', {
                    screen: 'AskAidrobe', params: {
                      resumeConversationId: route.params.conversationId,
                      focusedItemId: undefined, baseOutfitId: undefined, targetDate: undefined,
                      scope: undefined, autoAsk: undefined,
                    },
                  } as never);
                } else { void recoverCurrentOutfit(); }
              }}
            />
          </View>
        ) : null}
        {primaryObstacle && (
          <View style={{ paddingHorizontal: 16 }}>
            <View
              style={{
                marginTop: 8,
                padding: 14,
                borderRadius: 14,
                backgroundColor: T.warnBg,
                borderWidth: 1,
                borderColor: T.warnBorder,
                flexDirection: 'row',
                gap: 12,
              }}
            >
              <View
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 14,
                  backgroundColor: T.warn,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <SystemIcon name="exclamation" size={18} color={colors.inverse} strokeWidth={2} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 13, fontWeight: '600', color: T.warnInk, marginBottom: 4 }}>
                  {renderI18n(primaryObstacle.title)}
                </Text>
                <Text style={{ fontSize: 11, color: T.warnInk2, lineHeight: 17, marginBottom: 8 }}>
                  {t('outfitDetail.replacementHint')}
                </Text>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <Pressable
                    onPress={() => handleAutoReplace(primaryObstacle)}
                    disabled={autoReplacingItemId === primaryObstacle.itemId}
                    accessibilityRole="button"
                    accessibilityLabel={t('outfitDetail.autoReplace')}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 6,
                      backgroundColor: T.ink,
                      borderRadius: 8,
                      opacity: autoReplacingItemId === primaryObstacle.itemId ? 0.62 : 1,
                    }}
                  >
                    <Text style={{ color: colors.inverse, fontSize: 11, fontWeight: '600' }}>
                      {autoReplacingItemId === primaryObstacle.itemId
                        ? t('outfitDetail.replacementLoading')
                        : t('outfitDetail.autoReplace')}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => handleIgnoreObstacle(primaryObstacle)}
                    accessibilityRole="button"
                    accessibilityLabel={t('outfitDetail.ignoreObstacle')}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 6,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: T.warnBorderStrong,
                    }}
                  >
                    <Text style={{ color: T.warnInk2, fontSize: 11 }}>{t('outfitDetail.ignoreObstacle')}</Text>
                  </Pressable>
                </View>
              </View>
            </View>
          </View>
        )}

        {/* ── Divider ─────────────────────────────────────────────────────── */}
        <View style={{ height: 1, backgroundColor: colors.separatorSoft, marginTop: 20 }} />

        {/* ── "为什么适合今天" ──────────────────────────────────────────────── */}
        {reasons.length > 0 && (
          <View style={{ paddingHorizontal: 24, marginTop: 20 }}>
            <Text style={{ ...type.callout, fontWeight: '600', color: T.ink, marginBottom: 14 }}>
              {t('outfitDetail.sectionWhy')}
            </Text>
            <RecommendationReasonList reasons={reasons} />
          </View>
        )}

        {/* ── Divider ─────────────────────────────────────────────────────── */}
        <View style={{ height: 1, backgroundColor: colors.separatorSoft, marginTop: 20, marginHorizontal: 24 }} />

        {/* ── "这套包含" items ────────────────────────────────────────────── */}
        <View style={{ paddingHorizontal: 24, marginTop: 20 }}>
          <Text style={{ ...type.callout, fontWeight: '600', color: T.ink, marginBottom: 14 }}>
            {t('outfitDetail.sectionContains')}
          </Text>
          <View style={{ gap: 8 }}>
            {displayItems.map((it) => {
              const isLaundry = it.status !== 'wearable';
              return (
                <Pressable
                  key={it.slotItemId}
                  onPress={() =>
                    navigation.getParent()?.navigate('WardrobeTab', {
                      screen: 'ItemDetail',
                      params: { itemId: it.id },
                    } as never)
                  }
                  onLongPress={() => openReplacementSheet(it)}
                  style={{
                    backgroundColor: T.card,
                    borderRadius: radius.md,
                    padding: 12,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 12,
                    ...T.shadowSm,
                    borderWidth: isLaundry ? 1 : 0,
                    borderColor: isLaundry ? T.warnBorder : 'transparent',
                    opacity: isLaundry ? 0.85 : 1,
                  }}
                >
                  <View
                    style={{
                      width: 56,
                      height: 56,
                      backgroundColor: T.cardInner,
                      borderRadius: 10,
                      alignItems: 'center',
                      justifyContent: 'center',
                      position: 'relative',
                      overflow: 'hidden',
                    }}
                  >
                    <ImageThumb
                      uri={it.imageUrl ?? undefined}
                      size={56}
                      cornerRadius={10}
                      icon={<GarmentSvg kind={categoryToGarment(it.category)} size={44} />}
                    />
                    {isLaundry && (
                      <View
                        style={{
                          position: 'absolute',
                          top: 0,
                          left: 0,
                          right: 0,
                          bottom: 0,
                          backgroundColor: 'rgba(242,242,247,0.68)',
                          borderRadius: 10,
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        <SystemIcon name="recycle" size={19} color={T.warn} />
                      </View>
                    )}
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={{ fontSize: 13, fontWeight: '600', color: T.ink, marginBottom: 2 }} numberOfLines={1}>
                      {it.name}
                    </Text>
                    <Text style={{ fontSize: 10, color: T.ink3, marginBottom: 4 }} numberOfLines={1}>
                      {[it.sizeLabel, it.fitIntent, it.location].filter(Boolean).join(' · ') || it.color || '—'}
                    </Text>
                    <View style={{ flexDirection: 'row', gap: 4 }}>
                      {isLaundry ? (
                        <View
                          style={{
                            paddingHorizontal: 6,
                            paddingVertical: 2,
                            borderRadius: 999,
                            backgroundColor: T.warnBg,
                          }}
                        >
                          <Text style={{ fontSize: 9, color: colors.cautionAmber, fontWeight: '600' }}>{String(it.status)}</Text>
                        </View>
                      ) : it.fitStatus && it.fitStatus !== 'unknown' ? (
                        // "未知" as a pill is noise, not information — prototype 06
                        // shows a fit tag only when there is something to say.
                        <Tag style={{ paddingHorizontal: 6, paddingVertical: 2 }}>
                          {tEnum('fitStatus', it.fitStatus)}
                        </Tag>
                      ) : null}
                      {it.location ? (
                        <Tag style={{ paddingHorizontal: 6, paddingVertical: 2 }}>{it.location}</Tag>
                      ) : null}
                    </View>
                  </View>
                  <SystemIcon name="chevronRight" size={18} color={T.ink3} />
                </Pressable>
              );
            })}
          </View>
        </View>

        {/* ── Prep steps (取衣与准备) ──────────────────────────────────────── */}
        <View style={{ marginTop: 14, marginHorizontal: 24, padding: 14, backgroundColor: T.cardSoft, borderRadius: 14, gap: 8 }}>
          <Text style={{ fontSize: 12, fontWeight: '600', color: T.ink2 }}>取衣与准备</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {apiPrepSteps && apiPrepSteps.length > 0
              ? apiPrepSteps.map((step, i) => (
                  <Tag key={`${step.key}-${i}`}>
                    {`${['①', '②', '③', '④', '⑤'][i] ?? '·'} ${renderI18n(step)}`}
                  </Tag>
                ))
              : fullItems
                  .filter((it) => it.location)
                  .map((it, i) => (
                    <Tag key={it.id}>
                      {`${['①', '②', '③', '④', '⑤'][i] ?? '·'} ${it.location} 取${it.name}`}
                    </Tag>
                  ))}
            {apiPrepNotes?.map((note, i) => <Tag key={`note-${i}`}>{renderI18n(note)}</Tag>)}
            {!apiPrepSteps && fullItems.length === 0 && <Tag>无需熨烫</Tag>}
          </View>
        </View>

        {/* ── OOTD poster entry ────────────────────────────────────────────── */}
        <Pressable
          onPress={() => navigation.navigate('OotdPoster', { outfitId, outfitTitle: heroTitle })}
          style={{
            marginTop: 14,
            marginHorizontal: 24,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            padding: 14,
            backgroundColor: T.card,
            borderRadius: 14,
            ...T.shadowSm,
          }}
        >
          <View
            style={{
              width: 36,
              height: 36,
              borderRadius: 10,
              backgroundColor: T.accentBg,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <SystemIcon name="sparkle" size={18} color={T.accent} strokeWidth={1.9} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 14, fontWeight: '600', color: T.ink }}>生成 OOTD 海报</Text>
            <Text style={{ fontSize: 11, color: T.ink3, marginTop: 2 }}>用穿着自拍生成风格化海报</Text>
          </View>
          <SystemIcon name="chevronRight" size={18} color={T.ink3} />
        </Pressable>

        {/* ── RecommendationFeedback (shown when user taps 不喜欢) ────────── */}
        {!isLocal && showFeedback ? (
          <View style={{ marginTop: 20, marginHorizontal: 24 }}>
            <RecommendationFeedback
              outfitId={outfitId}
              recommendationId={
                qc.getQueryData<TodayRecommendation>(['todayRecommendation', ...wearScope, 'today'])
                  ?.recommendationId ?? null
              }
              temperatureC={
                qc.getQueryData<TodayRecommendation>(['todayRecommendation', ...wearScope, 'today'])
                  ?.context?.weather?.temperatureC ?? null
              }
            />
          </View>
        ) : null}
      </ScrollView>

      {/* ── Bottom bar ──────────────────────────────────────────────────────── */}
      <View
        onLayout={(event) => {
          const nextHeight = Math.ceil(event.nativeEvent.layout.height);
          setBottomBarHeight((current) => (current === nextHeight ? current : nextHeight));
        }}
        style={{
          position: 'absolute',
          bottom: 0,
          left: 0,
          right: 0,
          paddingHorizontal: 20,
          paddingTop: 16,
          paddingBottom: 36,
          backgroundColor: T.bg,
        }}
      >
        {/* Full-width black CTA — 54h, matches DecisionOutfitCard */}
        <Pressable
          onPress={handleWear}
          disabled={Boolean(replacementBusy) || revisionConflict || recovering || isFutureOutfit || isLocal || wear.busy}
          style={{
            height: 54,
            borderRadius: radius.md,
            backgroundColor: colors.label,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Text style={{ ...type.callout, fontWeight: '600', color: colors.inverse }}>
            {isFutureOutfit ? t('outfitDetail.forDate', { date: targetDate ?? '' }) :
              t(wear.worn ? 'outfitDetail.wornFeedback' : 'outfitDetail.wearToday')}
          </Text>
        </Pressable>

        {/* 不喜欢 · 换一套 text link row */}
        <View
          style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', marginTop: 14 }}
        >
          {wear.canUndo ? (
            <Button
              label={t('outfitDetail.undoWear')}
              variant="ghost"
              loading={wear.busy}
              disabled={Boolean(replacementBusy) || revisionConflict || recovering}
              onPress={wear.undo}
            />
          ) : null}
          <Pressable
            onPress={() => setShowFeedback((v) => !v)}
            hitSlop={6}
            accessibilityRole="button"
          >
            <Text style={{ ...type.callout, color: colors.tertiaryLabel }}>
              {t('outfitDetail.dislikeSwap')}
            </Text>
          </Pressable>
        </View>
      </View>

      {/* ── Replacement bottom sheet ──────────────────────────────────────── */}
      <BottomSheet
        visible={Boolean(replacementTarget)}
        onClose={() => { if (!replacementInFlight.current) setReplacementTarget(null); }}
        title={t('outfitDetail.replacementsTitle', { name: replacementTarget?.name ?? '' })}
      >
        {replacementQuery.isLoading ? (
          <View style={{ paddingVertical: 16, alignItems: 'center' }}>
            <LoadingBlock />
          </View>
        ) : replacementQuery.isError ? (
          <View style={{ gap: 12 }}>
            <Text style={{ fontSize: 13, color: T.ink2, textAlign: 'center', lineHeight: 19 }}>
              {t('outfitDetail.replacementUnavailable')}
            </Text>
            <Button
              label={t('common.retry')}
              variant="secondary"
              onPress={() => {
                void replacementQuery.refetch();
              }}
            />
          </View>
        ) : replacementQuery.data?.length ? (
          <ScrollView style={{ maxHeight: 360 }} showsVerticalScrollIndicator={false}>
            <View style={{ gap: 10 }}>
              {replacementQuery.data.map((candidate) => {
                const meta = [
                  tEnum('category', candidate.category),
                  tEnum('color', candidate.colorMain),
                  t('outfitDetail.replacementSimilarity', {
                    pct: Math.round(candidate.similarity * 100),
                  }),
                ]
                  .filter(Boolean)
                  .join(' · ');
                return (
                  <Pressable
                    key={candidate.itemId}
                    onPress={() => handleSelectReplacement(candidate)}
                    disabled={Boolean(replacementBusy)}
                    accessibilityRole="button"
                    accessibilityLabel={t('outfitDetail.selectReplacement', { name: candidate.title })}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 12,
                      padding: 10,
                      borderRadius: 12,
                      backgroundColor: T.cardSoft,
                    }}
                  >
                    <ImageThumb
                      uri={candidate.thumbnailUrl}
                      size={54}
                      fallbackLabel={candidate.title || tEnum('category', candidate.category)}
                    />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text numberOfLines={1} style={{ fontSize: 13, fontWeight: '700', color: T.ink }}>
                        {candidate.title}
                      </Text>
                      <Text numberOfLines={1} style={{ fontSize: 11, color: T.ink3, marginTop: 3 }}>
                        {replacementBusy === candidate.itemId ? t('outfitDetail.replacementSaving') : meta}
                      </Text>
                    </View>
                    <SystemIcon name="chevronRight" size={16} color={T.ink3} />
                  </Pressable>
                );
              })}
            </View>
          </ScrollView>
        ) : (
          <Text style={{ fontSize: 13, color: T.ink2, textAlign: 'center', lineHeight: 19 }}>
            {t('outfitDetail.replacementNone')}
          </Text>
        )}
      </BottomSheet>

      {/* ── Overflow actions bottom sheet ─────────────────────────────────── */}
      <BottomSheet
        visible={overflowOpen}
        onClose={() => setOverflowOpen(false)}
        title={t('outfitDetail.overflowTitle')}
      >
        <View style={{ gap: 10 }}>
          <Button
            label={t('outfitDetail.overflowShare')}
            variant="secondary"
            icon={<SystemIcon name="share" size={17} color={T.ink2} />}
            onPress={() => {
              setOverflowOpen(false);
              void shareOutfitSummary('overflow');
            }}
          />
          <Button
            label={t('outfitDetail.download')}
            variant="secondary"
            icon={<SystemIcon name="download" size={17} color={T.ink2} />}
            onPress={() => {
              setOverflowOpen(false);
              void handleDownload();
            }}
          />
          <Button
            label={isFavorited ? t('outfitDetail.unfavorite') : t('outfitDetail.favorite')}
            variant="secondary"
            loading={favoriteMutation.isPending}
            icon={
              <SystemIcon
                name="heart"
                size={17}
                color={isFavorited ? T.red : T.ink2}
                fill={isFavorited ? T.red : 'none'}
              />
            }
            onPress={() => {
              handleFavorite();
              setOverflowOpen(false);
            }}
          />
          <Button
            label={t(wear.worn ? 'outfitDetail.wornFeedback' : 'outfitDetail.overflowFeedback')}
            disabled={isFutureOutfit || isLocal || wear.busy || Boolean(replacementBusy) || revisionConflict || recovering}
            variant="primary"
            icon={<SystemIcon name="check" size={17} color={colors.inverse} />}
            onPress={() => {
              setOverflowOpen(false);
              void handleWear();
            }}
          />
        </View>
      </BottomSheet>
    </View>
  );
}
