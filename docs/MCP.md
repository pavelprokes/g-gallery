# MCP server for Claude

Adopted 2026-10-25. The authority for `/api/mcp`, the "Connect Claude" OAuth flow
(`/oauth/authorize`, `/api/oauth/*`, `/.well-known/oauth-*`), `src/lib/mcp/*` and the shared admin
operations in `src/lib/gallery-admin.ts`.

Claude (claude.ai, Claude Desktop, Cowork, Claude Code) works with the photographer's galleries
through one MCP endpoint, as the photographer: the same Google account and the same `admin` role as
the admin UI. Nobody else can connect — a client who signs in with Google has role `user` and is
refused at consent and at every request.

```
https://photos.svatebni-fotograf-cechy.cz/api/mcp
```

## Connecting

- **claude.ai / Desktop / Cowork:** Settings → Connectors → Add custom connector → the URL above
  (no client ID or secret) → Connect → sign in with Google → **Povolit přístup**.
- **Claude Code:** `claude mcp add --transport http g-gallery https://photos.svatebni-fotograf-cechy.cz/api/mcp`,
  then `/mcp` → g-gallery → Authenticate.

## Protocol

Ported from the MCP server of the Vzdělání budoucnosti admin, where it was verified against the
official SDK clients (v1 legacy, v2 modern) and Claude:

- **Streamable HTTP, stateless.** POST → one `application/json` answer; GET/DELETE → 405;
  notifications and responses → 202. No SSE, no sessions — nothing held open on Vercel
  (CLAUDE.md invariant #6). No batches, body ≤ 2 MB, `Cache-Control: no-store`.
- **Dual-era.** A request whose `params._meta` carries `io.modelcontextprotocol/protocolVersion` is
  MCP **2026-07-28** (`server/discover`, `MCP-Protocol-Version`/`Mcp-Method`/`Mcp-Name` headers
  must agree with the body → else 400 `-32020`; unknown version → 400 `-32022`; `resultType`,
  `ttlMs`, `cacheScope`). Anything else is the `initialize` protocol of **2025-11-25 / 2025-06-18 /
  2025-03-26**.
- **A thin JSON-RPC layer, not `@modelcontextprotocol/sdk`.** We need four methods; the SDK would
  add express/hono and a second protocol implementation to keep in step. No new dependency.
- **Tools are Zod schemas** (`src/lib/mcp/tool.ts`): `z.toJSONSchema` gives the client its
  `inputSchema` and the same schema validates the call, with Czech messages (`z.locales.cs`), so
  the advertised contract and the check cannot drift. A failure the model can act on is an
  `isError` result with a Czech message; a crash is logged, never shown.
- **Origin check** against DNS rebinding: no `Origin`, `https://claude.ai`/`claude.com`, localhost,
  or this site.
- Results are JSON text without indentation (a model reads it) plus the same value as
  `structuredContent`. Every list pages so one answer stays under ~35 k characters: measured in
  production, ~36 k reached the model and ~56 k was cut off into a file. Most of a row is CDN
  addresses, so the page size follows how many each row carries.
- Every `tools/call` logs one line `{"event":"mcp.tool_call","email",…,"tool","ok","durationMs"}`.

## Sign-in (OAuth 2.1)

The app is its own authorization server for this one resource; sign-in itself is the admin's
better-auth + Google.

- `401` from `/api/mcp` carries `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/api/mcp", scope="mcp"`.
  `/.well-known/oauth-protected-resource[/api/mcp]` (RFC 9728) and
  `/.well-known/oauth-authorization-server` (RFC 8414) are App Router routes; `src/proxy.ts` only
  matches `/admin`, so nothing gates them.
- **Clients:** Client ID Metadata Documents only (MCP 2025-11-25), and only the two in
  `TRUSTED_CLIENTS` (`src/lib/mcp/oauth/config.ts`): claude.ai/Desktop/Cowork
  (`https://claude.ai/oauth/mcp-oauth-client-metadata` → only `https://claude.ai|claude.com/api/mcp/auth_callback`)
  and Claude Code (`…/claude-code-client-metadata` → only loopback, any port). Nothing else is ever
  fetched, so there is no SSRF surface; a document listing another return address does not make it
  allowed. If Anthropic moves a document, connecting fails with "Neznámý klient" and the list gets
  the new URL. Other apps register themselves (§Other clients).
- **`/oauth/authorize`** — the consent page. Signed out → `/sign-in?next=…` and back; signed in
  without the admin role → refused. It shows the app, its host, the account, what it may do and
  where it returns (with a warning for localhost). PKCE S256 is required, `resource` must be this
  server, the answer carries `iss` (RFC 9207). Errors about the client or return address are shown
  on the page, never redirected (no open redirect). The decision is a JSON POST to
  `/api/oauth/authorize`, which re-checks the session, the role and its own `Origin`.
- **`/api/oauth/token`** — `authorization_code` and `refresh_token`, form-encoded, public client.
  Code: 2 minutes, once — a second use revokes the whole grant. Access token: 1 hour. Refresh token:
  30 days from last use, never past 90 days from consent, rotated on every use; presenting a rotated
  one revokes the grant (both holders lose it). Every exchange re-checks the admin role and revokes
  the grant if it is gone.
- **Storage:** `McpGrant` — SHA-256 hashes only (`ggc_…`, `gga_…`, `ggr_…` never stored), bound to
  `resource = <origin>/api/mcp`. In production the origin is pinned to `SITE_ORIGIN`, so a forged
  `Host` cannot mint or accept tokens for another one. Every MCP request re-reads the user's role and
  ban. `lastUsedAt` is updated at most every 5 minutes.
- **Revoking:** taking the `admin` role away (or banning) stops every connection at once. One grant:
  `UPDATE g_gallery."McpGrant" SET "revokedAt" = now() WHERE id = '…';`. A page listing connections
  in the admin is the obvious next step.

### Other clients (dynamic registration)

Added 2026-10-26 for Paperclip on the photographer's NAS, so it signs in like Claude does (Google
account → consent page → **Povolit přístup**) instead of holding a long-lived token.

