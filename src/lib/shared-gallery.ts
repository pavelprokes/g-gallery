import "server-only";
import { prisma } from "@/lib/db";
import {
  VIDEO_SELECT,
  featuredFilmOf,
  videoOf,
  type FeaturedFilm,
  type GalleryVideo,
} from "@/lib/video";
import type { Locale } from "@/i18n/locales";
import {
  CHAPTER_TRANSLATED_FIELDS,
  EVENT_TRANSLATED_FIELDS,
  GALLERY_TRANSLATED_FIELDS,
  localizeField,
  localizeOptionalField,
  parseTranslations,
  PROMO_TRANSLATED_FIELDS,
} from "@/lib/content-translations";
import type { ResolvedShareLink } from "@/lib/share-access";
import { PAGES_AHEAD_MAX, PHOTOS_PAGE_SIZE, toPages } from "@/lib/photo-cursor";
import {
  CHAPTER_START_SELECT,
  ORDER_KEY_SELECT,
  beforePosition,
  chapterStartOf,
  compareChapterStarts,
  orderKeyOf,
  photoOrderBy,
  positionOf,
  type PhotoOrder,
} from "@/lib/photo-order";
import { UPLOADER_SELECT, uploaderNameOf } from "@/lib/photo-attribution";
import { PROJECTION_FACES_SELECT, projectionAim } from "@/lib/projection-camera";
import type { Focus } from "@/lib/social-video/focus";
import type { Face } from "@/lib/social-video/faces";
import {
  IMAGE_GRANT_TTL_SECONDS,
  signImageAccess,
  type SignedImageGrant,
} from "@/lib/image-signing";
import { isSafePromoUrl, type GalleryPromo } from "@/lib/promo-card";
import {
  chapterAnchor,
  withPresetFallback,
  type GalleryChapter,
  type TimelinePosition,
} from "@/lib/gallery-chapters";
import {
  HIGHLIGHT_CANDIDATE_SELECT,
  pickHighlights,
  toHighlightCandidate,
  type GalleryHighlight,
} from "@/lib/gallery-highlights";
import { formatDate } from "@/lib/format-date";
import { inheritsEventVenue } from "@/lib/gallery-venue";
import { blurOnLastTwoPages } from "@/lib/thumbhash";
import { thumbhashPngDataUrl } from "@/lib/thumbhash-server";

/** One photo as the guest's grid receives it, from the page or the photos route. */
export interface GalleryViewPhoto {
  id: string;
  objectKey: string;
  thumbObjectKey: string | null;
  video: GalleryVideo | null;
  fileName: string;
  width: number | null;
  height: number | null;
  placeholder: string | null;
  /** The blurred photo drawn before it arrives (src/lib/thumbhash.ts). */
  thumbhash: string | null;
  favoriteCount: number;
  /** A guest photo's volunteered credit (src/lib/photo-attribution.ts). */
  uploaderName: string | null;
  /** Key in the gallery's order — places chapter headers (docs/CHAPTERS.md). */
  orderKey: string;
  /** For the projection's camera (src/lib/projection-camera.ts). */
  faces: Face[] | null;
  focus: Focus | null;
}

/** What the page draws of a linked photo before the lightbox can open on it. */
export interface LinkedPhoto {
  id: string;
  objectKey: string;
  thumbObjectKey: string | null;
  placeholder: string | null;
  /** The blur, as a data URL drawn by the server — the frame needs no script. */
  blurDataUrl: string | null;
  width: number | null;
  height: number | null;
  /** A film opens on its poster in the lightbox, at a width of its own. */
  isVideo: boolean;
}

/**
 * Everything the shared `GalleryView` needs, loaded from one resolved share
 * link. Shared by the two surfaces that can render a gallery to a viewer:
 * `/g/{token}` and a wedding page that lists exactly one gallery
 * (docs/GUEST-GALLERIES.md §2), so the two cannot drift on ordering, page
 * size, or which photos count as visible.
 *
 * `token` is passed straight through to the client, which only ever
 * interpolates it into API URLs — so it works identically for a plain share
 * token and for the `{eventToken}~{eventKey}` composite.
 */
