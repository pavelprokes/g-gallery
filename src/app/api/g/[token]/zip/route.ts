import { NextResponse } from "next/server";
import { downloadKeyOf } from "@/lib/video";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { photoOrderBy } from "@/lib/photo-order";
import { trackServerEvent } from "@/lib/umami";
import { resolveShareLink } from "@/lib/share-access";
import { MANIFEST_TTL_SECONDS, signManifest, uniqueNames, type Manifest } from "@/lib/zip-manifest";

export const dynamic = "force-dynamic";
export const maxDuration = 15;

/**
 * Mints the signed manifest for one ZIP download.
 *
 * The archive itself is streamed by a Cloudflare Worker straight out of R2 —
 * no image bytes and no ZIP ever pass through Vercel (CLAUDE.md invariant #1).
 * This route only decides *what* may be downloaded and signs that decision.
 */

const bodySchema = z.object({
  /** Empty means the whole gallery — the same request shape either way. */
  photoIds: z.array(z.string().min(1)).max(2000),
  /** The guest's first-party key (as the beacons send it): per-photo downloads count per guest. */
  anonKey: z.uuid().optional(),
});

export async function POST(request: Request, ctx: RouteContext<"/api/g/[token]/zip">) {
  const { token } = await ctx.params;

  // The single gate: publication, revocation, expiry, password cookie.
  const access = await resolveShareLink(token);
  if (!access.ok) return NextResponse.json({ error: access.reason }, { status: 403 });
  if (!access.shareLink.allowDownload) {
    return NextResponse.json({ error: "DOWNLOAD_DISABLED" }, { status: 403 });
  }

  const workerUrl = process.env.ZIP_WORKER_URL;
  const secret = process.env.ZIP_SIGNING_SECRET;
  if (!workerUrl || !secret) {
    // Better an honest 503 than a download button that silently does nothing.
    return NextResponse.json({ error: "ZIP_NOT_CONFIGURED" }, { status: 503 });
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });

  const { photoIds, anonKey } = parsed.data;

  // Photos are filtered by galleryId as well as by id: a viewer must not be
  // able to name a photo from someone else's gallery and have it signed.
  const photos = await prisma.photo.findMany({
    where: {
      galleryId: access.shareLink.galleryId,
      status: "CONFIRMED",
      ...(photoIds.length > 0 ? { id: { in: photoIds } } : {}),
    },
    // The order the gallery shows (src/lib/photo-order.ts), so the archive
    // unpacks the way the guest has been looking at it.
    orderBy: photoOrderBy(access.shareLink.photoOrder),
    select: {
      id: true,
      objectKey: true,
      videoObjectKey: true,
      fileName: true,
      sizeBytes: true,
      crc32: true,
    },
  });

  if (photos.length === 0) {
    return NextResponse.json({ error: "no_photos" }, { status: 404 });
  }

  const gallery = await prisma.gallery.findUnique({
    where: { id: access.shareLink.galleryId },
    select: { title: true },
  });

  const names = uniqueNames(photos.map((photo) => photo.fileName));
  const manifest: Manifest = {
    galleryId: access.shareLink.galleryId,
    // With one photo the Worker serves the file itself, so the archive name is
    // unused — the entry's own name becomes the download name.
    archiveName: archiveNameFor(gallery?.title ?? "galerie", photos.length, photoIds.length > 0),
    entries: photos.map((photo, index) => ({
      // The MP4 for a video — its size and CRC are the MP4's (docs/VIDEO.md).
      key: downloadKeyOf(photo),
      name: names[index]!,
      size: photo.sizeBytes ?? 0,
      crc32: photo.crc32,
    })),
    exp: Math.floor(Date.now() / 1000) + MANIFEST_TTL_SECONDS,
  };

  // One DOWNLOAD event for the archive, not one per photo — the owner's feed
  // should read "stáhl 40 fotek", not scroll for a page.
  await prisma.activityEvent.create({
    data: { galleryId: access.shareLink.galleryId, type: "DOWNLOAD" },
  });
  if (photoIds.length > 0 && anonKey)
    await recordPhotoDownloads(access.shareLink.galleryId, anonKey, photos);

  trackServerEvent({
    name: "gallery-download",
    data: { photos: photos.length, partial: photoIds.length > 0 },
    request,
  });

  return NextResponse.json({
    url: workerUrl,
    manifest: await signManifest(manifest, secret),
    count: photos.length,
  });
}

/**
 * Which photos guests want to keep (`photos_top`): one PHOTO_DOWNLOAD per photo
 * of a picked selection, once per guest — a known viewer only, so repeating the
 * download or calling the route without the gallery's cookie adds nothing.
 * Not in the feed (src/lib/feed.ts reads only its own types); a viewer who
 * opted out leaves no trace, as with every other event.
 */
async function recordPhotoDownloads(
  galleryId: string,
  anonKey: string,
  photos: readonly { id: string }[],
) {
  const viewer = await prisma.viewer.findUnique({
    where: { galleryId_anonKey: { galleryId, anonKey } },
    select: { id: true, optedOut: true },
  });
  if (!viewer || viewer.optedOut) return;
  const already = new Set(
    (
      await prisma.activityEvent.findMany({
        where: {
          viewerId: viewer.id,
          type: "PHOTO_DOWNLOAD",
          photoId: { in: photos.map((photo) => photo.id) },
        },
        select: { photoId: true },
      })
    ).map((row) => row.photoId),
  );
  await prisma.activityEvent.createMany({
    data: photos
      .filter((photo) => !already.has(photo.id))
      .map((photo) => ({
        galleryId,
        photoId: photo.id,
        viewerId: viewer.id,
        type: "PHOTO_DOWNLOAD" as const,
      })),
  });
}

/** ASCII-safe: Content-Disposition filenames travel badly with diacritics. */
function archiveNameFor(title: string, count: number, partial: boolean): string {
  const slug =
    title
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase()
      .slice(0, 60) || "galerie";
  return partial ? `${slug}-vyber-${count}.zip` : `${slug}.zip`;
}
