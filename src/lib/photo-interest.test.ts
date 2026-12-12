import { describe, expect, it } from "vitest";
import { chapterAt, interestScore } from "./photo-interest";

const none = { viewers: 0, favorites: 0, reactions: 0, downloads: 0, prints: 0 };

describe("interestScore", () => {
  it("weighs a print above a heart above a mere view", () => {
    expect(interestScore({ ...none, prints: 1 })).toBeGreaterThan(
      interestScore({ ...none, favorites: 1 }),
    );
    expect(interestScore({ ...none, favorites: 1 })).toBeGreaterThan(
      interestScore({ ...none, viewers: 1 }),
    );
    expect(interestScore(none)).toBe(0);
    expect(
      interestScore({ viewers: 10, favorites: 2, reactions: 1, downloads: 1, prints: 1 }),
    ).toBe(10 + 6 + 2 + 3 + 4);
  });
});

describe("chapterAt", () => {
  const chapters = [
    { title: "Obřad", start: { key: "b", id: "p2" } },
    { title: "Hostina", start: { key: "d", id: "p4" } },
  ];

  it("is the last chapter starting at or before the photo", () => {
    expect(chapterAt(chapters, { key: "a", id: "p1" })).toBeNull();
    expect(chapterAt(chapters, { key: "b", id: "p2" })?.title).toBe("Obřad");
    expect(chapterAt(chapters, { key: "c", id: "p3" })?.title).toBe("Obřad");
    expect(chapterAt(chapters, { key: "d", id: "p4" })?.title).toBe("Hostina");
    expect(chapterAt(chapters, { key: "z", id: "p9" })?.title).toBe("Hostina");
    expect(chapterAt([], { key: "c", id: "p3" })).toBeNull();
  });
});