export interface GalleryViewData {
  title: string;
  eventDate: string | null;
  /** The wedding's venue, when the gallery borrows it (src/lib/gallery-venue.ts). */
  venue: string | null;
  /** Every confirmed photo, not just the first page — the header states how
   * big the gallery is before any of it has scrolled into view. */
  photoCount: number;
  /** How many of `photoCount` are videos (docs/VIDEO.md) — the header counts them apart. */
  videoCount: number;
  /** The first pages of photos, cut exactly as the photos route pages them —
   * one page, or every page up to a linked photo (`linkedPhoto`). */
  initialPages: { items: GalleryViewPhoto[]; nextCursor: string | null }[];
  /** The photo a `?foto=` link names, when it is a confirmed photo of this
   * gallery — drawn before hydration while the grid waits
   * (docs/GALLERY-LOADING.md). */
  linkedPhoto: LinkedPhoto | null;
  /** The order `initialPages` and every `orderKey` are in (src/lib/photo-order.ts). */
  photoOrder: PhotoOrder;
  imageGrant: SignedImageGrant | null;
  viewers: { id: string; displayName: string }[];
  /** The owner's credit cards placed in this gallery (docs/PROMO-CARDS.md).
   * Loaded whole rather than per page — there are at most a handful, and their
   * slots are resolved against the entire gallery. */
  promos: GalleryPromo[];
  /** Named stretches of the timeline (docs/CHAPTERS.md), in timeline order,
   * empty ones already dropped. Loaded whole, like promos: the chapter bar
   * lists every chapter before any of them has been scrolled to. */
  chapters: GalleryChapter[];
  /** The "best of the day" shown above the grid (docs/HIGHLIGHTS.md), in
   * timeline order; empty when switched off or the gallery is too small. */
  highlights: GalleryHighlight[];
  /** The film shown above the highlights, or null (docs/VIDEO.md §Featured film). */
  featuredFilm: FeaturedFilm | null;
  archive: GalleryArchive;
}

/**
 * The state of the pre-built "download all" archive, as the viewer needs to
 * understand it (docs/TODO.md §7).
 *
 * Replaces a bare `archiveZipUrl: string | null`, which the UI turned into
 * "render the button, or render nothing at all". That meant the single thing
 * a client opened the link for was *absent* for the whole window between the
 * photographer sending the gallery and the 15-minute cron getting to it — and
 * absent again, for everyone, every time a guest added a photo.
 */
export interface GalleryArchive {
  /** Direct CDN link to a complete archive, or null while none exists. */
  url: string | null;
  /** The archive on offer predates the newest photos; a rebuild is queued. */
  stale: boolean;
  /** Size of the archive at `url`, for a label the viewer can act on — a
   * 8 GB download is a different decision on a phone than a 300 MB one. */
  sizeBytes: number | null;
}

