import { describe, expect, it } from "vitest";
import { assessInquiry, travelFee } from "./assess";
import { MODEL_EXAMPLES } from "./examples";
import { inquiryInput, type InquiryInput } from "./input";

const TODAY = new Date("2026-12-11T12:00:00Z");

const assess = (input: Record<string, unknown>) =>
  assessInquiry(inquiryInput.parse(input) as InquiryInput, TODAY);

const fullDayNearPrague = {
  wedding_date: "2027-06-19",
  distance_km: 35,
  drive_minutes: 35,
  region: "stredocesky",
  package: "kompletni",
  date_status: "volny",
};

describe("model examples (active bookings, December 2026)", () => {
  it.each(MODEL_EXAMPLES.map((example) => [example.id, example] as const))(
    "%s keeps its verdict",
    (_id, example) => {
      const result = assess(example.input);
      expect(result.verdict).toBe(example.expected);
      expect(result.score).toBeGreaterThanOrEqual(0);
      expect(result.score).toBeLessThanOrEqual(100);
    },
  );

  it("charges the 400 Kč the booking system charged for 132,3 km", () => {
    const b = MODEL_EXAMPLES.find((example) => example.id === "B");
    const result = assess(b!.input);
    expect(result.quote.travelFeeCzk).toBe(400);
    expect(result.economics.revenueCzk).toBe(24_400);
  });

  it("orders the full days by how far Pavel drives", () => {
    const score = (id: string) =>
      assess(MODEL_EXAMPLES.find((example) => example.id === id)!.input).score;
    expect(score("E")).toBeGreaterThanOrEqual(score("D"));
    expect(score("D")).toBeGreaterThan(score("B"));
    expect(score("B")).toBeGreaterThan(score("C"));
  });
});

describe("travel fee", () => {
  it("is free up to 100 km and 12 Kč per km past it, rounded up to hundreds", () => {
    expect(travelFee(undefined)).toBe(0);
    expect(travelFee(100)).toBe(0);
    expect(travelFee(100.1)).toBe(100);
    expect(travelFee(132.3)).toBe(400);
    expect(travelFee(215)).toBe(1_400);
  });

  it("is not added when the quote already includes it", () => {
    const result = assess({
      ...fullDayNearPrague,
      distance_km: 150,
      travel_included_in_quote: true,
    });
    expect(result.quote.travelFeeCzk).toBe(0);
  });
});

describe("overnight", () => {
  it("is required over 90 minutes of driving, not at 90", () => {
    expect(assess({ ...fullDayNearPrague, drive_minutes: 90 }).travel.overnight.required).toBe(
      false,
    );
    expect(assess({ ...fullDayNearPrague, drive_minutes: 91 }).travel.overnight.required).toBe(
      true,
    );
  });

  it("asks for accommodation and prices it in unless the client provides it", () => {
    const far = { ...fullDayNearPrague, distance_km: 160, drive_minutes: 120, region: "plzensky" };
    const unknown = assess(far);
    expect(unknown.quote.accommodationCzk).toBe(1_500);
    expect(unknown.questionsForClient.join(" ")).toMatch(/ubytování/);

    const provided = assess({ ...far, accommodation: "zajisti_klient" });
    expect(provided.quote.accommodationCzk).toBe(0);
    expect(provided.score).toBeGreaterThan(unknown.score);
  });

  it("estimates the drive from kilometres and says so", () => {
    const result = assess({ ...fullDayNearPrague, drive_minutes: undefined, distance_km: 140 });
    expect(result.travel.driveMinutes).toBe(120);
    expect(result.travel.driveMinutesEstimated).toBe(true);
    expect(result.travel.overnight.required).toBe(true);
  });
});

describe("zones", () => {
  it("follows the kilometres first, the region second", () => {
    expect(assess({ ...fullDayNearPrague }).travel.zone).toBe("A");
    expect(assess({ ...fullDayNearPrague, distance_km: 101, region: "plzensky" }).travel.zone).toBe(
      "B",
    );
    expect(
      assess({ ...fullDayNearPrague, distance_km: 101, region: "jihomoravsky" }).travel.zone,
    ).toBe("C");
    expect(
      assess({ wedding_date: "2027-06-19", region: "zahranici", package: "kompletni" }).travel.zone,
    ).toBe("D");
  });

  it("asks where the wedding is when nothing says", () => {
    const result = assess({ wedding_date: "2027-06-19", package: "kompletni" });
    expect(result.travel.zone).toBeNull();
    expect(result.confidence).toBe("nizka");
    expect(result.questionsForClient.join(" ")).toMatch(/Kde přesně/);
  });
});

describe("hard stops", () => {
  it.each([
    [{ date_status: "obsazeno" }, "termin_obsazen"],
    [{ wedding_date: "2026-06-19" }, "datum_v_minulosti"],
    [{ video_only: true }, "jen_video"],
    [{ requires_second_shooter: true }, "druhy_fotograf"],
    [{ budget_max_czk: 9_000 }, "rozpocet_pod_minimem"],
  ])("%o → %s", (patch, code) => {
    const result = assess({ ...fullDayNearPrague, ...patch });
    expect(result.verdict).toBe("odmitnout");
    expect(result.hardStops.map((stop) => stop.code)).toContain(code);
  });
});

describe("date and capacity", () => {
  it("costs a weekday a day off from the main job", () => {
    const saturday = assess({ ...fullDayNearPrague, wedding_date: "2027-06-19" });
    const friday = assess({ ...fullDayNearPrague, wedding_date: "2027-06-18" });
    expect(saturday.date.weekday).toBe("sobota");
    expect(friday.date.weekday).toBe("pátek");
    expect(friday.score).toBe(saturday.score - 5);
  });

  it("marks a short booking on a peak-season Saturday, not off-season", () => {
    const short = { ...fullDayNearPrague, package: "intimni" };
    const june = assess({ ...short, wedding_date: "2027-06-19" });
    const november = assess({ ...short, wedding_date: "2027-11-20" });
    expect(november.score - june.score).toBe(6);
  });

  it("tells to check the booking system when the date is unknown", () => {
    const result = assess({ ...fullDayNearPrague, date_status: "nevim" });
    expect(result.checks.join(" ")).toMatch(/přehledu zakázek/);
  });
});

describe("price", () => {
  it("adds overtime to the list price at 1 500 Kč per started hour", () => {
    const result = assess({ ...fullDayNearPrague, package: "oslava", hours: 8.5 });
    expect(result.quote.overtimeHours).toBe(3);
    expect(result.quote.suggestedTotalCzk).toBe(18_000 + 3 * 1_500);
  });

  it("flags a quote under the list price", () => {
    const result = assess({ ...fullDayNearPrague, quoted_price_czk: 21_000 });
    expect(result.verdict).toBe("vzit_s_podminkami");
    expect(result.conditions.join(" ")).toMatch(/pod ceníkem/);
  });

  it("offers the Oslava-plus-hours variant that fits a low budget", () => {
    const result = assess({ ...fullDayNearPrague, budget_max_czk: 21_000 });
    expect(result.conditions.join(" ")).toMatch(
      /Svatební Oslava \(6 h, 18\s000 Kč\) \+ 2 h navíc = 8 h za 21\s000 Kč/,
    );
  });
});

describe("input", () => {
  it("refuses a day that is not in the calendar", () => {
    expect(inquiryInput.safeParse({ wedding_date: "2027-02-29" }).success).toBe(false);
  });

  it("refuses unknown fields so a typo is not silently ignored", () => {
    expect(inquiryInput.safeParse({ wedding_date: "2027-06-19", distanceKm: 20 }).success).toBe(
      false,
    );
  });
});
