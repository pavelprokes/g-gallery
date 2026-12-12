import { compareTimeline, type TimelinePosition } from "@/lib/gallery-chapters";

/**
 * How much guests cared about one photo, from what they did with it
 * (`photos_top`, docs/MCP.md §Top photos). Every count is per guest, so one
 * person flicking back and forth through the lightbox counts once.
 */
export interface PhotoInterest {
  /** Guests who opened it in the lightbox. */
  viewers: number;
  favorites: number;
  reactions: number;
  /** Guests' downloads of this photo on its own or in a selection (not "download all"). */
  downloads: number;
  /** Guests who picked it for print. */
  prints: number;
}

/**
 * An opened photo is the weakest signal, a print the strongest: paying to hang
 * it on the wall beats a heart. ponytail: fixed hand-picked weights — the
 * counts travel with the score, so a caller can re-rank by any one of them.
 */
export const INTEREST_WEIGHTS: Readonly<PhotoInterest> = {
  viewers: 1,
  reactions: 2,
  favorites: 3,
  downloads: 3,
  prints: 4,
};

export function interestScore(interest: PhotoInterest): number {
  return (Object.keys(INTEREST_WEIGHTS) as (keyof PhotoInterest)[]).reduce(
    (sum, key) => sum + interest[key] * INTEREST_WEIGHTS[key],
    0,
  );
}

/**
 * The chapter a photo falls in: the last one starting at or before it.
 * `starts` must be in the gallery's order (`compareChapterStarts`); a photo
 * before the first chapter has none.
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