export async function loadGalleryViewData(
  access: ResolvedShareLink,
  locale: Locale,
  /** A `?foto=` link's photo id, already shaped like one (src/lib/photo-link.ts). */
  linkedPhotoId: string | null = null,
): Promise<GalleryViewData | null> {
  const order = access.photoOrder;
  const found = linkedPhotoId ? await findLinkedPhoto(access, linkedPhotoId) : null;
  // The page carries every page of photos up to the linked one, so the
  // lightbox can open on it as soon as the page hydrates instead of after a
  // round trip per page (docs/GALLERY-LOADING.md). A photo past the cap is
  // left to the client's own pulling, as before — with no placeholder and no
  // held images, which only make sense while the photo is a frame away.
  const linked = found && found.index < PAGES_AHEAD_MAX * PHOTOS_PAGE_SIZE ? found : null;
  const pageCount = linked ? Math.floor(linked.index / PHOTOS_PAGE_SIZE) + 1 : 1;
  const take = pageCount * PHOTOS_PAGE_SIZE;
  const gallery = await prisma.gallery.findUnique({
    where: { id: access.galleryId },
    select: {
      id: true,
      title: true,
      // docs/I18N.md §Content — the title in the guest's language.
      translations: true,
      eventDate: true,
      event: { select: { eventDate: true, venue: true, translations: true, trashedAt: true } },
      storagePrefix: true,
      // docs/TODO.md §7 — pre-built "download all" archive, ready or not.
      zipStatus: true,
      zipObjectKey: true,
      zipSizeBytes: true,
      zipBuiltAt: true,
      highlightsEnabled: true,
      featuredVideo: {
        select: {
          id: true,
          status: true,
          objectKey: true,
          placeholder: true,
          width: true,
          height: true,
          ...VIDEO_SELECT,
        },
      },
      // One filtered aggregate rides along with the row we are already
      // fetching, so the header's "56 fotek" costs no extra round trip.
      _count: { select: { photos: { where: { status: "CONFIRMED" } } } },
      // One extra row over the page size tells us whether a next page exists
      // without a separate COUNT query — the same trick the cursor-paginated
      // API route uses for every subsequent page.
      photos: {
        where: { status: "CONFIRMED" },
        // The gallery's order (src/lib/photo-order.ts): capture order,
        // oldest shot first (2026-08-25), or the photographer's file
        // numbering. Must match the cursor-paginated API route's own orderBy
        // exactly, or scrolling past the first page would reshuffle what the
        // viewer already saw.
        orderBy: photoOrderBy(order),
        take: take + 1,
        select: {
          id: true,
          objectKey: true,
          thumbObjectKey: true,
          ...VIDEO_SELECT,
          fileName: true,
          width: true,
          height: true,
          placeholder: true,
          thumbhash: true,
          ...ORDER_KEY_SELECT,
          _count: { select: { favorites: true } },
          ...UPLOADER_SELECT,
          ...PROJECTION_FACES_SELECT,
        },
      },
      viewers: {
        where: { displayName: { not: null }, optedOut: false },
        orderBy: { lastSeenAt: "desc" },
        take: 12,
        select: { id: true, displayName: true },
      },
      // The photographer's own credit tiles (docs/PROMO-CARDS.md). Ordered by
      // slot so `buildGridEntries` receives them in the order they appear —
      // it sorts defensively anyway, but a stable order out of the database
      // keeps the two from ever disagreeing.
      promos: {
        where: { enabled: true },
        orderBy: [{ slot: "asc" }, { id: "asc" }],
        select: {
          id: true,
          slot: true,
          promoCard: {
            select: {
              eyebrow: true,
              headline: true,
              body: true,
              ctaLabel: true,
              ctaUrl: true,
              theme: true,
              translations: true,
            },
          },
        },
      },
      chapters: {
        select: {
          id: true,
          title: true,
          translations: true,
          ...CHAPTER_START_SELECT,
          slug: true,
        },
      },
    },
  });
  if (!gallery) return null;

  const hasMore = gallery.photos.length > take;
  const rows = hasMore ? gallery.photos.slice(0, take) : gallery.photos;

  const titleTranslations = parseTranslations(gallery.translations, GALLERY_TRANSLATED_FIELDS);
  // In the gallery's order — `chaptersWithCounts` counts each one up to the next.
  const chapterRows = gallery.chapters.toSorted(compareChapterStarts(order));

  // Independent of each other, so none of them waits on another's round trip.
  const [imageGrant, chapters, highlights, videoCount] = await Promise.all([
    mintImageGrant(gallery.storagePrefix),
    chaptersWithCounts(
      gallery.id,
      order,
      gallery._count.photos,
      chapterRows.map((chapter) => ({
        id: chapter.id,
        title: localizeField(
          chapter.title,
          withPresetFallback(
            chapter.title,
            parseTranslations(chapter.translations, CHAPTER_TRANSLATED_FIELDS),
          ),
          "title",
          locale,
        ),
        start: chapterStartOf(order, chapter),
        anchor: chapterAnchor(chapter),
      })),
    ),
    gallery.highlightsEnabled
      ? loadHighlights(
          gallery.id,
          order,
          chapterRows.map((chapter) => chapterStartOf(order, chapter)),
        )
      : Promise.resolve([]),
    prisma.photo.count({
      where: { galleryId: gallery.id, status: "CONFIRMED", videoObjectKey: { not: null } },
    }),
  ]);

  // Only when the photo really is in those pages: the count above reads the
  // order's key with its fallbacks, the database sorts the raw column, and a
  // row caught between two writes of it can land elsewhere. Then the client
  // pulls on as it always did, rather than wait behind a placeholder.
  const linkedInPages = linked && rows.some((row) => row.id === linked.photo.id) ? linked : null;
  const pages = toPages(
    order,
    rows.map((photo) => ({
      id: photo.id,
      objectKey: photo.objectKey,
      thumbObjectKey: photo.thumbObjectKey,
      video: videoOf(photo),
      fileName: photo.fileName,
      width: photo.width,
      height: photo.height,
      placeholder: photo.placeholder,
      thumbhash: photo.thumbhash,
      favoriteCount: photo._count.favorites,
      uploaderName: uploaderNameOf(photo),
      orderKey: orderKeyOf(order, photo),
      ...projectionAim(photo.faces, photo.faceTags),
    })),
    hasMore,
  );

  return {
    title: localizeField(gallery.title, titleTranslations, "title", locale),
    eventDate: gallery.eventDate ? formatDate(gallery.eventDate, locale) : null,
    venue:
      gallery.event && inheritsEventVenue(gallery.eventDate, gallery.event)
        ? localizeOptionalField(
            gallery.event.venue,
            parseTranslations(gallery.event.translations, EVENT_TRANSLATED_FIELDS),
            "venue",
            locale,
          )
        : null,
    photoCount: gallery._count.photos,
    videoCount,
    // On the linked photo's page set only: without a photo to land on, the
    // viewer stays on the first page and must not find it stripped of its blur.
    initialPages: linkedInPages ? blurOnLastTwoPages(pages) : pages,
    linkedPhoto: linkedInPages?.photo ?? null,
    photoOrder: order,
    imageGrant,
    viewers: gallery.viewers.map((v) => ({ id: v.id, displayName: v.displayName ?? "" })),
    // Filtered here as well as on write: a row can predate a validation rule,
    // and this value is rendered as an `href` into pages held by people who
    // are not the owner. Dropping the tile is the safe failure.
    promos: gallery.promos
      .filter((placement) => isSafePromoUrl(placement.promoCard.ctaUrl))
      .map((placement) => {
        const card = placement.promoCard;
        const tr = parseTranslations(card.translations, PROMO_TRANSLATED_FIELDS);
        return {
          id: placement.id,
          slot: placement.slot,
          eyebrow: localizeOptionalField(card.eyebrow, tr, "eyebrow", locale),
          headline: localizeField(card.headline, tr, "headline", locale),
          body: localizeOptionalField(card.body, tr, "body", locale),
          ctaLabel: localizeOptionalField(card.ctaLabel, tr, "ctaLabel", locale),
          ctaUrl: card.ctaUrl,
          theme: card.theme,
        };
      }),
    chapters,
    highlights,
    featuredFilm: featuredFilmOf(gallery.featuredVideo),
    archive: archiveFor(
      gallery.zipStatus,
      gallery.zipObjectKey,
      gallery.zipSizeBytes,
      gallery.zipBuiltAt,
    ),
  };
}

