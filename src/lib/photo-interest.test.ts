import { describe, expect, it } from "vitest";
import {
  chapterAt,
  choosiness,
  interestScore,
  liftsInOrder,
  percentileIn,
  frameKey,
  guestsOpened,
} from "./photo-interest";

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

  it("takes the caller's weights", () => {
    const only = { viewers: 0, favorites: 1, reactions: 0, downloads: 0, prints: 0 };
    expect(interestScore({ ...none, viewers: 5, favorites: 2 }, only)).toBe(2);
  });
});

describe("choosiness", () => {
  it("counts a choosy guest whole and a guest who picked everything little", () => {
    expect(choosiness(1)).toBe(1);
    expect(choosiness(20)).toBe(1);
    expect(choosiness(40)).toBe(0.5);
    expect(choosiness(236)).toBeCloseTo(0.085, 3);
  });
});

describe("percentileIn", () => {
  it("is the share of the gallery scoring lower", () => {
    const scores = [0, 0, 0, 1, 5];
    expect(percentileIn(scores, 5)).toBe(80);
    expect(percentileIn(scores, 1)).toBe(60);
    expect(percentileIn(scores, 0)).toBe(20);
    expect(percentileIn([], 3)).toBe(0);
  });
});

describe("liftsInOrder", () => {
  it("evens out the start of a gallery, where every guest begins", () => {
    // Openers falling along the order; the fifth photo stands out from its neighbours.
    const lifts = liftsInOrder([40, 35, 30, 25, 60, 15, 10, 5]);
    expect(lifts[4]).toBeGreaterThan(2);
    expect(lifts[0]).toBeLessThan(lifts[4]!);
    // One guest in an empty neighbourhood is not "twice the neighbours".
    expect(liftsInOrder([1, 0, 0])[0]).toBeCloseTo(1.33, 2);
    expect(liftsInOrder([3])).toEqual([2]);
  });
});

describe("frameKey", () => {
  it("is the same frame in a renumbered set", () => {
    expect(frameKey("svatba_0017_PPR51686.jpg")).toBe(frameKey("svatba_0402_PPR51686.jpg"));
    expect(frameKey("svatba_0168__U0A1514.jpg")).toBe("u0a1514.jpg");
    expect(frameKey("IMG_1234.JPG")).toBe("img_1234.jpg");
  });
});

describe("guestsOpened", () => {
  it("agrees in Czech", () => {
    expect(guestsOpened(1)).toBe("1 host otevřel");
    expect(guestsOpened(3)).toBe("3 hosté otevřeli");
    expect(guestsOpened(0)).toBe("0 hostů otevřelo");
    expect(guestsOpened(12)).toBe("12 hostů otevřelo");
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
