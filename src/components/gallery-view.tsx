"use client";

import type { Face } from "@/lib/social-video/faces";
import type { Focus } from "@/lib/social-video/focus";
import dynamic from "next/dynamic";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import Image from "next/image";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  memo,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  QueryClient,
  QueryClientProvider,
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import {
  dismissNamePrompt,
  getOptOutServerSnapshot,
  getOptOutSnapshot,
  getViewerId,
  getViewerName,
  hasAnsweredNamePrompt,
  optOut,
  peekViewerId,
  setViewerName,
  subscribeOptOut,
} from "@/lib/viewer-id";
import { PresenceStrip } from "@/components/presence-strip";
import {
  clearSelection,
  EMPTY_SELECTION,
  isAllSelected,
  selectAll,
  selectedInOrder,
  selectRange,
  toggleOne,
} from "@/lib/selection";
import imageLoader from "@/lib/image-loader";
import { DEVICE_SIZES, QUALITY, fullWidthSrcSet } from "@/lib/image-sizes";
import { connectionSignals, isSlowConnection, slowLightboxSizes } from "@/lib/slow-connection";
import { placeholderStyle } from "@/lib/placeholder";
import { blurStyle, blurStyleOf, thumbhashDataUrl } from "@/lib/thumbhash";
import { createScreenGate, rowMayFetch, type ScreenGate } from "@/lib/screen-gate";
import { GRID_GAP, justifyRows, type JustifiedRow } from "@/lib/justified-layout";
import {
  buildGridEntries,
  buildGridNavigation,
  gridEntryKey,
  groupByChapter,
  photoInAdjacentRow,
  type GridEntry,
} from "@/lib/gallery-grid";
import { PROMO_ASPECT, type GalleryPromo } from "@/lib/promo-card";
import type { PhotoOrder } from "@/lib/photo-order";
import type { GalleryChapter, TimelinePosition } from "@/lib/gallery-chapters";
import { PromoTile } from "@/components/promo-tile";
import { ChapterBar, ChapterHeaderRow, edgeMask, useSideScroll } from "@/components/chapter-nav";
import { GalleryHighlights } from "@/components/gallery-highlights";
import type { GalleryHighlight } from "@/lib/gallery-highlights";
import { photoParam, withPhotoParam } from "@/lib/photo-link";
import {
  clampPan,
  clampScale,
  distance,
  DOUBLE_TAP_SCALE,
  isZoomed,
  midpoint,
  type Point,
  zoomAround,
} from "@/lib/zoom-pan";
import { srcFor } from "@/lib/image-src";
import { useFocusTrap } from "@/lib/use-focus-trap";
import { useScrollLock } from "@/lib/use-scroll-lock";
import { NameSheet, Sheet, SHEET_PRIMARY, SHEET_SECONDARY } from "@/components/name-sheet";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { SiteFooterIdentity } from "@/components/site-footer-identity";
import { ViewerTransferPanel } from "@/components/viewer-transfer-panel";

const Slideshow = dynamic(() =>
  import("@/components/slideshow").then((module) => module.Slideshow),
);
const GuestUploader = dynamic(
  () => import("@/components/guest-uploader").then((module) => module.GuestUploader),
  { ssr: false },
);
const OfflineIconButton = dynamic(() =>
  import("@/components/offline-toggle").then((module) => module.OfflineIconButton),
);
import { Button, buttonClasses } from "@/components/ui/button";
import { IconButton, IconButtonLink, NavButton } from "@/components/ui/icon-button";
import { PhotographerCredit } from "@/components/photographer-credit";
import {
  CameraIcon,
  CheckCircleIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  DownloadIcon,
  HeartIcon,
  MinusIcon,
  PlayIcon,
  PlusIcon,
  PencilIcon,
  PrinterIcon,
  ProjectorIcon,
  ShareIcon,
} from "@/components/ui/icons";
import { useCorrections } from "@/components/corrections/use-corrections";
import { correctionDraftKey } from "@/components/corrections/corrections-helpers";
import {
  CorrectionBadge,
  CorrectionMarkers,
  CorrectionsBar,
  CorrectionsExpired,
  CorrectionsPanel,
  CorrectionsPinSheet,
} from "@/components/corrections/corrections-ui";
import type { SignedImageGrant } from "@/lib/image-signing";
import type { GalleryArchive, LinkedPhoto } from "@/lib/shared-gallery";
import {
  formatDuration,
  mediaCounts,
  videoSrc,
  type FeaturedFilm,
  type GalleryVideo,
} from "@/lib/video";
import { FeaturedFilmCard, FilmDialog } from "@/components/featured-film";
import { formatBytes } from "@/lib/offline";
import {
  REACTION_EMOJI,
  REACTION_KINDS,
  totalReactions,
  useReactionLabels,
  type PhotoReactionState,
  type ReactionKind,
} from "@/lib/reactions-shared";
import { MAX_PRINT_QUANTITY, clampPrintQuantity } from "@/lib/print-selections-shared";
import { PrintQueue, type PrintSendOutcome } from "@/lib/print-queue";

/**
 * Undoes an optimistic write when the server refuses it.
 *
 * Every mark a viewer makes — heart, reaction, print quantity — is applied to
 * the UI before the request is sent, because a wedding gallery is browsed by
 * the hundred and a spinner per tap would be unusable. The cost of that is
 * that a refusal has to be walked back, or the viewer keeps marking photos
 * into a void: an expired link, a revoked one, or a link whose owner turned
 * reactions off answers 403, and sixty red hearts then reach nobody.
 */
type Revert = () => void;

/** Distance a touch must travel before it counts as a swipe, not a tap. */
const SWIPE_THRESHOLD_PX = 50;

/** Beyond this the gesture is a scroll, not a horizontal swipe. */
const SWIPE_MAX_VERTICAL_PX = 80;

/** Long press to enter selection mode on touch. Matches the platform feel. */
const LONG_PRESS_MS = 450;

export interface GalleryPhoto {
  id: string;
  objectKey: string;
  /** Browser-made 512 px WebP, when the uploading device could produce one. */
  thumbObjectKey: string | null;
  /** Set on the photographer's videos (docs/VIDEO.md); `objectKey` is then
   * the poster, which is all the grid ever needs. */
  video: GalleryVideo | null;
  fileName: string;
  width: number | null;
  height: number | null;
  placeholder: string | null;
  /** The blurred photo drawn before it arrives (src/lib/thumbhash.ts); null on
   * the pages a deep link passes over. */
  thumbhash: string | null;
  favoriteCount: number;
  /** A guest photo's volunteered credit; null for the photographer's own. */
  uploaderName: string | null;
  /** Its key in the gallery's order (src/lib/photo-order.ts) — capture time
   * or file name — which is what chapters start at (docs/CHAPTERS.md). */
  orderKey: string;
  /** The face boxes the projection's camera frames by
   * (src/lib/projection-camera.ts); null when they were never searched. */
  faces: Face[] | null;
  /** The sharp part it aims at without a face to frame (docs/SOCIAL-VIDEO.md §5). */
  focus: Focus | null;
}

export interface GalleryViewer {
  id: string;
  displayName: string;
}

/** Heartbeat cadence while the tab is visible; also keeps Supabase awake. */
const HEARTBEAT_MS = 5 * 60 * 1000;

/**
 * Target row height a justified row aims for before being scaled to fill the
 * container width exactly (src/lib/justified-layout.ts) — scaled down on a
 * narrow container so a two-column phone grid gets Google-Photos-sized
 * tiles instead of the desktop target stretched over a much smaller width,
 * which would need every tile far taller than the phone's own screen is wide.
 */
function targetRowHeight(containerWidth: number): number {
  if (containerWidth < 500) return 120;
  if (containerWidth < 900) return 160;
  return 220;
}

/**
 * On a phone, a fixed 2-column grid (Google/Apple Photos' own pattern) reads
 * calmer than an adaptive row that lands on 3+ narrow tiles depending on
 * each photo's aspect ratio. Wider containers keep the adaptive row count —
 * more columns there is the point, not a bug.
 */
function itemsPerRow(containerWidth: number): number | undefined {
  return containerWidth < 640 ? 2 : undefined;
}

/**
 * Horizontal gutter for the page's text chrome — header, selection toolbar,
 * footer. The grid gets no gutter of its own: it runs edge to edge on a
 * phone and keeps only the container's 4 px above `sm`, so text would
 * otherwise sit against the screen edge. `sm:px-3` lands on the same 16 px
 * as the phone once the container's own 4 px is added.
 */
const GUTTER = "px-4 sm:px-3";

/**
 * Above this, "Stáhnout vše" asks before it starts.
 *
 * A delivered wedding is 6-8 GB. Starting that on a phone's data plan is a
 * mistake nobody can take back once the bytes are moving, and the button alone
 * — even with the size on it — reads as "one tap and you have your photos".
 * Below the threshold the link stays a plain link: a 200 MB gallery does not
 * need a conversation.
 */
const LARGE_ARCHIVE_BYTES = 1024 ** 3;

/** Photos uploaded before dimensions were captured fall back to 3:2. */
const FALLBACK_ASPECT = 1.5;

function aspectOf(photo: GalleryPhoto): number {
  if (!photo.width || !photo.height) return FALLBACK_ASPECT;
  return photo.width / photo.height;
}

/** A promo tile packs as a landscape frame; a photo packs as itself. Chapter
 * headers never reach the justified layout — they are rows of their own. */
function entryAspect(entry: GridEntry<GalleryPhoto>): number {
  return entry.kind === "photo" ? aspectOf(entry.photo) : PROMO_ASPECT;
}

const photoIdOf = (photo: GalleryPhoto) => photo.id;
const timelineOf = (photo: GalleryPhoto) => ({ key: photo.orderKey, id: photo.id });

/** A chapter header's row height (docs/CHAPTERS.md): room above the title so a
 * new chapter reads as a break in the day, not as a caption on the row above. */
function chapterRowHeight(containerWidth: number): number {
  return containerWidth < 640 ? 88 : 120;
}

/**
 * Briefly rings a grid tile — where a highlight's jump landed. An outline, not
 * a shadow: it is painted over the photo, which fills the tile edge to edge.
 */
function flashTile(el: HTMLElement) {
  if (typeof el.animate !== "function") return;
  const ring = "var(--color-brand-primary)";
  el.animate(
    [
      { outline: `4px solid ${ring}`, outlineOffset: "-4px" },
      { outline: `4px solid ${ring}`, outlineOffset: "-4px", offset: 0.6 },
      { outline: "4px solid transparent", outlineOffset: "-4px" },
    ],
    { duration: 2000, easing: "ease-out" },
  );
}

/**
 * Swaps the URL's hash in place — no history entry, no `hashchange`.
 *
 * `null` state, as Next documents for the native History API: Next's patched
 * `replaceState` then carries its own router state over and syncs the router
 * to the new URL. Passing `history.state` through (it already holds Next's
 * marker) skips that sync, and the next router commit — a `router.refresh()`
 * from the locale switcher — would put the old hash back.
 */
function replaceHash(hash: string) {
  if (window.location.hash === hash) return;
  const { pathname, search } = window.location;
  replaceUrl(`${pathname}${search}${hash}`);
}

/** Swaps the whole URL in place, with the same `null` state as `replaceHash`. */
function replaceUrl(url: string) {
  window.history.replaceState(null, "", url);
}

/** Height of the sticky chapter bar — also the virtualizer's scroll padding,
 * so a jump lands a header just under the bar instead of behind it. */
const CHAPTER_BAR_HEIGHT = 56;

/**
 * A pause on a lightbox photo (docs/GALLERY-LOADING.md): how long a hurrying
 * viewer (one who moved on before the photo they left had loaded) stays on a
 * photo before its full size is fetched. A click a second — looking for one
 * photo — never pauses: it is shown thumbnails, and the link stays free for
 * them instead of carrying full sizes nobody stops to look at. Clearly over a
 * second, or a click every second lands just after each pause and starts
 * every full size anyway.
 */
const LIGHTBOX_PAUSE_MS = 1500;

/** How long a loaded photo stays on screen before the next one is warmed. A
 * hurrying viewer never gets here (their photo has not loaded), so this only
 * keeps a single glance from starting a download. */
const LIGHTBOX_WARM_MS = 250;

/** Appends the signed access grant (docs/PLAN.md §4.1) to an object key, if
 * one was minted — the loader parses it back off (src/lib/image-loader.ts).
 * Without a grant this is the object key untouched, today's behaviour. */
/** The longest a tile on screen holds back the rows below and around it, from
 * the moment its own image was asked for, while that image neither loads nor
 * fails (a stalled request): after this, they load anyway. ponytail: one fixed
 * bound; a row on a link slower than 3G can take longer to arrive, and then
 * shares the link with the next row for its last seconds. */
const SCREEN_WAIT_MS = 15_000;

/** Movement under this is still a tap, not a drag — fingers are never still. */
const TAP_SLOP_PX = 8;

/** Two taps inside this window are a double tap. Also how long a single tap
 * waits before acting, since it cannot know yet that it is single. */
const DOUBLE_TAP_MS = 260;

/** Two taps further apart than this are two separate taps, not a double tap —
 * a thumb lands in a slightly different place each time. */
const DOUBLE_TAP_SLOP_PX = 40;

/** How far a downward drag must travel before letting go closes the photo. */
const DISMISS_THRESHOLD_PX = 110;

/** Drag-to-dismiss fades as it goes; this is the travel that reaches
 * transparent, so the gesture reads as "throwing the photo away". */
const DISMISS_FADE_PX = 400;

interface LightboxGestures {
  /** Puts the photo back to fitted; called when the photo itself changes. */
  reset: () => void;
  handlers: {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
  };
}

/**
 * Every gesture the open photo answers to, in one place: pinch and double-tap
 * to zoom, drag to pan while zoomed, swipe sideways for the next photo, swipe
 * down to close, and a plain tap to get the chrome out of the way.
 *
 * They share a handler because they are told apart by the same few numbers —
 * how many fingers, how far, which way, how long. Pointer events rather than
 * touch events, so a mouse gets the same behaviour for free, with
 * `touch-action: none` on the surface so the browser's own pan and zoom don't
 * race this one.
 *
 * The transform is written straight to `frameRef.current.style` instead of
 * through state: a pinch produces pointer events far faster than React can
 * re-render, and a photo that lags the fingers by a frame feels broken.
 * Changing photo calls `reset` rather than remounting the component — see
 * `LightboxPhoto`, where the remount was itself a source of flicker.
 */
function useLightboxGestures(
  frameRef: RefObject<HTMLElement | null>,
  aspect: number,
  onSwipe: (delta: 1 | -1) => void,
  onDismiss: () => void,
  onTap: () => void,
  onZoomChange: (zoomed: boolean) => void,
): LightboxGestures {
  const scale = useRef(1);
  const pan = useRef<Point>({ x: 0, y: 0 });
  const rect = useRef({ left: 0, top: 0, width: 0, height: 0 });
  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef<{
    kind: "drag" | "pan" | "pinch";
    startPan: Point;
    startScale: number;
    startPoint: Point;
    startDistance: number;
    focus: Point;
    moved: boolean;
  } | null>(null);
  const lastTap = useRef<{ at: number; point: Point } | null>(null);
  const tapTimer = useRef<number | null>(null);

  const paint = useCallback(
    (nextScale: number, nextPan: Point, dismiss: number, animated: boolean) => {
      const wasZoomed = isZoomed(scale.current);
      scale.current = nextScale;
      pan.current = nextPan;

      const frame = frameRef.current;
      if (frame) {
        frame.style.transition = animated ? "transform 200ms, opacity 200ms" : "none";
        frame.style.transform = `translate3d(${nextPan.x}px, ${
          nextPan.y + dismiss
        }px, 0) scale(${nextScale})`;
        // A drag-to-dismiss fades as it travels, so letting go halfway reads
        // as a decision rather than an accident.
        frame.style.opacity = String(Math.max(0.2, 1 - dismiss / DISMISS_FADE_PX));
      }

      if (isZoomed(nextScale) !== wasZoomed) onZoomChange(isZoomed(nextScale));
    },
    [frameRef, onZoomChange],
  );

  const cancelTapTimer = useCallback(() => {
    if (tapTimer.current === null) return;
    clearTimeout(tapTimer.current);
    tapTimer.current = null;
  }, []);

  useEffect(() => cancelTapTimer, [cancelTapTimer]);

  /** Client coordinates as an offset from the frame's centre, which is where
   * the CSS transform is anchored. */
  const toCentre = useCallback(
    (point: Point): Point => ({
      x: point.x - (rect.current.left + rect.current.width / 2),
      y: point.y - (rect.current.top + rect.current.height / 2),
    }),
    [],
  );

  const size = useCallback(() => ({ width: rect.current.width, height: rect.current.height }), []);

  const toggleZoom = useCallback(
    (focus: Point) => {
      if (isZoomed(scale.current)) {
        paint(1, { x: 0, y: 0 }, 0, true);
        return;
      }
      const next = DOUBLE_TAP_SCALE;
      paint(
        next,
        clampPan(zoomAround(focus, { x: 0, y: 0 }, 1, next), size(), aspect, next),
        0,
        true,
      );
    },
    [aspect, paint, size],
  );

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    // Measured per gesture rather than cached: the frame is the viewport here,
    // and the viewport changes when a phone's browser bar slides away.
    const box = event.currentTarget.getBoundingClientRect();
    rect.current = { left: box.left, top: box.top, width: box.width, height: box.height };
    event.currentTarget.setPointerCapture(event.pointerId);

    const point = { x: event.clientX, y: event.clientY };
    pointers.current.set(event.pointerId, point);

    const active = [...pointers.current.values()];
    const [first, second] = active;
    if (active.length >= 2 && first && second) {
      const between = midpoint(first, second);
      gesture.current = {
        kind: "pinch",
        startPan: pan.current,
        startScale: scale.current,
        startPoint: point,
        startDistance: distance(first, second),
        focus: {
          x: between.x - (box.left + box.width / 2),
          y: between.y - (box.top + box.height / 2),
        },
        moved: true,
      };
      return;
    }

    gesture.current = {
      kind: isZoomed(scale.current) ? "pan" : "drag",
      startPan: pan.current,
      startScale: scale.current,
      startPoint: point,
      startDistance: 0,
      focus: { x: 0, y: 0 },
      moved: false,
    };
  }, []);

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (!pointers.current.has(event.pointerId)) return;
      const point = { x: event.clientX, y: event.clientY };
      pointers.current.set(event.pointerId, point);

      const current = gesture.current;
      if (!current) return;

      if (current.kind === "pinch") {
        const [first, second] = [...pointers.current.values()];
        if (!first || !second || current.startDistance <= 0) return;
        const next = clampScale(
          current.startScale * (distance(first, second) / current.startDistance),
        );
        paint(
          next,
          clampPan(
            zoomAround(current.focus, current.startPan, current.startScale, next),
            size(),
            aspect,
            next,
          ),
          0,
          false,
        );
        return;
      }

      const dx = point.x - current.startPoint.x;
      const dy = point.y - current.startPoint.y;
      if (Math.abs(dx) > TAP_SLOP_PX || Math.abs(dy) > TAP_SLOP_PX) current.moved = true;

      if (current.kind === "pan") {
        paint(
          current.startScale,
          clampPan(
            { x: current.startPan.x + dx, y: current.startPan.y + dy },
            size(),
            aspect,
            current.startScale,
          ),
          0,
          false,
        );
        return;
      }

      // Only a downward, mostly-vertical drag is a dismissal; a sideways one is
      // on its way to being the next photo and must not drag anything.
      const dismissing = dy > 0 && Math.abs(dy) > Math.abs(dx);
      paint(current.startScale, current.startPan, dismissing ? dy : 0, false);
    },
    [aspect, paint, size],
  );

  const endGesture = useCallback(
    (event: ReactPointerEvent<HTMLElement>, cancelled: boolean) => {
      const known = pointers.current.delete(event.pointerId);
      const current = gesture.current;
      if (!known || !current) return;

      if (current.kind === "pinch") {
        // Down to one finger: re-anchor on it so it pans from where the photo
        // actually is, rather than scaling against a distance that no longer
        // has two pointers behind it.
        const remaining = [...pointers.current.values()][0];
        gesture.current = remaining
          ? {
              kind: "pan",
              startPan: pan.current,
              startScale: scale.current,
              startPoint: remaining,
              startDistance: 0,
              focus: { x: 0, y: 0 },
              moved: true,
            }
          : null;
        // A pinch that ends barely zoomed means "back to the whole photo".
        if (!remaining && !isZoomed(scale.current)) paint(1, { x: 0, y: 0 }, 0, true);
        return;
      }

      gesture.current = null;

      // A pan that went anywhere is simply finished. One that didn't is a tap
      // on a zoomed-in photo, and still has to reach the tap handling below —
      // otherwise a photo, once zoomed, could never be zoomed back out.
      if (current.kind === "pan" && current.moved) return;

      // Whatever a drag did to the transform, put it back; only the decision
      // below depends on how far it travelled.
      if (current.kind === "drag") paint(current.startScale, current.startPan, 0, true);
      if (cancelled) return;

      const point = { x: event.clientX, y: event.clientY };
      const dx = point.x - current.startPoint.x;
      const dy = point.y - current.startPoint.y;

      if (current.kind === "drag") {
        if (dy > DISMISS_THRESHOLD_PX && Math.abs(dy) > Math.abs(dx)) {
          onDismiss();
          return;
        }
        if (Math.abs(dx) >= SWIPE_THRESHOLD_PX && Math.abs(dy) <= SWIPE_MAX_VERTICAL_PX) {
          onSwipe(dx < 0 ? 1 : -1);
          return;
        }
      }
      if (current.moved) return;

      // A tap. It cannot yet know whether it is the first of two, so the
      // single-tap action waits out the double-tap window.
      const now = performance.now();
      const previous = lastTap.current;
      cancelTapTimer();
      if (
        previous &&
        now - previous.at < DOUBLE_TAP_MS &&
        distance(point, previous.point) < DOUBLE_TAP_SLOP_PX
      ) {
        lastTap.current = null;
        toggleZoom(toCentre(point));
        return;
      }

      lastTap.current = { at: now, point };
      tapTimer.current = window.setTimeout(() => {
        tapTimer.current = null;
        onTap();
      }, DOUBLE_TAP_MS);
    },
    [cancelTapTimer, onDismiss, onSwipe, onTap, paint, toCentre, toggleZoom],
  );

  /**
   * Back to the fitted photo, without going through `paint`: this runs when
   * the photo changes, and the parent has already put its own zoom flag back.
   * Writing the DOM and the refs directly keeps it out of React's hands
   * entirely, which is what lets the images survive a photo change instead of
   * being remounted.
   */
  const reset = useCallback(() => {
    scale.current = 1;
    pan.current = { x: 0, y: 0 };
    gesture.current = null;
    lastTap.current = null;
    pointers.current.clear();
    cancelTapTimer();

    const frame = frameRef.current;
    if (!frame) return;
    frame.style.transition = "none";
    frame.style.transform = "";
    frame.style.opacity = "";
  }, [cancelTapTimer, frameRef]);

  const onPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => endGesture(event, false),
    [endGesture],
  );
  const onPointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => endGesture(event, true),
    [endGesture],
  );

  return { reset, handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel } };
}

/** The object key an image `src` names (without a signed grant's query). */
function keyOf(src: string): string {
  return src.split("?")[0]!;
}

/** The element has drawn the image for `src` — not one it held before. */
function drew(img: HTMLImageElement, src: string): boolean {
  return img.complete && img.naturalWidth > 0 && img.currentSrc.includes(keyOf(src));
}

/**
 * An image's URL when it does not depend on the width asked for (a thumbnail
 * served straight from the bucket), else null. Only then is a preload — or a
 * guess made without the tile's width — exactly the request the lightbox makes.
 */
function widthFreeUrl(src: string): string | null {
  const url = imageLoader({ src, width: DEVICE_SIZES[0] });
  return url === imageLoader({ src, width: DEVICE_SIZES.at(-1)! }) ? url : null;
}