/**
 * Each chapter's photo count, from how many confirmed photos sit before its
 * start: one indexed COUNT per chapter, and a gallery has a handful. Chapters
 * left with no photos (every one deleted, or started past the last photo) are
 * dropped here, so neither the chapter bar nor the grid ever shows an empty
 * one.
 *
 * ponytail: counts are fixed at page load, so a photo added or removed while
 * the page is open shows in the grid but not in "84 fotek" until a reload.
 * Placement does not use them (src/lib/gallery-grid.ts), only the label does.
 *
 * Videos are counted apart (a second COUNT per chapter), so a chapter of 40
 * photos and 2 films reads "40 fotek, 2 videa" like the page header, not
 * "42 fotek" (docs/VIDEO.md).
 */
async function chaptersWithCounts(
  galleryId: string,
  order: PhotoOrder,
  total: number,
  chapters: Omit<GalleryChapter, "count" | "videoCount">[],
): Promise<GalleryChapter[]> {
  if (chapters.length === 0) return [];
  const confirmed = { galleryId, status: "CONFIRMED" } as const;
  const isVideo = { videoObjectKey: { not: null } };
  const [before, videosBefore, totalVideos] = await Promise.all([
    Promise.all(
      chapters.map((chapter) =>
        prisma.photo.count({ where: { ...confirmed, ...beforePosition(order, chapter.start) } }),
      ),
    ),
    Promise.all(
      chapters.map((chapter) =>
        prisma.photo.count({
          where: { ...confirmed, ...isVideo, ...beforePosition(order, chapter.start) },
        }),
      ),
    ),
    prisma.photo.count({ where: { ...confirmed, ...isVideo } }),
  ]);
  return chapterCounts(chapters, { before, total }, { before: videosBefore, total: totalVideos });
}

