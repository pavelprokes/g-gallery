import {
  ASSUMPTIONS,
  CRITERIA_VERSION,
  ECONOMICS,
  HEAVY_COMPETITION_OFFERS,
  MEAL_OVER_HOURS,
  MIN_PACKAGE_CZK,
  MORAVIAN_REGIONS,
  OVERNIGHT,
  OVERTIME_CZK_PER_HOUR,
  PACKAGES,
  PEAK_MONTHS,
  REGION_ZONE,
  TRAVEL,
  VERDICT_THRESHOLDS,
  WEEKDAY_NEEDS_DAY_OFF,
  ZONE_LABEL,
  type Zone,
} from "./criteria";
import type { InquiryInput } from "./input";

/**
 * The inquiry gate (docs/INQUIRY-GATE.md): one inquiry in, one explainable
 * verdict out. Pure and deterministic — no database, no clock but `today`,
 * no network — so Claude, the Paperclip agents and the unit tests all get the
 * same answer for the same facts, and every point can be traced to a rule.
 */

export type Verdict = "vzit" | "vzit_s_podminkami" | "spis_ne" | "odmitnout";

export const VERDICT_LABEL: Record<Verdict, string> = {
  vzit: "Vzít",
  vzit_s_podminkami: "Vzít s podmínkami",
  spis_ne: "Spíš ne",
  odmitnout: "Odmítnout",
};

export interface Factor {
  key: "ekonomika" | "balicek" | "logistika" | "termin" | "rozpocet" | "shoda" | "poptavka";
  label: string;
  points: number;
  max: number;
  detail: string;
}

export interface HardStop {
  code:
    | "datum_v_minulosti"
    | "termin_obsazen"
    | "jen_video"
    | "druhy_fotograf"
    | "rozpocet_pod_minimem";
  message: string;
}

export interface Assessment {
  criteriaVersion: string;
  verdict: Verdict;
  verdictLabel: string;
  score: number;
  maxScore: 100;
  confidence: "vysoka" | "stredni" | "nizka";
  summary: string;
  hardStops: HardStop[];
  factors: Factor[];
  date: { day: string; weekday: string; peakSeason: boolean; daysUntil: number };
  travel: {
    zone: Zone | null;
    zoneLabel: string | null;
    distanceKm: number | null;
    driveMinutes: number | null;
    driveMinutesEstimated: boolean;
    travelFeeCzk: number;
    overnight: { required: boolean | null; reason: string };
  };
  quote: {
    package: string | null;
    listPriceCzk: number | null;
    quotedPriceCzk: number | null;
    coverageHours: number | null;
    overtimeHours: number;
    overtimeCzk: number;
    travelFeeCzk: number;
    accommodationCzk: number;
    suggestedTotalCzk: number | null;
  };
  economics: {
    revenueCzk: number | null;
    costsCzk: number;
    netCzk: number | null;
    hoursTotal: number | null;
    effectiveHourlyCzk: number | null;
    targetHourlyCzk: number;
  };
  conditions: string[];
  checks: string[];
  questionsForClient: string[];
  notes: string[];
  assumptions: readonly string[];
}

const WEEKDAYS = ["neděle", "pondělí", "úterý", "středa", "čtvrtek", "pátek", "sobota"];
const DAY_MS = 24 * 60 * 60 * 1000;

const czk = (value: number) => `${Math.round(value).toLocaleString("cs-CZ")} Kč`;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const round1 = (value: number) => Math.round(value * 10) / 10;

function duration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

function zoneOf(input: InquiryInput): Zone | null {
  if (input.region === "zahranici") return "D";
  if (input.distance_km !== undefined) {
    if (input.distance_km <= TRAVEL.freeRadiusKm) return "A";
    return input.region && MORAVIAN_REGIONS.includes(input.region) ? "C" : "B";
  }
  return input.region ? REGION_ZONE[input.region] : null;
}

