import { EmotionScale, ShelfEntry, ShelfSettings, ShelfTag, isBuiltinEmotionScale } from './types';

export type EmotionProfile = Record<string, number | undefined>;
export interface ScaleSimilarity {
  id: string;
  name: string;
  left: number;
  right: number;
  similarity: number;
  weight: number;
}
export interface SimilarityBreakdown {
  score: number;
  emotionScore: number | null;
  standardScore: number | null;
  customScore: number | null;
  tagScore: number | null;
  standardShare: number;
  customShare: number;
  tagInfluence: number;
  effectiveStandardWeight: number;
  effectiveCustomWeight: number;
  effectiveTagWeight: number;
  standardScales: ScaleSimilarity[];
  customScales: ScaleSimilarity[];
  commonTags: string[];
  commonTagNames: string[];
  leftTagNames: string[];
  rightTagNames: string[];
  totalParticipatingTags: number;
  isComparable: boolean;
}

export function scaleSimilarity(left: number, right: number): number {
  return Math.max(0, Math.min(1, 1 - Math.abs(left - right) / 9));
}

function rating(profile: EmotionProfile, id: string): number | undefined {
  const value = Number(profile[id]);
  return Number.isFinite(value) && value >= 1 && value <= 10 ? value : undefined;
}
function scaleWeight(scale: EmotionScale): number {
  const weight = Number(scale.weight ?? 1);
  return Number.isFinite(weight) ? Math.max(0, Math.min(3, weight)) : 1;
}
function weightedGroup(left: EmotionProfile, right: EmotionProfile, scales: EmotionScale[]): { score: number | null; rows: ScaleSimilarity[] } {
  const rows: ScaleSimilarity[] = [];
  for (const scale of scales) {
    const weight = scaleWeight(scale), a = rating(left, scale.id), b = rating(right, scale.id);
    if (weight <= 0 || a === undefined || b === undefined) continue;
    rows.push({ id: scale.id, name: scale.name, left: a, right: b, similarity: scaleSimilarity(a, b), weight });
  }
  const totalWeight = rows.reduce((sum, row) => sum + row.weight, 0);
  return { score: totalWeight ? rows.reduce((sum, row) => sum + row.similarity * row.weight, 0) / totalWeight : null, rows };
}

export function participatingTagIds(tags: ShelfTag[]): Set<string> {
  return new Set(tags.filter(tag => tag.includeInEmotionGraph !== false).map(tag => tag.id));
}

export function compareEntries(left: ShelfEntry, right: ShelfEntry, scales: EmotionScale[], tags: ShelfTag[], settings: Pick<ShelfSettings, 'standardEmotionShare' | 'tagInfluence'>): SimilarityBreakdown | null {
  const standardScales = scales.filter(isBuiltinEmotionScale);
  // The three base emotions must be assessed on both works before auto-comparing the pair.
  if (standardScales.length !== 3 || standardScales.some(scale => rating(left.emotions ?? {}, scale.id) === undefined || rating(right.emotions ?? {}, scale.id) === undefined)) return null;

  const standard = weightedGroup(left.emotions ?? {}, right.emotions ?? {}, standardScales);
  const custom = weightedGroup(left.emotions ?? {}, right.emotions ?? {}, scales.filter(scale => !isBuiltinEmotionScale(scale)));
  const q = Math.max(0, Math.min(1, Number(settings.standardEmotionShare ?? 0.7)));
  let emotionScore: number | null = null, effectiveStandardWeight = 0, effectiveCustomWeight = 0;
  if (standard.score !== null && custom.score !== null) {
    emotionScore = q * standard.score + (1 - q) * custom.score;
    effectiveStandardWeight = q; effectiveCustomWeight = 1 - q;
  } else if (standard.score !== null) {
    emotionScore = standard.score; effectiveStandardWeight = 1;
  } else if (custom.score !== null) {
    emotionScore = custom.score; effectiveCustomWeight = 1;
  }

  const participating = participatingTagIds(tags);
  const leftTags = new Set((left.userTags ?? []).filter(id => participating.has(id)));
  const rightTags = new Set((right.userTags ?? []).filter(id => participating.has(id)));
  const union = new Set([...leftTags, ...rightTags]);
  const commonTags = [...leftTags].filter(id => rightTags.has(id));
  const tagNames = new Map(tags.map(tag => [tag.id, tag.name]));
  const tagScore = union.size ? commonTags.length / union.size : null;
  const p = Math.max(0, Math.min(1, Number(settings.tagInfluence ?? 0.05)));
  let score: number | null = null, effectiveTagWeight = 0;
  if (p === 0) score = emotionScore;
  else if (emotionScore !== null && tagScore !== null) {
    score = (1 - p) * emotionScore + p * tagScore;
    effectiveStandardWeight *= 1 - p; effectiveCustomWeight *= 1 - p; effectiveTagWeight = p;
  } else if (emotionScore !== null) {
    score = emotionScore; effectiveTagWeight = 0;
  } else if (tagScore !== null) {
    score = tagScore; effectiveTagWeight = 1;
  }
  if (score === null) return null;
  return { score, emotionScore, standardScore: standard.score, customScore: custom.score, tagScore, standardShare: q, customShare: 1 - q, tagInfluence: p, effectiveStandardWeight, effectiveCustomWeight, effectiveTagWeight, standardScales: standard.rows, customScales: custom.rows, commonTags, commonTagNames: commonTags.map(id => tagNames.get(id) ?? id), leftTagNames: [...leftTags].map(id => tagNames.get(id) ?? id), rightTagNames: [...rightTags].map(id => tagNames.get(id) ?? id), totalParticipatingTags: union.size, isComparable: true };
}

export function titleKey(entry: Pick<ShelfEntry, 'kind' | 'id'>): string { return `${entry.kind}:${entry.id}`; }
export function linkKey(left: string, right: string): string { return [left, right].sort().join('|'); }
export function manualLinkKey(left: ShelfEntry, right: ShelfEntry): string { return linkKey(titleKey(left), titleKey(right)); }