- `POST /api/oauth/register` (RFC 7591), advertised as `registration_endpoint` — only while
  `MCP_OAUTH_REDIRECT_ORIGINS` lists at least one origin (comma-separated; HTTPS, or HTTP on
  loopback). Otherwise 404 and not advertised.
- Every `redirect_uris` entry must be on one of those origins, with no fragment or userinfo; the
  client returns only to an exact registered URI. `token_endpoint_auth_method` is always `none`
  (public client, PKCE), whatever was asked.
- **Stateless.** The `client_id` is the registration: `ggd_<base64url {name, uris, issued}>.<HMAC-SHA256>`
  keyed by `BETTER_AUTH_SECRET` (`src/lib/mcp/oauth/registration.ts`). Nothing is stored, so
  registering costs nothing and fills nothing; a forged or altered id fails the signature.
- The origin list is checked again on every use — consent, code exchange, refresh and every MCP
  request. Removing an origin cuts its clients off, live tokens included (the grant is revoked at
  its next refresh). Rotating `BETTER_AUTH_SECRET` does the same for all registered clients (and
  signs everyone out of the admin).
- Anyone can register a client, but only to return to the photographer's own servers, and only
  the admin can consent — the consent page names the app and the return host.

### Development token

`Authorization: Bearer $MCP_DEV_TOKEN` acts as `MCP_DEV_EMAIL` (still re-checked for the admin
role), for local work, E2E and previews without OAuth. At least 32 characters, compared in constant
time, **ignored whenever `VERCEL_ENV=production`**. A preview runs over production data, so set it
on Preview only if you mean to use it there.

```bash
claude mcp add --transport http g-gallery-local http://localhost:3000/api/mcp \
  --header "Authorization: Bearer $MCP_DEV_TOKEN"
```

### Service token

For a client that cannot do the browser sign-in at all (prefer §Other clients when it can) — an agent on the photographer's own server
(Paperclip on the NAS, a cron job). One long-lived bearer token acting as `MCP_SERVICE_EMAIL`
(still re-checked for the admin role on every request), **valid in production**. Only its SHA-256
is stored, in `MCP_SERVICE_TOKEN_SHA256`; the token itself (≥ 40 characters) lives only on that
server. Compared in constant time.

```bash
TOKEN="ggs_$(openssl rand -base64 36 | tr '+/' '-_' | tr -d '=')"   # keep it on the server only
printf %s "$TOKEN" | shasum -a 256 | cut -d' ' -f1                  # → MCP_SERVICE_TOKEN_SHA256 on Vercel
```

Then any MCP client that can send a header:
`Authorization: Bearer $TOKEN` against `https://photos.svatebni-fotograf-cechy.cz/api/mcp`, e.g.
`claude mcp add --transport http g-gallery https://photos.svatebni-fotograf-cechy.cz/api/mcp --header "Authorization: Bearer $TOKEN"`.
Revoking: remove or change the variable and redeploy. It does not expire on its own — treat it
like a password.

### Agent token

