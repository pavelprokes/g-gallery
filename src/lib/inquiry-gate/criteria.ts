/**
 * The numbers the inquiry gate judges by (docs/INQUIRY-GATE.md). One place, so
 * Pavel tunes the gate here and not inside the scoring code.
 *
 * Every value says where it comes from:
 * - `web`      — svatebni-fotograf-cechy.cz/cenik or /faq, checked 2026-12-11;
 * - `smlouva`  — the master contract (MASTER-Smlouva-fotograf-Pavel-Prokes.docx);
 * - `zakázky`  — what the booking system already computes (24 400 Kč for 132,3 km);
 * - `odhad`    — an assumption to calibrate, never shown to a client as a fact.
 * `ASSUMPTIONS` below lists the `odhad` ones; the tool returns it, so an agent
 * never presents an estimate as Pavel's terms.
 */

export const CRITERIA_VERSION = "2026-12-11";

export const PACKAGE_KEYS = ["intimni", "oslava", "kompletni", "dedictvi", "vlastni"] as const;
export type PackageKey = (typeof PACKAGE_KEYS)[number];

export interface PackageSpec {
  label: string;
  /** web: list price, CZK. `vlastni` has none — it is whatever was agreed. */
  priceCzk: number | null;
  /** web: hours of coverage included (Intimní Vzpomínky: "4–6 h", the upper bound). */
  hours: number | null;
  /** odhad: hours of culling, editing and delivery after the day. */
  editHours: number;
  /** How much the package is worth to the business beyond its price (0–15). */
  valuePoints: number;
}

export const PACKAGES: Record<PackageKey, PackageSpec> = {
  intimni: { label: "Intimní Vzpomínky", priceCzk: 9_500, hours: 6, editHours: 4, valuePoints: 5 },
  oslava: {
    label: "Svatební Oslava: Obřad a Hostina",
    priceCzk: 18_000,
    hours: 6,
    editHours: 8,
    valuePoints: 10,
  },
  kompletni: {
    label: "Váš Kompletní Svatební Příběh",
    priceCzk: 24_000,
    hours: 12,
    editHours: 12,
    valuePoints: 15,
  },
  dedictvi: {
    label: "Vizuální Dědictví",
    priceCzk: 35_000,
    hours: 14,
    // Photobook and the pre-wedding shoot on top of the day.
    editHours: 18,
    valuePoints: 15,
  },
  vlastni: { label: "Vlastní rozsah", priceCzk: null, hours: null, editHours: 0, valuePoints: 5 },
};

/** web: "Hodina navíc 1 500 Kč / započatou hodinu". */
export const OVERTIME_CZK_PER_HOUR = 1_500;

/** web: the cheapest package — a budget under it cannot be served at all. */
export const MIN_PACKAGE_CZK = 9_500;

export const TRAVEL = {
  /** web: "Doprava do 100 km od Prahy je v ceně." */
  freeRadiusKm: 100,
  /** smlouva: "dopravné ve výši 12 Kč za kilometr". */
  ratePerKm: 12,
  /**
   * zakázky: 132,3 km → 24 000 + 400 Kč, i.e. the one-way kilometres past the
   * free radius × 12 Kč, rounded up to hundreds. The contract's wording (km ×
   * 12 Kč) and one past quote (whole round trip) differ — open decision in
   * docs/INQUIRY-GATE.md; this follows what the booking system does today.
   */
  roundToCzk: 100,
  /** odhad: what a kilometre really costs Pavel (fuel, wear), both directions. */
  carCostPerKm: 5,
  /** odhad: average speed when only kilometres are known, for the drive time. */
  fallbackKmPerHour: 70,
} as const;

export const OVERNIGHT = {
  /** Pavel, 2026-12-11: "přespání – nad 1,5 h jízdy od Prahy". */
  driveMinutesThreshold: 90,
  /** odhad: a night for one in a guesthouse near the venue. */
  accommodationCzk: 1_500,
} as const;

/** smlouva čl. III/3: a hot meal for the photographer at weddings over 6 hours. */
export const MEAL_OVER_HOURS = 6;

