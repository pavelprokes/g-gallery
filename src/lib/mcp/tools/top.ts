import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import {
  CHAPTER_START_SELECT,
  chapterStartOf,
  compareChapterStarts,
  ORDER_KEY_SELECT,
  positionOf,
} from "@/lib/photo-order";
import { chapterAt, interestScore, type PhotoInterest } from "@/lib/photo-interest";
import { isDetailShot } from "@/lib/social-video/aim";
import { currentFaces } from "@/lib/social-video/faces";
import { mediaUrls } from "../media-urls";
import { defineTool, jsonResult } from "../tool";
import { iso, offsetInput } from "./common";

const KINDS = ["all", "people", "details"] as const;
const SHAPES = ["any", "portrait", "landscape", "square"] as const;
const PAGE_MAX = 30;

/** Case and diacritics don't matter: "obrad" finds "Obřad". */
const fold = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

function shapeOf(width: number | null, height: number | null) {
  if (!width || !height) return null;
  const ratio = width / height;
  return ratio > 1.05 ? "landscape" : ratio < 0.95 ? "portrait" : "square";
}

const countBy = (rows: { photoId: string | null; _count: { _all: number } }[]) =>
  new Map(rows.flatMap((row) => (row.photoId ? [[row.photoId, row._count._all] as const] : [])));

/** Distinct guests per photo, from `(photoId, viewerId)` groups. */
function guestsPer(pairs: { photoId: string | null; viewerId: string | null }[]) {
  const guests = new Map<string, number>();
  for (const pair of pairs) {
    if (pair.photoId && pair.viewerId)
      guests.set(pair.photoId, (guests.get(pair.photoId) ?? 0) + 1);
  }
  return guests;
}

