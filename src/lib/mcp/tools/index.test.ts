import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { toolsFor } from "../server";
import { ALL_TOOLS } from "./index";

const agent = { userId: "user_1", email: "pavel@example.test", origin: "https://g.test" };

describe("tools the agent token gets", () => {
  it("are exactly the read tools — no create, set, publish or share", () => {
    const names = toolsFor({ ...agent, readOnly: true }, ALL_TOOLS).map((tool) => tool.name);
    expect(names.sort()).toEqual(
      [
        "activity_recent",
        "corrections_list",
        "galleries_list",
        "gallery_get",
        "gallery_stats",
        "overview",
        "photo_crop",
        "photo_get",
        "photos_list",
        "photos_top",
        "print_order_get",
        "wedding_get",
        "weddings_list",
      ].sort(),
    );
  });

  it("leave nothing out for a full caller", () => {
    expect(toolsFor(agent, ALL_TOOLS)).toHaveLength(ALL_TOOLS.length);
  });
});