/**
 * A photo's link, drawn by the server before the page can open its lightbox
 * (docs/GALLERY-LOADING.md): the lightbox's black frame with the photo
 * blurred over its colour where it will be, and the very images the lightbox is about to ask
 * for — the full size at the lightbox's own `sizes` and, when it is served
 * untransformed, the grid thumbnail — so both are already downloading, at high
 * priority, while the page's script is. Nothing here can be used; the real
 * lightbox replaces it a frame after hydrating, over the same pixels.
 *
 * A film draws only the frame: its lightbox poster is fetched at a width of
 * its own, and guessing it here would be a second billed variant.
 */
function LinkedPhotoPlaceholder({
  photo,
  imageGrant,
}: {
  photo: LinkedPhoto;
  imageGrant: SignedImageGrant | null;
}) {
  const aspect = photo.width && photo.height ? photo.width / photo.height : 1.5;
  const thumb = photo.thumbObjectKey ? srcFor(photo.thumbObjectKey, imageGrant) : null;
  // The lightbox draws the thumbnail at the tile's width, which the server
  // cannot know. Only a thumbnail whose URL ignores the width (served straight
  // from the bucket) is the same request whatever `sizes` says.
  const thumbAnyWidth = thumb !== null && widthFreeUrl(thumb) !== null;
  return (
    <div aria-hidden className="fixed inset-0 z-50 bg-black">
      <div className="absolute inset-0 flex items-center justify-center">
        <div
          style={{
            width: `min(100%, calc(100dvh * ${aspect}))`,
            aspectRatio: aspect,
            ...blurStyleOf(photo.blurDataUrl, placeholderStyle(photo.placeholder)),
          }}
        />
      </div>
      {thumbAnyWidth && (
        <Image
          alt=""
          src={thumb}
          fill
          sizes="100vw"
          loading="eager"
          fetchPriority="high"
          className="object-contain"
        />
      )}
      {!photo.isVideo && (
        <Image
          alt=""
          src={srcFor(photo.objectKey, imageGrant)}
          fill
          sizes="100vw"
          loading="eager"
          fetchPriority="high"
          className="object-contain"
        />
      )}
    </div>
  );
}

interface LightboxPhotoProps {
  photo: GalleryPhoto;
  src: string;
  /** The grid thumbnail to hold the frame until the full size arrives. */
  preview: { src: string; sizes: string } | null;
  /** The full size's `sizes`: the screen, or less on a slow connection. */
  sizes: string;
  /** The viewer is hurrying past photos: the full size waits for a pause. */
  settle: boolean;
  /** The photo whose full size last drew (the parent's `loadedPhotoId`). */
  loadedId: string | null;
  selected: boolean;
  /** The full size of `photoId` has drawn — not always the photo on screen:
   * while the viewer races past photos, the full size follows only once they
   * pause. */
  onLoad: (photoId: string) => void;
  /** The full size of `photoId` failed (the retry script may still bring it back). */
  onError: (photoId: string) => void;
  onSwipe: (delta: 1 | -1) => void;
  onDismiss: () => void;
  onTap: () => void;
  onZoomChange: (zoomed: boolean) => void;
  /** Drawn over the photo inside the zoomed frame — the corrections' spots. */
  overlay?: ReactNode;
}

/**
 * The photo itself inside the lightbox, and every gesture aimed at it.
 *
 * Deliberately *not* keyed by photo id in the parent, and deliberately never
 * hiding the full-size image while it loads. Both are flicker: a remount
 * throws the `<img>` away, so the next photo has nothing to show until its
 * own first paint, and an image held at `opacity-0` until `onLoad` is a black
 * screen for exactly as long as the decode takes. Reusing the element means
 * the browser holds the previous photo's pixels until the next one is ready
 * to replace them — which is what every native photo viewer does, and the
 * only way through a swipe without a gap.
 */
function LightboxPhoto({
  photo,
  src,
  preview,
  sizes,
  settle,
  loadedId,
  selected,
  onLoad,
  onError,
  onSwipe,
  onDismiss,
  onTap,
  onZoomChange,
  overlay,
}: LightboxPhotoProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const { reset, handlers } = useLightboxGestures(
    frameRef,
    aspectOf(photo),
    onSwipe,
    onDismiss,
    onTap,
    onZoomChange,
  );

  // The zoom belongs to the photo that was zoomed, so it goes back to fitted
  // when a different one arrives. `move` and `openPhoto` in the parent have
  // already put the zoom flag back; this is the transform itself.
  useEffect(() => {
    reset();
  }, [photo.id, reset]);

  // While the viewer hurries past photos, the full size follows only once they
  // pause on one (LIGHTBOX_PAUSE_MS). Clicked through ten in a second — on
  // purpose or not — the counter and the thumbnail move with every click, but
  // only the photo they stop on is downloaded at full size
  // (docs/GALLERY-LOADING.md): ten 0.5–1.5 MB images in flight at once made
  // each step slower than the last. An ordinary step — the photo left had
  // loaded, the next is likely warm — follows at once, and so does a change of
  // width for the same photo (zoom, slow mode).
  const [shown, setShown] = useState({ id: photo.id, src, sizes });
  // Loaded, as far as this frame goes, only if the element is on this photo:
  // while settling it still holds another one, whatever was loaded for this.
  const drawnHere = loadedId === photo.id && shown.id === photo.id;
  // Not for a photo whose full size has already drawn (back to the one just
  // left): it is in the cache, there is nothing to spare the link from.
  const hold = settle && loadedId !== photo.id;
  useEffect(() => {
    if (shown.id === photo.id && shown.src === src && shown.sizes === sizes) return;
    const timer = setTimeout(
      () => setShown({ id: photo.id, src, sizes }),
      shown.id !== photo.id && hold ? LIGHTBOX_PAUSE_MS : 0,
    );
    return () => clearTimeout(timer);
  }, [photo.id, src, sizes, hold, shown]);

  // While the viewer hurries, the full-size element can still be on a photo
  // they have already left, its full size half downloaded; kept there, it
  // would go on arriving and take the link from the thumbnails the next clicks
  // draw. Unless its pixels are what holds the frame (it drew), it moves
  // straight on to the new photo's thumbnail — Chromium and Firefox drop a
  // load no element wants any more (WebKit lets it finish) — and to the full
  // size once the viewer pauses. Only to a real thumbnail: a photo without one
  // has the same `src` for its tile and its full size, only `sizes` differs,
  // and next/image reports a load only when `src` changes — the full size
  // would draw unreported, under its own tile stretched over it. With no tile
  // width yet (no preview at all), the element stays where it is, as before.
  const standIn =
    hold && shown.id !== photo.id && loadedId !== shown.id && preview && preview.src !== src;
  const full = standIn ? preview : shown;

  // The held-frame swap above stays silent on purpose — a spinner on every
  // swipe would fight the "no flicker" design. But past ~1.2s the still-shown
  // photo stops reading as "instant" and starts reading as "stuck", so a
  // slow-only indicator earns its place: it never appears on a normal
  // connection, only once a fetch is actually running long — counted from the
  // full size's request, not from the click: a hurrying viewer's waits for
  // the pause first. Keyed by photo id rather than a plain boolean so the flag
  // clears on its own once a new photo arrives, with no synchronous reset
  // inside the effect.
  const [staleFor, setStaleFor] = useState<string | null>(null);
  const requested = shown.id === photo.id;
  useEffect(() => {
    if (drawnHere || !requested) return;
    const timer = setTimeout(() => setStaleFor(photo.id), 1200);
    return () => clearTimeout(timer);
  }, [photo.id, drawnHere, requested]);
  const showStale = staleFor === photo.id && !drawnHere;

  // Which photo's thumbnail has drawn. Browsing faster than full sizes arrive
  // (a click a second, looking for one photo) used to leave the previous
  // photo's pixels on screen while the counter moved on — photo after photo
  // that seemed not to change. Once the new photo's thumbnail has pixels it
  // goes on top of those, on black so the old photo cannot show around a
  // different shape; until then the old pixels stay, never a black gap.
  const [previewShown, setPreviewShown] = useState<string | null>(null);
  const previewOnTop = previewShown === photo.id;

  // Until this frame has drawn anything at all — opened from a link, or on a
  // tile whose thumbnail never arrived — the photo blurred stands where it
  // will be, instead of black (src/lib/thumbhash.ts). Only then: from the
  // first pixels on, the frame holds the previous photo as before, and a
  // step never shows a blur.
  const [painted, setPainted] = useState(false);
  const blur = painted ? null : thumbhashDataUrl(photo.thumbhash);

  return (
    <div
      // `touch-none` hands every gesture in here to the handlers above: the
      // browser's own pan and zoom would otherwise fight them for the same
      // fingers.
      // `isolate`: the thumbnail raised over the previous photo (z-10) stays
      // inside the photo's own layer, under the dialog's arrows and bars.
      className="relative isolate h-full w-full touch-none bg-black select-none"
      onClick={(event) => event.stopPropagation()}
      {...handlers}
    >
      <div ref={frameRef} className="absolute inset-0">
        {blur && (
          // An SVG rather than a background: it letterboxes at the photo's
          // exact shape, where the hash keeps only an approximate one.
          <svg
            aria-hidden
            viewBox={`0 0 ${photo.width ?? 3} ${photo.height ?? 2}`}
            preserveAspectRatio="xMidYMid meet"
            className={`absolute inset-0 h-full w-full ${selected ? "scale-[0.93]" : ""}`}
          >
            <image
              href={blur}
              width={photo.width ?? 3}
              height={photo.height ?? 2}
              preserveAspectRatio="none"
            />
          </svg>
        )}
        {/* The thumbnail the viewer just tapped, at the exact size the grid
            rendered it — already in the browser's cache, so it paints
            immediately and the full-size photo resolves on top of it. It only
            shows through on the very first open, when the image above it has
            no pixels yet; from then on that one holds the previous photo. It
            is unmounted only once the full size is opaque over it, never
            while anything is still fading. */}
        {preview && !drawnHere && (
          <Image
            alt=""
            src={preview.src}
            fill
            sizes={preview.sizes}
            // `fill` images lazy-load by default; this one exists precisely to
            // be on screen in the frame the lightbox opens in.
            loading="eager"
            fetchPriority="high"
            // Only when the image that drew is this photo's thumbnail: next/image
            // reports after decoding, by which time a fast click may have
            // moved the element on to the next one.
            onLoad={(event) => {
              setPainted(true);
              if (drew(event.currentTarget, preview.src)) setPreviewShown(photo.id);
            }}
            className={`object-contain ${selected ? "scale-[0.93]" : ""} ${
              previewOnTop ? "z-10 bg-black" : ""
            }`}
          />
        )}
        <Image
          // The dialog itself is labelled with the photo's position; repeating
          // a file name here would only make a screen reader say "DSC_1234.jpg".
          alt=""
          src={full.src}
          fill
          sizes={full.sizes}
          // Reported for the photo whose pixels these are — not whichever
          // photo is current by the time next/image has decoded them, and not
          // the thumbnail standing in while the viewer hurries.
          onLoad={(event) => {
            setPainted(true);
            if (drew(event.currentTarget, shown.src)) onLoad(shown.id);
          }}
          onError={(event) => {
            if (event.currentTarget.currentSrc.includes(keyOf(shown.src))) onError(shown.id);
          }}
          // No fade, and never hidden: an image that is transparent until it
          // loads guarantees a black gap, and one that fades in over 200 ms
          // guarantees a visible one. An `<img>` shows nothing until it has
          // pixels and keeps its old ones until the new arrive, which is the
          // behaviour wanted here — the thumbnail below covers the first case
          // and the previous photo covers every case after it.
          className={`object-contain transition-transform duration-200 ${
            selected ? "scale-[0.93]" : ""
          }`}
          // The one image the viewer is waiting for: ahead of any grid tile
          // still loading behind the dialog and of the neighbours being warmed.
          // (`priority` would only add a preload for an image already in the
          // document, at Low.)
          loading="eager"
          fetchPriority="high"
        />
        {overlay && (
          // Scaled with the photo when it is picked, so a spot lands — and is
          // drawn — where the finger is.
          <div className={`absolute inset-0 z-20 ${selected ? "scale-[0.93]" : ""}`}>{overlay}</div>
        )}
      </div>
      {showStale && (
        <span
          aria-hidden
          className="pointer-events-none absolute right-4 bottom-4 z-20 flex size-8 items-center justify-center rounded-full bg-black/60"
        >
          <span className="motion-loop size-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
        </span>
      )}
      {selected && (
        // Inset ring rather than a border on the image: the image is
        // object-contain, so a border would frame the letterboxing, not the
        // photo.
        <span
          aria-hidden
          className="ring-brand-border/80 pointer-events-none absolute inset-4 z-20 ring-4 ring-inset"
        />
      )}
    </div>
  );
}

interface LightboxVideoProps {
  video: GalleryVideo;
  /** The share link's download switch — the native controls offer one too. */
  allowDownload: boolean;
  /** The poster at lightbox size — the row's `objectKey` through the loader. */
  poster: string;
  onSwipe: (delta: 1 | -1) => void;
}

/** Touches that start this close to the bottom of the video are on its scrubber. */
const VIDEO_CONTROLS_PX = 64;

/**
 * A video in the lightbox (docs/VIDEO.md): the browser's own `<video>` with its
 * native controls, streaming the MP4 straight from the bucket with HTTP Range.
 *
 * Keyed by photo id in the parent, unlike `LightboxPhoto`: leaving a video must
 * stop it, and unmounting is the one way that is certain on every engine. It
 * gets none of the photo's zoom and pan gestures — `touch-none` would swallow
 * the scrubber — only a passive horizontal swipe that never starts on the
 * controls. The box stops short of the top and bottom bars so the native
 * controls are never underneath them.
 *
 * Nothing plays by itself: swiping onto a film must not start it with the sound
 * on, and autoplay with sound is refused by Safari anyway. `preload="none"`
 * spends no bytes until the viewer asks; the poster stands in until then.
 */
function LightboxVideo({ video, allowDownload, poster, onSwipe }: LightboxVideoProps) {
  const t = useTranslations("gallery");
  const src = videoSrc(video.key);
  const videoRef = useRef<HTMLVideoElement>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const [started, setStarted] = useState(false);
  const [failed, setFailed] = useState(false);

  return (
    // Opaque like the photo's frame: the dialog's own backdrop is 90 % black,
    // and the gallery showing through around a film reads as a glitch.
    <div className="absolute inset-0 bg-black" onClick={(event) => event.stopPropagation()}>
      <div
        className="absolute inset-x-0 top-[calc(max(1rem,env(safe-area-inset-top))+3.75rem)] bottom-[calc(max(1rem,calc(env(safe-area-inset-bottom)+0.5rem))+4rem)] flex items-center justify-center px-2 sm:px-16"
        onTouchStart={(event) => {
          const touch = event.touches[0];
          const box = videoRef.current?.getBoundingClientRect();
          touchStart.current =
            touch && !(box && touch.clientY > box.bottom - VIDEO_CONTROLS_PX)
              ? { x: touch.clientX, y: touch.clientY }
              : null;
        }}
        onTouchEnd={(event) => {
          const start = touchStart.current;
          const touch = event.changedTouches[0];
          touchStart.current = null;
          if (!start || !touch) return;
          const dx = touch.clientX - start.x;
          const dy = touch.clientY - start.y;
          if (Math.abs(dx) > SWIPE_THRESHOLD_PX && Math.abs(dy) < SWIPE_MAX_VERTICAL_PX) {
            onSwipe(dx < 0 ? 1 : -1);
          }
        }}
      >
        {src && !failed ? (
          <>
            <video
              ref={videoRef}
              src={src}
              poster={poster}
              controls
              // Chrome's control bar has its own Download item; a link with
              // downloads off must not hand out the original there either.
              controlsList={allowDownload ? undefined : "nodownload"}
              onContextMenu={allowDownload ? undefined : (event) => event.preventDefault()}
              playsInline
              preload="none"
              onPlay={() => setStarted(true)}
              onError={() => setFailed(true)}
              className="max-h-full max-w-full bg-black"
            />
            {/* Desktop Chrome and Firefox draw no play button over a paused
              video, only a small one in the control bar; the poster then
              reads as a photo. One big button until the first play. */}
            {!started && (
              <button
                type="button"
                onClick={() => {
                  const element = videoRef.current;
                  if (!element) return;
                  // This button unmounts on play and focus would fall to the
                  // page; on the video, Space pauses it (the lightbox leaves a
                  // focused video its keys) instead of selecting the film.
                  element.focus({ preventScroll: true });
                  void element.play();
                }}
                aria-label={t("playVideo")}
                // The ring keeps it visible on a black poster (a fade-in frame).
                className="on-media absolute top-1/2 left-1/2 flex h-16 w-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white ring-2 ring-white/80 backdrop-blur-sm transition-colors hover:bg-black/70 active:bg-black/80"
              >
                <PlayIcon className="ms-1 h-8 w-8" />
              </button>
            )}
          </>
        ) : (
          <div className="flex max-h-full flex-col items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element -- already a loader URL */}
            <img alt="" src={poster} className="max-h-[70vh] max-w-full object-contain" />
            <p role="status" className="rounded-full bg-black/55 px-3 py-1.5 text-sm text-white">
              {t("videoUnavailable")}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

interface PhotosPage {
  /** The order the items' `orderKey`s are in — absent on the seeded first page. */
  order?: PhotoOrder;
  items: GalleryPhoto[];
  nextCursor: string | null;
  /** The gallery's confirmed total — first page only. */
  total?: number;
}

/**
 * One request to the photos route, `query` being a cursor and, for a jump, the
 * position to bring every page up to (docs/GALLERY-LOADING.md).
 */
async function fetchPhotos<T extends { order?: PhotoOrder }>(
  token: string,
  query: URLSearchParams,
  signal: AbortSignal | undefined,
  photoOrder: PhotoOrder,
): Promise<T> {
  const search = query.size > 0 ? `?${query}` : "";
  const response = await fetch(`/api/g/${encodeURIComponent(token)}/photos${search}`, { signal });
  const body = response.ok ? ((await response.json()) as T) : null;
  // The photographer switched the gallery's order while this page was open
  // (docs/PHOTO-ORDER.md): the loaded pages, the chapter starts and the
  // highlights all came in the old order, and splicing the new one onto them
  // misplaces every chapter header. Rare enough that starting over is right.
  if (response.status === 409 || (body?.order && body.order !== photoOrder)) {
    window.location.reload();
    // Pending until the reload lands: an error would be retried (another
    // request, another reload) and could flash an error state first.
    return new Promise<never>(() => {});
  }
  if (!body) throw new Error(`failed to fetch photos (${response.status})`);
  return body;
}

function fetchPhotosPage(
  token: string,
  cursor: string | null,
  signal: AbortSignal,
  photoOrder: PhotoOrder,
): Promise<PhotosPage> {
  const query = new URLSearchParams(cursor ? { cursor } : {});
  return fetchPhotos<PhotosPage>(token, query, signal, photoOrder);
}

/**
 * Every page from `cursor` up to the one holding `through` (a chapter's start,
 * a highlight), in one request — cut exactly as the pages would have come one
 * at a time (docs/GALLERY-LOADING.md).
 */
async function fetchPhotosThrough(
  token: string,
  cursor: string,
  through: TimelinePosition,
  photoOrder: PhotoOrder,
): Promise<PhotosPage[]> {
  const query = new URLSearchParams({ cursor, throughKey: through.key, throughId: through.id });
  const body = await fetchPhotos<{ order?: PhotoOrder; pages?: PhotosPage[] }>(
    token,
    query,
    undefined,
    photoOrder,
  );
  if (!body.pages?.length) throw new Error("no pages in a through response");
  return body.pages;
}

/** One print-mark write, sorted into what the queue should do next with it. */
async function postPrintQuantity(
  token: string,
  anonKey: string,
  photoId: string,
  quantity: number,
): Promise<PrintSendOutcome> {
  const response = await fetch(`/api/g/${encodeURIComponent(token)}/print`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      anonKey,
      photoId,
      quantity,
      displayName: getViewerName() ?? undefined,
    }),
    // Lets the last tap before the tab closes finish; the stored queue covers the rest.
    keepalive: true,
    // A request hanging on a dead connection would hold its photo's slot forever.
    signal: AbortSignal.timeout(15_000),
  });
  if (response.ok) {
    const data = (await response.json()) as { quantity: number };
    return { status: "saved", quantity: data.quantity };
  }
  if (response.status >= 500 || response.status === 429) return { status: "retry" };
  await adoptServerOptOut(response);
  return { status: "refused" };
}

/**
 * A 403 `OPTED_OUT` means this browser's key was opted out on the server —
 * from another device that took the identity over by transfer code, since
 * this one would have forgotten the key itself. Adopting it here keeps the
 * footer honest instead of every heart silently snapping back.
 */
async function adoptServerOptOut(response: Response): Promise<void> {
  if (response.status !== 403) return;
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as { error?: string } | null;
  if (body?.error === "OPTED_OUT") optOut();
}

/** Ids of the photos this viewer uploaded. Empty on any failure: the delete
 * affordance is a convenience, and a network blip must not look like an error
 * in a gallery someone is just browsing. */
async function fetchMyPhotoIds(
  token: string,
  anonKey: string,
  signal?: AbortSignal,
): Promise<string[]> {
  return fetch(`/api/g/${encodeURIComponent(token)}/mine?anonKey=${encodeURIComponent(anonKey)}`, {
    signal,
  })
    .then((response) => (response.ok ? response.json() : { photoIds: [] }))
    .then((data: { photoIds: string[] }) => data.photoIds)
    .catch(() => []);
}

/** One `QueryClient` per gallery view, created once — this is the only
 * surface in the app using TanStack Query, so there is no reason for a
 * layout-level provider every other route would carry for nothing. */
/** The chapter the address's hash names, if any — a malformed hash names none. */
function chapterInHash(chapters: readonly GalleryChapter[]): GalleryChapter | undefined {
  let anchor: string;
  try {
    anchor = decodeURIComponent(window.location.hash.slice(1));
  } catch {
    return undefined;
  }
  return anchor ? chapters.find((chapter) => chapter.anchor === anchor) : undefined;
}

export function GalleryView(props: GalleryViewProps) {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <GalleryViewInner {...props} />
    </QueryClientProvider>
  );
}

interface GalleryViewProps {
  token: string;
  /** Only ever used to key the presence channel — never sent anywhere else. */
  galleryId: string;
  title: string;
  eventDate: string | null;
  venue: string | null;
  /** Every confirmed photo in the gallery, not just the loaded pages — the
   * header says how big it is before the viewer has scrolled anywhere. */
  photoCount: number;
  /** How many of `photoCount` are videos — counted apart, and everything only
   * a still can use (print, projection, offline) stays away from a films-only
   * gallery (docs/VIDEO.md). */
  videoCount: number;
  /** The first pages of photos — one, or every page up to a linked photo —
   * cut exactly as the photos route pages them (`toPages`,
   * src/lib/photo-cursor.ts). */
  initialPages: { items: GalleryPhoto[]; nextCursor: string | null }[];
  /** The confirmed photo a `?foto=` link names, or null (docs/GALLERY-LOADING.md). */
  linkedPhoto: LinkedPhoto | null;
  /** The order `initialPages` came in; a page fetched in another one reloads. */
  photoOrder: PhotoOrder;
  imageGrant: SignedImageGrant | null;
  viewers: GalleryViewer[];
  /** The owner's credit cards placed in this gallery (docs/PROMO-CARDS.md).
   * Sent once with the page rather than per photo page: slots are resolved
   * against the whole gallery, so a card at slot 5 is the 5th tile from the
   * first paint and does not jump when the next page arrives. */
  promos: GalleryPromo[];
  /** Named stretches of the timeline, empty ones dropped (docs/CHAPTERS.md). */
  chapters: GalleryChapter[];
  /** The "best of the day" above the grid (docs/HIGHLIGHTS.md); may be empty. */
  highlights: GalleryHighlight[];
  /** The film shown above the highlights (docs/VIDEO.md §Featured film), or null. */
  featuredFilm?: FeaturedFilm | null;
  allowDownload: boolean;
  allowReactions: boolean;
  /** Share link lets whoever holds it add photos (docs/GUEST-GALLERIES.md §6). */
  allowUpload: boolean;
  /** Share link lets whoever holds it mark photos for print, with a quantity. */
  allowPrintSelection: boolean;
  /** The corrections mode behind a PIN is offered on this link (docs/CORRECTIONS.md). */
  allowCorrections?: boolean;
  /** Set only when this gallery was opened from a wedding page that lists more
   * than one — the way back to the rozcestník. Absent on a plain `/g/` link,
   * which must never reveal that a wedding page exists. */
  backHref?: string;
  backLabel?: string;
  /** Pre-built "download all" archive (docs/TODO.md §7). Never null as an
   * object: the control renders in every state, because "no button at all"
   * was indistinguishable from a broken gallery to the one person who opened
   * the link specifically to download their wedding. */
  archive: GalleryArchive;
}