export const photosTop = defineTool({
  name: "photos_top",
  title: "Nejoblíbenější fotky",
  description:
    "Fotky seřazené podle toho, jak o ně hosté stáli — napříč všemi zveřejněnými galeriemi, nebo v jedné galerii či svatbě. Skóre = otevřeli ve velkém náhledu ×1 + reakce ×2 + srdíčka ×3 + stažení jednotlivě či ve výběru ×3 + výběr do tisku ×4 (vše počítáno po hostech; stahování po fotkách se zaznamenává od 12. 12. 2026). Jen vlastní fotky (ne od hostů, ne videa) bez otevřené připomínky. U každé: galerie, kapitola (Obřad, Hostina…), rozměry, hodnocení z Lightroomu, počty a adresy na CDN.",
  input: z.strictObject({
    gallery_id: z.string().min(1).max(64).optional().describe("Jen tato galerie."),
    wedding_id: z.string().min(1).max(64).optional().describe("Jen galerie této svatby."),
    kind: z
      .enum(KINDS)
      .default("all")
      .describe(
        "people = fotky s lidmi, details = detaily (prstýnky, boty, dort…) jako filtr Detaily v administraci.",
      ),
    shape: z.enum(SHAPES).default("any").describe("Orientace fotky."),
    chapter: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .optional()
      .describe('Část názvu kapitoly, bez ohledu na diakritiku ("obrad", "tanec").'),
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
    const galleries = await prisma.gallery.findMany({
      where: {
        ownerId: caller.userId,
        trashedAt: null,
        ...(args.gallery_id ? { id: args.gallery_id } : {}),
        ...(args.wedding_id ? { eventId: args.wedding_id } : {}),
        // Named one by one, a draft may be asked about; the whole account means what guests saw.
        ...(args.gallery_id || args.wedding_id ? {} : { status: "PUBLISHED" }),
      },
      select: {
        id: true,
        title: true,
        photoOrder: true,
        chapters: { select: { title: true, ...CHAPTER_START_SELECT } },
      },
    });
    const galleryIds = galleries.map((gallery) => gallery.id);
    const inScope = { galleryId: { in: galleryIds } };

    const [viewerPairs, downloads, favorites, reactions, prints] = await Promise.all([
      prisma.activityEvent.groupBy({
        by: ["photoId", "viewerId"],
        where: { ...inScope, type: "PHOTO_VIEW", photoId: { not: null } },
      }),
      prisma.activityEvent.groupBy({
        by: ["photoId", "viewerId"],
        where: { ...inScope, type: "PHOTO_DOWNLOAD", photoId: { not: null } },
      }),
      prisma.favorite.groupBy({
        by: ["photoId"],
        where: { photo: inScope },
        _count: { _all: true },
      }),
      prisma.reaction.groupBy({
        by: ["photoId"],
        where: { photo: inScope },
        _count: { _all: true },
      }),
      prisma.printSelection.groupBy({
        by: ["photoId"],
        where: { photo: inScope },
        _count: { _all: true },
      }),
    ]);

    const counts = {
      viewers: guestsPer(viewerPairs),
      downloads: guestsPer(downloads),
      favorites: countBy(favorites),
      reactions: countBy(reactions),
      prints: countBy(prints),
    };
    const interestOf = (id: string): PhotoInterest => ({
      viewers: counts.viewers.get(id) ?? 0,
      favorites: counts.favorites.get(id) ?? 0,
      reactions: counts.reactions.get(id) ?? 0,
      downloads: counts.downloads.get(id) ?? 0,
      prints: counts.prints.get(id) ?? 0,
    });
    // ponytail: every photo anyone touched is loaded to filter and rank in memory —
    // fine for one photographer's account; move ranking into SQL if it ever reaches ~30 k.
    const touched = [...new Set(Object.values(counts).flatMap((map) => [...map.keys()]))];

    const needFaces = args.kind !== "all";
    const where: Prisma.PhotoWhereInput = {
      id: { in: touched },
      ...inScope,
      status: "CONFIRMED",
      source: "OWNER",
      videoObjectKey: null,
      // An open correction means the photo may still be retouched or replaced.
      comments: { none: { resolvedAt: null } },
    };
    const photos = touched.length
      ? await prisma.photo.findMany({
          where,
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
            ...ORDER_KEY_SELECT,
            faces: true,
            faceTags: {
              where: { person: { couple: true } },
              select: { x: true, y: true, w: true, h: true },
            },
          },
        })
      : [];

    const galleryById = new Map(
      galleries.map((gallery) => [
        gallery.id,
        {
          ...gallery,
          starts: gallery.chapters
            .toSorted(compareChapterStarts(gallery.photoOrder))
            .map((chapter) => ({
              title: chapter.title,
              start: chapterStartOf(gallery.photoOrder, chapter),
            })),
        },
      ]),
    );
    const wanted = args.chapter ? fold(args.chapter) : null;

    const ranked = photos
      .flatMap((photo) => {
        const gallery = galleryById.get(photo.galleryId);
        if (!gallery) return [];
        const shape = shapeOf(photo.width, photo.height);
        if (args.shape !== "any" && shape !== args.shape) return [];
        if (needFaces) {
          const faces = currentFaces(photo.faces);
          // Not scanned yet: neither kind can be told, so it is left out.
          if (!faces) return [];
          const detail = isDetailShot(faces, photo.faceTags);
          if ((args.kind === "details") !== detail) return [];
        }
        const chapter = chapterAt(gallery.starts, positionOf(gallery.photoOrder, photo));
        if (wanted && !(chapter && fold(chapter.title).includes(wanted))) return [];
        const interest = interestOf(photo.id);
        return [{ photo, gallery, chapter, interest, score: interestScore(interest) }];
      })
      .toSorted((a, b) => b.score - a.score || (a.photo.id < b.photo.id ? -1 : 1));

    return jsonResult({
      scope: args.gallery_id
        ? "gallery"
        : args.wedding_id
          ? "wedding"
          : `all published galleries (${galleries.length})`,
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
        xmpRating: row.photo.xmpRating,
        highlightPin: row.photo.highlightPin,
        score: row.score,
        ...row.interest,
        ...mediaUrls(row.photo),
      })),
    });
  },
});

export const TOP_READ_TOOLS = [photosTop];
