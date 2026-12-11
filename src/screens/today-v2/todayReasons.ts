// Pure (RN-free, runtime import-free) builder that turns an outfit into the
// structured RecommendationReason[] the Today v2 reason list renders. Kept
// separate so it can be unit-asserted by the Node regression runner.
//
// Newer BE responses include structured reasoning with provenance. Prefer that
// evidence (including indoor-climate inference) over the legacy display string;
// older deployments still fall back to the plain reason + prep notes.
import type { OutfitSummary, RecommendationReason } from '@/types/api';

export function buildRecommendationReasons(
  outfit: Pick<OutfitSummary, 'reason' | 'reasoning' | 'prepNotes'>,
  maxReasons = 3,
): RecommendationReason[] {
  const structured = (outfit.reasoning ?? [])
    .filter((reason) => Boolean(reason.text?.trim()))
    .map((reason) => ({ ...reason, text: reason.text.trim() }));
  const reasons: RecommendationReason[] = structured.length > 0 ? structured : [];

  if (structured.length === 0) {
    // The legacy BE reason is a multi-sentence paragraph; split it into
    // individual rows so the list reads like 2–3 reasons, not a dense block.
    const primary = outfit.reason?.trim();
    if (primary) {
      for (const sentence of primary.split(/(?<=[。！!.])/)) {
        const text = sentence.trim();
        if (text) reasons.push({ text });
      }
    }
  }

  for (const note of outfit.prepNotes ?? []) {
    const text = note.fallbackText?.trim();
    if (text) reasons.push({ text });
  }

  return reasons.slice(0, Math.max(0, maxReasons));
}