/**
 * Each chapter's share of a running count: from how many items sit before its
 * start to how many sit before the next one's (or the total, for the last).
 * Chapters left with nothing are dropped. Exported for its unit test.
 */
export function chapterCounts<C>(
  chapters: readonly C[],
  all: { before: readonly number[]; total: number },
  videos: { before: readonly number[]; total: number },
): (C & { count: number; videoCount: number })[] {
  const span = (counts: { before: readonly number[]; total: number }, i: number) =>
    (counts.before[i + 1] ?? counts.total) - counts.before[i]!;
  return chapters
    .map((chapter, i) => ({ ...chapter, count: span(all, i), videoCount: span(videos, i) }))
    .filter((chapter) => chapter.count > 0);
}

/**
 * The photo a `?foto=` link names, and how many photos come before it in the
 * gallery's order — or null when it is not a confirmed photo of this gallery
 * (deleted, still uploading, another gallery's), which the client then treats
 * as the dead link it always did (docs/PHOTO-LINKS.md).
 */
async function findLinkedPhoto(
  access: ResolvedShareLink,
  photoId: string,
): Promise<{ photo: LinkedPhoto; index: number } | null> {
  const photo = await prisma.photo.findFirst({
    where: { id: photoId, galleryId: access.galleryId, status: "CONFIRMED" },
    select: {
      id: true,
      objectKey: true,
      thumbObjectKey: true,
      placeholder: true,
      thumbhash: true,
      width: true,
      height: true,
      videoObjectKey: true,
      ...ORDER_KEY_SELECT,
    },
  });
  if (!photo) return null;
  const index = await prisma.photo.count({
    where: {
      galleryId: access.galleryId,
      status: "CONFIRMED",
      ...beforePosition(access.photoOrder, positionOf(access.photoOrder, photo)),
    },
  });
  return {
    photo: {
      id: photo.id,
      objectKey: photo.objectKey,
      thumbObjectKey: photo.thumbObjectKey,
      placeholder: photo.placeholder,
      blurDataUrl: thumbhashPngDataUrl(photo.thumbhash),
      width: photo.width,
      height: photo.height,
      isVideo: photo.videoObjectKey !== null,
    },
    index,
  };
}

/**
 * The highlights (docs/HIGHLIGHTS.md): picked over every confirmed photo, so
 * one query reads the few columns the picker needs across the whole gallery,
 * and a second fetches what the chosen handful need to be drawn.
 *
 * ponytail: recomputed on every page load — a 2 000-photo gallery is 2 000
 * small rows. Store the pick on the gallery if that ever shows up in timings.
 */
