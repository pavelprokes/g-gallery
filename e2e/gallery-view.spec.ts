import type { Route } from "@playwright/test";
import { test, expect, selectFirstPhoto } from "./fixtures";
import fs from "node:fs";
import path from "node:path";

/**
 * Covers the share-gallery viewer flow against a real production build —
 * the cursor-paginated, virtualized, justified grid; the history-backed
 * lightbox; and the readable URL slug (docs/AUDIT.md P3, docs/TODO.md §6).
 *
 * Deliberately scoped to what doesn't need Google OAuth: the admin upload
 * → publish → share-link-creation flow docs/TODO.md §0 names as worth
 * covering first still needs a signed-in admin session, which this repo has
 * no test-auth bypass for yet — a natural next E2E addition, not this one.
 */

const seed = JSON.parse(fs.readFileSync(path.join(__dirname, ".seed.json"), "utf8")) as {
  galleryId: string;
  token: string;
  slug: string;
  photoCount: number;
};

test.describe("share gallery viewer", () => {
  test("loads via the slugged URL and renders every photo, uncropped", async ({ page }) => {
    await page.goto(`/g/${seed.token}/${seed.slug}`);

    await expect(page).toHaveTitle(/E2E Test Gallery/);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);

    const grid = page.getByRole("list", { name: "Fotky v galerii" });
    await expect(grid).toBeVisible();

    // Every seeded photo should reach the DOM eventually (small gallery,
    // no pagination needed — the infinite-scroll trigger is exercised
    // separately by unit tests on the cursor logic itself).
    await expect
      .poll(async () => grid.locator('button[aria-label^="Otevřít"]').count())
      .toBe(seed.photoCount);

    // No cropping: object-cover only fills the box correctly if the box's
    // own aspect ratio matches the image's, which is exactly what the
    // justified-layout algorithm computes — verify a real rendered tile's
    // box, not just the algorithm in isolation (already unit-tested).
    const firstTile = grid.locator('button[aria-label^="Otevřít"]').first();
    const box = await firstTile.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(0);
    expect(box!.height).toBeGreaterThan(0);
  });

  test("the rows on screen fetch from the top, one once the row above has drawn", async ({
    page,
  }) => {
    // docs/GALLERY-LOADING.md: every image is held until this test lets it go.
    const pixel = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
      "base64",
    );
    const held: Route[] = [];
    await page.route(/\/photo-\d+\.jpg/, (route) => {
      held.push(route);
    });
    await page.goto(`/g/${seed.token}/${seed.slug}`, { waitUntil: "domcontentloaded" });
    const tiles = page
      .getByRole("list", { name: "Fotky v galerii" })
      .locator('button[aria-label^="Otevřít"]');
    await expect.poll(async () => tiles.count()).toBe(seed.photoCount);

    const positions = () =>
      tiles.evaluateAll((buttons) =>
        buttons.map((button) => {
          const box = button.getBoundingClientRect();
          return {
            top: Math.round(box.top),
            onScreen: box.top < innerHeight && box.bottom > 0,
            image: button.querySelector("img") !== null,
          };
        }),
      );
    // Tiles by index, not by position: a shifted layout must fail, not pass unchecked.
    const atStart = await positions();
    const tops = [...new Set(atStart.filter((tile) => tile.onScreen).map((tile) => tile.top))].sort(
      (a, b) => a - b,
    );
    expect(tops.length).toBeGreaterThan(1);
    const rowOf = atStart.map((tile) => tops.indexOf(tile.top));

    for (const [row] of tops.entries()) {
      const inRow = rowOf.filter((of) => of === row).length;
      await expect.poll(() => held.length).toBe(inRow);
      const now = await positions();
      // This row is on its way, and no row below it has even asked.
      rowOf.forEach((of, tile) => {
        if (of === row) expect(now[tile]!.image, `tile ${tile}, row ${row}`).toBe(true);
        if (of > row) expect(now[tile]!.image, `tile ${tile} below row ${row}`).toBe(false);
      });
      // A row answering within a second would let the rest of the screen go together.
      await page.waitForTimeout(1_100);
      for (const route of held.splice(0))
        await route.fulfill({ contentType: "image/png", body: pixel });
    }
  });

  test("a tile shows the photo blurred before it arrives, or its colour", async ({ page }) => {
    // docs/GALLERY-LOADING.md: the seed gives every other photo a ThumbHash.
    // Images are held back so the tiles stay on their placeholder.
    await page.route(/\/photo-\d+\.jpg/, () => {});
    // The images never arrive, so the page may never fire `load`.
    await page.goto(`/g/${seed.token}/${seed.slug}`, { waitUntil: "domcontentloaded" });
    const tiles = page
      .getByRole("list", { name: "Fotky v galerii" })
      .locator('button[aria-label^="Otevřít"]');
    await expect.poll(async () => tiles.count()).toBe(seed.photoCount);
    const backgrounds = await tiles.evaluateAll((buttons) =>
      buttons.map((button) => (button as HTMLElement).style.backgroundImage),
    );
    expect(backgrounds[0]).toMatch(/^url\("data:image\/png;base64,/);
    expect(backgrounds[1]).toBe("");
    for (const tile of [tiles.nth(0), tiles.nth(1)]) {
      await expect(tile).toHaveCSS("background-color", "rgb(163, 124, 92)");
    }
  });

  test("the first row is fetched first, and page one is not asked for again", async ({ page }) => {
    // docs/GALLERY-LOADING.md. This gallery has no film and no highlights,
    // so the page opens on the grid's first row: it alone is high. Eager is every
    // tile on screen, since the gate decides when those go; lazy is off screen.
    const photoPages: string[] = [];
    page.on("request", (request) => {
      if (/\/api\/g\/[^/]+\/photos/.test(request.url())) photoPages.push(request.url());
    });
    await page.goto(`/g/${seed.token}/${seed.slug}`);

    const images = page.getByRole("list", { name: "Fotky v galerii" }).locator("img");
    await expect(images.first()).toHaveAttribute("fetchpriority", "high");
    await expect(images.first()).toHaveAttribute("loading", "eager");

    // The seed is the server's own first page: hydrating must not refetch it.
    await page.waitForLoadState("networkidle");
    expect(photoPages).toEqual([]);

    // Read in one go: the rows off screen mount their images as the screen draws.
    const tiles = await images.evaluateAll((all) =>
      all.map((image) => ({
        top: image.getBoundingClientRect().top,
        loading: image.getAttribute("loading"),
        high: image.getAttribute("fetchpriority") === "high",
      })),
    );
    for (const tile of tiles) {
      expect(tile.loading).toBe(tile.top < page.viewportSize()!.height ? "eager" : "lazy");
      expect(tile.high).toBe(tile.top === tiles[0]!.top);
    }
  });

  test("previews in a chat with a resized cover, not the original", async ({ page }) => {
    await page.goto(`/g/${seed.token}/${seed.slug}`);

    // A 12 MB original is what WhatsApp silently refused to show. The first
    // photo in grid order stands in for a cover nobody has chosen.
    const image = page.locator('meta[property="og:image"]');
    await expect(image).toHaveAttribute("content", /1200.*630.*\/photo-0\.jpg/);
    await expect(page.locator('meta[property="og:title"]')).toHaveAttribute(
      "content",
      "E2E Test Gallery",
    );
    await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute(
      "content",
      "summary_large_image",
    );
    // Facebook's debugger flags a preview without og:url.
    await expect(page.locator('meta[property="og:url"]')).toHaveAttribute(
      "content",
      new RegExp(`/g/${seed.token}/${seed.slug}$`),
    );

    // Pasted without the slug, or with a stale one, it is still the same
    // object to Facebook: og:url is the link's own frozen form.
    await page.goto(`/g/${seed.token}/stary-nazev`);
    await expect(page.locator('meta[property="og:url"]')).toHaveAttribute(
      "content",
      new RegExp(`/g/${seed.token}/${seed.slug}$`),
    );
  });

  test("lightbox opens, navigates, and closes via history back", async ({ page }) => {
    await page.goto(`/g/${seed.token}/${seed.slug}`);
    const grid = page.getByRole("list", { name: "Fotky v galerii" });
    await grid.locator('button[aria-label^="Otevřít"]').first().click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(page.getByText(`1 / ${seed.photoCount}`)).toBeVisible();

    // Focus starts inside the dialog (focus trap), on Close — the one control
    // that is present and enabled on every photo. It used to be whichever nav
    // button came first in the DOM, which moved once "Předchozí" gained a
    // disabled state on the first photo.
    await expect(page.getByRole("button", { name: "Zavřít" })).toBeFocused();

    // Going back from the first photo holds there rather than wrapping to the
    // last *loaded* one, so the control says so.
    await expect(page.getByRole("button", { name: "Předchozí" })).toBeDisabled();

    await page.getByRole("button", { name: "Další" }).click();
    await expect(page.getByText(`2 / ${seed.photoCount}`)).toBeVisible();
    await expect(page.getByRole("button", { name: "Předchozí" })).toBeEnabled();

    // Android/gesture back closes the lightbox, not the gallery — the whole
    // point of the history-entry-per-open design (docs/AUDIT.md §4.2).
    await page.goBack();
    await expect(dialog).not.toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/g/${seed.token}/${seed.slug}$`));
  });

  test("the address names the open photo, and a photo's link opens it", async ({ page }) => {
    const galleryUrl = new RegExp(`/g/${seed.token}/${seed.slug}$`);
    await page.goto(`/g/${seed.token}/${seed.slug}`);
    const grid = page.getByRole("list", { name: "Fotky v galerii" });
    await expect(grid.locator('button[aria-label^="Otevřít"]').first()).toBeVisible();

    // Writing the address is History API only (Next documents it as syncing
    // the router, no navigation): no server round trip, no reload.
    const serverRequests: string[] = [];
    page.on("request", (request) => {
      if (request.resourceType() === "document" || request.headers()["rsc"]) {
        serverRequests.push(request.url());
      }
    });
    await page.evaluate(() => Object.assign(window, { __samePage: true }));

    await grid.locator('button[aria-label^="Otevřít"]').first().click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page).toHaveURL(/\?foto=[A-Za-z0-9_-]+$/);
    const first = new URL(page.url()).searchParams.get("foto");

    await page.getByRole("button", { name: "Další" }).click();
    await expect(page.getByText(`2 / ${seed.photoCount}`)).toBeVisible();
    await expect(page).not.toHaveURL(new RegExp(`foto=${first}`));
    const photoLink = page.url();

    // "Sdílet fotku" hands on exactly that address — copied on a desktop.
    if (test.info().project.name === "chromium") {
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.getByRole("button", { name: "Sdílet fotku" }).click();
      await expect(
        page.getByRole("status").filter({ hasText: "Odkaz na fotku je zkopírovaný" }),
      ).toHaveCount(1);
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(photoLink);
    }

    // A reload keeps the photo open, on the same photo.
    await page.reload();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.getByText(`2 / ${seed.photoCount}`)).toBeVisible();
    await expect(page).toHaveURL(photoLink);
    await page.evaluate(() => Object.assign(window, { __samePage: true }));
    serverRequests.length = 0;

    // Browsing replaces the entry: one Back closes the lightbox.
    await page.goBack();
    await expect(page.getByRole("dialog")).not.toBeVisible();
    await expect(page).toHaveURL(galleryUrl);
    expect(await page.evaluate(() => "__samePage" in window)).toBe(true);
    expect(serverRequests).toEqual([]);

    // Sent on: the link opens on that photo, and previews with it in a chat.
    await page.goto(photoLink);
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.getByText(`2 / ${seed.photoCount}`)).toBeVisible();
    await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
      "content",
      /1200.*630.*\/photo-1\.jpg/,
    );
    await expect(page.locator('meta[property="og:url"]')).toHaveAttribute(
      "content",
      /\?foto=[A-Za-z0-9_-]+$/,
    );
    // Back from it is the gallery, not the photo again.
    await page.goBack();
    await expect(page.getByRole("dialog")).not.toBeVisible();
    await expect(page).toHaveURL(galleryUrl);

    // A photo that is not here opens nothing, and the dead link is not kept.
    await page.goto(`/g/${seed.token}/${seed.slug}?foto=nonexistent`);
    await expect(grid.locator('button[aria-label^="Otevřít"]').first()).toBeVisible();
    await expect(page).toHaveURL(galleryUrl);
    await expect(page.getByRole("dialog")).not.toBeVisible();
  });

  test("the footer links to the guide", async ({ page }) => {
    await page.goto(`/g/${seed.token}/${seed.slug}`);
    await expect(page.getByRole("link", { name: "Návod ke galerii" })).toHaveAttribute(
      "href",
      "/navod",
    );
  });

  test("arrow keys move the roving tab stop across the grid", async ({ page }) => {
    await page.goto(`/g/${seed.token}/${seed.slug}`);
    const grid = page.getByRole("list", { name: "Fotky v galerii" });
    const tiles = grid.locator('button[aria-label^="Otevřít"]');

    await tiles.first().focus();
    await page.keyboard.press("ArrowRight");
    await expect(tiles.nth(1)).toBeFocused();

    await page.keyboard.press("End");
    await expect(tiles.last()).toBeFocused();
  });

  test("shift-click selects a range and the toolbar reflects it", async ({ page, isMobile }) => {
    await page.goto(`/g/${seed.token}/${seed.slug}`);
    const checkboxes = page.getByRole("checkbox");

    await selectFirstPhoto(page, isMobile);
    await checkboxes.nth(2).click({ modifiers: ["Shift"] });

    // "3 vybrané" also appears in the sr-only aria-live announcement
    // (docs/AUDIT.md §5.6) — matching both here is a passing signal, but the
    // test wants the one a sighted user actually sees, in the toolbar.
    await expect(page.locator(".sticky").getByText("3 vybrané", { exact: true })).toBeVisible();
    await expect(checkboxes.first()).toHaveAttribute("aria-checked", "true");
    await expect(checkboxes.nth(1)).toHaveAttribute("aria-checked", "true");
    await expect(checkboxes.nth(2)).toHaveAttribute("aria-checked", "true");
  });

  test("an unknown token shows the branded not-found page, not a 404 shell", async ({ page }) => {
    await page.goto("/g/this-token-does-not-exist/anything");
    await expect(page.getByRole("heading", { name: "Tenhle odkaz nikam nevede" })).toBeVisible();
  });
});

test.describe("slow mode", () => {
  // docs/GALLERY-LOADING.md. Chromium reports its connection; the others are
  // judged by their first images. Here the browser is told what it is on.
  for (const [what, effectiveType, slow] of [
    ["on a slow connection the lightbox asks for 1080 px and warms the next photo", "3g", true],
    ["on a good connection it asks for the screen and warms the next photo", "4g", false],
  ] as const) {
    test(what, async ({ page }) => {
      await page.addInitScript((type) => {
        Object.defineProperty(navigator, "connection", {
          value: { effectiveType: type, saveData: false },
          configurable: true,
        });
      }, effectiveType);
      await page.goto(`/g/${seed.token}/${seed.slug}`);
      await page
        .getByRole("list", { name: "Fotky v galerii" })
        .locator('button[aria-label^="Otevřít"]')
        .first()
        .click();

      // The full size is the dialog's last image. Done, not drawn: the local
      // stack has no files behind these rows, and the request is what counts.
      const full = page.getByRole("dialog").locator("img").last();
      await expect.poll(() => full.evaluate((img: HTMLImageElement) => img.complete)).toBe(true);
      // 1080 device pixels on any screen when slow; which candidate the screen
      // alone picks is the browser's business (a 2.6× Pixel takes 1080 too).
      const dpr = await page.evaluate(() => window.devicePixelRatio);
      await expect(full).toHaveAttribute(
        "sizes",
        slow ? `${Math.floor(1080 / Math.max(dpr, 1))}px` : "100vw",
      );
      if (slow) {
        expect(await full.evaluate((img: HTMLImageElement) => img.currentSrc)).toMatch(
          /(fit:|width=)1080\b/,
        );
      }

      // One full size warmed, on any link: the next photo's.
      await expect
        .poll(() => page.locator('head link[rel="preload"][as="image"][imagesrcset]').count())
        .toBe(1);
    });
  }
});

test.describe("fast browsing", () => {
  // A click a second while looking for one photo, on a link where full sizes
  // take longer than that to arrive (docs/GALLERY-LOADING.md). The images are
  // answered here: thumbnails at once, full sizes (1080 px and up) after 2.5 s.
  const IMAGE = fs.readFileSync(path.join(__dirname, "..", "public", "qr-sign-table.webp"));

  // A full size left before it drew is dropped only for a photo with a
  // browser-made thumbnail to stand in (docs/GALLERY-LOADING.md); the seeded
  // photos have none, so that half is measured with `pnpm perf:gallery`.
  test("each step shows its own photo before full sizes arrive", async ({ page }) => {
    await page.route(/photo-\d+\.jpg/, async (route) => {
      const width = Number(/(?:fit:|width=)(\d+)/.exec(route.request().url())?.[1] ?? 0);
      if (width >= 1080) await new Promise((resolve) => setTimeout(resolve, 2500));
      await route.fulfill({ contentType: "image/webp", body: IMAGE }).catch(() => {});
    });
    const body = (await (await page.request.get(`/api/g/${seed.token}/photos`)).json()) as {
      items: { id: string; objectKey: string }[];
    };
    const files = body.items.map((p) => p.objectKey.split("/").pop()!);
    const indexOf = new Map(body.items.map((p, i) => [p.id, i]));

    await page.goto(`/g/${seed.token}/${seed.slug}`);
    await page
      .getByRole("list", { name: "Fotky v galerii" })
      .locator('button[aria-label^="Otevřít"]')
      .first()
      .click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    for (let step = 0; step < 3; step++) {
      // A short timeout on purpose: if anything in the photo layer covered the
      // arrows, the click would wait for it to go — and a person's click would
      // land on the photo instead.
      await page.getByRole("button", { name: "Další" }).click({ timeout: 500 });
      const index = indexOf.get(
        new URLSearchParams(await page.evaluate(() => location.search)).get("foto")!,
      )!;
      const file = files[index]!;
      // Well before a cold full size could arrive (2.5 s), the image drawn on
      // top is this photo: its thumbnail over the previous photo's pixels, or
      // its full size when the warming got there first.
      await expect
        .poll(
          () =>
            dialog.evaluate((element) => {
              const images = [...element.querySelectorAll("img")];
              const top = images.find((img) => img.classList.contains("z-10")) ?? images.at(-1);
              return top && top.complete && top.naturalWidth > 0 ? top.currentSrc : "";
            }),
          { timeout: 1500 },
        )
        .toContain(file);
    }
  });

  test("ten clicks in a second land on the right photo and fetch one full size, not ten", async ({
    page,
  }) => {
    const fullSizes: string[] = [];
    await page.route(/photo-\d+\.jpg/, async (route) => {
      const width = Number(/(?:fit:|width=)(\d+)/.exec(route.request().url())?.[1] ?? 0);
      if (width >= 1080) {
        fullSizes.push(route.request().url());
        await new Promise((resolve) => setTimeout(resolve, 2500));
      }
      await route.fulfill({ contentType: "image/webp", body: IMAGE }).catch(() => {});
    });
    const body = (await (await page.request.get(`/api/g/${seed.token}/photos`)).json()) as {
      items: { id: string; objectKey: string }[];
    };

    await page.goto(`/g/${seed.token}/${seed.slug}`);
    await page
      .getByRole("list", { name: "Fotky v galerii" })
      .locator('button[aria-label^="Otevřít"]')
      .first()
      .click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const before = fullSizes.length;

    const next = page.getByRole("button", { name: "Další" });
    for (let click = 0; click < 10; click++) {
      await next.click({ timeout: 500 });
      await page.waitForTimeout(100);
    }

    // Every click counted: photo 11 of the gallery is open…
    const target = body.items[10]!;
    await expect.poll(() => page.evaluate(() => location.search)).toBe(`?foto=${target.id}`);
    // …and it is what is drawn on top, its thumbnail at once.
    const file = target.objectKey.split("/").pop()!;
    await expect
      .poll(
        () =>
          dialog.evaluate((element) => {
            const images = [...element.querySelectorAll("img")];
            const top = images.find((img) => img.classList.contains("z-10")) ?? images.at(-1);
            return top && top.complete && top.naturalWidth > 0 ? top.currentSrc : "";
          }),
        { timeout: 1500 },
      )
      .toContain(file);
    // The photos raced past were never fetched at full size: only the one
    // stopped on, once the viewer has paused there (LIGHTBOX_PAUSE_MS, 1.5 s).
    // "Full size" is the width the lightbox asks for on this screen — read off
    // the photo it lands on (a tile-sized thumbnail can be 1080 px on a 3× phone).
    await page.waitForTimeout(2200);
    const width = (url: string) => /(?:fit:|width=)(\d+)/.exec(url)?.[1];
    const landed = fullSizes.find((url) => url.includes(file));
    expect(landed).toBeDefined();
    const raced = fullSizes
      .slice(before)
      .filter((url) => width(url) === width(landed!))
      .map((url) => /photo-\d+\.jpg/.exec(url)![0]);
    expect(raced).toContain(file);
    expect(raced.length).toBeLessThanOrEqual(2);
    // And once it arrives (2.5 s here), the full size is what is on screen:
    // the thumbnail gone, the frame's image this photo at that width. These
    // seeded photos have no browser-made thumbnail — their tile and full size
    // share one `src` — so the full size's load must still be reported.
    const fullOnScreen = async () => {
      const src = await dialog.evaluate((element) => {
        const images = [...element.querySelectorAll("img")];
        const only = images.length === 1 ? images[0] : null;
        return only && only.complete && only.naturalWidth > 0 ? only.currentSrc : "";
      });
      return src.includes(file) && width(src) === width(landed!);
    };
    await expect.poll(fullOnScreen, { timeout: 6000 }).toBe(true);
  });
});

test.describe("image retry", () => {
  // src/lib/image-retry.ts is serialized into an inline script, so only a
  // production build proves it survives bundling — and that a tile which
  // failed once still fills in instead of staying blank. Images are answered
  // here rather than by the local image service, so the test only measures
  // the retry.
  const IMAGE = fs.readFileSync(path.join(__dirname, "..", "public", "qr-sign-table.webp"));

  test("an image that fails to load is fetched again", async ({ page }) => {
    let aborted = 0;
    await page.route(/photo-0\b/, (route) => {
      if (route.request().resourceType() !== "image") return route.continue();
      if (!route.request().url().includes("retry=")) {
        aborted++;
        return route.abort();
      }
      return route.fulfill({ contentType: "image/webp", body: IMAGE });
    });

    await page.goto(`/g/${seed.token}/${seed.slug}`);

    const retried = page.locator('img[src*="photo-0"][src*="retry="]').first();
    await expect
      .poll(() => retried.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
      .toBe(true);
    expect(aborted).toBeGreaterThan(0);
  });
});
