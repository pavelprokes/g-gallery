import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { compareTimeline } from "@/lib/gallery-chapters";
import {
  CHAPTER_START_SELECT,
  chapterStartOf,
  compareChapterStarts,
  ORDER_KEY_SELECT,
  positionOf,
} from "@/lib/photo-order";
import {
  chapterAt,
  choosiness,
  INTEREST_WEIGHTS,
  frameKey,
  guestsOpened,
  interestScore,
  liftsInOrder,
  LOW_DATA_VIEWERS,
  percentileIn,
  type PhotoInterest,
} from "@/lib/photo-interest";
import { isDetailShot } from "@/lib/social-video/aim";
import { currentFaces } from "@/lib/social-video/faces";
import { mediaUrls } from "../media-urls";
import { defineTool, jsonResult } from "../tool";
import { iso, offsetInput } from "./common";

const KINDS = ["all", "people", "details"] as const;
const SHAPES = ["any", "portrait", "landscape", "square"] as const;
const RANKS = ["percentile", "score", "lift"] as const;
const PAGE_MAX = 30;

/** Case and diacritics don't matter: "obrad" finds "Obřad". */
const fold = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

function shapeOf(width: number | null, height: number | null) {
  if (!width || !height) return null;
  const ratio = width / height;
  return ratio > 1.05 ? "landscape" : ratio < 0.95 ? "portrait" : "square";
}

const weight = z.number().min(0).max(100);

/** One Czech line saying what put the photo where it is ("p99 v galerii · 2× víc než okolí · 3 srdíčka"). */
function whyOf(
  row: { percentile: number; lift: number; photo: { xmpRating: number | null } },
  counts: PhotoInterest,
): string {
  const parts = [`p${row.percentile} v galerii`];
  if (row.lift >= 1.15)
    parts.push(`${row.lift.toLocaleString("cs-CZ")}× víc hostů než fotky kolem`);
  parts.push(guestsOpened(counts.viewers));
  if (counts.favorites) parts.push(`${counts.favorites}× srdíčko`);
  if (counts.reactions) parts.push(`${counts.reactions}× reakce`);
  if (counts.downloads) parts.push(`${counts.downloads}× staženo`);
  if (counts.prints) parts.push(`${counts.prints}× do tisku`);
  if (row.photo.xmpRating) parts.push(`${row.photo.xmpRating}★`);
  return parts.join(" · ");
}
const idList = z.array(z.string().min(1).max(64)).max(200);