async function loadHighlights(
  galleryId: string,
  order: PhotoOrder,
  chapterStarts: TimelinePosition[],
): Promise<GalleryHighlight[]> {
  const candidates = await prisma.photo.findMany({
    // Photos only: a film's poster in the strip would open as something else
    // than it looks like (docs/VIDEO.md).
    where: { galleryId, status: "CONFIRMED", videoObjectKey: null },
    select: HIGHLIGHT_CANDIDATE_SELECT,
  });
  const timeline = candidates.map((candidate) => toHighlightCandidate(order, candidate));
  const picks = pickHighlights(timeline, chapterStarts);
  if (picks.length === 0) return [];
  // Each candidate already carries its key in the gallery's order — the
  // position a highlight's jump brings the pages up to (docs/GALLERY-LOADING.md).
  const keyOf = new Map(timeline.map((candidate) => [candidate.id, candidate.key]));

  const photos = await prisma.photo.findMany({
    where: { id: { in: picks.map((pick) => pick.id) } },
    select: {
      id: true,
      objectKey: true,
      thumbObjectKey: true,
      fileName: true,
      width: true,
      height: true,
      placeholder: true,
      thumbhash: true,
    },
  });
  const byId = new Map(photos.map((photo) => [photo.id, photo]));
  return picks.flatMap((pick) => {
    const photo = byId.get(pick.id);
    if (!photo) return [];
    const { thumbhash, ...rest } = photo;
    // Drawn here, compressed: the strip is in the HTML a slow phone reads first.
    return [
      { ...rest, blurDataUrl: thumbhashPngDataUrl(thumbhash), orderKey: keyOf.get(pick.id)! },
    ];
  });
}

/**
 * The finished archive is a plain CDN link — no Worker involved at download
 * time (docs/TODO.md §7). Built server-side since NEXT_PUBLIC_PHOTOS_BASE_URL
 * is the same public, build-time value the custom image loader already uses.
 *
 * ## Once an archive exists, the download button never disappears again
 *
 * The rule is `zipBuiltAt`, not `zipStatus`: a build that has completed at
 * least once left a whole, downloadable object at `zipObjectKey`, and no later
 * state change takes it away. Any photo added or removed flips the gallery
 * back to PENDING, a rebuild moves it through BUILDING, a bad build lands it
 * in FAILED — and through all of it that object is untouched. Serving it,
 * flagged `stale`, is strictly better than hiding the one feature the link was
 * sent for: the viewer gets everything except the last few photos.
 *
 * Each build writes its own key (`_archive-{buildId}.zip`), and only the
 * zip-callback of a completed build points `zipObjectKey` at it — the kickoff
 * leaves the row on the archive being served. Pointing it at the new key at
 * kickoff linked every rebuild, and forever any failed one, at an object that
 * did not exist yet: "Stáhnout vše" answered 404 (2026-10-20).
 *
 * A gallery that has never completed a build has nothing to serve, and the UI
 * says so ("Připravujeme archiv") rather than linking at a key that 404s.
 */
function archiveFor(
  zipStatus: string,
  zipObjectKey: string | null,
  zipSizeBytes: bigint | null,
  zipBuiltAt: Date | null,
): GalleryArchive {
  const base = process.env.NEXT_PUBLIC_PHOTOS_BASE_URL;
  if (!zipBuiltAt || !zipObjectKey || !base) return { url: null, stale: false, sizeBytes: null };

  const path = zipObjectKey.split("/").map(encodeURIComponent).join("/");
  return {
    url: `${base.replace(/\/$/, "")}/${path}`,
    stale: zipStatus !== "READY",
    // Describes the object at `url` — while a rebuild is queued or running,
    // that is still the previous archive, and so is this number. Both are
    // written by the same callback, so they never disagree.
    // Narrowed to a number on the way out: a bigint cannot cross into a client
    // component, and an 8 GB archive is nowhere near Number.MAX_SAFE_INTEGER.
    sizeBytes: zipSizeBytes === null ? null : Number(zipSizeBytes),
  };
}

/**
 * Signs image access for this gallery's whole `storagePrefix`, or returns
 * `null` when signing isn't configured — the loader (`src/lib/image-loader.ts`)
 * falls back to today's unsigned direct-CDN URLs either way, so this is safe
 * to deploy before the signing Worker exists (docs/PLAN.md §4.1).
 */
export async function mintImageGrant(storagePrefix: string): Promise<SignedImageGrant | null> {
  const secret = process.env.IMAGE_SIGNING_SECRET;
  if (!secret) return null;

  const exp = Math.floor(Date.now() / 1000) + IMAGE_GRANT_TTL_SECONDS;
  return { exp, sig: await signImageAccess({ prefix: storagePrefix, exp }, secret) };
}