The same as the service token, but **read-only** (adopted 2026-12-12): for an autonomous agent
(Paperclip) that should look and never change anything, while the service token stays with the
marketing site, which needs it as it is. It acts as the same `MCP_SERVICE_EMAIL`; only its SHA-256
is stored, in `MCP_AGENT_TOKEN_SHA256`. A caller signed in with it sees and can call only the tools
marked `readOnlyHint` (§Tools, the Read table) — `src/lib/mcp/server.ts` `toolsFor` filters by that
same flag, so a write tool added later is never offered to it, and calling one by name answers
"Unknown tool". It is checked before the service token, so the same hash in both variables gives
the lesser access. Tool calls are logged with `readOnly: true`.

```bash
TOKEN="gga_$(openssl rand -base64 36 | tr '+/' '-_' | tr -d '=')"   # keep it in Paperclip only
printf %s "$TOKEN" | shasum -a 256 | cut -d' ' -f1                  # → MCP_AGENT_TOKEN_SHA256 on Vercel
```

Read-only still means everything the Read tools return: working guest links (`galleries_list`,
`gallery_get`, `weddings_list`; a password only as yes/no, but the corrections PIN in clear),
names guests typed in (`activity_recent`), the couple's corrections and 15-minute download links. Give it only to an agent you would show the
admin to. Revoking: remove or change the variable and redeploy.

## Tools

Read (`readOnlyHint`):

| Tool               | What                                                                                                                                                |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `overview`         | Galleries by status, weddings, photos/videos, storage, 14-day visits, open corrections, prints                                                      |
| `galleries_list`   | Filter by status, wedding, title, trash; cover thumb, guest link, admin link                                                                        |
| `gallery_get`      | Everything about one gallery: share links (URL, password, expiry, permissions, PIN), chapters, counts, archive                                      |
| `gallery_stats`    | Visits and viewers (all time + per day), downloads, favourites, reactions, prints by viewer, guest uploads, corrections, promo clicks, top photos   |
| `weddings_list`    | Weddings with cover, guest URL                                                                                                                      |
| `wedding_get`      | Cards in page order, and whether a guest actually sees each (`isCardVisible`)                                                                       |
| `photos_list`      | Photos in the guests' order (`photoOrderBy`), filters (incl. `details`, as the admin's "Detaily"); ≤ 40 full rows or ≤ 60 `compact` ones a page     |
| `photo_get`        | One photo or video in full: metadata, Lightroom marks, faces/people, sharp part (`focus`, `detail`), engagement, corrections, full-quality URLs     |
| `photos_top`       | Photos ranked by what guests did with them, across all published galleries or one gallery/wedding; `kind`, `shape`, `chapter` filters (§Top photos) |
| `photo_crop`       | 1–20 photos cut as asked (aspect + gravity/point, or an exact rect) and resized by Cloudflare, always under `max_bytes` (default 8 MB) (§Crops)     |
| `activity_recent`  | What guests did lately (no view heartbeats)                                                                                                         |
| `corrections_list` | The couple's corrections                                                                                                                            |
| `print_order_get`  | Whole print list, and the 15-minute download links 40 a page                                                                                        |

Write (not offered to the agent token, §Agent token) — create or set, all through `src/lib/gallery-admin.ts`, the same code the admin's Server
Actions call: `gallery_create` (draft, or published inside a wedding with its card link),
`gallery_update`, `gallery_publish`, `gallery_unpublish` (`destructiveHint`: every link stops),
`gallery_set_cover`, `share_link_create`, `share_link_set_permissions`, `wedding_create`,
`wedding_update`, `wedding_add_gallery`, `wedding_set_gallery_listed`, `correction_set_resolved`.

### Photo addresses

