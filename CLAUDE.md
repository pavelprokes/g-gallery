# g-gallery

Photographer client-delivery gallery (Google-Photos-style UI). Production env vars live in
**`docs/VERCEL-ENV.md`**. **`docs/PLAN.md` is the architecture authority** — every stack decision there was verified against official docs with sources; read it
before changing architecture, storage, auth, or billing-relevant code.
**`docs/GUEST-GALLERIES.md`** is the authority for guest uploads and wedding hubs (adopted
2026-08-23, Phase 6) — read it before touching share-link resolution, the presign routes, or
anything that assumes one share link means one gallery.
**`docs/PROMO-CARDS.md`** is the authority for the photographer's credit tile in the grid (adopted
2026-09-01) — read it before touching the grid's item stream, the justified layout's input, or
anything that assumes every tile in the gallery is a photo.
**`docs/CHAPTERS.md`** is the authority for gallery chapters ("Obřad", "Hostina" — adopted
2026-09-27) — read it before touching the grid's row building, `groupByChapter`, or the jump to a
chapter (it must stay an instant scroll, or it downloads every photo it passes).
**`docs/HIGHLIGHTS.md`** is the authority for the "best of the day" strip above the grid (adopted
2026-09-28) — read it before touching `pickHighlights`, the `xmp*`/`highlightPin` columns, or the
jump from a highlight to its photo (same instant-scroll rule as chapters).
**`docs/PHOTO-ORDER.md`** is the authority for the order a gallery shows its photos in (capture time
or file name, adopted 2026-09-28; by hand, 2026-10-18) — read it before touching `src/lib/photo-order.ts`, anything that
orders or pages photos, `fileOrderKey` or `manualOrderKey` (database triggers write them), or
chapter starts.
**`docs/VIDEO.md`** is the authority for the photographer's videos (MP4 straight from R2, no
transcoding, adopted 2026-10-17) — read it before touching `videoObjectKey`, anything that picks
the key a download delivers, or the lightbox player. On a video row `objectKey` is the _poster_.
**`docs/SOCIAL-VIDEO.md`** is the authority for the social videos made from a gallery (built
2026-10-18) — read it before touching `src/lib/social-video/*`, `Photo.faces`, the photo check
(`src/lib/photo-check.ts`, `/admin/g/[id]/check`), named faces (`FaceTag`, `/admin/g/[id]/people`),
the admin's `/admin/g/[id]/video`, or the
self-hosted face detection (YuNet in `public/vendor/yunet/`, MediaPipe's blink model under
`public/vendor/mediapipe/`).
**`docs/REELS.md`** is the authority for the reels cut to music (`/admin/reels`, built 2026-10-28) —
several galleries at once, cuts on the song's beat, the music kept in the photographer's browser and
never uploaded; read it before touching `src/lib/reels/*` or the sound in `encodeVideo`.
**`docs/INSTAGRAM-AUDIO.md`** is the authority for Instagram's own music in the reels (Meta's Audio
API, built 2026-10-28) — read it before touching `src/lib/instagram/*`, `InstagramConnection` or
`/api/instagram/*`. Nothing is published to Instagram from the app (Pavel's decision); Meta facts
there carry their sources — re-check them on Meta's pages before relying on one.
**`docs/ADMIN-FILTERS.md`** is the authority for the admin grid's filters and sort (adopted
2026-10-19) — every choice lives in the URL; read it before touching `/admin/g/[id]`'s photo grid.
**`docs/REPLACE-PHOTOS.md`** is the authority for replacing delivered photos with a corrected export
and filing new shots by camera number (adopted 2026-10-19) — read it before touching pairing,
`planPick` or the replace path in `api/uploads/confirm`.
**`docs/CORRECTIONS.md`** is the authority for the corrections mode (adopted 2026-10-19) — the
couple's comments behind a per-link PIN; read it before touching `PhotoComment`, the PIN columns on
`ShareLink` or `api/g/[token]/corrections`.
**`docs/PHOTO-LINKS.md`** is the authority for the open photo in the address (`?foto=`, adopted
2026-10-20) — read it before touching the lightbox's history entry or `src/lib/photo-link.ts`.
**`docs/SLIDESHOW-MAKER.md`** is the authority for the public slideshow maker (`/video-z-fotek`, built
2026-10-20) — everything runs in the visitor's browser and nothing is uploaded; read it before
touching `src/lib/slideshow/*`, `src/components/slideshow/*` or adding any server step to it.
**`docs/ENGRAVING.md`** is the authority for the engraving plate (`/admin/e|g/[id]/engraving`, built
2026-10-27) — read it before touching `src/lib/engraving/*` or `public/vendor/engraving/` (the leaf
frame is traced from Pavel's template, the text layout is measured from it).
**`docs/GALLERY-LOADING.md`** is the authority for the order a guest's gallery fetches its images
and photo pages on a slow phone (adopted 2026-11-02) — read it before touching image
`loading`/`fetchPriority`, the photos query in `gallery-view.tsx`, or how a `?foto=`/`#chapter` link
opens; its link-compatibility table is the contract every such change is tested against.
**`docs/DEVICE-TESTING.md`** is how to check a guest-facing change on iPhone, Safari, Firefox, Windows
and slow links (adopted 2026-11-03) — `pnpm perf:gallery`, the throttling proxy, real Windows in CI;
read it before measuring a gallery or claiming something works on a device.
**`docs/I18N.md`** is the authority for guest-facing localization (cs/en/fr/de/es/sk/pl, adopted 2026-09-23) —
read it before touching `src/i18n/*`, the message catalogs, the locale switcher, or anything that
shows a guest a title, venue or promo text (those are translated per row, `translations` JSON).
**`docs/INQUIRY-GATE.md`** is the authority for the inquiry gate (`inquiry_assess`, built
2026-12-11) — read it before touching `src/lib/inquiry-gate/*`. Its numbers live in `criteria.ts`
only, each marked web / smlouva / zakázky / odhad; an `odhad` is never shown to a client as a term.
**`docs/MCP.md`** is the authority for the MCP server for Claude (`/api/mcp`, adopted 2026-10-25) and
its OAuth sign-in (`/oauth/authorize`, `/api/oauth/*`, `/.well-known/oauth-*`, `McpGrant`) — read it
before touching `src/lib/mcp/*` or `src/lib/gallery-admin.ts`, which the admin's Server Actions and
the MCP tools share: change an admin operation there, not in a copy.

## Commands

- `pnpm docker:up` — local stack (Postgres :5433, MinIO :9000, imgproxy :8080, Mailpit :8025).
  `cp .env.docker.example .env` on first run; see `docs/DEVELOPMENT.md`.
- `pnpm dev` / `pnpm build` / `pnpm start` — Next.js 16 (Turbopack is default; never add webpack config)
- `pnpm typecheck` · `pnpm lint` · `pnpm test` (Vitest, unit) · `pnpm test:e2e` (Playwright vs prod build)
  — **stop `pnpm dev` before running E2E.** `playwright.config.ts` sets `reuseExistingServer`, so a
  dev server on `:3000` is used instead of a production build, and Turbopack compiling routes on
  first request blows every timeout. It looks like a broad regression across unrelated specs; it
  isn't.
- `pnpm db:generate` · `pnpm db:migrate` · `pnpm db:seed` · `pnpm db:reset` · `pnpm db:studio` —
  Prisma 7 (CLI reads `DIRECT_URL` via `prisma.config.ts`)
- `pnpm smoke:storage` — presign → PUT → public GET → transform → DELETE against the current `.env`
- `pnpm auth:tables` — dump the table shape better-auth expects. **Use this, not
  `@better-auth/cli generate`** — the published CLI lags the library (it emits a 1.4-era
  schema against better-auth 1.7 and silently omits `Account.issuer`).

## Stack

Next.js 16 App Router (TS strict) on Vercel Pro · better-auth 1.7.x (pinned) + Google OAuth ·
Prisma 7 + `@prisma/adapter-pg` → Supabase Postgres (Supavisor `:6543` runtime, `:5432` migrations) ·
Cloudflare R2 (`jurisdiction=eu`) + Image Transformations · Tailwind 4 · Vitest + Playwright.

## Invariants — do not violate

1. **Image bytes and ZIPs never flow through Vercel** (functions, routes, or `/_next/image`).
   All `next/image` usage goes through the custom loader (`src/lib/image-loader.ts`); photo `src`
   is the R2 object key, not a URL. The loader's transform backend is switchable via
   `NEXT_PUBLIC_IMAGE_TRANSFORM` (`cloudflare` | `imgproxy` | `none`) — never bypass it. This is
   about the _path_ bytes travel: the offline-galleries service worker (`public/sw.js`) caching
   CDN-fetched images client-side in Cache Storage does not violate it. Nor does the ThumbHash blur
   the server draws into the HTML (`src/lib/thumbhash-server.ts`): under 1 kB generated from a value
   in the row, no photo's bytes involved. It is not a precedent for anything read from a photo.
2. **Uploads**: browser → R2 presigned PUT only (Vercel has a hard 4.5 MB body limit). Client
   computes CRC32 + strips EXIF GPS before PUT; server records `etag`, flips `Photo.status`.
3. **Auth**: route gating lives in `src/proxy.ts` (Next 16 — `middleware.ts` is deprecated and
   silently ignored). Proxy checks are optimistic only; every Server Action and Route Handler
   re-verifies the session (`auth.api.getSession`) — Server Actions are public POST endpoints.
4. **Next 16 idioms**: `await props.params` / `await searchParams` / `await cookies()` always;
   `revalidateTag(tag, 'max')` (single-arg form is a TS error); parallel route slots need `default.tsx`.
5. **Share links**: `tokenHash` (SHA-256) is the **only** thing access resolves by — nothing is
   ever looked up by a raw token. Since 2026-08-23 the token is _also_ stored AES-256-GCM encrypted
   (`tokenCipher`, key in `TOKEN_ENCRYPTION_KEY`, never in the DB) **for display in the admin
   only**, so a link can be copied again instead of existing for one render
   (`src/lib/token-cipher.ts`). Passwords stay one-way (scrypt — Node built-in, avoids a native
   argon2 dependency on Vercel). Expiry/revocation is enforced server-side on every surface (page,
   presign, beacon, download).
6. **No long-lived connections from Vercel** (SSE/WebSocket) — realtime belongs to Supabase Realtime.
7. **Privacy**: never store viewer IPs; viewer identity is a first-party `anonKey` only;
   share tokens must never reach Vercel Analytics (server-side `track` with `galleryId`, beforeSend scrub).
8. `cacheComponents` stays **off**; gallery/admin routes are dynamic; classic ISR only for public pages.

## "team" trigger

When the user says **"team"** (or **"tým"**), the requested work is done by a fixed 8-persona
team instead of a single generic pass, in two rounds:

1. **Independent round (parallel):** spawn each relevant persona as its own subagent on the same
   task, with no visibility into each other's output. Skip personas the task doesn't touch (e.g. a
   pure backend refactor may only need #1 and #4).
2. **Consultation round:** once all round-1 outputs are in, reconcile them against each other like
   a real team meeting — argue out disagreements, don't just concatenate — to decide what's
   genuinely needed vs. what only one lens flagged.

Final output: **one prioritized list**, highest-priority item first, lowest-priority
(nice-to-have) last. Never a raw per-persona transcript, unless the user asks for each persona's
individual take.

The team:

1. **Principal Software Engineer** — verifies claims against current official docs/sources before
   implementing or asserting anything; never guesses APIs; correctness first.
2. **Senior Copywriter** — native Czech, also excellent English; writes/reviews user-facing copy
   in both languages; warm, trustworthy tone fitting a wedding context.
3. **Wedding Photographer** (mentor/colleague persona) — veteran of hundreds of weddings, abroad
   and mostly in Czechia; reviews photography-domain assumptions, terminology, and workflows
   (galleries, EXIF, delivery, culling) for realism.
4. **Senior QA** — quality, test coverage, UX/UI correctness; hunts edge cases and regressions.
5. **Senior Designer** — usability on desktop and especially mobile; accessibility and design
   audits.
6. **Client persona — "bride shopping for a photographer"** — friend-modeled client evaluating the
   photographer-facing/marketing side (portfolio presentation, trust signals, booking flow) as if
   choosing her own wedding photographer.
7. **Client persona — "bride on her wedding day"** — uses the guest photo-sharing feature
   (upload/share/view) as an actual wedding-day user.
8. **Client persona — "the groom / paying fiancé"** — more technical than #7; checks that
   everything actually works end-to-end from a user's point of view, and asks clarifying questions
   whenever something is unclear.

## Conventions

- Code, comments, commit messages: English. Conversation with the user: Czech.
- Zod-validate every Route Handler input. Colocate unit tests as `*.test.ts(x)` next to source.
- Vitest cannot render async Server Components; colocated unit tests cover what they can, and E2E
  (Playwright, `e2e/`) covers the rest — started 2026-08-21 on Pavel's signal, see `docs/TODO.md`
  §0 for what's covered so far and what still needs a test-auth bypass first.
- Generated Prisma client lives in `src/generated/prisma` (gitignored; `pnpm db:generate` after
  schema changes, runs automatically on install).
- Local dev runs entirely on Docker (`compose.yaml`); container images are pinned, never `:latest`.
- Standalone scripts importing `src/lib/*` need `tsx --conditions=react-server` (otherwise
  `server-only` resolves to its throwing client build).
- **Deploying**: `pnpm build` runs `prisma generate`, then `scripts/vercel-migrate.mjs`, then
  `next build`. That middle step applies pending migrations **only on a Vercel production build** —
  a preview deployment runs the same script and is turned away by a `VERCEL_ENV` check, because
  otherwise every pull request would migrate production. A production build with no visible
  `DIRECT_URL` **fails** rather than deploying code whose columns do not exist. Migrations must
  still stay additive; dropping or narrowing a column is still two deploys. See
  `docs/VERCEL-ENV.md` §Migrations.
- Renames never change a URL: `ShareLink.slug` and `Gallery.eventKey` are frozen at creation
  (docs/TODO.md §6). Tokens resolve, slugs decorate — a stale slug looks wrong, a changed URL
  breaks something already printed or sent.