/** zakázky: one-way kilometres past the free radius × rate, rounded up to hundreds. */
export function travelFee(distanceKm: number | undefined): number {
  if (distanceKm === undefined || distanceKm <= TRAVEL.freeRadiusKm) return 0;
  const raw = (distanceKm - TRAVEL.freeRadiusKm) * TRAVEL.ratePerKm;
  return Math.ceil(raw / TRAVEL.roundToCzk) * TRAVEL.roundToCzk;
}

/** Linear between the floor (0 points) and the target (all points). */
function economicsPoints(hourly: number, max: number): number {
  const { floorHourlyCzk: floor, targetHourlyCzk: target } = ECONOMICS;
  return Math.round(clamp((hourly - floor) / (target - floor), 0, 1) * max);
}

export function assessInquiry(input: InquiryInput, today: Date = new Date()): Assessment {
  const hardStops: HardStop[] = [];
  const conditions: string[] = [];
  const checks: string[] = [];
  const questions: string[] = [];
  const notes: string[] = [];

  // ── Date ────────────────────────────────────────────────────────────────
  const wedding = new Date(`${input.wedding_date}T00:00:00Z`);
  const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const daysUntil = Math.round((wedding.getTime() - todayUtc) / DAY_MS);
  const weekdayIndex = wedding.getUTCDay();
  const weekday = WEEKDAYS[weekdayIndex] ?? "";
  const peakSeason = (PEAK_MONTHS as readonly number[]).includes(wedding.getUTCMonth() + 1);
  const isSaturday = weekdayIndex === 6;
  const isWorkday = weekdayIndex >= 1 && weekdayIndex <= 5;

  if (daysUntil < 0) {
    hardStops.push({ code: "datum_v_minulosti", message: "Svatba už proběhla." });
  }
  if (input.date_status === "obsazeno") {
    hardStops.push({
      code: "termin_obsazen",
      message: `${weekday} ${input.wedding_date} už fotíš jinou svatbu.`,
    });
  }
  if (input.date_status === "nevim") {
    checks.push(
      "Ověř termín v přehledu zakázek (Google kalendář zakázky nemá). Klientovi do té doby nepiš, že je volný.",
    );
  }
  if (input.video_only) {
    hardStops.push({
      code: "jen_video",
      message:
        "Shánějí jen kameramana. Video netočíš – doporuč Daniela Volovika (kameradan.cz), se kterým jsi fotil několik svateb.",
    });
  }
  if (input.requires_second_shooter) {
    hardStops.push({
      code: "druhy_fotograf",
      message:
        "Trvají na dvou fotografech. Celý den fotíš osobně sám, druhého fotografa nenabízíš (web, FAQ).",
    });
  }
  if (input.budget_max_czk !== undefined && input.budget_max_czk < MIN_PACKAGE_CZK) {
    hardStops.push({
      code: "rozpocet_pod_minimem",
      message: `Rozpočet ${czk(input.budget_max_czk)} je pod nejlevnějším balíčkem (${czk(MIN_PACKAGE_CZK)}).`,
    });
  }

  // ── Travel ──────────────────────────────────────────────────────────────
  const zone = zoneOf(input);
  const driveMinutesEstimated =
    input.drive_minutes === undefined && input.distance_km !== undefined;
  const driveMinutes =
    input.drive_minutes ??
    (input.distance_km !== undefined
      ? Math.round((input.distance_km / TRAVEL.fallbackKmPerHour) * 60)
      : null);
  const fee = input.travel_included_in_quote ? 0 : travelFee(input.distance_km);

  if (zone === null) questions.push("Kde přesně svatba bude (obec nebo název místa)?");
  if (input.distance_km === undefined && zone !== "A" && zone !== null) {
    checks.push(
      "Doplň vzdálenost a dobu jízdy z mapy – dopravné a přespání se z kraje spočítat nedají.",
    );
  }
  if (
    zone === "B" &&
    input.region === undefined &&
    (input.distance_km ?? 0) > TRAVEL.freeRadiusKm
  ) {
    notes.push("Kraj není zadaný – pokud je místo na Moravě, je to zóna C.");
  }

  const overnightRequired =
    driveMinutes === null ? null : driveMinutes > OVERNIGHT.driveMinutesThreshold;
  const overnightReason =
    driveMinutes === null
      ? "Doba jízdy není známá."
      : overnightRequired
        ? `Jízda ${duration(driveMinutes)} je delší než ${duration(OVERNIGHT.driveMinutesThreshold)} – po svatbě se nejede zpět, přespává se.`
        : `Jízda ${duration(driveMinutes)} – domů se dá vrátit ještě v noci.`;

  let accommodationCost = 0;
  let accommodationSurcharge = 0;
  if (overnightRequired) {
    if (input.accommodation === "zajisti_klient") {
      notes.push("Přespání zajišťuje klient – napiš ho do smlouvy (čl. III).");
    } else {
      accommodationCost = OVERNIGHT.accommodationCzk;
      if (input.accommodation !== "v_cene") {
        accommodationSurcharge = OVERNIGHT.accommodationCzk;
        conditions.push(
          `Ubytování: ať ho zajistí klient (často bývá přímo na místě), jinak připočti zhruba ${czk(OVERNIGHT.accommodationCzk)}.`,
        );
        if (input.accommodation === "nevim") {
          questions.push("Je v místě svatby ubytování, kde bych mohl po svatbě přespat?");
        }
      }
    }
  }

  // ── Package and price ───────────────────────────────────────────────────
  const spec = input.package ? PACKAGES[input.package] : null;
  const listPrice = spec?.priceCzk ?? null;
  const coverageHours = input.hours ?? spec?.hours ?? null;
  const overtimeHours =
    spec?.hours != null && input.hours !== undefined && input.hours > spec.hours
      ? Math.ceil(input.hours - spec.hours)
      : 0;
  const overtimeCzk = overtimeHours * OVERTIME_CZK_PER_HOUR;
  const quoted = input.quoted_price_czk ?? null;
  // A quote is all-in for the day; the list price gets the overtime on top.
  const basePrice = quoted ?? (listPrice === null ? null : listPrice + overtimeCzk);

  if (!input.package) {
    questions.push("Chcete fotit celý den od příprav po večerní zábavu, nebo jen obřad a hostinu?");
  }
  if (input.package === "vlastni" && quoted === null) {
    checks.push(
      "U vlastního rozsahu zadej cenu (quoted_price_czk), jinak se nedá spočítat ekonomika.",
    );
  }
  if (coverageHours === null || (input.package === "vlastni" && input.hours === undefined)) {
    questions.push("Od kdy do kdy mám fotit? Pošlete prosím harmonogram dne.");
  }
  if (overtimeHours > 0 && quoted === null) {
    conditions.push(
      `Chtějí ${input.hours} h, balíček má ${spec?.hours} h: ${overtimeHours} h navíc po ${czk(OVERTIME_CZK_PER_HOUR)} = ${czk(overtimeCzk)}.`,
    );
  }
  if (quoted !== null && listPrice !== null && quoted < listPrice) {
    conditions.push(
      `Nabídka ${czk(quoted)} je pod ceníkem balíčku (${czk(listPrice)}). Sleva musí být tvoje vědomé rozhodnutí.`,
    );
  }
  if (fee > 0) {
    conditions.push(
      `Dopravné ${czk(fee)}: ${Math.round((input.distance_km ?? 0) - TRAVEL.freeRadiusKm)} km nad ${TRAVEL.freeRadiusKm} km × ${TRAVEL.ratePerKm} Kč (zaokrouhleno jako v zakázkách).`,
    );
  }
  if ((coverageHours ?? 0) > MEAL_OVER_HOURS) {
    notes.push("Přes 6 hodin: teplé jídlo pro fotografa zajišťuje klient (smlouva čl. III/3).");
  }
  if (input.wants_video && !input.video_only) {
    notes.push(
      "Chtějí i video: doporuč Daniela Volovika (kameradan.cz), cenu foto + video uveď jako součet obou ceníků.",
    );
  }

  const suggestedTotal = basePrice === null ? null : basePrice + fee + accommodationSurcharge;

  // ── Economics ───────────────────────────────────────────────────────────
  const revenue = basePrice === null ? null : basePrice + fee;
  const carCost = input.distance_km !== undefined ? 2 * input.distance_km * TRAVEL.carCostPerKm : 0;
  const costs = Math.round(carCost + accommodationCost);
  const editHours =
    input.package === "vlastni" || !spec ? Math.max(2, coverageHours ?? 0) : spec.editHours;
  const hoursTotal =
    coverageHours === null || driveMinutes === null
      ? null
      : round1(coverageHours + (2 * driveMinutes) / 60 + editHours + ECONOMICS.adminHours);
  const net = revenue === null ? null : revenue - costs;
  const hourly = net !== null && hoursTotal ? Math.round(net / hoursTotal) : null;

  const factors: Factor[] = [];

  factors.push(
    hourly === null
      ? {
          key: "ekonomika",
          label: "Ekonomika (efektivní hodinovka)",
          points: 17,
          max: 35,
          detail: "Chybí cena, rozsah nebo doba jízdy – počítám neutrálně.",
        }
      : {
          key: "ekonomika",
          label: "Ekonomika (efektivní hodinovka)",
          points: economicsPoints(hourly, 35),
          max: 35,
          detail: `${czk(net ?? 0)} čistého za ${hoursTotal} h práce (focení ${coverageHours} h, cesta ${duration(2 * (driveMinutes ?? 0))}, úpravy ${editHours} h, komunikace ${ECONOMICS.adminHours} h) = ${czk(hourly)}/h; cíl ${czk(ECONOMICS.targetHourlyCzk)}/h.`,
        },
  );

  let packagePoints = spec?.valuePoints ?? 7;
  if (input.package === "vlastni" && revenue !== null) {
    packagePoints = revenue >= 24_000 ? 15 : revenue >= 18_000 ? 10 : 5;
  }
  factors.push({
    key: "balicek",
    label: "Typ balíčku",
    points: packagePoints,
    max: 15,
    detail: spec
      ? `${spec.label}${coverageHours !== null ? `, ${coverageHours} h` : ""}.`
      : "Balíček zatím není jasný.",
  });

  let logisticsPoints: number;
  let logisticsDetail: string;
  const clientSleeps = input.accommodation === "zajisti_klient";
  switch (zone) {
    case "A":
      logisticsPoints = 15;
      logisticsDetail = "Do 100 km od Prahy, doprava v ceně.";
      break;
    case "B":
      logisticsPoints = overnightRequired ? (clientSleeps ? 8 : 5) : 11;
      logisticsDetail = overnightRequired
        ? `Čechy nad 100 km a s přespáním${clientSleeps ? " (ubytování zajistí klient)" : ""}.`
        : "Čechy nad 100 km, ale bez přespání.";
      break;
    case "C":
      logisticsPoints = clientSleeps ? 6 : 3;
      logisticsDetail = "Morava – dlouhá cesta, v Čechách je tvůj hlavní trh.";
      break;
    case "D":
      logisticsPoints = 2;
      logisticsDetail = "Zahraničí – cesta a ubytování se domlouvají zvlášť.";
      break;
    default:
      logisticsPoints = 7;
      logisticsDetail = "Místo zatím není známé.";
  }
  factors.push({
    key: "logistika",
    label: "Vzdálenost a přespání",
    points: logisticsPoints,
    max: 15,
    detail: logisticsDetail,
  });

  let datePoints = 15;
  const dateNotes: string[] = [];
  if (isWorkday && WEEKDAY_NEEDS_DAY_OFF) {
    datePoints -= 5;
    dateNotes.push(`${weekday} – potřebuješ den dovolené v hlavní práci`);
  }
  const fullDayPrice = PACKAGES.kompletni.priceCzk ?? 0;
  if (isSaturday && peakSeason && (revenue ?? 0) < fullDayPrice) {
    datePoints -= 6;
    dateNotes.push("sezónní sobota – kratší zakázka blokuje den, kdy by šel prodat celý den");
  }
  if (input.adjacent_booking) {
    datePoints -= 4;
    dateNotes.push("den předtím nebo potom fotíš jinou svatbu");
  }
  if (input.date_status === "predbezne") {
    datePoints -= 3;
    dateNotes.push("na termín už běží jiná nabídka");
  }
  factors.push({
    key: "termin",
    label: "Termín a kapacita",
    points: clamp(datePoints, 0, 15),
    max: 15,
    detail: dateNotes.length
      ? `${dateNotes.join("; ")}.`
      : `${weekday}${peakSeason ? " v sezóně" : " mimo sezónu"}, bez kolize.`,
  });

  let budgetPoints = 6;
  let budgetDetail = "Rozpočet neuvedli.";
  if (input.budget_max_czk !== undefined && suggestedTotal !== null) {
    const budget = input.budget_max_czk;
    if (budget >= suggestedTotal) {
      budgetPoints = 10;
      budgetDetail = `Rozpočet ${czk(budget)} pokryje ${czk(suggestedTotal)}.`;
    } else {
      const close = budget >= suggestedTotal * 0.85;
      budgetPoints = close ? 6 : 2;
      budgetDetail = `Rozpočet ${czk(budget)} je ${close ? "těsně" : "výrazně"} pod ${czk(suggestedTotal)}.`;
      // Scout's rule: show the package price, then the variant that fits — Oslava
      // plus overtime hours. Never a discount on a package.
      const oslava = PACKAGES.oslava.priceCzk ?? 0;
      const oslavaHours = PACKAGES.oslava.hours ?? 0;
      const extraHours = Math.floor((budget - oslava) / OVERTIME_CZK_PER_HOUR);
      const fits = budget >= oslava && input.package !== "oslava" && input.package !== "intimni";
      conditions.push(
        fits
          ? `Do rozpočtu se vejde Svatební Oslava (${oslavaHours} h, ${czk(oslava)}) + ${extraHours} h navíc = ${oslavaHours + extraHours} h za ${czk(oslava + extraHours * OVERTIME_CZK_PER_HOUR)}. Cenu balíčku nesnižuj.`
          : "Rozpočet je pod cenou – nabídni kratší rozsah, cenu balíčku nesnižuj.",
      );
    }
  }
  factors.push({
    key: "rozpocet",
    label: "Rozpočet klienta",
    points: budgetPoints,
    max: 10,
    detail: budgetDetail,
  });

  let fitPoints = 3;
  const fitNotes: string[] = [];
  if (input.venue_type === "statek" || input.venue_type === "mlyn") {
    fitPoints += 1;
    fitNotes.push("statek/mlýn – místa, kde fotíš nejčastěji");
  }
  if (input.language === "en") {
    fitPoints += 1;
    fitNotes.push("anglicky mluvící pár – segment, o který stojíš");
  }
  factors.push({
    key: "shoda",
    label: "Shoda se stylem a nabídkou",
    points: clamp(fitPoints, 0, 5),
    max: 5,
    detail: fitNotes.length ? `${fitNotes.join("; ")}.` : "Běžná svatba, nic proti.",
  });

  const detailPoints = { zadny: 0, zakladni: 2, podrobny: 3 } as const;
  let leadPoints = input.message_detail ? detailPoints[input.message_detail] : 1;
  if (input.lead_source === "doporuceni") leadPoints += 2;
  else if (input.lead_source && !["portal", "jine"].includes(input.lead_source)) leadPoints += 1;
  const leadNotes: string[] = [];
  if (input.competing_offers !== undefined && input.competing_offers >= HEAVY_COMPETITION_OFFERS) {
    leadPoints -= 2;
    leadNotes.push(`velká konkurence (${input.competing_offers} nabídek)`);
  }
  factors.push({
    key: "poptavka",
    label: "Kvalita poptávky",
    points: clamp(leadPoints, 0, 5),
    max: 5,
    detail: [
      input.message_detail ? `zpráva: ${input.message_detail}` : "obsah zprávy neznámý",
      input.lead_source ? `zdroj: ${input.lead_source}` : null,
      ...leadNotes,
    ]
      .filter(Boolean)
      .join(", ")
      .concat("."),
  });

  if (!input.guests && (input.package === "kompletni" || input.package === "dedictvi")) {
    questions.push("Kolik vás bude přibližně hostů?");
  }

  // ── Verdict ─────────────────────────────────────────────────────────────
  const score = factors.reduce((sum, factor) => sum + factor.points, 0);
  let verdict: Verdict;
  if (hardStops.length) verdict = "odmitnout";
  else if (score >= VERDICT_THRESHOLDS.take)
    verdict = conditions.length ? "vzit_s_podminkami" : "vzit";
  else if (score >= VERDICT_THRESHOLDS.conditional) verdict = "vzit_s_podminkami";
  else verdict = "spis_ne";

  const unknownCore = [hourly === null, zone === null].filter(Boolean).length;
  const confidence =
    unknownCore > 0
      ? "nizka"
      : questions.length >= 2 || driveMinutesEstimated
        ? "stredni"
        : "vysoka";

  const summaryParts = [
    `${VERDICT_LABEL[verdict]} (${score}/100)`,
    spec ? spec.label : null,
    input.distance_km !== undefined && driveMinutes !== null
      ? `${Math.round(input.distance_km)} km / ${duration(driveMinutes)}${zone ? ` (zóna ${zone})` : ""}`
      : zone
        ? `zóna ${zone}`
        : null,
    overnightRequired ? "přespání nutné" : null,
    hourly !== null ? `efektivně ${czk(hourly)}/h` : null,
  ].filter(Boolean);
  const summary = hardStops.length
    ? `${VERDICT_LABEL[verdict]}: ${hardStops.map((stop) => stop.message).join(" ")}`
    : summaryParts.join(" · ");

  return {
    criteriaVersion: CRITERIA_VERSION,
    verdict,
    verdictLabel: VERDICT_LABEL[verdict],
    score,
    maxScore: 100,
    confidence,
    summary,
    hardStops,
    factors,
    date: { day: input.wedding_date, weekday, peakSeason, daysUntil },
    travel: {
      zone,
      zoneLabel: zone ? ZONE_LABEL[zone] : null,
      distanceKm: input.distance_km ?? null,
      driveMinutes,
      driveMinutesEstimated,
      travelFeeCzk: fee,
      overnight: { required: overnightRequired, reason: overnightReason },
    },
    quote: {
      package: spec?.label ?? null,
      listPriceCzk: listPrice,
      quotedPriceCzk: quoted,
      coverageHours,
      overtimeHours,
      overtimeCzk: quoted === null ? overtimeCzk : 0,
      travelFeeCzk: fee,
      accommodationCzk: accommodationSurcharge,
      suggestedTotalCzk: suggestedTotal,
    },
    economics: {
      revenueCzk: revenue,
      costsCzk: costs,
      netCzk: net,
      hoursTotal,
      effectiveHourlyCzk: hourly,
      targetHourlyCzk: ECONOMICS.targetHourlyCzk,
    },
    conditions,
    checks,
    questionsForClient: questions,
    notes,
    assumptions: ASSUMPTIONS,
  };
}