Results carry addresses, never bytes (CLAUDE.md invariant #1) — `src/lib/mcp/media-urls.ts`
builds them exactly as the image loader does, so each is a variant the gallery already uses, not a
new billable transformation:

- `thumbUrl` — the browser-made thumbnail straight from the bucket, or the 384 px variant;
- `previewUrl` — the lightbox's 1920 px variant;
- `originalUrl` — the stored object on the public CDN host (`NEXT_PUBLIC_PHOTOS_BASE_URL`), full
  quality; on a video row that is the poster, and `videoUrl` is the MP4;
- `downloadUrl` (`photo_get`, `print_order_get`) — a presigned R2 GET that saves under the original
  file name, valid 15 minutes.

### Crops

`photo_crop` (adopted 2026-10-26, for the social-media agent in Paperclip: Instagram and Facebook
take images up to 8 MB, the originals are 15–20 MB) hands back a CDN address per photo — Cloudflare
crops and resizes, the server only writes the address and never sees a byte.

- **The client decides where to cut** (`src/lib/photo-crop.ts`, geometry only — nothing looks at
  the picture): `aspect` (`4:5`, `1:1`, `1.91:1`, `9:16`, any `W:H`, or `original` = no crop) placed
  by `gravity` (centre or an edge) or centred on a `point`; or an exact `rect` (shares 0–1 of the
  photo), trimmed to the aspect around its centre when both are given. Then fitted into
  `max_width` × `max_height`, never enlarged unless `allow_upscale`.
- **Always under `max_bytes`** (default 8 000 000; `src/lib/mcp/fit-bytes.ts`): a JPEG's size
  can't be known before it is made, so the server asks the CDN with `HEAD` — size, no body, so
  invariant #1 holds — and steps quality down (to 70) and then the dimensions until it fits, at
  most five tries. It starts at the size asked for, so nothing comes out smaller than it must
  (measured in production: a whole 5464 × 8192 export at quality 85 is 4.8 MB — it fits as it is).
  The answer carries the measured `bytes`; when the CDN can't be asked it says so instead of
  guessing.
- **Address:** Cloudflare `trim=top;right;bottom;left` (pixels of the EXIF-oriented photo —
  verified against a phone original with orientation 6) then `width,height,fit=cover,quality,format`;
  imgproxy `crop:w:h:nowe:x:y` + `rs:fit`; nothing when transformations are off. Unlike the other
  addresses this is a **new billable transformation** per distinct crop (the `HEAD` makes it, the
  platform then fetches it from the cache) — the agent asks only for crops it will publish.

### Top photos

`photos_top` (adopted 2026-12-12, reworked 2026-12-13 after the agent's first test) ranks the
owner's own still photos — no guest uploads, no videos, none with an open correction — by what
guests did with them (`src/lib/photo-interest.ts`):

- **`score`** — guests who opened it ×1, reactions ×2, favourites ×3, downloads ×3, print picks ×4,
  every count per guest; `weights` overrides any of them. A guest's hearts and print picks count
  whole up to 20 in a gallery and `20 / picks` each beyond (a couple picking 236 photos for the
  album says little about any one of them).
- **`percentile`** — the share of the gallery's photos scoring lower: a photo against its own
  audience, so a gallery with 79 guests doesn't bury one with 8. The default rank across
  galleries, with at most `per_gallery` (default 3) from each.
- **`lift`** — openers against the ±10 photos around it in the gallery's order: guests browse from
  the first photo, so raw openers favour a gallery's start.
- `viewers` (guests who opened it) and `opens` (times) apart; `prints` (guests who picked it for
  print) and `printPieces`; `faces`, `xmpRating`, chapter; `why` — one Czech line saying what put
  it there; `lowData` when fewer than 3 guests opened it.
- **Too little data is noise** (second agent test, 2026-12-13): `lift` is smoothed by 3 guests on
  both sides (one opener in a quiet gallery is 1.33, not 2), and across galleries photos fewer
  than 3 guests opened are left out (`min_viewers`, default 3 without `gallery_id`). The answer
  lists the galleries in scope with their photo count and guests who opened photos.
- **One frame once per wedding** (third agent test): a wedding's "1. set" renumbers the full
  gallery's frames (`svatba_0017_PPR51686.jpg` = `svatba_0402_PPR51686.jpg`), so the better
  ranked copy stands for both (`frameKey`), and across galleries the cap is per wedding
  (`per_wedding`, default 3; `per_gallery` on top if asked). `kind: "details"` means no face at
  all unless `max_faces` is given. `why` agrees in Czech ("1 host otevřel").

Filters: `weddings_only` (galleries in a wedding, no portfolio galleries with a `webSlug`),
`exclude_gallery_ids`, `kind` (`people`, `details` — the admin's Detaily filter), `max_faces`
(2 = the couple without a crowd; group photos are opened by guests looking for themselves),
`min_rating`, `shape`, `chapter` (part of the title, diacritics ignored; galleries without chapters
drop out). Unscanned photos fit neither `kind` nor `max_faces`.

Per-photo downloads (`ActivityType.PHOTO_DOWNLOAD`, since 2026-12-12) are written by the archive
route for a guest's **picked selection** only — one row per photo and guest (the gallery's
`anonKey`, sent like the beacons; no known viewer, an opted-out one or a repeat writes nothing), beside the archive's single
`DOWNLOAD` row the feed shows. "Download all" writes none: a whole gallery says nothing about any
one photo. Older downloads were never recorded per photo.

Showing a photo _inside_ the conversation (MCP `image` content) would mean fetching its bytes in a
Vercel function — that is the invariant, so it is deliberately not done.

## What it cannot do

Delete anything (photos, galleries, weddings), revoke a link, move to trash, or upload. Deleting and
revoking are one-way for guests who already hold a link and stay a deliberate click in the admin.
Uploading needs the browser: CRC32, EXIF GPS stripping and the presigned PUT (invariant #2).