export const ECONOMICS = {
  /** odhad: hours of e-mails, the meeting over coffee and the contract per booking. */
  adminHours: 2,
  /**
   * odhad: the effective hourly rate the gate wants. The reference booking — a
   * full day 50 km from Prague — earns 24 000 / (12 + 2 × 0,75 + 12 + 2) ≈
   * 870 Kč/h after ~500 Kč of driving; 800 is "as good as a normal full day".
   */
  targetHourlyCzk: 800,
  /** Below this the hours are not worth it (≈ 60 % of the target). */
  floorHourlyCzk: 500,
} as const;

/** Season when a Saturday is the scarce resource (web: bookings, Scout instructions). */
export const PEAK_MONTHS = [5, 6, 7, 8, 9] as const;

/** Profile: wedding photography is next to a full-time job — Mon–Fri means a day off. */
export const WEEKDAY_NEEDS_DAY_OFF = true;

/** Scout instructions: 8 or more offers from other photographers = heavy competition. */
export const HEAVY_COMPETITION_OFFERS = 8;

export const VERDICT_THRESHOLDS = {
  /** From here: take it. */
  take: 70,
  /** From here: take it once the conditions are agreed. Below: rather not. */
  conditional: 50,
} as const;

/** Regions (kraje) and the zone they fall in when only the region is known. */
export const REGIONS = [
  "praha",
  "stredocesky",
  "ustecky",
  "liberecky",
  "kralovehradecky",
  "pardubicky",
  "plzensky",
  "karlovarsky",
  "jihocesky",
  "vysocina",
  "jihomoravsky",
  "zlinsky",
  "olomoucky",
  "moravskoslezsky",
  "zahranici",
] as const;
export type Region = (typeof REGIONS)[number];

export type Zone = "A" | "B" | "C" | "D";

/**
 * Scout instructions, §5 Zóny: A Praha and up to 100 km, B the rest of Bohemia
 * (including the Bohemian part of Vysočina), C Moravia and Silesia, D abroad.
 * Vysočina is split; without kilometres it counts as B, the better guess for
 * Pelhřimov/Humpolec/Havlíčkův Brod — the kilometres, when given, decide.
 */
export const REGION_ZONE: Record<Region, Zone> = {
  praha: "A",
  stredocesky: "A",
  ustecky: "B",
  liberecky: "B",
  kralovehradecky: "B",
  pardubicky: "B",
  plzensky: "B",
  karlovarsky: "B",
  jihocesky: "B",
  vysocina: "B",
  jihomoravsky: "C",
  zlinsky: "C",
  olomoucky: "C",
  moravskoslezsky: "C",
  zahranici: "D",
};

export const MORAVIAN_REGIONS: readonly Region[] = [
  "jihomoravsky",
  "zlinsky",
  "olomoucky",
  "moravskoslezsky",
];

export const ZONE_LABEL: Record<Zone, string> = {
  A: "A – Praha a do 100 km, doprava v ceně",
  B: "B – zbytek Čech, dopravné nad 100 km",
  C: "C – Morava a Slezsko",
  D: "D – zahraničí",
};

/** The `odhad` values in plain words — returned with every answer. */
export const ASSUMPTIONS: readonly string[] = [
  `Auto stojí ${TRAVEL.carCostPerKm} Kč/km (palivo, opotřebení), počítá se cesta tam i zpět.`,
  `Ubytování na noc ${OVERNIGHT.accommodationCzk.toLocaleString("cs-CZ")} Kč, pokud ho nezajistí klient.`,
  "Hodiny na výběr a úpravu fotek: Intimní 4 h, Oslava 8 h, Kompletní 12 h, Dědictví 18 h; u vlastního rozsahu stejně jako focení.",
  `Komunikace, schůzka a smlouva ${ECONOMICS.adminHours} h na zakázku.`,
  `Cílová efektivní hodinovka ${ECONOMICS.targetHourlyCzk} Kč/h, pod ${ECONOMICS.floorHourlyCzk} Kč/h se zakázka nevyplatí.`,
  `Když chybí doba jízdy, odhaduje se z kilometrů při ${TRAVEL.fallbackKmPerHour} km/h.`,
];