function GalleryViewInner({
  token,
  galleryId,
  title,
  eventDate,
  venue,
  photoCount,
  videoCount,
  initialPages,
  linkedPhoto,
  photoOrder,
  imageGrant,
  viewers,
  promos,
  chapters,
  highlights,
  featuredFilm = null,
  allowDownload,
  allowReactions,
  allowUpload,
  allowPrintSelection: printSelectionAllowed,
  allowCorrections = false,
  archive,
  backHref,
  backLabel,
}: GalleryViewProps) {
  const t = useTranslations("gallery");
  const locale = useLocale();
  const tc = useTranslations("corrections");
  const queryClient = useQueryClient();
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  // Which photo's full-res image has actually finished loading — drives the
  // lightbox fade-in below. Starts at null so even the very first photo
  // fades in rather than popping straight onto the black background.
  const [loadedPhotoId, setLoadedPhotoId] = useState<string | null>(null);
  // One that failed to load counts as done for warming the neighbours: they
  // must not wait for an image that is not coming.
  const [failedPhotoId, setFailedPhotoId] = useState<string | null>(null);
  const [favorites, setFavorites] = useState<Set<string>>(new Set());
  const [counts, setCounts] = useState<Map<string, number>>(
    () => new Map(initialPages.flatMap((page) => page.items).map((p) => [p.id, p.favoriteCount])),
  );
  const [namePromptFor, setNamePromptFor] = useState<string | null>(null);
  /**
   * A viewer's heart, reaction or print mark was applied optimistically and the
   * server then refused it — so the UI has been put back and they need to know,
   * or they will keep marking photos into a void. Set on any failure, cleared
   * by the next write that succeeds.
   *
   * This is the one client-side error worth being loud about: the whole album
   * selection hangs off these marks, and the failure mode it replaces was
   * sixty red hearts that reached nobody.
   */
  const [saveFailed, setSaveFailed] = useState(false);
  /**
   * The guest uploader's fixed bar, measured, so the toast above can sit over
   * it. The uploader keeps a spacer exactly the bar's height in the flow (and
   * the bar itself out of it), so the wrapper's own height is the bar's.
   */
  const uploaderRef = useRef<HTMLDivElement>(null);
  const [uploaderBarHeight, setUploaderBarHeight] = useState(0);
  useEffect(() => {
    const el = uploaderRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setUploaderBarHeight(el.offsetHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, [allowUpload]);
  /**
   * The undo for an optimistic write that the name prompt interrupted. Only one
   * interaction can be waiting on the prompt at a time, so one slot is enough;
   * a ref rather than state because nothing renders from it.
   */
  const pendingRevert = useRef<Revert | null>(null);
  /**
   * The photo whose favourite the server just confirmed, so its heart can pop.
   *
   * Deliberately driven by the confirmation rather than by the tap: the fill
   * already flips optimistically, so this is the receipt, and its *absence* on
   * a failed save is then meaningful too. Cleared on a timer because it is a
   * one-shot animation, not a state.
   */
  const [savedPulseId, setSavedPulseId] = useState<string | null>(null);
  const lightboxCloseRef = useRef<HTMLButtonElement | null>(null);
  const [projecting, setProjecting] = useState(false);
  const [confirmingDownload, setConfirmingDownload] = useState(false);
  // Photos this viewer uploaded — the only ones they may take back
  // (docs/GUEST-GALLERIES.md §7). Per-viewer, so like favourites it cannot be
  // server-rendered.
  const [mine, setMine] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);
  const [reactions, setReactions] = useState<Map<string, PhotoReactionState>>(() => new Map());
  // Which reaction the name prompt interrupted, so it can be sent afterwards.
  const [pendingReaction, setPendingReaction] = useState<ReactionKind | null>(null);
  // This viewer's own print quantities — per-viewer like favorites, so it
  // can't be server-rendered either.
  const [printSelections, setPrintSelections] = useState<Map<string, number>>(() => new Map());
  // The quantity the name prompt interrupted, so it can be sent afterwards.
  const [pendingPrint, setPendingPrint] = useState<number | null>(null);
  // Print marks go through a queue rather than straight to the server, so a
  // dropped connection delays them instead of undoing them
  // (src/lib/print-queue.ts). Created on first use, never during render: it
  // reads localStorage.
  const printQueueRef = useRef<PrintQueue | null>(null);
  // What the server last confirmed per photo — where a refused mark goes back to.
  const confirmedPrints = useRef(new Map<string, number>());
  // Whether `confirmedPrints` holds the server's answer yet. Until it does, a
  // tap would build an absolute quantity on 0 and could overwrite copies saved
  // on an earlier visit — so marking waits for it.
  const [printsLoaded, setPrintsLoaded] = useState(false);
  // Everyone else's copies per photo — a print order is often picked by the
  // couple together, or by one of them on a second device, and each of them
  // has to see what is already in it. Not editable here: only your own are.
  const [printOthers, setPrintOthers] = useState<Map<string, number>>(() => new Map());
  const [printSync, setPrintSync] = useState({ pending: 0, busy: false, offline: false });
  const showPrintQuantity = useCallback((photoId: string, quantity: number) => {
    setPrintSelections((prev) => {
      const copy = new Map(prev);
      if (quantity > 0) copy.set(photoId, quantity);
      else copy.delete(photoId);
      return copy;
    });
  }, []);
  /** Null without a viewer key (opted out, storage blocked): nothing to save under. */
  const getPrintQueue = useCallback((): PrintQueue | null => {
    if (printQueueRef.current) return printQueueRef.current;
    const anonKey = getViewerId();
    if (!anonKey) return null;

    // Keyed by identity as well as gallery: a transfer code swaps the key (and
    // reloads), and marks queued under the old one must not be replayed onto
    // the viewer this device just adopted.
    const queue = new PrintQueue(
      `gg.printQueue.${galleryId}.${anonKey}`,
      (photoId, quantity) => postPrintQuantity(token, anonKey, photoId, quantity),
      {
        saved(photoId, quantity, superseded) {
          if (quantity > 0) confirmedPrints.current.set(photoId, quantity);
          else confirmedPrints.current.delete(photoId);
          // The server is authoritative — unless the viewer has already moved on.
          if (!superseded) showPrintQuantity(photoId, quantity);
          setSaveFailed(false);
        },
        refused(photoId, superseded) {
          if (!superseded) showPrintQuantity(photoId, confirmedPrints.current.get(photoId) ?? 0);
          setSaveFailed(true);
        },
        changed() {
          const next = { pending: queue.size, busy: queue.busy, offline: queue.offline };
          // Every queue event would otherwise re-render the whole grid.
          setPrintSync((prev) =>
            prev.pending === next.pending &&
            prev.busy === next.busy &&
            prev.offline === next.offline
              ? prev
              : next,
          );
        },
      },
    );
    printQueueRef.current = queue;
    return queue;
  }, [galleryId, token, showPrintQuantity]);
  // Which way the viewer was last moving through the lightbox — the warming
  // below uses this to fetch a photo two steps ahead, not just one, so fast
  // repeated next/prev doesn't keep outrunning the network by exactly one.
  const [direction, setDirection] = useState<1 | -1>(1);
  const [selection, setSelection] = useState(EMPTY_SELECTION);
  const [zipState, setZipState] = useState<"idle" | "preparing" | "error">("idle");

  useEffect(() => {
    if (zipState !== "preparing") return;

    const clear = () => setZipState("idle");

    const onVisibility = () => {
      if (document.visibilityState === "hidden") clear();
    };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", clear);
    const timeout = window.setTimeout(clear, 10_000);

    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", clear);
      window.clearTimeout(timeout);
    };
  }, [zipState]);
  // Reviewing your own picks before telling the photographer which to retouch
  // — the one view of the gallery that isn't "all of it, newest first".
  const [favoritesOnly, setFavoritesOnly] = useState(false);

  /**
   * Marking mode: pin the heart and the printer onto every tile.
   *
   * Off, the grid is browsed — nothing idle is drawn over the photos, which is
   * how a phone should read a gallery someone is looking through. On, it is
   * picked from, which is the job the proofing galleries build their whole
   * grid around (Pixieset keeps a heart in the corner of every photo;
   * ShootProof's mobile redesign moved the proofing controls to a thumb-height
   * bar rather than hiding them). This gallery is browsed *and* picked from,
   * so it does both and lets the viewer say which.
   *
   * A visible toggle rather than a gesture. Double-tap-to-mark was the
   * alternative and it cannot work here: a tile's single tap already opens the
   * lightbox, so recognising a double tap would mean delaying every open by
   * ~300ms; the browser reserves the same gesture for zoom; and under
   * VoiceOver a double tap *is* "activate", so it never reaches the page at
   * all. Long press is already the download selection's, which is where
   * Google Photos puts it too.
   */
  const [markingMode, setMarkingMode] = useState(false);
  // docs/CORRECTIONS.md — the couple's corrections, behind the link's PIN.
  const corrections = useCorrections(token, allowCorrections);
  const [pinOpen, setPinOpen] = useState(false);
  // Marking a spot for the next correction on the photo in the lightbox.
  const [placingSpot, setPlacingSpot] = useState(false);
  const [draftSpot, setDraftSpot] = useState<{ x: number; y: number } | null>(null);
  // Chrome hides so the photo can be looked at, either because the viewer
  // tapped it away or because they zoomed in — the transform itself lives in
  // `LightboxPhoto`, which reports only this crossing back up.
  const [chromeHidden, setChromeHidden] = useState(false);
  const [zoomed, setZoomed] = useState(false);

  /** "Nepočítat mě" asked to confirm, because it has consequences here. */
  const [confirmingOptOut, setConfirmingOptOut] = useState(false);
  const [optOutFailed, setOptOutFailed] = useState(false);
  const [optingOut, setOptingOut] = useState(false);

  const optedOut = useSyncExternalStore(
    subscribeOptOut,
    getOptOutSnapshot,
    getOptOutServerSnapshot,
  );
  const reportedPhotos = useRef(new Set<string>());

  // Cursor-paginated timeline (docs/AUDIT.md §6/§7 reopening threshold —
  // this is that reopening). Seeded with the server-rendered first page so
  // there is no client fetch for the initial paint.
  const {
    data,
    fetchNextPage: fetchNextPageCancelling,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
  } = useInfiniteQuery({
    queryKey: ["gallery-photos", token],
    queryFn: ({ pageParam, signal }) => fetchPhotosPage(token, pageParam, signal, photoOrder),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    initialData: {
      pages: initialPages.map((page, i) =>
        i === 0 ? { ...page, total: photoCount } : page,
      ) as PhotosPage[],
      // Each page's param is the cursor it would have been fetched with — the
      // page before it's own — so a refetch walks the very same pages.
      pageParams: [null, ...initialPages.slice(0, -1).map((page) => page.nextCursor)],
    },
    // The server rendered that first page for this very request. With the
    // default `staleTime: 0` the seed counts as stale on arrival, so every
    // visit fetched page one a second time straight after hydrating — one
    // more function call and two queries for nothing, landing in the middle
    // of a slow phone's first images. Uploads and deletions still refresh
    // the grid: they invalidate the query explicitly. The refetch on regaining
    // focus stays — it is how a gallery left open picks up photos added since.
    refetchOnMount: false,
  });

  /**
   * Every "load the next page" in here — the scroll, the favourites filter, a
   * chapter, a highlight or a photo link being reached, the lightbox's next
   * button — goes through this. Two of those loops can fire in the same
   * commit (a photo link that carries a chapter anchor), and with TanStack's
   * default `cancelRefetch: true` the second call aborted the first one's
   * request and asked for the same page again: every page went out twice. A
   * call made while one of ours is in flight now joins it.
   *
   * Only ours: the default stays for everything else on purpose. A background
   * refetch (the tab regaining focus, an upload's invalidation) is still
   * cancelled in favour of the next page, so scrolling, the favourites filter
   * and the lightbox's next button never wait for every loaded page to be
   * fetched again first — which `cancelRefetch: false` everywhere would do.
   */
  const nextPageInFlight = useRef<Promise<unknown> | null>(null);
  const fetchNextPage = useCallback(() => {
    nextPageInFlight.current ??= fetchNextPageCancelling().finally(() => {
      nextPageInFlight.current = null;
    });
    return nextPageInFlight.current;
  }, [fetchNextPageCancelling]);

  /**
   * A jump's pages in one request instead of one round trip each: a chapter
   * link on a slow phone pulled five pages one after another before it could
   * move (docs/GALLERY-LOADING.md). The pages are appended with the cursors
   * they would have been fetched with, so a later refetch walks the same
   * pages. A failure falls back to one ordinary page; the jump's loop asks
   * again from there. Joins, and is joined by, the call in flight.
   */
  const fetchThrough = useCallback(
    (through: TimelinePosition) => {
      nextPageInFlight.current ??= (async () => {
        const key = ["gallery-photos", token];
        const cursor = queryClient
          .getQueryData<InfiniteData<PhotosPage, string | null>>(key)
          ?.pages.at(-1)?.nextCursor;
        if (!cursor) return;
        let pages: PhotosPage[];
        try {
          pages = await fetchPhotosThrough(token, cursor, through, photoOrder);
        } catch {
          await fetchNextPageCancelling();
          return;
        }
        // Only onto the pages it was asked from. A refetch that landed in the
        // meantime ends on a page of its own: the result is dropped and one
        // ordinary page is fetched instead, so the data still changes and the
        // jump's loop runs again (unchanged data would leave it waiting).
        const current = queryClient.getQueryData<InfiniteData<PhotosPage, string | null>>(key);
        if (current?.pages.at(-1)?.nextCursor !== cursor) {
          await fetchNextPageCancelling();
          return;
        }
        queryClient.setQueryData<InfiniteData<PhotosPage, string | null>>(key, {
          pages: [...current.pages, ...pages],
          pageParams: [
            ...current.pageParams,
            cursor,
            ...pages.slice(0, -1).map((page) => page.nextCursor),
          ],
        });
      })().finally(() => {
        nextPageInFlight.current = null;
      });
      return nextPageInFlight.current;
    },
    [fetchNextPageCancelling, photoOrder, queryClient, token],
  );

  /**
   * The gallery's real total, kept current. The `photoCount` prop is fixed at
   * page load; the first page of every refetch carries a fresh one, so a guest
   * who adds or deletes a photo sees the header and the lightbox counter follow.
   */
  const liveCount = data.pages[0]?.total ?? photoCount;
  // Guests only ever add stills, so the videos are a fixed part of the total.
  const stillCount = liveCount - videoCount;
  const allowPrintSelection = printSelectionAllowed && stillCount > 0;

  /** Every photo fetched so far. The grid and the lightbox both work off
   * `photos` below, which is this list narrowed by the favourites filter;
   * anything that means "the gallery as a whole" wants this one. */
  const allPhotos = useMemo(() => data.pages.flatMap((page) => page.items), [data]);
  // The party projection shows stills: a film's poster crossfading by on a
  // timer, silent, is neither the photo nor the film (docs/VIDEO.md).
  const projectable = useMemo(() => allPhotos.filter((photo) => !photo.video), [allPhotos]);

  /**
   * What the grid and the lightbox actually show. The favourites filter can
   * only narrow what has been fetched, so while it is on the effect below
   * keeps pulling pages until the whole gallery is loaded — a hearted photo
   * can sit on any page, and a filter that silently omits some of them is
   * worse than no filter.
   */
  const photos = useMemo(
    () => (favoritesOnly ? allPhotos.filter((photo) => favorites.has(photo.id)) : allPhotos),
    [allPhotos, favoritesOnly, favorites],
  );

  /**
   * Chapters (docs/CHAPTERS.md) cut the stream into runs, each justified on
   * its own under a full-width header row, so a chapter always starts on a
   * fresh row. Favourites-only mode is the viewer's own shortlist and has no
   * chapters, for the same reason it has no promo.
   */
  const showChapters = !favoritesOnly && chapters.length > 0;

  /** The highlights (docs/HIGHLIGHTS.md) — like chapters, not part of the
   * viewer's own shortlist. */
  const showHighlights = !favoritesOnly && highlights.length > 0;
  /**
   * What the page opens on, and so the one image that gets the high fetch
   * priority (docs/GALLERY-LOADING.md): a linked photo, else the featured
   * film's poster, else the first highlights, else the grid's first row of
   * photos. Decided once here so they cannot disagree.
   */
  const opensOn = linkedPhoto
    ? "photo"
    : featuredFilm
      ? "film"
      : showHighlights
        ? "highlights"
        : "grid";

  /**
   * A photo's link (docs/GALLERY-LOADING.md). The server sent every page up to
   * the photo and drew it in a placeholder layer, so the lightbox opens on it as
   * soon as the page hydrates. Until then — and from then until that lightbox
   * is closed — no other image is requested: the grid, the highlights and the
   * film behind the dialog would share a slow connection with the one photo the
   * viewer is waiting for. A linked photo that cannot be opened after all
   * (deleted since) releases them at once.
   */
  const [awaitingLinkedPhoto, setAwaitingLinkedPhoto] = useState(linkedPhoto !== null);
  const [imagesHeld, setImagesHeld] = useState(linkedPhoto !== null);

  useEffect(() => {
    if (!favoritesOnly || !hasNextPage || isFetchingNextPage) return;
    void fetchNextPage();
  }, [favoritesOnly, hasNextPage, isFetchingNextPage, fetchNextPage]);

  /** Photos this viewer has favourited, reacted to, marked for print, or has
   * currently grid-selected — the narrower set offline access can offer
   * instead of the whole gallery. */
  const engagedObjectKeys = useMemo(
    () =>
      allPhotos
        .filter(
          (photo) =>
            favorites.has(photo.id) ||
            reactions.get(photo.id)?.mine != null ||
            (printSelections.get(photo.id) ?? 0) > 0 ||
            selection.ids.has(photo.id),
        )
        .map((photo) => photo.objectKey),
    [allPhotos, favorites, reactions, printSelections, selection.ids],
  );

  const report = useCallback(
    (type: "GALLERY_VIEW" | "PHOTO_VIEW", photoId?: string) => {
      const anonKey = getViewerId();
      if (!anonKey) return;

      const payload = JSON.stringify({ anonKey, type, photoId });
      const url = `/api/g/${encodeURIComponent(token)}/activity`;

      // sendBeacon survives navigation away; fetch is the fallback.
      if (typeof navigator.sendBeacon === "function") {
        navigator.sendBeacon(url, new Blob([payload], { type: "application/json" }));
      } else {
        void fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: payload,
          keepalive: true,
        });
      }
    },
    [token],
  );

  useEffect(() => {
    if (optedOut) return;
    report("GALLERY_VIEW");

    const interval = setInterval(() => {
      if (document.visibilityState === "visible") report("GALLERY_VIEW");
    }, HEARTBEAT_MS);

    return () => clearInterval(interval);
  }, [optedOut, report]);

  // Hearts are per-viewer, and the viewer is only identified client-side, so
  // this can't be server-rendered.
  useEffect(() => {
    if (!allowReactions) return;
    const anonKey = getViewerId();
    if (!anonKey) return;

    const controller = new AbortController();
    void fetch(
      `/api/g/${encodeURIComponent(token)}/favorite?anonKey=${encodeURIComponent(anonKey)}`,
      { signal: controller.signal },
    )
      .then((response) => (response.ok ? response.json() : { photoIds: [] }))
      .then((data: { photoIds: string[] }) => setFavorites(new Set(data.photoIds)))
      .catch(() => undefined);

    return () => controller.abort();
  }, [allowReactions, token]);

  // Print quantities are per-viewer, same reason as the hearts above.
  const loadPrints = useCallback(
    (signal?: AbortSignal) => {
      const queue = getPrintQueue();
      const anonKey = getViewerId();
      if (!queue || !anonKey) return;

      void fetch(
        `/api/g/${encodeURIComponent(token)}/print?anonKey=${encodeURIComponent(anonKey)}`,
        { signal },
      )
        .then(async (response) => {
          if (response.status >= 500)
            throw new Error(`print selections failed (${response.status})`);
          // A 4xx (expired or revoked link) will not improve by asking again,
          // and every mark would be refused anyway — settle on "nothing saved".
          const data = response.ok
            ? ((await response.json()) as {
                quantities: Record<string, number>;
                others: Record<string, number>;
              })
            : { quantities: {}, others: {} };
          confirmedPrints.current = new Map(Object.entries(data.quantities));
          setPrintOthers(new Map(Object.entries(data.others)));
          setPrintsLoaded(true);
        })
        .catch(() => undefined)
        .finally(() => {
          if (signal?.aborted) return;
          // Marks still waiting from an earlier visit win over the server's
          // answer — they are newer — and go out now.
          const shown = new Map(confirmedPrints.current);
          for (const [photoId, quantity] of queue.entries()) {
            if (quantity > 0) shown.set(photoId, quantity);
            else shown.delete(photoId);
          }
          setPrintSelections(shown);
          void queue.flush();
        });
    },
    [getPrintQueue, token],
  );

  // The partner marking on the other phone shows up without a reload: the
  // others' copies are refetched on coming back to the tab, and every 30 s
  // while this viewer is picking. Only `others` — the viewer's own marks stay
  // with the queue, which knows about in-flight writes a refetch would race.
  const pickingPrints = markingMode || printSelections.size > 0;
  useEffect(() => {
    if (!allowPrintSelection || !printsLoaded) return;
    const refresh = () => {
      const anonKey = getViewerId();
      if (!anonKey || document.visibilityState !== "visible") return;
      void fetch(`/api/g/${encodeURIComponent(token)}/print?anonKey=${encodeURIComponent(anonKey)}`)
        .then((response) => (response.ok ? response.json() : null))
        .then((data: { others: Record<string, number> } | null) => {
          if (data) setPrintOthers(new Map(Object.entries(data.others)));
        })
        .catch(() => undefined);
    };
    document.addEventListener("visibilitychange", refresh);
    const timer = pickingPrints ? window.setInterval(refresh, 30_000) : undefined;
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.clearInterval(timer);
    };
  }, [allowPrintSelection, printsLoaded, pickingPrints, token]);

  useEffect(() => {
    if (!allowPrintSelection) return;
    const controller = new AbortController();
    loadPrints(controller.signal);
    return () => controller.abort();
  }, [allowPrintSelection, loadPrints]);

  // A queued mark — or a load that failed, e.g. the gallery reopened with no
  // signal — is retried when the connection comes back, and on a timer for the
  // networks that never fire `online` (captive portals, a flaky LTE cell that
  // is "connected" the whole time).
  const printsUnloaded = allowPrintSelection && !optedOut && !printsLoaded;
  useEffect(() => {
    if (!printSync.offline && !printsUnloaded) return;
    const retry = () => {
      if (printsUnloaded) loadPrints();
      else void printQueueRef.current?.flush();
    };
    window.addEventListener("online", retry);
    const timer = window.setInterval(retry, 10_000);
    return () => {
      window.removeEventListener("online", retry);
      window.clearInterval(timer);
    };
  }, [printSync.offline, printsUnloaded, loadPrints]);

  // Which photos are this viewer's own uploads. Only fetched where uploading
  // was possible at all — on a read-only link nobody has anything to take back.
  useEffect(() => {
    if (!allowUpload) return;
    const anonKey = getViewerId();
    if (!anonKey) return;

    const controller = new AbortController();
    void fetchMyPhotoIds(token, anonKey, controller.signal).then((ids) => setMine(new Set(ids)));

    return () => controller.abort();
  }, [allowUpload, token]);

  // Reaction tallies are public, but "mine" is per-viewer, so this is fetched
  // client-side for the same reason the hearts are.
  useEffect(() => {
    if (!allowReactions) return;
    const anonKey = getViewerId();
    const query = anonKey ? `?anonKey=${encodeURIComponent(anonKey)}` : "";

    const controller = new AbortController();
    void fetch(`/api/g/${encodeURIComponent(token)}/reaction${query}`, {
      signal: controller.signal,
    })
      .then((response) => (response.ok ? response.json() : { reactions: {} }))
      .then((data: { reactions: Record<string, PhotoReactionState> }) =>
        setReactions(new Map(Object.entries(data.reactions))),
      )
      .catch(() => undefined);

    return () => controller.abort();
  }, [allowReactions, token]);

  const sendReaction = useCallback(
    async (
      photoId: string,
      kind: ReactionKind,
      displayName: string | undefined,
      revert: Revert,
    ) => {
      const anonKey = getViewerId();
      if (!anonKey) return;

      try {
        const response = await fetch(`/api/g/${encodeURIComponent(token)}/reaction`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ anonKey, photoId, kind, displayName }),
        });
        if (!response.ok) {
          await adoptServerOptOut(response);
          throw new Error(`reaction failed (${response.status})`);
        }

        // The server is authoritative about the tally: two viewers reacting at
        // once would otherwise leave each of them with their own stale count.
        const data = (await response.json()) as {
          mine: ReactionKind | null;
          counts: Partial<Record<ReactionKind, number>>;
        };
        setReactions((prev) =>
          new Map(prev).set(photoId, { counts: data.counts, mine: data.mine }),
        );
        setSaveFailed(false);
      } catch (error) {
        console.error(error);
        revert();
        setSaveFailed(true);
      }
    },
    [token],
  );

  const toggleReaction = useCallback(
    (photoId: string, kind: ReactionKind) => {
      const current = reactions.get(photoId)?.mine ?? null;
      const next = current === kind ? null : kind;

      // Optimistic: the picker responds to the tap, the counts follow.
      setReactions((prev) => {
        const entry = prev.get(photoId) ?? { counts: {}, mine: null };
        return new Map(prev).set(photoId, { ...entry, mine: next });
      });

      const revert = () =>
        setReactions((prev) => {
          const entry = prev.get(photoId) ?? { counts: {}, mine: null };
          return new Map(prev).set(photoId, { ...entry, mine: current });
        });

      // Same "join" moment as the heart — asked once, always skippable.
      if (next && !getViewerName() && !hasAnsweredNamePrompt()) {
        pendingRevert.current = revert;
        setNamePromptFor(photoId);
        setPendingReaction(kind);
        return;
      }

      void sendReaction(photoId, kind, getViewerName() ?? undefined, revert);
    },
    [reactions, sendReaction],
  );

  const sendFavorite = useCallback(
    async (photoId: string, favorite: boolean, displayName: string | undefined, revert: Revert) => {
      const anonKey = getViewerId();
      if (!anonKey) return;

      try {
        const response = await fetch(`/api/g/${encodeURIComponent(token)}/favorite`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ anonKey, photoId, favorite, displayName }),
        });
        if (!response.ok) {
          await adoptServerOptOut(response);
          throw new Error(`favorite failed (${response.status})`);
        }

        const data = (await response.json()) as { count: number };
        setCounts((prev) => new Map(prev).set(photoId, data.count));
        setSaveFailed(false);
        // Only on the way in: un-favouriting is a removal, and a celebration
        // for it would read as the opposite of what just happened.
        if (favorite) setSavedPulseId(photoId);
      } catch (error) {
        console.error(error);
        revert();
        setSaveFailed(true);
      }
    },
    [token],
  );

  const toggleFavorite = useCallback(
    (photoId: string) => {
      const next = !favorites.has(photoId);

      // Optimistic: the heart flips immediately, the count follows the server.
      setFavorites((prev) => {
        const copy = new Set(prev);
        if (next) copy.add(photoId);
        else copy.delete(photoId);
        return copy;
      });

      const revert = () =>
        setFavorites((prev) => {
          const copy = new Set(prev);
          if (next) copy.delete(photoId);
          else copy.add(photoId);
          return copy;
        });

      // Google Photos asks who you are the moment you first interact — the
      // "join" moment. We do the same, and it stays optional.
      if (next && !getViewerName() && !hasAnsweredNamePrompt()) {
        pendingRevert.current = revert;
        setNamePromptFor(photoId);
        return;
      }

      void sendFavorite(photoId, next, getViewerName() ?? undefined, revert);
    },
    [favorites, sendFavorite],
  );

  useEffect(() => {
    if (!savedPulseId) return;
    // Comfortably past the 320 ms burst, so the class is gone before the same
    // photo could plausibly be favourited again and need to replay it.
    const timer = window.setTimeout(() => setSavedPulseId(null), 600);
    return () => clearTimeout(timer);
  }, [savedPulseId]);

  const adjustPrintQuantity = useCallback(
    (photoId: string, delta: 1 | -1) => {
      const current = printSelections.get(photoId) ?? 0;
      const next = clampPrintQuantity(current + delta);
      if (next === current) return;

      const queue = getPrintQueue();
      // No identity, or the saved marks never loaded: a tap now would go
      // nowhere or overwrite copies already saved. Say so rather than pretend.
      if (!queue || !printsLoaded) {
        setSaveFailed(true);
        return;
      }

      // Shown at once; the queue saves it, through a dropped connection too.
      showPrintQuantity(photoId, next);
      queue.set(photoId, next);

      // Same "join" moment as the heart — asked once, always skippable. Only
      // reachable on an increment: a decrement implies a copy was already
      // set, so the prompt was already shown or skipped. The mark waits in the
      // queue until the prompt is answered, so the name travels with it.
      if (next > 0 && !getViewerName() && !hasAnsweredNamePrompt()) {
        queue.paused = true;
        setNamePromptFor(photoId);
        setPendingPrint(next);
        return;
      }

      void queue.flush();
    },
    [printSelections, printsLoaded, getPrintQueue, showPrintQuantity],
  );

  const resumePrints = useCallback((): Promise<void> => {
    const queue = getPrintQueue();
    if (!queue) return Promise.resolve();
    queue.paused = false;
    return queue.flush();
  }, [getPrintQueue]);

  const printPieces = useMemo(
    () => [...printSelections.values()].reduce((sum, quantity) => sum + quantity, 0),
    [printSelections],
  );
  const everyonePrints = useMemo(() => {
    let pieces = printPieces;
    for (const quantity of printOthers.values()) pieces += quantity;
    const photos = new Set([...printSelections.keys(), ...printOthers.keys()]).size;
    return { photos, pieces };
  }, [printSelections, printOthers, printPieces]);

  const incrementPrintQuantity = useCallback(
    (photoId: string) => adjustPrintQuantity(photoId, 1),
    [adjustPrintQuantity],
  );
  const decrementPrintQuantity = useCallback(
    (photoId: string) => adjustPrintQuantity(photoId, -1),
    [adjustPrintQuantity],
  );

  const photoIds = useMemo(() => photos.map((photo) => photo.id), [photos]);
  const selectionActive = allowDownload && selection.ids.size > 0;

  // --- Justified, virtualized grid ------------------------------------
  const listRef = useRef<HTMLUListElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [scrollMargin, setScrollMargin] = useState(0);

  /**
   * Both read together, from the same observer, on purpose: `offsetTop` is
   * not itself observable (ResizeObserver only reports the *size* of the
   * element it watches), but everything that can move the list's top offset
   * — the header/toolbar wrapping to another line, the toolbar's own content
   * changing between the idle and selection-active layouts — happens at the
   * exact same viewport-width breakpoints that change the list's own width.
   * Recomputing only one of the two on resize is what silently misaligns
   * every row a moment later.
   */
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const sync = () => {
      setContainerWidth(el.getBoundingClientRect().width);
      setScrollMargin(el.offsetTop);
    };
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    // The parent too: anything above the list that changes height — text
    // re-wrapping when the brand font loads or the locale switches, a notice
    // mounting — resizes the parent without resizing the list, and moves
    // `offsetTop`. The highlights are the tallest of these: their rows
    // re-flow with the width (docs/HIGHLIGHTS.md).
    if (el.parentElement) observer.observe(el.parentElement);
    // The observer's own first callback covers the initial size, but not a
    // later offsetTop shift caused by sibling content changing height
    // without the list itself resizing (selection toggling the toolbar).
    sync();
    return () => observer.disconnect();
    // `showChapters`, `showHighlights`: the chapter bar and the highlights
    // above the list come and go with the favourites filter, moving the
    // list's top without resizing it.
  }, [selectionActive, showChapters, showHighlights]);

  /**
   * The tiles the grid lays out: every photo, plus the owner's promo cards at
   * their slots (docs/PROMO-CARDS.md). Promos are *layout* participants only —
   * `photos` itself is untouched, so the lightbox, selection, favourites,
   * print marks and the ZIP manifest never see one.
   *
   * Favourites-only mode drops them: that view is the viewer's own shortlist,
   * and a credit card in the middle of it is neither theirs nor a favourite.
   *
   * Slots resolve against the gallery's real total, not the pages loaded so
   * far; a card past the loaded photos waits for its page instead of standing
   * in at the end of them and then jumping.
   */
  const entries = useMemo<GridEntry<GalleryPhoto>[]>(
    () =>
      buildGridEntries(photos, favoritesOnly ? [] : promos, {
        total: liveCount,
        complete: !hasNextPage,
      }),
    [photos, promos, favoritesOnly, liveCount, hasNextPage],
  );

  const rows = useMemo<JustifiedRow<GridEntry<GalleryPhoto>>[]>(() => {
    if (containerWidth <= 0) return [];
    const segments = showChapters
      ? groupByChapter(entries, chapters, timelineOf)
      : [{ chapter: null, entries }];
    return segments.flatMap((segment) => {
      const justified = justifyRows(
        segment.entries.map((entry) => ({ item: entry, aspect: entryAspect(entry) })),
        containerWidth,
        targetRowHeight(containerWidth),
        GRID_GAP,
        itemsPerRow(containerWidth),
      );
      if (!segment.chapter) return justified;
      const height = chapterRowHeight(containerWidth);
      const header: JustifiedRow<GridEntry<GalleryPhoto>> = {
        items: [
          { item: { kind: "chapter", chapter: segment.chapter }, width: containerWidth, height },
        ],
        height,
        partial: false,
      };
      return [header, ...justified];
    });
  }, [entries, containerWidth, showChapters, chapters]);

  /** Row index of each chapter header now in the grid, in timeline order. */
  const chapterRows = useMemo(
    () =>
      rows.flatMap((row, rowIndex) => {
        const first = row.items[0]?.item;
        return first?.kind === "chapter" ? [{ id: first.chapter.id, rowIndex }] : [];
      }),
    [rows],
  );

  /** The first row of photos gets the eager, high-priority load — row 0 when
   * the gallery opens on a chapter header is that header — but only when the
   * page opens on it. Under the film or the highlights it starts below the
   * fold on a phone, and loading it first would take the bandwidth from the
   * images that are actually on screen. -1 matches no row. */
  const firstPhotoRow = opensOn !== "grid" ? -1 : chapterRows[0]?.rowIndex === 0 ? 1 : 0;

  const rowVirtualizer = useWindowVirtualizer({
    count: rows.length + (hasNextPage ? 1 : 0),
    estimateSize: (index) => rows[index]?.height ?? targetRowHeight(containerWidth),
    overscan: 4,
    scrollMargin,
    scrollPaddingStart: showChapters ? CHAPTER_BAR_HEIGHT : 0,
    gap: GRID_GAP,
  });

  /**
   * Re-measures every row when the layout changes shape.
   *
   * `@tanstack/virtual-core` memoises its measurements on `count`,
   * `paddingStart`, `scrollMargin`, `getItemKey`, `gap` and a cache version —
   * **not** on `estimateSize`. `justifyRows` scales every row's height to fill
   * the new width, so a resize that leaves the row *count* unchanged reuses
   * stale heights and offsets: the `<li>` gets the old size and translateY
   * while the tiles inside it get the fresh one, and rows overlap.
   *
   * Below 640 px this is not an edge case but the norm — the fixed 2-column
   * grid makes `rows.length` independent of width, so every phone rotation,
   * split-view resize and browser-chrome collapse hits it. `measure()` clears
   * the size cache and bumps the version, which is the documented remedy.
   *
   * Layout effect, not a plain one: the paint that follows a resize must
   * already have the corrected offsets, or the overlap is visible for a frame.
   */
  useLayoutEffect(() => {
    rowVirtualizer.measure();
    // `rows` covers a row's height changing without the width doing so — a
    // newly loaded page can repack the last row.
  }, [containerWidth, rows, rowVirtualizer]);

  const virtualRows = rowVirtualizer.getVirtualItems();
  // The rows on screen, without the overscan around them (computed by the
  // call above): their images go first, from the top, the overscan's once they
  // have drawn.
  const onScreenRows = rowVirtualizer.range;
  const [screenGate] = useState(createScreenGate);
  // A row behind the chapter bar is not on screen: a chapter's link lands with
  // the chapter before's last row there, and it must not go ahead of the chapter.
  const coveredTo =
    (rowVirtualizer.scrollOffset ?? 0) +
    (showChapters && !selectionActive ? CHAPTER_BAR_HEIGHT : 0);
  // Opened after the first rows' effects have registered the tiles on screen
  // (children's effects run first), so no first render lets every tile through.
  // A row of photos, not the "loading more" placeholder the virtualizer also
  // renders before the grid has its width. Not behind a photo's link: its clock
  // would walk the turn down the screen with nothing asked for.
  const gridLaidOut = virtualRows.some((virtualRow) => rows[virtualRow.index] !== undefined);
  useEffect(() => {
    if (gridLaidOut && !imagesHeld) screenGate.open();
  }, [gridLaidOut, imagesHeld, screenGate]);

  /**
   * The chapter being read: the last header at or above the row under the
   * bar. Recomputed on every scroll render, which the virtualizer already
   * causes — a handful of chapters, no observer of its own.
   */
  const rowUnderBar = rowVirtualizer.getVirtualItemForOffset(
    (rowVirtualizer.scrollOffset ?? 0) + CHAPTER_BAR_HEIGHT + 1,
  )?.index;
  const currentChapterId =
    rowUnderBar === undefined
      ? null
      : (chapterRows.findLast((c) => c.rowIndex <= rowUnderBar)?.id ?? null);

  /**
   * Jumping to a chapter (docs/CHAPTERS.md). The grid is virtualized, so only
   * the rows around the target ever mount — nothing between here and there
   * is downloaded. What the jump does need is the photo *metadata* up to the
   * chapter's start, since row positions depend on every photo above. Those
   * pages come in one request (`fetchThrough`, docs/GALLERY-LOADING.md) —
   * one round trip per page made a chapter link on a slow phone wait seconds
   * before it could move.
   */
  const [jumpingTo, setJumpingTo] = useState<string | null>(null);
  const focusChapterRef = useRef<string | null>(null);

  /**
   * A chapter's link (docs/GALLERY-LOADING.md): the grid jumps as soon as the
   * pages up to the chapter arrive, so the rows it first lays out are about to
   * be left. Their images wait while that jump is pending — fetched, they would
   * share a slow connection with the chapter's own for seconds, and an image
   * whose row unmounts keeps downloading. The hold is the arrival jump itself:
   * it starts with the page and ends when that jump does (landed, dropped, or
   * the pages failing to arrive). `arrivalChapter` is read from the address in
   * the state initializer and never rendered — the grid is not server-rendered,
   * so its first render has no rows to differ — while `jumpingTo`, which the
   * chapter bar does render, starts on the next frame as before.
   */
  const [arrivalChapter] = useState(() =>
    typeof window === "undefined" || linkedPhoto ? null : (chapterInHash(chapters)?.id ?? null),
  );
  const [arrivalRead, setArrivalRead] = useState(false);
  const landingHeld =
    arrivalChapter !== null && (!arrivalRead || jumpingTo !== null) && !isFetchNextPageError;

  useEffect(() => {
    // Wait for the first layout: before it there are no rows to find a
    // header in, and fetching pages to look for one would be wasted.
    if (!jumpingTo || rows.length === 0) return;
    // Favourites switched on mid-jump: there are no headers to land on now.
    // Drop the jump quietly — the link in the URL is still a good one.
    if (!showChapters) {
      const frame = requestAnimationFrame(() => setJumpingTo(null));
      return () => cancelAnimationFrame(frame);
    }
    const target = chapterRows.find((c) => c.id === jumpingTo);
    if (target) {
      // Instant, never smooth: a smooth scroll would mount — and download —
      // every row it passes on the way.
      rowVirtualizer.scrollToIndex(target.rowIndex, { align: "start" });
      focusChapterRef.current = jumpingTo;
    } else if (hasNextPage) {
      const start = chapters.find((c) => c.id === jumpingTo)?.start;
      if (!isFetchingNextPage) void (start ? fetchThrough(start) : fetchNextPage());
      return;
    }
    // Done — or the chapter emptied since the page loaded and there is nothing
    // left to fetch, in which case the gallery's start is the honest answer.
    if (!target) {
      replaceHash("");
      window.scrollTo({ top: 0 });
    }
    // Cleared on the next frame, once the scroll has landed.
    const frame = requestAnimationFrame(() => setJumpingTo(null));
    return () => cancelAnimationFrame(frame);
  }, [
    jumpingTo,
    rows.length,
    showChapters,
    chapterRows,
    chapters,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
    fetchThrough,
    rowVirtualizer,
  ]);

  /**
   * The chapter in the URL (docs/CHAPTERS.md §Links): `…/g/{token}/{slug}#ceremony`
   * opens the gallery on that chapter, and so does editing the hash by hand.
   * A hash that names no chapter — deleted, emptied, mistyped — opens the
   * start of the gallery and is taken out of the URL, so it is not passed on.
   * Read on the next frame — setting state from an effect body re-renders
   * synchronously for nothing.
   *
   * Read once on arrival and on `hashchange` only — never because `chapters`
   * changed. A `router.refresh()` (the locale switcher) hands over a new
   * array, and by then the hash is the one this page wrote while the viewer
   * scrolled; re-reading it would snap them back to their chapter's header.
   * Hence `useEffectEvent`: the handler sees the latest props without being
   * an effect dependency.
   */
  const fromHash = useEffectEvent(() => {
    // The viewer's own shortlist has no chapters to land on: the link is
    // ignored there (not wiped), and the reader's own chapter replaces it
    // once the filter is off and they scroll.
    setArrivalRead(true);
    if (favoritesOnly) return;
    if (!window.location.hash.slice(1)) return;
    // A hash naming no chapter — malformed (`#100%`) included — is dropped.
    const chapter = chapterInHash(chapters);
    if (chapter) {
      setJumpingTo(chapter.id);
    } else {
      replaceHash("");
      window.scrollTo({ top: 0 });
    }
  });

  useEffect(() => {
    const onHashChange = () => fromHash();
    const frame = requestAnimationFrame(onHashChange);
    window.addEventListener("hashchange", onHashChange);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("hashchange", onHashChange);
    };
  }, []);

  useEffect(() => {
    const lastVisible = virtualRows.at(-1);
    if (!lastVisible) return;
    if (lastVisible.index >= rows.length - 1 && hasNextPage && !isFetchingNextPage) {
      void fetchNextPage();
    }
  }, [virtualRows, rows.length, hasNextPage, isFetchingNextPage, fetchNextPage]);

  // Roving tabindex over a *virtualized* list: the target tile may not be
  // mounted yet, so moving to it is scroll-then-focus, not just focus. See
  // the effect below that watches `pendingFocusIndex`.
  const [rovingIndex, setRovingIndex] = useState(0);
  const [pendingFocusIndex, setPendingFocusIndex] = useState<number | null>(null);
  /** The next pending focus is a highlight's jump landing — ring the tile. */
  const flashOnFocus = useRef(false);
  const tileRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const registerTileRef = useCallback((index: number, el: HTMLButtonElement | null) => {
    if (el) tileRefs.current.set(index, el);
    else tileRefs.current.delete(index);
  }, []);

  // Which row holds each photo, and which photos sit in each row left to
  // right. Built from the justified rows rather than by arithmetic on the flat
  // index, because rows vary in length and may also contain a promo tile that
  // occupies a column without being a navigable photo (src/lib/gallery-grid.ts).
  const nav = useMemo(() => buildGridNavigation(rows), [rows]);

  /**
   * The width each photo's tile was rendered at, so the lightbox can show that
   * exact thumbnail while the full-size image is still arriving.
   *
   * It has to be the *exact* width: `next/image` picks its srcset candidate
   * from `sizes`, so asking for the same src at a different size fetches a
   * different variant — a second download and a second billed transform,
   * instead of the one already sitting in the browser's cache because the
   * viewer just tapped it.
   */
  const tileWidths = useMemo(() => {
    const widths = new Map<string, number>();
    for (const row of rows) {
      for (const entry of row.items) {
        if (entry.item.kind === "photo") widths.set(entry.item.photo.id, entry.width);
      }
    }
    return widths;
  }, [rows]);

  const onTileFocus = useCallback((index: number) => setRovingIndex(index), []);

  const moveRoving = useCallback(
    (nextIndex: number) => {
      if (nextIndex < 0 || nextIndex >= photos.length) return;
      setRovingIndex(nextIndex);
      const existing = tileRefs.current.get(nextIndex);
      if (existing) {
        existing.focus();
        return;
      }
      const rowIndex = nav.rowIndexForPhoto.get(nextIndex);
      if (rowIndex !== undefined) rowVirtualizer.scrollToIndex(rowIndex, { align: "center" });
      setPendingFocusIndex(nextIndex);
    },
    [photos.length, nav, rowVirtualizer],
  );

  useEffect(() => {
    if (pendingFocusIndex === null) return;
    const el = tileRefs.current.get(pendingFocusIndex);
    if (el) {
      el.focus();
      if (flashOnFocus.current) flashTile(el);
      flashOnFocus.current = false;
      setPendingFocusIndex(null);
    }
  }, [pendingFocusIndex, virtualRows]);

  /**
   * A highlight's jump to its photo's place in the grid (docs/HIGHLIGHTS.md).
   * The same mechanics as a chapter jump: pages are pulled until the photo is
   * in the grid, then one instant scroll — never a smooth one, which would
   * download every row it passed. The tile then takes focus and flashes, so
   * the eye finds it among its neighbours.
   */
  const [jumpingToPhoto, setJumpingToPhoto] = useState<string | null>(null);

  useEffect(() => {
    if (!jumpingToPhoto) return;
    // The favourites filter hid the strip mid-jump: the viewer has moved on,
    // and the photo may not even be in the filtered grid. Checked before the
    // empty-grid wait below — an empty shortlist must not park the jump until
    // the filter is turned off again.
    if (favoritesOnly) {
      flashOnFocus.current = false;
      const frame = requestAnimationFrame(() => setJumpingToPhoto(null));
      return () => cancelAnimationFrame(frame);
    }
    if (rows.length === 0) return;
    const index = photos.findIndex((photo) => photo.id === jumpingToPhoto);
    const rowIndex = index >= 0 ? nav.rowIndexForPhoto.get(index) : undefined;
    if (rowIndex === undefined && hasNextPage) {
      const highlight = highlights.find((h) => h.id === jumpingToPhoto);
      if (!isFetchingNextPage) {
        void (highlight
          ? fetchThrough({ key: highlight.orderKey, id: highlight.id })
          : fetchNextPage());
      }
      return;
    }
    // Not found with nothing left to fetch: deleted since the page loaded, so
    // there is nowhere to go.
    if (rowIndex !== undefined) {
      rowVirtualizer.scrollToIndex(rowIndex, { align: "center" });
      flashOnFocus.current = true;
    }
    // State on the next frame, once the scroll has landed — as the chapter
    // jump does; the focus effect then finds the tile mounted.
    const frame = requestAnimationFrame(() => {
      if (rowIndex !== undefined) {
        setRovingIndex(index);
        setPendingFocusIndex(index);
      }
      setJumpingToPhoto(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [
    jumpingToPhoto,
    favoritesOnly,
    rows.length,
    photos,
    nav,
    highlights,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
    fetchThrough,
    rowVirtualizer,
  ]);

  const onGridKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLUListElement>) => {
      const key = event.key;
      const isGridKey =
        key === "ArrowRight" ||
        key === "ArrowLeft" ||
        key === "ArrowDown" ||
        key === "ArrowUp" ||
        key === "Home" ||
        key === "End";
      if (!isGridKey || photos.length === 0) return;
      event.preventDefault();

      if (key === "Home") return moveRoving(0);
      if (key === "End") return moveRoving(photos.length - 1);
      if (key === "ArrowRight") return moveRoving(Math.min(rovingIndex + 1, photos.length - 1));
      if (key === "ArrowLeft") return moveRoving(Math.max(rovingIndex - 1, 0));

      // ArrowDown/ArrowUp: move to the same visual column in the adjacent
      // row rather than stepping the flat index by a row's length — rows
      // vary in length (justified layout), so a flat step over/undershoots
      // into the wrong row from anywhere but the first column. A promo tile
      // occupies a column without being a landing spot, and a row that is
      // nothing but a promo is stepped over entirely.
      const target = photoInAdjacentRow(nav, rovingIndex, key === "ArrowDown" ? 1 : -1);
      if (target !== null) moveRoving(target);
    },
    [photos.length, rovingIndex, nav, moveRoving],
  );

  const pick = useCallback(
    (index: number, id: string, shiftKey: boolean) => {
      setSelection((prev) =>
        shiftKey ? selectRange(prev, index, (i) => photoIds[i]) : toggleOne(prev, index, id),
      );
    },
    [photoIds],
  );

  /**
   * Asks the server for a signed manifest, then hands it to the ZIP worker.
   *
   * An empty selection means the whole gallery — the same request either way,
   * so "Stáhnout vše" and "Stáhnout vybrané" cannot drift apart, and it works
   * regardless of how much of the paginated grid has loaded client-side.
   */
  const downloadZip = useCallback(
    async (ids: string[]) => {
      setZipState("preparing");
      try {
        const response = await fetch(`/api/g/${encodeURIComponent(token)}/zip`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ photoIds: ids }),
        });
        if (!response.ok) {
          // The UI message stays generic and calm either way — this is only
          // so a real failure is diagnosable from the console instead of a
          // guess, since the route's reason (no_photos, DOWNLOAD_DISABLED,
          // ZIP_NOT_CONFIGURED, ...) would otherwise be silently discarded.
          const body: unknown = await response.json().catch(() => null);
          const reason =
            body && typeof body === "object" && "error" in body ? body.error : response.status;
          console.error(`ZIP manifest request failed: ${String(reason)}`);
          setZipState("error");
          return;
        }

        const { url, manifest } = (await response.json()) as { url: string; manifest: string };

        // A form POST rather than fetch(): the response is gigabytes and must
        // stream straight to disk, never through the page's memory.
        const form = document.createElement("form");
        form.method = "POST";
        form.action = url;
        form.style.display = "none";
        const field = document.createElement("input");
        field.type = "hidden";
        field.name = "manifest";
        field.value = manifest;
        form.append(field);
        document.body.append(form);
        form.submit();
        form.remove();
      } catch (error) {
        console.error("ZIP manifest request threw", error);
        setZipState("error");
      }
    },
    [token],
  );

  /**
   * Slow mode (docs/GALLERY-LOADING.md): on a slow connection the lightbox asks
   * for the 1080 px variant instead of 1920/2560. Null when the connection is
   * not slow. Read once per
   * opening — an event, so the photo's first render already has it (read in an
   * effect, the full size would start at the screen's width and be asked for
   * again a render later) — and kept while the lightbox stays open, so a photo
   * on screen never changes width under the viewer.
   */
  const [slowSizes, setSlowSizes] = useState<string | null>(null);
  /**
   * The viewer moved on before the photo they left had loaded: they are
   * browsing faster than the photos arrive, not waiting for each one.
   */
  const [hurried, setHurried] = useState(false);
  // Read by `move` (an event): kept in a ref so a photo loading does not make
  // a new `move`, and with it a new key listener and gesture handlers.
  const settledRef = useRef({ index: lightboxIndex, loaded: loadedPhotoId, failed: failedPhotoId });
  useLayoutEffect(() => {
    settledRef.current = { index: lightboxIndex, loaded: loadedPhotoId, failed: failedPhotoId };
  }, [lightboxIndex, loadedPhotoId, failedPhotoId]);
  const readConnection = useCallback(() => {
    const signals = connectionSignals([
      process.env.NEXT_PUBLIC_PHOTOS_BASE_URL,
      process.env.NEXT_PUBLIC_SIGNED_IMAGES_URL,
    ]);
    setSlowSizes(isSlowConnection(signals) ? slowLightboxSizes(window.devicePixelRatio) : null);
  }, []);

  /**
   * A photo's full-size `sizes` — one rule for the photo on screen and the
   * neighbours warmed for it, or a preload warms a variant the image then does
   * not use. The screen's width for the linked photo (the page's placeholder
   * already fetched it at that) and while corrections are on (spots are marked
   * on detail).
   */
  const lightboxSizesFor = useCallback(
    (photoId: string) =>
      slowSizes && photoId !== linkedPhoto?.id && !corrections.active ? slowSizes : "100vw",
    [slowSizes, linkedPhoto?.id, corrections.active],
  );

  const openPhoto = useCallback(
    (index: number) => {
      readConnection();
      // A fresh opening heads forward, whatever the last one did: only the
      // photo in that direction is warmed.
      setDirection(1);
      setHurried(false);
      setLightboxIndex(index);
      // A freshly opened photo shows its controls, however the last one was
      // left. Done here rather than in an effect: opening is an event, and an
      // effect would only re-derive it a render later.
      setChromeHidden(false);
      setZoomed(false);
      const photo = photos[index];
      // A "photo view" is a lightbox open, not a thumbnail impression —
      // srcset prefetches would otherwise inflate the numbers.
      if (photo && !reportedPhotos.current.has(photo.id)) {
        reportedPhotos.current.add(photo.id);
        report("PHOTO_VIEW", photo.id);
      }
    },
    [photos, report, readConnection],
  );

  /**
   * The featured film opens in the lightbox at its own place in the grid when
   * that page is loaded — next/previous, the heart and the download all work as
   * on any item. A film past the pages fetched so far plays on its own instead.
   */
  const [filmOnItsOwn, setFilmOnItsOwn] = useState(false);
  const openFeaturedFilm = useCallback(() => {
    if (!featuredFilm) return;
    const index = photos.findIndex((photo) => photo.id === featuredFilm.id);
    if (index >= 0) openPhoto(index);
    else setFilmOnItsOwn(true);
  }, [featuredFilm, openPhoto, photos]);

  /**
   * `photos` is only the pages TanStack Query has fetched so far — the grid's
   * own scroll-triggered fetch (below) never fires while the lightbox is the
   * only thing visible. Wrapping modulo `photos.length` here would silently
   * loop back to photo 1 at the end of the loaded page, hiding every photo
   * past it. Instead: at the boundary, kick off the next page and hold in
   * place — the button's `disabled` state (below) reflects that a fetch is
   * in flight so it doesn't read as unresponsive.
   */
  const move = useCallback(
    (delta: number) => {
      setDirection(delta > 0 ? 1 : -1);
      // Hurried when this moves to another photo before the one being left
      // has loaded. A move held in place (at either end) leaves nothing.
      const { index, loaded, failed } = settledRef.current;
      if (index !== null) {
        const from = Math.min(index, photos.length - 1);
        const leaving = photos[from];
        if (leaving && from + delta >= 0 && from + delta < photos.length) {
          setHurried(!leaving.video && loaded !== leaving.id && failed !== leaving.id);
        }
      }
      setZoomed(false);
      setLightboxIndex((current) => {
        if (current === null) return current;
        // Clamped on the way in for the same reason `activeIndex` is clamped
        // on the way out: the favourites filter can shrink the list under an
        // open lightbox.
        const requested = Math.min(current, photos.length - 1) + delta;
        if (requested >= photos.length) {
          if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
          return current;
        }
        // Holding at photo 1 rather than wrapping to the end, for the mirror
        // image of the reason above: wrapping backwards jumped to the last
        // *loaded* photo, which in an 800-photo gallery is photo 60. It also
        // meant a keyboard user opening photo 1 and pressing the focused
        // "Předchozí" button landed at the far end of the gallery.
        if (requested < 0) return current;
        const next = requested;
        const photo = photos[next];
        if (photo && !reportedPhotos.current.has(photo.id)) {
          reportedPhotos.current.add(photo.id);
          report("PHOTO_VIEW", photo.id);
        }
        return next;
      });
    },
    [photos, report, hasNextPage, isFetchingNextPage, fetchNextPage],
  );

  /**
   * Unhearting the photo you are looking at, while the favourites filter is
   * on, takes it out of `photos` underneath the lightbox. Clamping here lands
   * on its neighbour instead of on nothing; when it was the only one left,
   * `active` goes null and the lightbox closes.
   */
  const activeIndex =
    lightboxIndex === null || photos.length === 0
      ? null
      : Math.min(lightboxIndex, photos.length - 1);
  const active = activeIndex === null ? null : photos[activeIndex];
  // A spot being marked belongs to the photo it was marked on.
  const activeId = active?.id ?? null;
  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect -- reset on a change of photo or mode */
    setPlacingSpot(false);
    setDraftSpot(null);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [activeId, corrections.active]);
  // The lightbox makes room for the corrections panel: beside the photo on a
  // desktop, above the sheet on a phone (docs/CORRECTIONS.md).
  const panelOpen = corrections.active && active !== null;

  /**
   * The grid thumbnail to show under the opening photo. Null when the tile's
   * width isn't known — a photo can only be opened from a tile, so that means
   * the layout hasn't settled yet, and guessing a width here would fetch a
   * variant nothing else uses rather than reusing the cached one.
   */
  const preview = useMemo(() => {
    if (!active) return null;
    const width = tileWidths.get(active.id);
    if (!width) return null;
    return {
      src: srcFor(active.thumbObjectKey ?? active.objectKey, imageGrant),
      sizes: `${Math.ceil(width)}px`,
    };
  }, [active, imageGrant, tileWidths]);
  const activeSelected = active ? selection.ids.has(active.id) : false;
  const lightboxRef = useRef<HTMLDivElement>(null);
  const isLightboxOpen = lightboxIndex !== null;
  // Close is the one control that is always present and always enabled, so it
  // is the only stable landing spot for focus when the lightbox opens.
  useFocusTrap(lightboxRef, isLightboxOpen, lightboxCloseRef);
  // A wheel or a swipe over the dialog must not scroll the grid behind it:
  // that mounts rows and starts their downloads while the viewer waits for
  // the one photo on screen (docs/GALLERY-LOADING.md). The lightbox's own
  // programmatic scroll (keeping the photo's tile in view) still works.
  useScrollLock(isLightboxOpen);

  /**
   * One history entry per open lightbox, not per photo browsed inside it, so
   * the hardware/gesture back button on Android closes the lightbox instead
   * of leaving the gallery entirely. Every close path calls `history.back()`
   * rather than clearing the index directly (see `closeLightbox` below), so
   * opening and closing stay symmetric — popstate is the single place the
   * index actually becomes null.
   */
  useEffect(() => {
    if (!isLightboxOpen) return;
    window.history.pushState({ galleryLightbox: true }, "");
  }, [isLightboxOpen]);

  useEffect(() => {
    function onPopState() {
      setLightboxIndex(null);
      setImagesHeld(false);
      // Forward onto a closed lightbox's entry: the photo it named is not
      // on screen, so the address must not say it is.
      if (photoParam(window.location.search))
        replaceUrl(withPhotoParam(window.location.href, null));
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const closeLightbox = useCallback(() => window.history.back(), []);

  /**
   * "Sdílet fotku": the address already names the open photo (`?foto=`,
   * docs/PHOTO-LINKS.md), so that is what is shared. A phone opens its own
   * share sheet (WhatsApp, Messages…); elsewhere the link is copied and the
   * button says so for a moment.
   */
  const [linkCopiedFor, setLinkCopiedFor] = useState<string | null>(null);
  const sharePhoto = useCallback(
    async (photoId: string) => {
      const url = window.location.href;
      if (typeof navigator.share === "function" && matchMedia("(pointer: coarse)").matches) {
        try {
          await navigator.share({ title, url });
        } catch {
          // Dismissed, or the sheet refused: nothing to undo.
        }
        return;
      }
      try {
        await navigator.clipboard.writeText(url);
        setLinkCopiedFor(photoId);
        setTimeout(() => setLinkCopiedFor((id) => (id === photoId ? null : id)), 2000);
      } catch {
        // No clipboard (an insecure context): the address bar still has it.
      }
    },
    [title],
  );

  /**
   * The address names the photo on screen (`?foto=`, docs/PHOTO-LINKS.md), so
   * it can be sent on. Written into the lightbox's own history entry —
   * replaced as the viewer browses, never pushed, so Back still closes the
   * lightbox in one step and lands on the gallery's address without a photo.
   */
  useEffect(() => {
    if (!isLightboxOpen || !activeId) return;
    const href = withPhotoParam(window.location.href, activeId);
    if (href !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      window.history.replaceState({ galleryLightbox: true }, "", href);
    }
  }, [isLightboxOpen, activeId]);

  /**
   * Arriving on a photo's link opens that photo. The same mechanics as a
   * highlight's jump: pages are pulled until it is in the grid, the grid takes
   * one instant scroll to its row (so closing the lightbox lands there), and
   * the lightbox opens on it. The parameter comes off the gallery's own entry
   * first, so Back from the photo is the gallery, not the photo again. A photo
   * that is gone (deleted, or never in this gallery) opens nothing; the
   * parameter is still taken off, so a dead link is not passed on.
   */
  const [openingPhoto, setOpeningPhoto] = useState<string | null>(null);

  useEffect(() => {
    const id = photoParam(window.location.search);
    if (!id) return;
    const frame = requestAnimationFrame(() => setOpeningPhoto(id));
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    if (!openingPhoto) return;
    const index = photos.findIndex((photo) => photo.id === openingPhoto);
    if (index < 0 && hasNextPage) {
      if (!isFetchingNextPage) void fetchNextPage();
      return;
    }
    if (index >= 0 && rows.length === 0) return;
    replaceUrl(withPhotoParam(window.location.href, null));
    const rowIndex = index >= 0 ? nav.rowIndexForPhoto.get(index) : undefined;
    if (rowIndex !== undefined) rowVirtualizer.scrollToIndex(rowIndex, { align: "center" });
    const frame = requestAnimationFrame(() => {
      if (index >= 0) {
        setRovingIndex(index);
        openPhoto(index);
      } else {
        setImagesHeld(false);
      }
      setAwaitingLinkedPhoto(false);
      setOpeningPhoto(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [
    openingPhoto,
    photos,
    rows.length,
    nav,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
    rowVirtualizer,
    openPhoto,
  ]);

  /**
   * Keeps the URL on the chapter being read, so the address bar is always a
   * link to "here" (docs/CHAPTERS.md §Links). Replaced, never pushed: scrolling
   * must not fill the back button with chapters. Left alone at the very top —
   * a gallery just opened keeps the URL it was opened with, which is also what
   * lets an incoming `#obrad` survive until the jump reads it — and while the
   * lightbox is open, since its history entry is the current one then.
   */
  useEffect(() => {
    if (!showChapters || isLightboxOpen || jumpingTo || window.scrollY === 0) return;
    const anchor = chapters.find((c) => c.id === currentChapterId)?.anchor;
    replaceHash(anchor ? `#${anchor}` : "");
  }, [showChapters, isLightboxOpen, jumpingTo, currentChapterId, chapters]);

  /**
   * "Nepočítat mě" (docs/GUEST-GALLERIES.md §6). The server is told first:
   * once the key is forgotten in this browser, nothing can reach the rows it
   * wrote — a name on uploaded photos would stay there for good. If that
   * request fails the key is kept and the guest is told, rather than being
   * shown "not counted" while their name is still on the server.
   */
  const performOptOut = useCallback(async () => {
    setOptingOut(true);
    setOptOutFailed(false);
    const anonKey = peekViewerId();
    try {
      if (anonKey) {
        const response = await fetch(`/api/g/${encodeURIComponent(token)}/opt-out`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ anonKey }),
        });
        if (!response.ok) throw new Error(`opt-out failed (${response.status})`);
      }
      optOut();
      setConfirmingOptOut(false);
      setMine(new Set());
      // Their credits just disappeared from the server.
      void queryClient.invalidateQueries({ queryKey: ["gallery-photos", token] });
    } catch (error) {
      console.error("[g-gallery/opt-out]", error);
      setOptOutFailed(true);
    } finally {
      setOptingOut(false);
    }
  }, [queryClient, token]);

  /**
   * Always asks first. It cannot be undone from here, and what it takes away
   * is not visible from this gallery alone: the key is forgotten for every
   * gallery, so photos this guest added somewhere else stop being deletable
   * too — `mine` only knows about this one.
   */
  const requestOptOut = useCallback(() => setConfirmingOptOut(true), []);
  const optOutCancelRef = useRef<HTMLButtonElement>(null);

  const toggleChrome = useCallback(() => setChromeHidden((hidden) => !hidden), []);

  /** "15. 8. 2026 · Zámek Liblice · 56 fotek", with any part omitted if it isn't known. */
  const subtitle = [eventDate, venue, ...mediaCounts(t, liveCount, videoCount)]
    .filter(Boolean)
    .join(" · ");

  /**
   * Tapping the photo puts the controls away, and zooming in does too: at that
   * point the viewer is looking at one corner of one photo, and a close button
   * over it is in the way of the only thing they asked for. Hidden means
   * non-interactive as well as invisible — chrome that is faded out but still
   * swallowing taps is worse than chrome that is simply there.
   *
   * `pointer-events-none` alone was not enough: it stops the mouse but leaves
   * every control in the tab order and in the accessibility tree, and the
   * focus trap's own visibility filter (`offsetParent !== null`) does not
   * exclude an `opacity-0` element either — so Tab landed on invisible Close,
   * Next, heart and download buttons. `inert` removes the subtree from both at
   * once. The pointer-events class stays as the floor for anything that does
   * not honour `inert`.
   */
  const chromeInert = chromeHidden || zoomed;
  const chromeClasses = chromeInert
    ? "pointer-events-none opacity-0 transition-opacity duration-200"
    : "opacity-100 transition-opacity duration-200";

  /** The counter's total, the same for the eye and for a screen reader.
   * `liveCount` is the gallery's real total — unlike `photos.length`, it does
   * not depend on how many pages have loaded; the favourites filter narrows to
   * a subset it does not describe, so that keeps the loaded-so-far count. */
  const lightboxTotal = favoritesOnly ? photos.length : liveCount;
  const format = useFormatter();

  // The action row scrolls sideways on a phone (it is wider than the screen);
  // the fade at an edge says there is more, as on the chapter bar.
  const { scrollerRef: actionRowRef, more: actionRowMore } = useSideScroll<HTMLDivElement>(
    active?.id,
  );

  // Focus inside the chrome when it goes inert is dropped to <body> (or left
  // on a control nobody can see), and the next Tab walks the grid behind the
  // dialog. Park it on the dialog itself; the trap keeps it there.
  useEffect(() => {
    if (!chromeInert) return;
    const dialog = lightboxRef.current;
    const focused = document.activeElement;
    if (!dialog) return;
    const lost = !focused || focused === document.body;
    const hidden =
      focused instanceof HTMLElement && dialog.contains(focused) && !!focused.closest("[inert]");
    if (lost || hidden) dialog.focus({ preventScroll: true });
  }, [chromeInert]);

  /**
   * Takes back one of this viewer's own uploads. Irreversible, so it asks —
   * a plain `confirm()`, matching the rest of this codebase's dependency-free
   * UI. The server re-checks that the photo really is theirs; this is the
   * affordance, not the authorisation.
   */
  const deleteMine = useCallback(
    async (photoId: string) => {
      const anonKey = getViewerId();
      if (!anonKey) return;
      if (!confirm(t("deleteConfirm"))) return;

      setDeleting(true);
      try {
        const query = new URLSearchParams({ anonKey, photoId });
        const response = await fetch(
          `/api/g/${encodeURIComponent(token)}/mine?${query.toString()}`,
          { method: "DELETE" },
        );
        if (!response.ok) return;

        setMine((prev) => {
          const next = new Set(prev);
          next.delete(photoId);
          return next;
        });
        // The grid is a cached query; the row is gone server-side, so refetch
        // rather than splicing it out of every page by hand.
        closeLightbox();
        await queryClient.invalidateQueries({ queryKey: ["gallery-photos", token] });
      } finally {
        setDeleting(false);
      }
    },
    [closeLightbox, queryClient, t, token],
  );

  useEffect(() => {
    if (lightboxIndex === null) return;

    function onKey(event: KeyboardEvent) {
      // The name prompt can open on top of the lightbox (favoriting/reacting
      // from inside it) and owns its own Escape handling — without this, its
      // Escape bubbles here and closes the lightbox instead, orphaning the
      // prompt on screen. Typing while it's open must never reach these
      // shortcuts either, which is what previously toggled selection when a
      // viewer's name started with "s".
      if (namePromptFor) return;

      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }
      // A focused video owns Space (play/pause) and the arrows (seek), as it
      // does everywhere else on the web; Escape still closes the lightbox.
      if (target instanceof HTMLMediaElement && event.key !== "Escape") return;

      if (event.key === "Escape") closeLightbox();
      if (event.key === "ArrowRight") move(1);
      if (event.key === "ArrowLeft") move(-1);

      // Space and S both toggle. Space is the reflex; S is there because Space
      // is also "scroll" muscle memory and some keyboards make it awkward.
      if (allowDownload && (event.key === " " || event.key.toLowerCase() === "s")) {
        // Space would otherwise scroll the grid behind the dialog.
        event.preventDefault();
        const index = lightboxIndex;
        const photo = index === null ? undefined : photos[index];
        if (index !== null && photo) pick(index, photo.id, false);
      }
    }

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [allowDownload, closeLightbox, lightboxIndex, move, namePromptFor, photos, pick]);

  /**
   * Warms the photo the viewer is heading to while the current one is on
   * screen (what exactly, and when: below).
   *
   * Without this every swipe is a cold fetch of 120 kB on a phone and up to
   * 600 kB on a retina desktop, so the screen goes blank for as long as that
   * takes — 500 times if the viewer works through the gallery.
   *
   * A <link rel="preload"> with imagesrcset/imagesizes rather than a computed
   * URL: the browser then applies the same candidate-selection it will apply to
   * the real <img>, so the byte range fetched is exactly the one that gets used.
   * Guessing the width would risk warming a variant the browser ignores — the
   * swipe would still stall AND the transformation would be billed twice.
   */
  /**
   * What to warm around the photo on screen, as plain URLs — so the effect
   * below re-runs when these change, not whenever `photos` is a new array
   * (a page arriving would tear the preloads down and restart them).
   *
   * - Thumbnails at once: the next two in the viewer's direction and the
   *   previous one, a few dozen kB each — what the next step draws over the
   *   old photo. Only thumbnails served straight from the bucket, whose URL is
   *   the same whatever width the tile asks for (`widthFreeUrl`).
   * - One full size: the next photo in the viewer's direction, once the photo
   *   on screen has loaded and stayed a moment (LIGHTBOX_WARM_MS) — never
   *   alongside the photo being waited for, and never more than one: the
   *   previous photo has usually been seen (it is in the cache), and three at
   *   once kept a 4G link busy for seconds, so the thumbnails a hurrying
   *   viewer clicks to arrived late (docs/GALLERY-LOADING.md).
   * A video neighbour is never warmed: its poster is fetched at one fixed width
   * of its own, and warming it from this srcset would bill a second variant.
   */
  const warmKey = useMemo(() => {
    if (lightboxIndex === null || photos.length < 2 || !active) return "";
    const at = (index: number) => (index >= 0 && index < photos.length ? photos[index] : undefined);
    const warmable = (photo: GalleryPhoto | undefined): photo is GalleryPhoto =>
      photo !== undefined && photo.id !== active.id && !photo.video;
    const thumbs = [
      at(lightboxIndex + direction),
      at(lightboxIndex + 2 * direction),
      at(lightboxIndex - direction),
    ]
      .filter(warmable)
      // Only those the lightbox will draw: it shows a thumbnail at its tile's width.
      .filter((photo) => tileWidths.has(photo.id))
      .flatMap((photo) => {
        const url = photo.thumbObjectKey
          ? widthFreeUrl(srcFor(photo.thumbObjectKey, imageGrant))
          : null;
        return url ? [url] : [];
      });
    const shown =
      active.video !== null || loadedPhotoId === active.id || failedPhotoId === active.id;
    const fulls = (shown ? [at(lightboxIndex + direction)] : []).filter(warmable).map((photo) => ({
      srcset: fullWidthSrcSet(srcFor(photo.objectKey, imageGrant), imageLoader),
      // The same `sizes` the lightbox will give it, or the preload warms a
      // variant the browser then does not use.
      sizes: lightboxSizesFor(photo.id),
    }));
    return JSON.stringify({ thumbs, fulls });
  }, [
    lightboxIndex,
    photos,
    active,
    direction,
    loadedPhotoId,
    failedPhotoId,
    imageGrant,
    lightboxSizesFor,
    tileWidths,
  ]);

  useEffect(() => {
    if (!warmKey) return;
    const plan = JSON.parse(warmKey) as {
      thumbs: string[];
      fulls: { srcset: string; sizes: string }[];
    };
    const links: HTMLLinkElement[] = [];
    const preload = (fill: (link: HTMLLinkElement) => void) => {
      const link = document.createElement("link");
      link.rel = "preload";
      link.as = "image";
      // Deliberately NO crossOrigin. next/image renders a plain <img> with no
      // crossorigin attribute, and a preload whose CORS mode differs from the
      // eventual request is a cache MISS — the browser would fetch the photo
      // twice, making the swipe no faster and doubling the billed transforms.
      // Verified in a real browser: with crossOrigin="anonymous" set, the
      // preload and the <img> disagreed.
      //
      // Chrome logs "preloaded but not used within a few seconds" when the
      // viewer lingers on a photo. That is inherent to speculative prefetch
      // and not a bug — the warning is the cost of the swipe being instant
      // when they do move.
      fill(link);
      document.head.append(link);
      links.push(link);
    };
    // Thumbnails ahead of the full size, where the browser and the server
    // honour priorities: they are what the next click draws.
    for (const href of plan.thumbs) {
      preload((link) => {
        link.href = href;
        link.fetchPriority = "high";
      });
    }
    const timer = setTimeout(() => {
      for (const full of plan.fulls) {
        preload((link) => {
          link.imageSrcset = full.srcset;
          link.imageSizes = full.sizes;
        });
      }
    }, LIGHTBOX_WARM_MS);
    return () => {
      clearTimeout(timer);
      for (const link of links) link.remove();
    };
  }, [warmKey]);

  // The next page of photos before the lightbox reaches the end of the loaded
  // ones: otherwise "next" on the last loaded photo holds in place while the
  // page is fetched, which reads as the lightbox being stuck. The grid's own
  // scroll trigger never fires while the lightbox covers it.
  useEffect(() => {
    // Not after a failed page: retried as the effect re-runs, it would ask
    // forever while the lightbox stays open (a revoked link, the API down).
    if (lightboxIndex === null || !hasNextPage || isFetchingNextPage || isFetchNextPageError) {
      return;
    }
    // Not alongside the photo an opening waits for (a photo's link near the end
    // of a page): after it has loaded, or once the viewer is hurrying on.
    const onScreen = photos[lightboxIndex];
    const shown =
      !onScreen ||
      onScreen.video !== null ||
      loadedPhotoId === onScreen.id ||
      failedPhotoId === onScreen.id;
    if (!shown && !hurried) return;
    // On screen among the last five loaded.
    if (lightboxIndex >= photos.length - 5) void fetchNextPage();
  }, [
    lightboxIndex,
    photos,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    fetchNextPage,
    loadedPhotoId,
    failedPhotoId,
    hurried,
  ]);

  // Edge to edge on a phone, and above `sm` only the grid's own 4 px gap as
  // an outer margin — the page edge matches the seam between two photos
  // instead of framing the grid, which is what Google Photos does.
  return (
    // Landscape on a notched phone (viewport-fit=cover): the side insets pad
    // the page, so no tile sits under the notch. The grid measures the list's
    // own box, which is inside this padding.
    <main className="mx-auto max-w-[1600px] ps-[env(safe-area-inset-left)] pe-[env(safe-area-inset-right)] pt-5 pb-10 sm:ps-[calc(0.25rem+env(safe-area-inset-left))] sm:pe-[calc(0.25rem+env(safe-area-inset-right))] sm:pt-10 sm:pb-14 lg:pt-12">
      <div aria-live="polite" className="sr-only">
        {selection.ids.size > 0 ? t("selectedCount", { count: selection.ids.size }) : ""}
      </div>
      <div aria-live="polite" className="sr-only">
        {zipState === "preparing" && t("zipPreparingAnnounce")}
        {zipState === "error" && t("zipErrorAnnounce")}
      </div>

      {/* A mark that did not save is the one client-side failure worth
          interrupting for: the whole album selection hangs off these, and the
          state it replaces was sixty red hearts that reached nobody. Fixed to
          the bottom so it is seen while scrolling a long gallery, above the
          lightbox's own z-index so it survives being opened, and dismissible
          because the viewer may simply want to carry on looking. Clear of the
          home indicator, and above the guest uploader's bar when there is
          one (measured: the bar grows with its status lines). */}
      {saveFailed && (
        <div
          role="alert"
          className="bg-brand-ink text-caption fixed inset-x-3 z-[60] mx-auto flex max-w-md items-start gap-3 rounded-xl px-4 py-3 text-white shadow-lg"
          style={{
            bottom:
              uploaderBarHeight > 0
                ? `calc(${uploaderBarHeight}px + 0.75rem)`
                : "max(0.75rem, env(safe-area-inset-bottom))",
          }}
        >
          <span className="flex-1">{t("saveFailed")}</span>
          <button
            type="button"
            onClick={() => setSaveFailed(false)}
            aria-label={t("close")}
            // A 44 px target around the 16 px glyph, pulled into the padding
            // so the toast does not grow for it.
            className="on-media -my-2.5 -me-2.5 flex size-11 shrink-0 items-center justify-center rounded-full text-white/70 hover:text-white active:bg-white/15"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>
      )}
      <header
        className={`${GUTTER} mb-3 flex flex-wrap items-end justify-between gap-x-4 gap-y-3 sm:mb-5`}
      >
        <div>
          {backHref && (
            <a
              href={backHref}
              // A 44 px tall target for a one-line link; the negative margins
              // keep the header's spacing where it was.
              className="text-body text-brand-ink/70 dark:text-brand-tint/70 -mt-2.5 -mb-1.5 inline-flex min-h-11 items-center underline"
            >
              ← {backLabel ?? t("back")}
            </a>
          )}
          <h1 className="text-2xl font-semibold tracking-tight text-balance sm:text-3xl">
            {title}
          </h1>
          {subtitle && (
            <p className="text-body text-brand-ink/70 dark:text-brand-tint/70 mt-0.5">{subtitle}</p>
          )}
          <PhotographerCredit className="text-body text-brand-ink/70 dark:text-brand-tint/70 mt-0.5" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* Touch only: a mouse already reveals both icons on hover, so on a
              desktop this button would be a control for a problem that isn't
              there. `hidden` + `pointer-coarse:contents` on a wrapper rather
              than on the button itself — `IconButton`'s own `inline-flex`
              would otherwise fight an unprefixed `hidden` for the same
              property, and which won would come down to Tailwind's output
              order. On the wrapper the override sits inside a media query, so
              it reliably wins (the `hidden md:block` idiom).

              Gated on the pointer rather than on `(hover: none)`, matching the
              `pointer-coarse:hidden` that hides the idle controls and the rest
              of this file. The two disagree only on a stylus-primary browser
              (`pointer: fine` with no hover), which gets neither the toggle
              nor a hover to reveal the icons with; marking there means opening
              the photo. Phones, tablets and desktops all land on the right
              side of it, so this is a known trade rather than an oversight. */}
          {(allowReactions || allowPrintSelection) && allPhotos.length > 0 && (
            <span className="hidden pointer-coarse:contents">
              <IconButton
                onClick={() => setMarkingMode((prev) => !prev)}
                aria-pressed={markingMode}
                label={t("markingModeLabel")}
                title={markingMode ? t("markingModeOnTitle") : t("markingModeOffTitle")}
                className={markingMode ? "border-brand-primary bg-brand-tint text-brand-ink" : ""}
              >
                {/* The glyphs the button reveals, shown literally — with both
                    enabled a lone heart here would read as a second copy of
                    the favourites filter next to it. */}
                <span className="flex items-center gap-0.5">
                  {allowReactions && (
                    <HeartIcon
                      className={allowPrintSelection ? "h-4 w-4" : "h-5 w-5"}
                      active={markingMode}
                    />
                  )}
                  {allowPrintSelection && (
                    <PrinterIcon className={allowReactions ? "h-4 w-4" : "h-5 w-5"} />
                  )}
                </span>
              </IconButton>
            </span>
          )}
          {/* docs/CORRECTIONS.md — labelled, on every pointer: the couple has
              to find it once, with the PIN in hand. */}
          {corrections.available && allPhotos.length > 0 && (
            <IconButton
              onClick={() => (corrections.active ? corrections.exit() : setPinOpen(true))}
              aria-pressed={corrections.active}
              label={tc("toolbar")}
              title={tc("toolbarTitle")}
              className={
                corrections.active ? "border-brand-primary bg-brand-tint text-brand-ink" : ""
              }
            >
              <PencilIcon />
            </IconButton>
          )}
          {allowReactions && (favorites.size > 0 || favoritesOnly) && (
            <IconButton
              onClick={() => {
                // A selection carries positions as well as ids, and the filter
                // renumbers every position under it — shift-picking a range
                // afterwards would select photos nobody pointed at.
                setSelection(clearSelection());
                setFavoritesOnly((prev) => !prev);
              }}
              aria-pressed={favoritesOnly}
              label={String(favorites.size)}
              title={favoritesOnly ? t("showAllPhotos") : t("showFavoritesOnlyTitle")}
              className={favoritesOnly ? "border-brand-primary bg-brand-tint text-brand-ink" : ""}
            >
              <span className="sr-only">
                {favoritesOnly ? t("showAllPhotos") : t("showFavoritesOnlySr")}
              </span>
              <HeartIcon className="h-5 w-5" active={favoritesOnly} />
            </IconButton>
          )}
          {projectable.length > 0 && (
            <IconButton
              onClick={() => setProjecting(true)}
              label={t("slideshowButtonLabel")}
              title={t("slideshowButtonTitle")}
            >
              <ProjectorIcon />
            </IconButton>
          )}
          {/* The control now renders in every state rather than only when a
              finished archive happens to exist. It used to disappear for the
              whole window between the photographer sending the link and the
              15-minute cron building the archive — and disappear again, for
              everyone, each time a guest added a photo — which reads as a
              broken gallery to the one person who came here to download their
              wedding. The three states are: a ready archive (with its size,
              because 8 GB is a different decision on a phone), the previous
              archive while a rebuild is queued, and an honest "not yet, but
              you can pick photos and take those now". */}
          {allowDownload &&
            selection.ids.size === 0 &&
            (allPhotos.length === 1 ? (
              <IconButton
                disabled={zipState === "preparing"}
                onClick={() => void downloadZip([])}
                label={t("downloadOneLabel")}
                title={allPhotos[0]?.video ? t("downloadOneVideoTitle") : t("downloadOneTitle")}
              >
                <DownloadIcon />
              </IconButton>
            ) : archive.url ? (
              // A pre-built archive is a plain CDN link — no signed manifest,
              // no Worker request, just a download. Above LARGE_ARCHIVE_BYTES it
              // asks first: a delivered wedding is 6-8 GB, and starting that on
              // a phone's data plan is a mistake nobody can take back once the
              // bytes are moving.
              <IconButtonLink
                href={archive.url}
                label={
                  archive.sizeBytes
                    ? t("downloadAllLabelSized", { size: formatBytes(archive.sizeBytes, locale) })
                    : t("downloadAllLabel")
                }
                title={archive.stale ? t("downloadAllStaleTitle") : t("downloadAllTitle")}
                onClick={
                  archive.sizeBytes && archive.sizeBytes >= LARGE_ARCHIVE_BYTES
                    ? (event) => {
                        event.preventDefault();
                        setConfirmingDownload(true);
                      }
                    : undefined
                }
              >
                <DownloadIcon />
              </IconButtonLink>
            ) : (
              allPhotos.length > 0 && (
                <IconButton
                  disabled
                  label={t("archivePreparingLabel")}
                  title={t("archivePreparingTitle")}
                >
                  <DownloadIcon />
                </IconButton>
              )
            ))}
          {stillCount > 0 && (
            <OfflineIconButton
              token={token}
              objectKeys={allPhotos.map((photo) => photo.objectKey)}
              engagedObjectKeys={engagedObjectKeys}
              photoCount={liveCount}
            />
          )}
          <PresenceStrip galleryId={galleryId} optedOut={optedOut} />
          {viewers.length > 0 && <ViewerChips viewers={viewers} />}
        </div>
      </header>

      {featuredFilm && (
        <FeaturedFilmCard
          posterSrc={srcFor(featuredFilm.objectKey, imageGrant)}
          placeholder={featuredFilm.placeholder}
          width={featuredFilm.width}
          height={featuredFilm.height}
          durationMs={featuredFilm.video.durationMs}
          lead={opensOn === "film"}
          imageHeld={imagesHeld}
          onOpen={openFeaturedFilm}
        />
      )}

      {showHighlights && (
        <GalleryHighlights
          highlights={highlights}
          imageGrant={imageGrant}
          jumpingTo={jumpingToPhoto}
          leading={opensOn === "highlights"}
          imagesHeld={imagesHeld}
          onJump={setJumpingToPhoto}
        />
      )}

      {showChapters && !selectionActive && (
        <ChapterBar
          height={CHAPTER_BAR_HEIGHT}
          chapters={chapters}
          currentId={currentChapterId}
          jumpingTo={jumpingTo}
          onJump={setJumpingTo}
        />
      )}

      {(corrections.active || corrections.expired) &&
        (() => {
          // Under the chapter bar and the print summary below, never on them.
          const placement = {
            belowChapters: showChapters,
            printSummary:
              allowPrintSelection &&
              !optedOut &&
              (markingMode || printSelections.size > 0 || printSync.pending > 0)
                ? printOthers.size > 0
                  ? ("tall" as const)
                  : ("short" as const)
                : ("none" as const),
          };
          return corrections.active ? (
            <CorrectionsBar
              photoCount={corrections.photoCount}
              onExit={corrections.exit}
              placement={placement}
            />
          ) : (
            <CorrectionsExpired onReenter={() => setPinOpen(true)} placement={placement} />
          );
        })()}
      {pinOpen && (
        <CorrectionsPinSheet
          onEnter={async (pin) => {
            const result = await corrections.enter(pin);
            if (result.ok) setPinOpen(false);
            return result;
          }}
          onDismiss={() => setPinOpen(false)}
        />
      )}

      {/* The viewer's own running print order (Pavel, 2026-09-27: a bride
          counted 50 marks where the admin showed 28, and nothing on her screen
          could have told her which was right). Sticky so it stays in view
          through a 700-photo grid, zero-height so showing it never shifts the
          virtualised rows under it, and it says whether the marks are actually
          saved — the one thing an optimistic badge on a tile cannot. */}
      {allowPrintSelection &&
        !optedOut &&
        (markingMode || printSelections.size > 0 || printSync.pending > 0) && (
          // `items-start`: in a zero-height flex row the default stretch
          // sized the pill to 0 as well, so its background covered only the
          // padding and the text spilled out over the photos.
          // Under the chapter bar when there is one, rather than over its chips.
          <div
            className={`pointer-events-none sticky z-30 flex h-0 items-start justify-center px-3 ${
              showChapters ? "top-16" : "top-2"
            }`}
          >
            {/* The lightbox chrome's glass (its top bar and counter): it sits
                over photos the same way. Blur only under a fine pointer, as
                there — a blurred layer over a scrolling grid is the one thing
                a low-end phone's GPU notices. */}
            <p
              role="status"
              className="text-body flex min-h-11 max-w-md flex-wrap items-center justify-center gap-x-2 gap-y-0.5 rounded-[22px] bg-black/55 px-4 py-2 text-white pointer-fine:bg-black/40 pointer-fine:backdrop-blur-md"
            >
              <PrinterIcon className="h-4 w-4 shrink-0" />
              <span className="font-medium">
                {t("printSummary", { photos: printSelections.size, pieces: printPieces })}
              </span>
              <span className="text-white/70">
                {printSync.offline && printSync.pending > 0
                  ? t("printSyncOffline", { count: printSync.pending })
                  : printSync.pending > 0 || printSync.busy
                    ? t("printSyncSaving")
                    : t("printSyncSaved")}
              </span>
              {printOthers.size > 0 && (
                <span className="basis-full text-center text-white/70">
                  {t("printSummaryEveryone", everyonePrints)}
                </span>
              )}
            </p>
          </div>
        )}

      {zipState === "error" && selection.ids.size === 0 && (
        <p className={`${GUTTER} -mt-1 mb-3 text-xs text-red-600`}>{t("zipErrorAnnounce")}</p>
      )}

      {allowDownload && photos.length > 0 && selection.ids.size > 0 && (
        <div className="sticky top-0 z-30 mb-3 flex flex-wrap items-center gap-3 border-b bg-white/90 px-4 py-3 backdrop-blur sm:-mx-1 dark:bg-neutral-950/90">
          <button
            type="button"
            onClick={() => setSelection(clearSelection())}
            aria-label={t("clearSelection")}
            // Same 44px icon-button shape as the lightbox's own close button.
            className="hover:bg-brand-tint dark:hover:bg-brand-ink/40 flex h-11 w-11 items-center justify-center rounded-full border transition-colors"
          >
            {/* Same 20px glyph the lightbox's own close button uses. */}
            <CloseIcon className="h-5 w-5" />
          </button>
          <span className="text-sm font-medium">
            {t("selectedCount", { count: selection.ids.size })}
          </span>
          <button
            type="button"
            onClick={() =>
              setSelection((prev) =>
                isAllSelected(prev, photoIds) ? clearSelection() : selectAll(photoIds),
              )
            }
            className="flex min-h-11 items-center text-sm underline"
          >
            {isAllSelected(selection, photoIds) ? t("deselectAll") : t("selectAllLoaded")}
          </button>
          <button
            type="button"
            disabled={zipState === "preparing"}
            onClick={() => void downloadZip(selectedInOrder(selection, photoIds))}
            className="bg-brand-primary hover:bg-brand-primary-dark text-body duration-flip ml-auto flex min-h-11 items-center rounded-full px-4 font-semibold text-white transition-colors disabled:opacity-50"
          >
            {zipState === "preparing"
              ? t("preparingShort")
              : t("downloadSelected", { count: selection.ids.size })}
          </button>
          {zipState === "error" && (
            <span className="text-caption text-admin-danger w-full">{t("zipErrorAnnounce")}</span>
          )}
        </div>
      )}

      {/* Real justified layout (src/lib/justified-layout.ts): every row is
          scaled to fill the width exactly at its own computed height, so no
          photo is cropped. Virtualized by row via useWindowVirtualizer — the
          page itself scrolls, not a boxed inner panel, matching the rest of
          the app. */}
      <ul
        ref={listRef}
        className="relative flex flex-col"
        style={{ height: rowVirtualizer.getTotalSize() }}
        aria-label={t("photosListAriaLabel")}
        onKeyDown={onGridKeyDown}
      >
        {virtualRows.map((virtualRow) => {
          const row = rows[virtualRow.index];
          if (!row) {
            return (
              <li
                key="loading"
                aria-hidden
                className="text-body text-brand-ink/70 dark:text-brand-tint/70 absolute top-0 left-0 flex w-full items-center justify-center"
                style={{
                  height: virtualRow.size,
                  transform: `translateY(${virtualRow.start - rowVirtualizer.options.scrollMargin}px)`,
                }}
              >
                {t("loadingMorePhotos")}
              </li>
            );
          }

          const first = row.items[0]?.item;
          if (first?.kind === "chapter") {
            return (
              <ChapterHeaderRow
                key={gridEntryKey(first, photoIdOf)}
                chapter={first.chapter}
                ordinal={chapters.indexOf(first.chapter) + 1}
                height={virtualRow.size}
                offset={virtualRow.start - rowVirtualizer.options.scrollMargin}
                focusRef={focusChapterRef}
              />
            );
          }

          const rowOnScreen =
            onScreenRows !== null &&
            virtualRow.index >= onScreenRows.startIndex &&
            virtualRow.index <= onScreenRows.endIndex &&
            virtualRow.end > coveredTo;
          return (
            <li
              key={first ? gridEntryKey(first, photoIdOf) : virtualRow.index}
              className="absolute top-0 left-0 flex w-full"
              style={{
                height: virtualRow.size,
                gap: GRID_GAP,
                transform: `translateY(${virtualRow.start - rowVirtualizer.options.scrollMargin}px)`,
              }}
            >
              {row.items.map((entry) => {
                // Taken before the narrowing below: inside the promo branch the
                // entry's photo type is no longer referenced, so `P` would
                // infer as `unknown` and the id accessor with it.
                const key = gridEntryKey(entry.item, photoIdOf);

                // The photographer's credit card (docs/PROMO-CARDS.md). It packs
                // as a landscape frame and is otherwise inert: no photo index,
                // so nothing downstream — lightbox, selection, favourites,
                // print, ZIP — can reach it.
                if (entry.item.kind === "chapter") return null;
                if (entry.item.kind === "promo") {
                  return (
                    <PromoTile
                      key={key}
                      promo={entry.item.promo}
                      width={entry.width}
                      height={entry.height}
                      // Lets the tile beacon a PROMO_CLICK before the new tab
                      // takes over — without it the card is placed blind.
                      token={token}
                    />
                  );
                }

                // Carried on the entry rather than recomputed by summing the
                // lengths of every preceding row — that was both O(rows²) per
                // render and, once a row can hold a non-photo, wrong.
                const { photo, photoIndex: index } = entry.item;
                return (
                  <PhotoTile
                    key={photo.id}
                    photo={photo}
                    // The grid prefers the browser-made thumbnail: already the
                    // right size, so it costs no Cloudflare transformation
                    // (docs/GUEST-GALLERIES.md §9). Null on photos uploaded by a
                    // device that could not make one, which fall back to the
                    // transformed original exactly as before.
                    src={srcFor(photo.thumbObjectKey ?? photo.objectKey, imageGrant)}
                    fallbackSrc={srcFor(photo.objectKey, imageGrant)}
                    width={entry.width}
                    height={entry.height}
                    index={index}
                    priority={virtualRow.index === firstPhotoRow}
                    imageHeld={imagesHeld || landingHeld}
                    row={virtualRow.index}
                    onScreen={rowOnScreen}
                    screenGate={screenGate}
                    tabbable={index === rovingIndex}
                    selectionActive={selectionActive}
                    selected={selection.ids.has(photo.id)}
                    allowDownload={allowDownload}
                    allowReactions={allowReactions}
                    // A film cannot be printed (docs/VIDEO.md).
                    allowPrintSelection={allowPrintSelection && !photo.video}
                    markingMode={markingMode}
                    isFavorite={favorites.has(photo.id)}
                    favoritePulse={savedPulseId === photo.id}
                    favoriteCount={counts.get(photo.id) ?? photo.favoriteCount}
                    reactionState={reactions.get(photo.id)}
                    printQuantity={printSelections.get(photo.id) ?? 0}
                    printOthers={printOthers.get(photo.id) ?? 0}
                    correctionCount={
                      corrections.active ? (corrections.byPhoto.get(photo.id)?.length ?? 0) : 0
                    }
                    onPick={pick}
                    onOpen={openPhoto}
                    onToggleFavorite={toggleFavorite}
                    onIncrementPrint={incrementPrintQuantity}
                    onDecrementPrint={decrementPrintQuantity}
                    onFocus={onTileFocus}
                    registerTileRef={registerTileRef}
                  />
                );
              })}
            </li>
          );
        })}
      </ul>

      {photos.length === 0 && (
        <p className={`${GUTTER} text-body text-brand-ink/70 dark:text-brand-tint/70`}>
          {!favoritesOnly
            ? // Guests can add photos here: "the photographer will add them"
              // would be wrong, right above the bar that says otherwise.
              allowUpload
              ? t("emptyGuestGallery")
              : t("emptyGallery")
            : hasNextPage
              ? t("searchingFavorites")
              : t("noFavoritesYet")}
        </p>
      )}

      {awaitingLinkedPhoto && linkedPhoto && !active && (
        <LinkedPhotoPlaceholder photo={linkedPhoto} imageGrant={imageGrant} />
      )}

      {active && (
        <div
          ref={lightboxRef}
          role="dialog"
          aria-modal="true"
          aria-label={t("lightboxAriaLabel", { index: activeIndex! + 1, total: lightboxTotal })}
          tabIndex={-1}
          className={`fixed inset-0 z-50 flex items-center justify-center bg-black/90 outline-none ${
            panelOpen ? "max-md:pb-[45dvh] md:pr-96" : ""
          }`}
          onClick={closeLightbox}
        >
          {active.video ? (
            <LightboxVideo
              key={active.id}
              video={active.video}
              allowDownload={allowDownload}
              poster={imageLoader({
                src: srcFor(active.objectKey, imageGrant),
                width: 1920,
                quality: QUALITY,
              })}
              onSwipe={move}
            />
          ) : (
            <LightboxPhoto
              photo={active}
              src={srcFor(active.objectKey, imageGrant)}
              preview={preview}
              // Zoomed in, the viewer is asking for detail: the screen's width.
              sizes={zoomed ? "100vw" : lightboxSizesFor(active.id)}
              // Zoomed in, the viewer is asking for detail: no pause.
              settle={hurried && !zoomed}
              loadedId={loadedPhotoId}
              selected={activeSelected}
              onLoad={setLoadedPhotoId}
              onError={setFailedPhotoId}
              onSwipe={move}
              onDismiss={closeLightbox}
              onTap={toggleChrome}
              onZoomChange={setZoomed}
              overlay={
                panelOpen ? (
                  <CorrectionMarkers
                    aspect={aspectOf(active)}
                    comments={corrections.byPhoto.get(active.id) ?? []}
                    draft={draftSpot}
                    placing={placingSpot}
                    onPlace={(point) => {
                      setDraftSpot(point);
                      setPlacingSpot(false);
                    }}
                  />
                ) : undefined
              }
            />
          )}

          <NavButton
            onClick={(event) => {
              event.stopPropagation();
              move(-1);
            }}
            inert={chromeInert}
            // Now that going back at photo 1 holds in place rather than
            // wrapping to the end, the button has to say so — it was the only
            // one of the pair without a disabled state.
            disabled={activeIndex === 0}
            // Landscape on a notched phone puts the safe-area inset on the
            // side, not the bottom; without this the circle sits under it.
            className={`absolute left-0 ps-[env(safe-area-inset-left)] [&:active:enabled>span]:bg-black/70 ${chromeClasses}`}
            aria-label={t("previous")}
          >
            <ChevronLeftIcon />
          </NavButton>
          <NavButton
            onClick={(event) => {
              event.stopPropagation();
              move(1);
            }}
            inert={chromeInert}
            disabled={activeIndex! >= photos.length - 1 && !hasNextPage}
            className={`absolute right-0 pe-[env(safe-area-inset-right)] [&:active:enabled>span]:bg-black/70 ${panelOpen ? "md:right-96" : ""} ${chromeClasses}`}
            aria-label={t("next")}
          >
            <ChevronRightIcon />
          </NavButton>
          <div
            // Landscape on a notched phone: the insets are on the sides.
            className={`absolute inset-x-0 top-0 flex items-center gap-3 p-4 ps-[max(1rem,env(safe-area-inset-left))] pe-[max(1rem,env(safe-area-inset-right))] pt-[max(1rem,env(safe-area-inset-top))] ${panelOpen ? "md:right-96" : ""} ${chromeClasses}`}
            inert={chromeInert}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center gap-1 rounded-full bg-black/55 px-2 py-1.5 pointer-fine:bg-black/40 pointer-fine:backdrop-blur-md">
              <button
                ref={lightboxCloseRef}
                type="button"
                onClick={closeLightbox}
                aria-label={t("close")}
                className="on-media flex h-11 w-11 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15 active:bg-white/25"
              >
                <CloseIcon className="h-5 w-5" />
              </button>

              {mine.has(active.id) && (
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => void deleteMine(active.id)}
                  className="flex h-11 items-center rounded-full px-3 text-sm text-white transition-colors hover:bg-white/15 active:bg-white/25 disabled:opacity-50"
                >
                  {deleting ? t("deleting") : t("deleteMyPhoto")}
                </button>
              )}

              {allowDownload && (
                <button
                  type="button"
                  onClick={() => pick(activeIndex!, active.id, false)}
                  aria-pressed={activeSelected}
                  aria-label={activeSelected ? t("selected") : t("select")}
                  className={`flex h-11 w-11 items-center justify-center rounded-full text-white transition-colors active:bg-white/25 ${
                    activeSelected ? "" : "hover:bg-white/15"
                  }`}
                >
                  {activeSelected ? (
                    <CheckCircleIcon className="text-brand-primary h-5 w-5" />
                  ) : (
                    <CheckIcon className="h-5 w-5" />
                  )}
                </button>
              )}
            </div>

            {/* `lightboxTotal`: the gallery's real total (see there), so the
                counter never needs a "+" to hedge an incomplete count — except
                in favourites-only mode, which counts what has loaded. Numbers
                in the viewer's locale ("1 234" in Czech), as ICU's # does in
                every message. Full white: 70 % on the glass failed contrast. */}
            <span className="ml-auto shrink-0 rounded-full bg-black/55 px-3 py-1.5 text-sm text-white tabular-nums pointer-fine:bg-black/40 pointer-fine:backdrop-blur-md">
              {format.number(activeIndex! + 1)} / {format.number(lightboxTotal)}
              {favoritesOnly && hasNextPage && "+"}
            </span>
          </div>

          {/* Who added a guest photo — the promise the name sheet made ("it'll
              appear with the photos you add"). Its own row just above the
              controls rather than in the top bar: on a guest's own photo the
              top bar already carries "Smazat mou fotku", and on a phone the
              name was truncated to its first letter there. Icon and name, no
              verb: Czech would have to guess přidal/přidala, and a name cannot
              be declined into "od Petry" without knowing it. */}
          {active.uploaderName && (
            <div
              className={`pointer-events-none absolute inset-x-0 bottom-[calc(max(1rem,calc(env(safe-area-inset-bottom)+0.5rem))+4rem)] flex justify-center px-4 ${chromeClasses}`}
              inert={chromeInert}
            >
              <span className="flex max-w-full min-w-0 items-center gap-1.5 rounded-full bg-black/55 px-3 py-1.5 text-sm text-white/85 pointer-fine:bg-black/40 pointer-fine:backdrop-blur-md">
                <CameraIcon className="h-4 w-4 shrink-0" />
                <span className="sr-only">{t("uploaderLabel")}: </span>
                <span className="truncate">{active.uploaderName}</span>
              </span>
            </div>
          )}

          {/* Heart + five reactions + printer + download is ~396 px of 44 px
              targets; an iPhone SE is 375 and plenty of Androids are 360, so
              this bar overflowed off both edges. It scrolls sideways within
              the viewport rather than wrapping: a control bar that becomes two
              rows moves every button the viewer had just learned the position
              of. `bottom` clears the home indicator — the guest uploader was
              the only surface in the app already doing this. The edge that has
              more to show fades out (the chapter bar's `edgeMask`), so the row
              reads as scrollable rather than cut off; `overscroll-x-contain`
              keeps a swipe that reaches its end from turning into Back. */}
          <div
            ref={actionRowRef}
            className={`absolute bottom-[max(1rem,calc(env(safe-area-inset-bottom)+0.5rem))] ${panelOpen ? "max-md:bottom-[calc(45dvh+0.5rem)]" : ""} flex max-w-[calc(100vw-1.5rem-env(safe-area-inset-left)-env(safe-area-inset-right))] [scrollbar-width:none] items-center gap-1 overflow-x-auto overscroll-x-contain rounded-full bg-black/55 px-2 py-1.5 [-ms-overflow-style:none] pointer-fine:bg-black/40 pointer-fine:backdrop-blur-md [&::-webkit-scrollbar]:hidden ${chromeClasses}`}
            style={{
              maskImage: edgeMask(actionRowMore),
              WebkitMaskImage: edgeMask(actionRowMore),
            }}
            inert={chromeInert}
            onClick={(event) => event.stopPropagation()}
          >
            {allowReactions && (
              <>
                <HeartButton
                  active={favorites.has(active.id)}
                  count={counts.get(active.id) ?? active.favoriteCount}
                  onClick={() => toggleFavorite(active.id)}
                  pulse={savedPulseId === active.id}
                  size="lg"
                  bare
                />
                <ReactionBar
                  state={reactions.get(active.id)}
                  onPick={(kind) => toggleReaction(active.id, kind)}
                />
              </>
            )}
            {allowPrintSelection && !active.video && (
              <PrinterButton
                quantity={printSelections.get(active.id) ?? 0}
                others={printOthers.get(active.id) ?? 0}
                onIncrement={() => incrementPrintQuantity(active.id)}
                onDecrement={() => decrementPrintQuantity(active.id)}
                size="lg"
                bare
              />
            )}
            {allowDownload && (
              <button
                type="button"
                disabled={zipState === "preparing"}
                onClick={() => void downloadZip([active.id])}
                aria-label={
                  zipState === "preparing" ? t("preparingDownload") : t("downloadOriginal")
                }
                className="flex h-11 w-11 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15 active:bg-white/25 disabled:opacity-50"
              >
                <DownloadIcon className="h-5 w-5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => void sharePhoto(active.id)}
              aria-label={t("sharePhoto")}
              title={t("sharePhoto")}
              className="flex h-11 w-11 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15 active:bg-white/25"
            >
              {linkCopiedFor === active.id ? (
                <CheckIcon className="h-5 w-5" />
              ) : (
                <ShareIcon className="h-5 w-5" />
              )}
            </button>
            <span className="sr-only" role="status">
              {linkCopiedFor === active.id ? t("photoLinkCopied") : ""}
            </span>
          </div>
          {panelOpen && (
            <CorrectionsPanel
              key={active.id}
              draftKey={correctionDraftKey(galleryId, active.id)}
              fileName={active.fileName}
              comments={corrections.byPhoto.get(active.id) ?? []}
              placing={placingSpot}
              // Films get words only: a spot on a poster frame means nothing.
              canMarkSpot={!active.video}
              draft={draftSpot}
              onPlacingChange={setPlacingSpot}
              onClearDraft={() => setDraftSpot(null)}
              onCreate={async (body) => {
                const result = await corrections.create(
                  active.id,
                  body,
                  draftSpot?.x ?? null,
                  draftSpot?.y ?? null,
                  correctionDraftKey(galleryId, active.id),
                );
                // `session`: the key ran out under the text. It is kept (with
                // its spot) and sent again once the PIN is entered again.
                if (result !== "error") setDraftSpot(null);
                if (result === "session") setPinOpen(true);
                return result === "ok";
              }}
              onUpdate={(id, body) => corrections.update(id, { body })}
              onRemove={corrections.remove}
            />
          )}
        </div>
      )}

      {filmOnItsOwn && featuredFilm && (
        <FilmDialog label={t("featuredFilm")} onClose={() => setFilmOnItsOwn(false)}>
          <LightboxVideo
            video={featuredFilm.video}
            allowDownload={allowDownload}
            poster={imageLoader({
              src: srcFor(featuredFilm.objectKey, imageGrant),
              width: 1920,
              quality: QUALITY,
            })}
            // Nothing to move to: the film is the whole dialog.
            onSwipe={() => {}}
          />
        </FilmDialog>
      )}

      {confirmingDownload && archive.url && (
        <DownloadAllPrompt
          href={archive.url}
          sizeBytes={archive.sizeBytes}
          items={mediaCounts(t, liveCount, videoCount).join(", ")}
          galleryTitle={title}
          onClose={() => setConfirmingDownload(false)}
        />
      )}

      {confirmingOptOut && (
        <Sheet
          title={t("optOutConfirmTitle")}
          hint={t("optOutConfirmHint")}
          onSubmit={() => void performOptOut()}
          // Cancel, not the irreversible button: Enter or Space straight after
          // the sheet opens must not confirm what the guest has not read.
          initialFocusRef={optOutCancelRef}
          onDismiss={() => {
            setConfirmingOptOut(false);
            setOptOutFailed(false);
          }}
        >
          {optOutFailed && (
            <p role="alert" className="text-body text-admin-danger mb-2 dark:text-red-400">
              {t("optOutFailed")}
            </p>
          )}
          <button
            type="submit"
            disabled={optingOut}
            className={`${SHEET_PRIMARY} disabled:cursor-not-allowed disabled:opacity-55`}
          >
            {t("optOut")}
          </button>
          <button
            ref={optOutCancelRef}
            type="button"
            className={SHEET_SECONDARY}
            onClick={() => {
              setConfirmingOptOut(false);
              setOptOutFailed(false);
            }}
          >
            {t("optOutCancel")}
          </button>
        </Sheet>
      )}

      {namePromptFor && (
        <NamePrompt
          onSubmit={(name) => {
            const photoId = namePromptFor;
            const kind = pendingReaction;
            const printQuantity = pendingPrint;
            // The optimistic write happened before the prompt appeared, so its
            // undo was parked rather than recreated here — only the handler
            // that made the change knows what it replaced.
            const revert = pendingRevert.current ?? (() => {});
            pendingRevert.current = null;
            setNamePromptFor(null);
            setPendingReaction(null);
            setPendingPrint(null);
            if (name) setViewerName(name);
            else dismissNamePrompt();

            // The prompt interrupts exactly one action; resume that one only.
            const sent = kind
              ? sendReaction(photoId, kind, name || undefined, revert)
              : printQuantity !== null
                ? resumePrints()
                : sendFavorite(photoId, true, name || undefined, revert);
            // The same name credits this guest's own uploads, and it only
            // reaches the server with the request above — refetch after it,
            // not before, or the credits come back unchanged.
            if (name && mine.size > 0) {
              void sent.then(() =>
                queryClient.invalidateQueries({ queryKey: ["gallery-photos", token] }),
              );
            }
          }}
        />
      )}

      <footer className="text-caption text-brand-ink/70 dark:text-brand-tint/70 mx-4 mt-10 border-t pt-4 sm:mx-3">
        {/* In the footer, not the toolbar (Pavel, 2026-09-23): the language is
            autodetected, so almost nobody needs the switch — and the toolbar
            over the photos is the one place every guest looks. Whoever does
            need it finds it where every site keeps it. */}
        <LocaleSwitcher className="mb-4" />
        {!optedOut ? (
          <p>
            {t("privacyNotice")}{" "}
            <button
              type="button"
              className="underline disabled:opacity-50"
              disabled={optingOut}
              onClick={requestOptOut}
            >
              {t("optOut")}
            </button>
            {optOutFailed && !confirmingOptOut && (
              <span role="alert" className="text-admin-danger ms-2 dark:text-red-400">
                {t("optOutFailed")}
              </span>
            )}
          </p>
        ) : (
          <p>{t("optedOutNotice")}</p>
        )}

        {/* Moving a selection to another device (docs/PLAN.md §8a). In the
            footer rather than the toolbar: it is something a viewer goes
            looking for once, after noticing their hearts are missing on the
            laptop — not a control that should sit over the photos. Hidden for
            an opted-out viewer, who by definition has nothing stored to move. */}
        {!optedOut && (allowReactions || allowPrintSelection) && (
          <div className="mt-4">
            <ViewerTransferPanel token={token} />
          </div>
        )}

        <SiteFooterIdentity className="mt-4" />
      </footer>

      {projecting && (
        <Slideshow
          photos={projectable}
          imageGrant={imageGrant}
          onClose={() => setProjecting(false)}
          onRefresh={() => {
            void queryClient.invalidateQueries({ queryKey: ["gallery-photos", token] });
          }}
        />
      )}

      {allowUpload && (
        // Measured for the save-failed toast (`uploaderBarHeight`).
        <div ref={uploaderRef}>
          <GuestUploader
            token={token}
            onUploaded={async () => {
              await queryClient.invalidateQueries({ queryKey: ["gallery-photos", token] });
              // Newly uploaded photos are deletable straight away, so the
              // "mine" set has to catch up with what just landed.
              const anonKey = getViewerId();
              if (anonKey) setMine(new Set(await fetchMyPhotoIds(token, anonKey)));
            }}
            onRenamed={() => queryClient.invalidateQueries({ queryKey: ["gallery-photos", token] })}
          />
        </div>
      )}
    </main>
  );
}

interface PhotoTileProps {
  photo: GalleryPhoto;
  src: string;
  /** The transformed original, used when `src` is a thumbnail that 404s. */
  fallbackSrc: string;
  width: number;
  height: number;
  index: number;
  priority: boolean;
  /** A photo's link is loading or open: the tile holds its image back, showing
   * only the blur over its colour. */
  imageHeld?: boolean;
  /** The tile's row in the grid: on screen, the rows go from the top. */
  row: number;
  /** In a row on screen, not in the overscan around it. */
  onScreen: boolean;
  /** Says when this tile may fetch, and on screen waits until it has drawn (src/lib/screen-gate.ts). */
  screenGate: ScreenGate;
  tabbable: boolean;
  selectionActive: boolean;
  selected: boolean;
  allowDownload: boolean;
  allowReactions: boolean;
  allowPrintSelection: boolean;
  /** Marking mode: pin the heart and the printer onto every tile. */
  markingMode: boolean;
  isFavorite: boolean;
  /** The server just confirmed this photo's favourite — the heart pops once. */
  favoritePulse: boolean;
  favoriteCount: number;
  reactionState: PhotoReactionState | undefined;
  printQuantity: number;
  /** Copies everyone else has marked on this photo. */
  printOthers?: number;
  /** Corrections on it, shown only while the corrections mode is on. */
  correctionCount?: number;
  onPick: (index: number, id: string, shiftKey: boolean) => void;
  onOpen: (index: number) => void;
  onToggleFavorite: (photoId: string) => void;
  onIncrementPrint: (photoId: string) => void;
  onDecrementPrint: (photoId: string) => void;
  onFocus: (index: number) => void;
  registerTileRef: (index: number, el: HTMLButtonElement | null) => void;
}

/**
 * Memoized so a state change anywhere else in the gallery (a favorite on a
 * different photo, the selection toolbar, the lightbox) doesn't re-render
 * every other tile — only the primitives a specific tile actually depends on
 * are passed in, and every callback is a stable top-level reference.
 *
 * Exported for its colocated test only.
 */
export const PhotoTile = memo(function PhotoTile({
  photo,
  src,
  fallbackSrc,
  width,
  height,
  index,
  priority,
  imageHeld = false,
  row,
  onScreen,
  screenGate,
  tabbable,
  selectionActive,
  selected,
  allowDownload,
  allowReactions,
  allowPrintSelection,
  markingMode,
  isFavorite,
  favoritePulse,
  favoriteCount,
  reactionState,
  printQuantity,
  printOthers = 0,
  correctionCount = 0,
  onPick,
  onOpen,
  onToggleFavorite,
  onIncrementPrint,
  onDecrementPrint,
  onFocus,
  registerTileRef,
}: PhotoTileProps) {
  const t = useTranslations("gallery");
  // Kept alongside the parent's registration so the long press below can ask
  // whether a touch actually landed on the photo — see `onTouchStart`.
  const tileButton = useRef<HTMLButtonElement | null>(null);
  const setButtonRef = useCallback(
    (el: HTMLButtonElement | null) => {
      tileButton.current = el;
      registerTileRef(index, el);
    },
    [index, registerTileRef],
  );
  // A thumbnail can be recorded on the row while its object is gone from the
  // bucket. Without this the tile stays empty for good, even though the
  // original is right there and every other surface can render it.
  const [thumbnailFailed, setThumbnailFailed] = useState(false);

  // The screen first, from the top (docs/GALLERY-LOADING.md): on screen, the tile
  // holds the rows below and off screen back until its image has drawn — or
  // failed for good, or for at most SCREEN_WAIT_MS from asking for it: a tile
  // that never draws must not hold the rest back. It fetches its image when the
  // gate says so. A tile that has drawn keeps its image; so does one on screen
  // that is on its way (an overscan row scrolled into view, a row above coming
  // on screen, a new `src` replacing a photo on show): those bytes have arrived.
  // One off screen that has not drawn lets its download go when the gate shuts
  // for the next row coming on screen — measured, keeping those running made
  // scrolling a screen in Firefox on Slow 4G 7.4 s instead of 2.4 s. Drawn is for
  // this `src`: off screen, a new one (a fresh grant, a replaced photo) waits its
  // turn like any other.
  const mayFetch = useSyncExternalStore(
    screenGate.subscribe,
    () => rowMayFetch(screenGate.turn(), row, onScreen),
    () => false,
  );
  const [settledSrc, setSettledSrc] = useState<string | null>(null);
  const settled = settledSrc === src;
  const [fetching, setFetching] = useState(false);
  const showImage = !imageHeld && (settled || mayFetch || (onScreen && fetching));
  if (showImage !== fetching) setFetching(showImage);
  useEffect(() => {
    if (!onScreen || settled) return;
    screenGate.wait(photo.id, row);
    return () => screenGate.done(photo.id);
  }, [onScreen, settled, screenGate, photo.id, row]);
  // Apart from the wait above: asked for only when its turn comes, and leaving
  // the gate and joining it again would let the next row through. Giving up
  // counts as settled, so the tile keeps trying without the gate holding for it.
  useEffect(() => {
    if (!onScreen || settled || !showImage) return;
    const deadline = setTimeout(() => setSettledSrc(src), SCREEN_WAIT_MS);
    return () => clearTimeout(deadline);
  }, [onScreen, settled, showImage, src]);

  // Local to this tile, not shared — a touch gesture and the synthetic click
  // that follows it always target the same DOM node, so there is no reason
  // for this to live in the parent (and mutating a ref passed down as a prop
  // is against the rules-of-hooks lint now enforced here).
  const longPress = useRef<{
    timer: number | null;
    fired: boolean;
    start: { x: number; y: number } | null;
  }>({
    timer: null,
    fired: false,
    start: null,
  });

  const cancelLongPress = useCallback(() => {
    if (longPress.current.timer !== null) {
      clearTimeout(longPress.current.timer);
      longPress.current.timer = null;
    }
  }, []);

  // The scrim behind the bottom-right heart, so a white glyph survives a bright
  // photo. It was written as `group-hover:after:` / `group-focus-within:after:`,
  // which Tailwind compiles to `:is(:where(.group):hover *)::after` — matching a
  // *descendant* of `.group`. This div carries `.group` itself and has no
  // `.group` above it, so neither rule could ever match: the scrim only ever
  // appeared through the `pointer-coarse:after:opacity-100` that put it on
  // every phone permanently. Plain `hover:` / `focus-within:` is the
  // self-referential form that actually fires.
  const scrimClasses = markingMode
    ? "after:opacity-100"
    : "after:opacity-0 hover:after:opacity-100 focus-within:after:opacity-100";

  return (
    <div
      // With downloads on, a long press is our selection gesture: iOS's own
      // long-press menu ("Save to Photos", "Copy") must not open over it.
      className={`group relative shrink-0 select-none after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-16 after:bg-gradient-to-t after:from-black/45 after:to-transparent after:transition-opacity ${allowDownload ? "[-webkit-touch-callout:none]" : ""} ${scrimClasses}`}
      style={{ width, height }}
      onTouchStart={(event) => {
        if (!allowDownload) return;
        // Only a touch on the photo itself arms the long press. The heart, the
        // printer and the checkbox are absolutely positioned siblings *over*
        // the tile's button but still children of this div, so their
        // `touchstart` bubbles here — and a press held on the heart would both
        // toggle the favourite and drop the viewer into the download
        // selection. Reachable before only on a set heart or the print
        // stepper, since nothing idle was drawn on touch; marking mode puts
        // one of these on every tile in the gallery.
        if (!tileButton.current?.contains(event.target as Node)) return;
        const touch = event.touches[0];
        longPress.current.fired = false;
        longPress.current.start = touch ? { x: touch.clientX, y: touch.clientY } : null;
        longPress.current.timer = window.setTimeout(() => {
          longPress.current.fired = true;
          onPick(index, photo.id, false);
        }, LONG_PRESS_MS);
      }}
      // A finger held still still wobbles by a pixel or two, and a touchmove
      // fires for each: only a move past the tap slop is a scroll that should
      // cancel the press.
      onTouchMove={(event) => {
        const start = longPress.current.start;
        const touch = event.touches[0];
        if (
          start &&
          touch &&
          Math.abs(touch.clientX - start.x) <= TAP_SLOP_PX &&
          Math.abs(touch.clientY - start.y) <= TAP_SLOP_PX
        ) {
          return;
        }
        cancelLongPress();
      }}
      onTouchEnd={cancelLongPress}
      onTouchCancel={cancelLongPress}
      // A long press otherwise raises the browser's "save image" sheet on top
      // of the selection we just made.
      onContextMenu={(event) => {
        if (selectionActive) event.preventDefault();
      }}
    >
      <button
        ref={setButtonRef}
        type="button"
        tabIndex={tabbable ? 0 : -1}
        onFocus={() => onFocus(index)}
        onClick={(event) => {
          // The long press already acted; the click it synthesises must not
          // toggle the same photo straight back off.
          if (longPress.current.fired) {
            longPress.current.fired = false;
            return;
          }
          // While a selection is active the tile extends it rather than
          // opening the lightbox — otherwise picking 40 photos means 40
          // precise taps on a small circle.
          if (selectionActive) {
            onPick(index, photo.id, event.shiftKey);
            return;
          }
          onOpen(index);
        }}
        // Selected uses one fixed brand colour for every tile — matching the
        // checkbox's own `bg-brand-primary` — instead of each photo's own
        // placeholder colour showing through the frame the shrink leaves.
        // Unselected keeps that placeholder as its background — the photo
        // blurred, over its colour (src/lib/thumbhash.ts) — so the grid still
        // fills in with the picture itself instead of grey holes while the
        // photo is loading.
        //
        // `on-media` is the white focus ring: the default brown one is 1.9:1
        // against a photograph. The clip that used to live here moved to the
        // wrapper below, because the ring's dark outer halo is a box-shadow
        // drawn outside the border box and `overflow-hidden` would eat it.
        //
        // `active:brightness-90`: the press itself shows, now that the
        // platform's tap highlight is off (globals.css).
        className={`on-media relative block h-full w-full active:brightness-90 ${selected ? "bg-brand-primary" : ""}`}
        style={
          selected ? undefined : blurStyle(photo.thumbhash, placeholderStyle(photo.placeholder))
        }
        aria-label={
          selectionActive
            ? t("selectPhoto", { fileName: photo.fileName })
            : photo.video
              ? t("openVideo", {
                  fileName: photo.fileName,
                  duration: photo.video.durationMs
                    ? formatDuration(photo.video.durationMs)
                    : "none",
                })
              : t("openPhoto", { fileName: photo.fileName })
        }
      >
        <span className="absolute inset-0 block overflow-hidden">
          {showImage && (
            <Image
              // The button around this image is what a screen reader announces
              // (`aria-label` below); an `alt` here would read "DSC_1234.jpg"
              // straight after it, which tells nobody anything.
              alt=""
              src={thumbnailFailed ? fallbackSrc : src}
              onLoad={() => setSettledSrc(src)}
              // Failed for good once the fallback has failed too — or at once
              // when there is no thumbnail and the fallback is the same image.
              onError={() =>
                thumbnailFailed || src === fallbackSrc
                  ? setSettledSrc(src)
                  : setThumbnailFailed(true)
              }
              fill
              sizes={`${Math.ceil(width)}px`}
              // Not next/image's `priority`: since Next 16 that is only a
              // `<link rel=preload>`, which Chrome still fetches at Low, level
              // with every lazy tile. What gets the row on screen first is the
              // fetch priority itself. Eager on screen: the gate already said
              // when, and a hidden tab never runs what starts a lazy image, so a
              // guest switching apps would come back to the next row not asked for.
              loading={priority || onScreen ? "eager" : undefined}
              fetchPriority={priority ? "high" : undefined}
              // A real justified layout — object-contain would letterbox a tile
              // sized to the photo's own aspect ratio, so `fill` + the exact
              // rendered box is enough; no crop, no letterbox.
              className={`duration-toggle object-cover transition-transform ${
                selected ? "scale-90" : "hover:scale-105"
              }`}
            />
          )}
        </span>
        {photo.video && (
          // Top right is free on a video tile: it never carries the printer.
          // State, not an affordance — the whole tile is the button.
          <span
            aria-hidden
            className="pointer-events-none absolute top-2 right-2 flex items-center gap-1 rounded-full bg-black/55 py-1 ps-1.5 pe-2 text-xs font-medium text-white tabular-nums"
          >
            <PlayIcon className="h-3.5 w-3.5" />
            {photo.video.durationMs ? formatDuration(photo.video.durationMs) : null}
          </span>
        )}
      </button>
      {allowDownload && (
        <SelectCheck
          selected={selected}
          pinned={selectionActive}
          onPick={(shiftKey) => onPick(index, photo.id, shiftKey)}
          fileName={photo.fileName}
        />
      )}
      {allowPrintSelection && (
        <PrinterButton
          quantity={printQuantity}
          others={printOthers}
          onIncrement={() => onIncrementPrint(photo.id)}
          onDecrement={() => onDecrementPrint(photo.id)}
          pinned={markingMode}
          className="absolute top-2 right-2"
        />
      )}
      {allowReactions && (
        <>
          <HeartButton
            active={isFavorite}
            count={favoriteCount}
            onClick={() => onToggleFavorite(photo.id)}
            pulse={favoritePulse}
            pinned={markingMode}
            className="absolute right-2 bottom-2"
          />
          <ReactionBadge state={reactionState} />
        </>
      )}
      {correctionCount > 0 && <CorrectionBadge count={correctionCount} />}
    </div>
  );
});

/**
 * The heart, on a tile and in the lightbox.
 *
 * On a tile it is deliberately almost nothing: a white heart with a shadow, no
 * disc behind it. The disc it used to have put a 44 px dark circle on top of
 * every photo in the gallery — the same objection `SelectCheck` below is
 * already written to avoid — and a wedding gallery is not improved by five
 * hundred of them sitting on people's faces.
 *
 * An *unset* heart is an affordance, so with a mouse it fades in on hover and
 * on touch it is not rendered at all: the grid on a phone shows state, never a
 * menu of actions, which is how Google Photos and Apple Photos treat a
 * thumbnail — nothing but state badges, favouriting happens in the detail
 * view. Substituting permanent visibility for the missing hover put two icons
 * over every photo in the gallery. Touch reaches the same heart through the
 * lightbox, where it is a full-size control on a bar of its own.
 *
 * Note that the proofing galleries do *not* settle it this way: Pixieset keeps
 * a heart in the corner of every photo, and ShootProof moves the proofing
 * controls to a thumb-height bar on mobile rather than hiding them. Their
 * grid's job is picking, not browsing, and this one's is both — so if marking
 * a long gallery on a phone turns out to be the common case, the answer is a
 * visible mode that pins these back onto the tiles, not a hidden gesture.
 *
 * A *set* heart, or one carrying somebody else's count, is information rather
 * than an affordance, so that one stays at full strength everywhere.
 *
 * Exported for its colocated test only: whether a tile's control is reachable
 * on touch is decided entirely by these class strings, so that is what the
 * test asserts.
 */
export function HeartButton({
  active,
  count,
  onClick,
  pulse = false,
  pinned = false,
  className = "",
  size = "sm",
  bare = false,
}: {
  active: boolean;
  count: number;
  onClick: () => void;
  /** The server just confirmed this favourite — play the one-shot pop. */
  pulse?: boolean;
  /** Marking mode is on, so every heart shows without waiting for a hover. */
  pinned?: boolean;
  className?: string;
  /** "lg" is the lightbox's larger badge; "sm" (default) is the compact grid-tile badge — both keep a ≥44px touch target. */
  size?: "sm" | "lg";
  /** True inside the lightbox's shared blurred bar, which already supplies the background. */
  bare?: boolean;
}) {
  const t = useTranslations("gallery");
  const sizeClasses =
    size === "lg"
      ? "min-h-11 min-w-11 px-2.5 py-1.5 text-sm"
      : "min-h-11 min-w-11 px-2 py-1 text-xs drop-shadow-[0_1px_3px_rgba(0,0,0,0.75)]";
  // Somebody else's heart on the photo is a count worth reading, so a tile
  // with one stays visible even before this viewer has hearted it — as does
  // every heart once the viewer has asked for marking mode.
  const alwaysOn = !bare && (pinned || active || count > 0);
  const restingClasses = bare
    ? "hover:bg-white/15 active:bg-white/25"
    : // Fades in under a mouse. `pointer-coarse:hidden` rather than a mere
      // `opacity-0`, so a phone is not left with an invisible 44px tap target
      // sitting in the corner of every photo.
      "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:hidden";
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      aria-label={active ? t("removeFromFavorites") : t("addToFavorites")}
      className={`on-media duration-flip flex items-center justify-center gap-1 rounded-full text-white transition-opacity ${sizeClasses} ${
        alwaysOn ? "opacity-100" : restingClasses
      } ${className}`}
    >
      <HeartIcon className={size === "lg" ? "h-5 w-5" : "h-4 w-4"} active={active} pulse={pulse} />
      {count > 0 && <span className="tabular-nums">{count}</span>}
    </button>
  );
}

/**
 * The printer, top-right on a tile and in the lightbox.
 *
 * Unset, it is a single round tap target — same "almost nothing" treatment
 * as HeartButton above, including its touch rule: an idle printer is an
 * affordance, so it fades in on hover with a mouse and is not rendered on a
 * phone at all (the lightbox carries the full-size one). The first tap sets
 * one copy, which is where this used to stop: a second tap on the same spot
 * meant "one more copy," so undoing a misclick meant clicking through the
 * whole range again up to 99.
 * Once a quantity is set it therefore expands into a stepper — minus, count,
 * plus — the same "Add" → quantity-stepper switch used by cart UIs (Uber
 * Eats, Instacart, most grocery-delivery apps): a single control that both
 * sets and corrects a count, with the correction exactly as cheap as the
 * mistake. Minus at 1 removes the selection and the stepper collapses back
 * to the plain icon.
 */
export function PrinterButton({
  quantity,
  others = 0,
  onIncrement,
  onDecrement,
  pinned = false,
  className = "",
  size = "sm",
  bare = false,
}: {
  quantity: number;
  /** Copies other viewers marked — shown, never changed from here. */
  others?: number;
  onIncrement: () => void;
  onDecrement: () => void;
  /** Marking mode is on, so an idle printer shows without waiting for a hover. */
  pinned?: boolean;
  className?: string;
  size?: "sm" | "lg";
  /** True inside the lightbox's shared blurred bar, which already supplies the background. */
  bare?: boolean;
}) {
  const t = useTranslations("gallery");
  const active = quantity > 0;

  if (!active) {
    // Widens past the 44 px circle only when there is a count to fit.
    const idleBox = others > 0 ? "h-11 min-w-11 px-2" : "h-11 w-11";
    const idleSizeClasses =
      size === "lg" ? idleBox : `${idleBox} drop-shadow-[0_1px_3px_rgba(0,0,0,0.75)]`;
    const restingClasses = bare
      ? "hover:bg-white/15 active:bg-white/25"
      : // Somebody else's copies are information, like a heart's count — so,
        // like the heart, the printer then shows without a hover or a toggle.
        pinned || others > 0
        ? "opacity-100"
        : // Fades in under a mouse. `pointer-coarse:hidden` rather than a mere
          // `opacity-0`, so a phone is not left with an invisible 44px tap
          // target sitting in the corner of every photo.
          "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:hidden";
    return (
      <button
        type="button"
        onClick={onIncrement}
        aria-label={others > 0 ? t("markForPrintOthers", { count: others }) : t("markForPrint")}
        className={`flex items-center justify-center gap-1 rounded-full text-white transition-opacity ${idleSizeClasses} ${restingClasses} ${className}`}
      >
        <PrinterIcon className={size === "lg" ? "h-5 w-5" : "h-4 w-4"} />
        {others > 0 && <span className="text-xs tabular-nums">{others}</span>}
      </button>
    );
  }

  // Active: always fully visible (this is now information, not just an
  // affordance) and always the same three-segment stepper on touch and with
  // a mouse alike — no state that only reveals itself on hover, since a
  // phone has no hover to reveal it.
  //
  // Apple HIG, Buttons: "a button needs a hit region of at least 44x44 pt...
  // as a general rule" — no carve-out for grouped controls, so every segment
  // stays at 44px even on a tile. Checked against the tile grid's own
  // narrowest realistic width (2-up on a phone, src/components/gallery-view.tsx
  // `itemsPerRow`): the stepper's ~140px still clears the select checkbox in
  // the opposite corner with room to spare.
  const stepBtnSize = "h-11 w-11";
  // Same sm/lg glyph sizes as every other icon in the app (Heart, Printer,
  // the select checkmark) — the stepper icons had drifted a notch smaller.
  const stepIconSize = size === "lg" ? "h-5 w-5" : "h-4 w-4";
  return (
    <div
      role="group"
      aria-label={t("printQuantity", { count: quantity })}
      className={`flex items-center rounded-full text-white ${bare ? "bg-white/10" : "bg-black/55"} ${className}`}
    >
      <button
        type="button"
        onClick={onDecrement}
        aria-label={t("decreasePrintQuantity")}
        className={`on-media flex items-center justify-center rounded-full hover:bg-white/20 active:bg-white/30 ${stepBtnSize}`}
      >
        <MinusIcon className={stepIconSize} />
      </button>
      <span
        className={`tabular-nums ${size === "lg" ? "min-w-[1.5em] text-sm" : "min-w-[1.25em] text-xs"} text-center`}
        aria-live="polite"
      >
        {quantity}
      </span>
      {/* Outside the live region above, so a tap on + announces the new
          quantity alone rather than re-reading the others' copies each time. */}
      {others > 0 && (
        <span className="text-xs text-white/70 tabular-nums">
          <span aria-hidden>(+{others})</span>
          <span className="sr-only">{t("printOthers", { count: others })}</span>
        </span>
      )}
      <button
        type="button"
        onClick={onIncrement}
        disabled={quantity >= MAX_PRINT_QUANTITY}
        aria-label={t("increasePrintQuantity")}
        className={`on-media flex items-center justify-center rounded-full hover:bg-white/20 active:bg-white/30 disabled:opacity-40 disabled:hover:bg-transparent ${stepBtnSize}`}
      >
        <PlusIcon className={stepIconSize} />
      </button>
    </div>
  );
}

/**
 * The circular checkbox, top-left, as in Google Photos.
 *
 * Hidden until hover on pointer devices — 500 permanent circles would shout
 * over the photos. Tailwind 4 gates `hover:` behind `(hover: hover)`, so on a
 * phone the hover rule never fires and the checkbox appears only once
 * selection mode has been entered by long press. Until then it is not
 * rendered on a coarse pointer at all — `opacity-0` alone left it taking taps.
 *
 * Same `CheckIcon` glyph, same size, in both states — like `HeartIcon`'s own
 * `active` toggle, selection doesn't swap to a different icon, so it never
 * visibly grows or shrinks when picked. `text-brand-primary` alone read as
 * barely-there on some photos, so selected adds a plain white ring — the
 * same 44px the tap zone already is, `border-2`, no fill — around the same
 * glyph instead of trying to make the glyph's own colour carry all the
 * contrast.
 */
function SelectCheck({
  selected,
  pinned,
  onPick,
  fileName,
}: {
  selected: boolean;
  /** Selection mode is on, so every checkbox stays visible. */
  pinned: boolean;
  onPick: (shiftKey: boolean) => void;
  fileName: string;
}) {
  const t = useTranslations("gallery");
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={selected}
      aria-label={t("selectPhoto", { fileName })}
      // Stops the tile's own handler from also firing and opening the lightbox.
      onClick={(event) => {
        event.stopPropagation();
        onPick(event.shiftKey);
      }}
      className={`on-media duration-flip absolute top-2 left-2 flex h-11 w-11 items-center justify-center rounded-full border-2 transition-opacity ${
        selected
          ? "border-white opacity-100"
          : pinned
            ? "border-transparent opacity-100"
            : // `pointer-coarse:hidden`, like the idle heart: an invisible
              // 44 px checkbox in every tile's corner turned a tap meant to
              // open the photo into a silent selection. Keyboard focus with
              // a fine pointer still reveals it.
              "border-transparent opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:hidden"
      }`}
    >
      <CheckIcon
        className="h-4 w-4 text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.75)]"
        draw={selected}
      />
    </button>
  );
}

/**
 * The picker. Rendered in the lightbox only: on a grid tile it would compete
 * with the heart for the same corner and turn a scroll into a mis-tap.
 */
function ReactionBar({
  state,
  onPick,
}: {
  state: PhotoReactionState | undefined;
  onPick: (kind: ReactionKind) => void;
}) {
  const reactionLabels = useReactionLabels();
  return (
    <div className="flex items-center gap-1">
      {REACTION_KINDS.map((kind) => {
        const count = state?.counts[kind] ?? 0;
        const mine = state?.mine === kind;
        return (
          <button
            key={kind}
            type="button"
            onClick={() => onPick(kind)}
            aria-pressed={mine}
            aria-label={reactionLabels[kind]}
            title={reactionLabels[kind]}
            className={`flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-full px-2 py-1.5 text-sm transition-transform ${
              mine ? "scale-110 bg-white/25" : "hover:bg-white/15 active:bg-white/25"
            }`}
          >
            <span aria-hidden>{REACTION_EMOJI[kind]}</span>
            {count > 0 && <span className="text-xs text-white tabular-nums">{count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** Compact summary on a grid tile — the picker itself lives in the lightbox. */
function ReactionBadge({ state }: { state: PhotoReactionState | undefined }) {
  const total = totalReactions(state);
  if (total === 0) return null;

  // At most three distinct emoji, so a busy photo does not overflow the tile.
  const kinds = REACTION_KINDS.filter((kind) => (state?.counts[kind] ?? 0) > 0).slice(0, 3);

  return (
    <span className="pointer-events-none absolute bottom-2 left-2 flex items-center gap-1 rounded-full bg-black/60 px-2 py-1 text-xs text-white backdrop-blur-sm">
      <span aria-hidden>{kinds.map((kind) => REACTION_EMOJI[kind]).join("")}</span>
      <span className="tabular-nums">{total}</span>
    </span>
  );
}

function ViewerChips({ viewers }: { viewers: GalleryViewer[] }) {
  const t = useTranslations("gallery");
  return (
    <div className="flex items-center -space-x-2" aria-label={t("viewerChipsAriaLabel")}>
      {viewers.map((viewer) => (
        <span
          key={viewer.id}
          title={viewer.displayName}
          className="flex h-8 w-8 items-center justify-center rounded-full border-2 border-white bg-neutral-200 text-xs font-medium dark:border-neutral-900 dark:bg-neutral-700"
        >
          {viewer.displayName.slice(0, 2).toUpperCase()}
        </span>
      ))}
    </div>
  );
}

/**
 * What a several-gigabyte download actually involves, before it starts.
 *
 * Three things the button cannot say on its own: how long it may take and on
 * what, that an interrupted download can be picked up again (the archive is one
 * CDN object and the CDN answers Range requests, which is what makes that
 * true), and that there is a person on the other end who will find another way
 * if this one does not work.
 *
 * Deliberately *not* framed as "email me for full resolution" — the archive is
 * already the untouched originals, and implying otherwise would talk the couple
 * out of the thing that works.
 */
function DownloadAllPrompt({
  href,
  sizeBytes,
  items,
  galleryTitle,
  onClose,
}: {
  href: string;
  sizeBytes: number | null;
  /** "120 photos, 2 videos" — what the archive holds. */
  items: string;
  /** Goes into the mailto subject, so the photographer knows which wedding is
   * asking without having to work it out from the sender. */
  galleryTitle: string;
  onClose: () => void;
}) {
  const t = useTranslations("gallery");
  const locale = useLocale();
  const containerRef = useRef<HTMLDivElement>(null);
  useFocusTrap(containerRef, true);
  useScrollLock();
  const email = process.env.NEXT_PUBLIC_CONTACT_EMAIL;

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="download-prompt-title"
      tabIndex={-1}
      className="fixed inset-0 z-60 flex items-center justify-center bg-black/50 p-4 outline-none"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm space-y-3 rounded-lg bg-white p-5 dark:bg-neutral-900"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="download-prompt-title" className="text-lg font-semibold">
          {t("downloadPromptTitle")}
        </h2>
        <p className="text-body">
          {t("downloadPromptSize", {
            items,
            size: sizeBytes ? formatBytes(sizeBytes, locale) : "",
          })}
        </p>
        <p className="text-body text-brand-ink/70 dark:text-brand-tint/70">
          {t("downloadPromptAdvice")}
        </p>
        <p className="text-body text-brand-ink/70 dark:text-brand-tint/70">
          {t("downloadPromptResume")}
        </p>
        {email && (
          <p className="text-body text-brand-ink/70 dark:text-brand-tint/70">
            {t.rich("downloadPromptAlternative", {
              a: (chunks) => (
                <a
                  href={`mailto:${email}?subject=${encodeURIComponent(t("downloadPromptEmailSubject", { title: galleryTitle }))}`}
                  className="underline"
                >
                  {chunks}
                </a>
              ),
            })}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="secondary" onClick={onClose}>
            {t("downloadPromptCancel")}
          </Button>
          {/* A plain link, so the browser's own download manager takes over —
              which is also what makes resuming possible, and what keeps a
              middle click or "open in new tab" working. */}
          <a href={href} className={buttonClasses("primary")} onClick={onClose}>
            {t("downloadPromptConfirm")}
          </a>
        </div>
      </div>
    </div>
  );
}

function NamePrompt({ onSubmit }: { onSubmit: (name: string) => void }) {
  const t = useTranslations("gallery");
  const [value, setValue] = useState(() => getViewerName() ?? "");

  // Escape and the backdrop skip rather than cancel: the heart, reaction or
  // print mark this prompt interrupted has already been applied, and closing
  // the prompt must not quietly undo it.
  return (
    <NameSheet
      title={t("namePromptTitle")}
      hint={t("namePromptHint")}
      placeholder={t("namePromptPlaceholder")}
      value={value}
      onChange={setValue}
      onSubmit={() => onSubmit(value.trim())}
      onDismiss={() => onSubmit("")}
    >
      <button type="submit" className={SHEET_PRIMARY}>
        {t("namePromptSave")}
      </button>
      <button type="button" className={SHEET_SECONDARY} onClick={() => onSubmit("")}>
        {t("namePromptSkip")}
      </button>
    </NameSheet>
  );
}