export const photosTop = defineTool({
  name: "photos_top",
  title: "Nejoblíbenější fotky",
  description:
    "Fotky seřazené podle zájmu hostů — napříč zveřejněnými galeriemi, nebo v jedné galerii či svatbě. Jen vlastní fotky (ne od hostů, ne videa) bez otevřené připomínky. U každé: score (otevřeli ×1, reakce ×2, srdíčka ×3, stažení ×3, tisk ×4 — vše po hostech; srdíčka a tisk hosta, který jich dal přes 20, váží méně), percentile (0–100: kolik fotek téže galerie má nižší skóre — porovnává fotku s jejím publikem), lift (kolikrát víc hostů ji otevřelo než fotky kolem ní v pořadí galerie — očišťuje to, že hosté procházejí od začátku), opens a viewers zvlášť, počty, kapitola, obličeje, Lightroom a adresy na CDN. Bez galerie řadí podle percentilu, z jedné svatby vezme nejvýš per_wedding fotek (všechny její galerie dohromady; stejný snímek z „1. setu“ a plné galerie jen jednou) a vynechá fotky, které otevřeli méně než 3 hosté (lowData). Stahování po fotkách se zaznamenává od 12. 12. 2026.",
  input: z.strictObject({
    gallery_id: z.string().min(1).max(64).optional().describe("Jen tato galerie."),
    wedding_id: z.string().min(1).max(64).optional().describe("Jen galerie této svatby."),
    weddings_only: z
      .boolean()
      .default(false)
      .describe(
        "Jen klientské galerie svateb: bez portfolia na web („Web:“) a samostatných galerií.",
      ),
    exclude_gallery_ids: idList
      .optional()
      .describe("Tyto galerie vynechat (např. duplicitní sety)."),
    kind: z
      .enum(KINDS)
      .default("all")
      .describe(
        "people = fotky s lidmi, details = detaily (prstýnky, boty, dort…) jako filtr Detaily v administraci.",
      ),
    max_faces: z
      .number()
      .int()
      .min(0)
      .max(50)
      .optional()
      .describe(
        "Nejvýš tolik obličejů — 2 = pár bez davu; vyřadí skupinovky, které si hosté otevírají, aby se našli.",
      ),
    min_viewers: z
      .number()
      .int()
      .min(0)
      .max(1000)
      .optional()
      .describe(
        `Jen fotky, které otevřelo aspoň tolik hostů (výchozí ${LOW_DATA_VIEWERS} bez gallery_id, jinak 0) — pod tím jsou percentil a lift šum.`,
      ),
    min_rating: z
      .number()
      .int()
      .min(1)
      .max(5)
      .optional()
      .describe("Jen fotky s hodnocením z Lightroomu aspoň tolik ★."),
    shape: z.enum(SHAPES).default("any").describe("Orientace fotky."),
    chapter: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .optional()
      .describe(
        'Část názvu kapitoly, bez ohledu na diakritiku ("obrad", "tanec"). Galerie bez kapitol tím vypadnou.',
      ),
    rank_by: z
      .enum(RANKS)
      .optional()
      .describe("percentile (výchozí bez gallery_id), score (výchozí s gallery_id), lift."),
    per_wedding: z
      .number()
      .int()
      .min(1)
      .max(PAGE_MAX)
      .optional()
      .describe(
        "Nejvýš tolik fotek z jedné svatby — všech jejích galerií dohromady; galerie bez svatby se počítá zvlášť (výchozí 3 bez gallery_id a wedding_id, jinak bez omezení).",
      ),
    per_gallery: z
      .number()
      .int()
      .min(1)
      .max(PAGE_MAX)
      .optional()
      .describe("Nejvýš tolik fotek z jedné galerie (výchozí bez omezení)."),
    weights: z
      .strictObject({
        viewers: weight,
        reactions: weight,
        favorites: weight,
        downloads: weight,
        prints: weight,
      })
      .partial()
      .optional()
      .describe("Vlastní váhy skóre; co nepošleš, zůstane výchozí."),
    limit: z
      .number()
      .int()
      .min(1)
      .max(PAGE_MAX)
      .default(15)
      .describe(`Kolik fotek (1–${PAGE_MAX}).`),
    offset: offsetInput,
  }),
  access: "read",
  handler: async (args, caller) => {
    const named = Boolean(args.gallery_id || args.wedding_id);
    const galleries = await prisma.gallery.findMany({
      where: {
        ownerId: caller.userId,
        trashedAt: null,
        ...(args.gallery_id ? { id: args.gallery_id } : {}),
        ...(args.wedding_id ? { eventId: args.wedding_id } : {}),
        // Portfolio galleries for the website (docs/WEB-GALLERIES.md) are not a wedding's delivery.
        ...(args.weddings_only ? { webSlug: null } : {}),
        ...(args.weddings_only && !args.wedding_id ? { eventId: { not: null } } : {}),
        ...(args.exclude_gallery_ids?.length
          ? { NOT: { id: { in: args.exclude_gallery_ids } } }
          : {}),
        // Named one by one, a draft may be asked about; the whole account means what guests saw.
        ...(named ? {} : { status: "PUBLISHED" }),
      },
      select: {
        id: true,
        title: true,
        eventId: true,
        photoOrder: true,
        chapters: { select: { title: true, ...CHAPTER_START_SELECT } },
      },
    });
    const galleryIds = galleries.map((gallery) => gallery.id);
    const inScope = { galleryId: { in: galleryIds } };
    const weights = { ...INTEREST_WEIGHTS, ...args.weights };

    const [ordered, viewerPairs, opens, downloads, favorites, reactions, prints] =
      await Promise.all([
        // Every confirmed photo, guests' too: the order guests browse in, for lift and percentile.
        prisma.photo.findMany({
          where: { ...inScope, status: "CONFIRMED" },
          select: { id: true, galleryId: true, ...ORDER_KEY_SELECT },
        }),
        prisma.activityEvent.groupBy({
          by: ["photoId", "viewerId"],
          where: { ...inScope, type: "PHOTO_VIEW", photoId: { not: null } },
        }),
        prisma.activityEvent.groupBy({
          by: ["photoId"],
          where: { ...inScope, type: "PHOTO_VIEW", photoId: { not: null } },
          _count: { _all: true },
        }),
        prisma.activityEvent.groupBy({
          by: ["photoId", "viewerId"],
          where: { ...inScope, type: "PHOTO_DOWNLOAD", photoId: { not: null } },
        }),
        prisma.favorite.findMany({
          where: { photo: inScope },
          select: { photoId: true, viewerId: true },
        }),
        prisma.reaction.groupBy({
          by: ["photoId"],
          where: { photo: inScope },
          _count: { _all: true },
        }),
        prisma.printSelection.findMany({
          where: { photo: inScope },
          select: { photoId: true, viewerId: true, quantity: true },
        }),
      ]);

    const galleryOf = new Map(ordered.map((photo) => [photo.id, photo.galleryId]));
    const add = (map: Map<string, number>, key: string, by = 1) =>
      map.set(key, (map.get(key) ?? 0) + by);

    const viewers = new Map<string, number>();
    for (const pair of viewerPairs) if (pair.photoId && pair.viewerId) add(viewers, pair.photoId);
    const downloaders = new Map<string, number>();
    for (const pair of downloads) if (pair.photoId && pair.viewerId) add(downloaders, pair.photoId);
    const opensOf = new Map<string, number>();
    for (const row of opens) if (row.photoId) opensOf.set(row.photoId, row._count._all);
    const reactionsOf = new Map(reactions.map((row) => [row.photoId, row._count._all]));

    /** Raw count and choosiness-weighted count per photo, from (photo, guest) picks. */
    const picksOf = (rows: { photoId: string; viewerId: string }[]) => {
      const guestKey = (row: { photoId: string; viewerId: string }) =>
        `${galleryOf.get(row.photoId)}:${row.viewerId}`;
      const perGuest = new Map<string, number>();
      for (const row of rows) add(perGuest, guestKey(row));
      const raw = new Map<string, number>();
      const weighed = new Map<string, number>();
      for (const row of rows) {
        add(raw, row.photoId);
        add(weighed, row.photoId, choosiness(perGuest.get(guestKey(row)) ?? 1));
      }
      return { raw, weighed };
    };
    const hearts = picksOf(favorites);
    const printed = picksOf(prints);
    const pieces = new Map<string, number>();
    for (const row of prints) add(pieces, row.photoId, row.quantity);

    const interestOf = (id: string): PhotoInterest => ({
      viewers: viewers.get(id) ?? 0,
      favorites: hearts.weighed.get(id) ?? 0,
      reactions: reactionsOf.get(id) ?? 0,
      downloads: downloaders.get(id) ?? 0,
      prints: printed.weighed.get(id) ?? 0,
    });

    // Per gallery, in the guests' order: lift against the neighbours, every score for percentiles.
    const galleryById = new Map(galleries.map((gallery) => [gallery.id, gallery]));
    const lift = new Map<string, number>();
    const scoresIn = new Map<string, number[]>();
    for (const gallery of galleries) {
      const inOrder = ordered
        .filter((photo) => photo.galleryId === gallery.id)
        .map((photo) => ({ id: photo.id, position: positionOf(gallery.photoOrder, photo) }))
        .toSorted((a, b) => compareTimeline(a.position, b.position));
      const lifts = liftsInOrder(inOrder.map((photo) => viewers.get(photo.id) ?? 0));
      inOrder.forEach((photo, index) => lift.set(photo.id, lifts[index]!));
      scoresIn.set(
        gallery.id,
        inOrder.map((photo) => interestScore(interestOf(photo.id), weights)),
      );
    }

    // Candidates: own finished stills anyone touched. ponytail: ranked in memory — fine for one
    // photographer's account; move into SQL if it ever reaches ~30 k touched photos.
    const touched = [
      ...new Set([
        ...viewers.keys(),
        ...downloaders.keys(),
        ...hearts.raw.keys(),
        ...reactionsOf.keys(),
        ...printed.raw.keys(),
      ]),
    ];
    const photos = touched.length
      ? await prisma.photo.findMany({
          where: {
            id: { in: touched },
            ...inScope,
            status: "CONFIRMED",
            source: "OWNER",
            videoObjectKey: null,
            // An open correction means the photo may still be retouched or replaced.
            comments: { none: { resolvedAt: null } },
            ...(args.min_rating ? { xmpRating: { gte: args.min_rating } } : {}),
          },
          select: {
            id: true,
            galleryId: true,
            fileName: true,
            objectKey: true,
            thumbObjectKey: true,
            videoObjectKey: true,
            width: true,
            height: true,
            xmpRating: true,
            highlightPin: true,
            faces: true,
            faceTags: {
              where: { person: { couple: true } },
              select: { x: true, y: true, w: true, h: true },
            },
            ...ORDER_KEY_SELECT,
          },
        })
      : [];

    const startsOf = new Map(
      galleries.map((gallery) => [
        gallery.id,
        gallery.chapters.toSorted(compareChapterStarts(gallery.photoOrder)).map((chapter) => ({
          title: chapter.title,
          start: chapterStartOf(gallery.photoOrder, chapter),
        })),
      ]),
    );
    const wanted = args.chapter ? fold(args.chapter) : null;

    const minViewers = args.min_viewers ?? (args.gallery_id ? 0 : LOW_DATA_VIEWERS);
    const rows = photos.flatMap((photo) => {
      const gallery = galleryById.get(photo.galleryId);
      if (!gallery) return [];
      const shape = shapeOf(photo.width, photo.height);
      if (args.shape !== "any" && shape !== args.shape) return [];
      const faces = currentFaces(photo.faces);
      if (args.kind !== "all" || args.max_faces !== undefined) {
        // Not scanned yet: neither the kind nor the face count can be told, so it is left out.
        if (!faces) return [];
        if (args.max_faces !== undefined && faces.faces.length > args.max_faces) return [];
        // A detail has no face at all (unless max_faces says otherwise): the admin's Detaily
        // filter alone lets a soft-faced crowd through when one sharp object stands out.
        const detail =
          isDetailShot(faces, photo.faceTags) &&
          (args.max_faces !== undefined || faces.faces.length === 0);
        if (args.kind !== "all" && (args.kind === "details") !== detail) return [];
      }
      const chapter = chapterAt(
        startsOf.get(gallery.id) ?? [],
        positionOf(gallery.photoOrder, photo),
      );
      if (wanted && !(chapter && fold(chapter.title).includes(wanted))) return [];
      if ((viewers.get(photo.id) ?? 0) < minViewers) return [];
      const score = interestScore(interestOf(photo.id), weights);
      return [
        {
          photo,
          gallery,
          chapter,
          faces: faces ? faces.faces.length : null,
          score,
          percentile: percentileIn(scoresIn.get(gallery.id) ?? [], score),
          lift: lift.get(photo.id) ?? 1,
        },
      ];
    });

    const rankBy = args.rank_by ?? (args.gallery_id ? "score" : "percentile");
    const key = (row: (typeof rows)[number]) =>
      rankBy === "lift" ? row.lift : rankBy === "percentile" ? row.percentile : row.score;
    const sorted = rows.toSorted(
      (a, b) => key(b) - key(a) || b.score - a.score || (a.photo.id < b.photo.id ? -1 : 1),
    );
    // One frame once per wedding: its "1. set" holds the same frames renumbered, so the better
    // ranked copy stands for both. Then the caps, per wedding and per gallery.
    const weddingCap = args.per_wedding ?? (named ? undefined : 3);
    const seenFrames = new Set<string>();
    const perWedding = new Map<string, number>();
    const perGallery = new Map<string, number>();
    const ranked = sorted.filter((row) => {
      const wedding = row.gallery.eventId ?? row.gallery.id;
      const frame = `${wedding}:${frameKey(row.photo.fileName)}`;
      if (seenFrames.has(frame)) return false;
      seenFrames.add(frame);
      const inWedding = perWedding.get(wedding) ?? 0;
      const inGallery = perGallery.get(row.gallery.id) ?? 0;
      if (weddingCap !== undefined && inWedding >= weddingCap) return false;
      if (args.per_gallery !== undefined && inGallery >= args.per_gallery) return false;
      perWedding.set(wedding, inWedding + 1);
      perGallery.set(row.gallery.id, inGallery + 1);
      return true;
    });

    // Guests who opened any of a gallery's photos, and its photo count — what a percentile stands on.
    const openersIn = new Map<string, Set<string>>();
    for (const pair of viewerPairs) {
      const galleryId = pair.photoId ? galleryOf.get(pair.photoId) : undefined;
      if (!galleryId || !pair.viewerId) continue;
      const set = openersIn.get(galleryId) ?? new Set<string>();
      set.add(pair.viewerId);
      openersIn.set(galleryId, set);
    }

    return jsonResult({
      scope: args.gallery_id ? "gallery" : args.wedding_id ? "wedding" : "galleries",
      galleries: galleries.map((gallery) => ({
        id: gallery.id,
        title: gallery.title,
        photos: scoresIn.get(gallery.id)?.length ?? 0,
        guestsWhoOpenedPhotos: openersIn.get(gallery.id)?.size ?? 0,
        photosInResult: perGallery.get(gallery.id) ?? 0,
      })),
      rankBy,
      perWedding: weddingCap ?? null,
      perGallery: args.per_gallery ?? null,
      minViewers,
      weights,
      note: "score se dá srovnávat jen v jedné galerii; mezi galeriemi percentile. prints = hostů, kteří ji vybrali do tisku; printPieces = kusů.",
      total: ranked.length,
      offset: args.offset,
      photos: ranked.slice(args.offset, args.offset + args.limit).map((row) => ({
        id: row.photo.id,
        fileName: row.photo.fileName,
        gallery: { id: row.gallery.id, title: row.gallery.title },
        chapter: row.chapter?.title ?? null,
        takenAt: iso(row.photo.takenAt),
        width: row.photo.width,
        height: row.photo.height,
        faces: row.faces,
        xmpRating: row.photo.xmpRating,
        highlightPin: row.photo.highlightPin,
        score: row.score,
        percentile: row.percentile,
        lift: row.lift,
        viewers: viewers.get(row.photo.id) ?? 0,
        opens: opensOf.get(row.photo.id) ?? 0,
        favorites: hearts.raw.get(row.photo.id) ?? 0,
        reactions: reactionsOf.get(row.photo.id) ?? 0,
        downloads: downloaders.get(row.photo.id) ?? 0,
        prints: printed.raw.get(row.photo.id) ?? 0,
        printPieces: pieces.get(row.photo.id) ?? 0,
        lowData: (viewers.get(row.photo.id) ?? 0) < LOW_DATA_VIEWERS,
        why: whyOf(row, {
          viewers: viewers.get(row.photo.id) ?? 0,
          favorites: hearts.raw.get(row.photo.id) ?? 0,
          reactions: reactionsOf.get(row.photo.id) ?? 0,
          downloads: downloaders.get(row.photo.id) ?? 0,
          prints: printed.raw.get(row.photo.id) ?? 0,
        }),
        ...mediaUrls(row.photo),
      })),
    });
  },
});

export const TOP_READ_TOOLS = [photosTop];
