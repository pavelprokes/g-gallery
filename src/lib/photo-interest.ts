import { compareTimeline, type TimelinePosition } from "@/lib/gallery-chapters";

/**
 * How much guests cared about one photo, from what they did with it
 * (`photos_top`, docs/MCP.md §Top photos). Counts are per guest, so one person
 * flicking back and forth through the lightbox counts once.
 */
export interface PhotoInterest {
  /** Guests who opened it in the lightbox. */
  viewers: number;
  /** Hearts, each weighed by how choosy its guest was (`choosiness`). */
  favorites: number;
  reactions: number;
  /** Guests' downloads of this photo on its own or in a selection (not "download all"). */
  downloads: number;
  /** Print picks, each weighed by how choosy its guest was (`choosiness`). */
  prints: number;
}

export type InterestWeights = Readonly<PhotoInterest>;

/**
 * An opened photo is the weakest signal, a print the strongest: paying to hang
 * it on the wall beats a heart. ponytail: hand-picked weights — a caller can
 * pass its own (`weights`), and every count travels with the score.
 */
export const INTEREST_WEIGHTS: InterestWeights = {
  viewers: 1,
  reactions: 2,
  favorites: 3,
  downloads: 3,
  prints: 4,
};

export function interestScore(
  interest: PhotoInterest,
  weights: InterestWeights = INTEREST_WEIGHTS,
): number {
  const score = (Object.keys(INTEREST_WEIGHTS) as (keyof PhotoInterest)[]).reduce(
    (sum, key) => sum + interest[key] * weights[key],
    0,
  );
  return Math.round(score * 100) / 100;
}

/**
 * A guest who picked 236 photos for print, or hearted half the gallery, says
 * little about any one of them: up to `CHOOSY_PICKS` picks in a gallery count
 * whole, beyond that each counts `CHOOSY_PICKS / picks`. ponytail: one fixed
 * threshold for hearts and prints alike.
 */
export const CHOOSY_PICKS = 20;

export function choosiness(picksInGallery: number): number {
  return picksInGallery <= CHOOSY_PICKS ? 1 : CHOOSY_PICKS / picksInGallery;
}

/**
 * Where a score stands in its gallery, 0–100: the share of the gallery's photos
 * scoring lower (ties count half). It compares a photo with its own audience,
 * so a gallery with 79 guests no longer buries one with 8.
 */
export function percentileIn(scores: readonly number[], score: number): number {
  if (scores.length === 0) return 0;
  let below = 0;
  let same = 0;
  for (const other of scores) {
    if (other < score) below++;
    else if (other === score) same++;
  }
  return Math.round(((below + Math.max(0, same - 1) / 2) / scores.length) * 100);
}

/** How many photos on each side of a photo its neighbourhood takes in. */
export const NEIGHBOURS = 10;

/**
 * Guests assumed on both sides before any are counted, so one guest opening a
 * photo in a quiet gallery is not "twice its neighbours": 1 opener against 0
 * gives 1.33, not 2. ponytail: fixed prior, the same for every gallery size.
 */
export const LIFT_PRIOR = 3;

/** Fewer guests than this opened the photo: its percentile and lift are noise. */
export const LOW_DATA_VIEWERS = 3;

/**
 * Openers against the photos around it in the gallery's order (±`NEIGHBOURS`):
 * 1 = as many as its neighbours, 2 = twice as many. Guests
 * browse from the first photo, so raw openers favour the start of a gallery;
 * standing out from its neighbours is what makes a photo wanted. Smoothed by
 * `LIFT_PRIOR` guests on both sides.
 */
export function liftsInOrder(viewersInOrder: readonly number[]): number[] {
  return viewersInOrder.map((viewers, index) => {
    const from = Math.max(0, index - NEIGHBOURS);
    const to = Math.min(viewersInOrder.length, index + NEIGHBOURS + 1);
    let sum = 0;
    for (let i = from; i < to; i++) if (i !== index) sum += viewersInOrder[i]!;
    const others = to - from - 1;
    const baseline = others > 0 ? sum / others : 0;
    return Math.round(((viewers + LIFT_PRIOR) / (baseline + LIFT_PRIOR)) * 100) / 100;
  });
}

/**
 * The chapter a photo falls in: the last one starting at or before it.
 * `starts` must be in the gallery's order; a photo before the first has none.
 */
export function chapterAt<T extends { start: TimelinePosition }>(
  starts: readonly T[],
  position: TimelinePosition,
): T | null {
  let found: T | null = null;
  for (const chapter of starts) {
    if (compareTimeline(chapter.start, position) > 0) break;
    found = chapter;
  }
  return found;
}

/**
 * The camera's own frame, without the export's running number: a wedding's
 * "1. set" renumbers the same frames (`svatba_0017_PPR51686.jpg` there is
 * `svatba_0402_PPR51686.jpg` in the full gallery). Lower-cased; a name that
 * doesn't follow the export pattern is its own key.
 */
export function frameKey(fileName: string): string {
  const base = fileName.slice(fileName.lastIndexOf("/") + 1).toLowerCase();
  return base.replace(/^[^_]*_\d{3,5}_+/, "") || base;
}

/** "1 host otevřel", "3 hosté otevřeli", "12 hostů otevřelo". */
export function guestsOpened(count: number): string {
  if (count === 1) return "1 host otevřel";
  if (count >= 2 && count <= 4) return `${count} hosté otevřeli`;
  return `${count} hostů otevřelo`;
}
