import "server-only";
import { z } from "zod";
import { assessInquiry } from "@/lib/inquiry-gate/assess";
import {
  ASSUMPTIONS,
  CRITERIA_VERSION,
  ECONOMICS,
  MEAL_OVER_HOURS,
  MIN_PACKAGE_CZK,
  OVERNIGHT,
  OVERTIME_CZK_PER_HOUR,
  PACKAGES,
  PEAK_MONTHS,
  TRAVEL,
  VERDICT_THRESHOLDS,
  ZONE_LABEL,
} from "@/lib/inquiry-gate/criteria";
import { MODEL_EXAMPLES } from "@/lib/inquiry-gate/examples";
import { inquiryInput } from "@/lib/inquiry-gate/input";
import { defineTool, jsonResult } from "../tool";

/**
 * The inquiry gate (docs/INQUIRY-GATE.md) as two read-only tools. Neither
 * touches the database: the bookings live in the website's booking system, so
 * the agent brings the facts (date status included) and the gate judges them.
 */

export const inquiryAssess = defineTool({
  name: "inquiry_assess",
  title: "Posoudit poptávku",
  description: [
    "Posuzovací brána pro novou poptávku nebo zakázku na svatební focení: verdikt (vzit / vzit_s_podminkami / spis_ne / odmitnout), skóre 0–100 rozpadlé na faktory, dopravné, přespání, navrženou cenu, efektivní hodinovku, podmínky k domluvě, co si ověřit a otázky pro klienta.",
    "Vyplň, co z poptávky víš; chybějící údaje se vrátí jako otázky.",
    "Vzdálenost a dobu jízdy z Prahy vezmi z mapy (jedna cesta, po silnici).",
    "date_status ber z přehledu zakázek, ne z Google kalendáře – zakázky v něm nejsou.",
    "Nic neukládá ani neposílá; klientovi odpovídá vždy Pavel. Hodnoty označené jako odhad (assumptions) nejsou Pavlovy podmínky a klientovi se jako fakt nepíšou.",
  ].join(" "),
  input: inquiryInput,
  access: "read",
  handler: async (args) => jsonResult({ ...assessInquiry(args) }),
});

export const inquiryCriteriaGet = defineTool({
  name: "inquiry_criteria_get",
  title: "Kritéria posuzování poptávek",
  description:
    "Podle čeho inquiry_assess soudí: balíčky a ceny z webu, dopravné, hranice pro přespání, zóny, váhy faktorů, prahy verdiktů, odhady k doladění a vzorové případy (skutečné aktivní zakázky bez jmen + dvě smyšlené ukázky odmítnutí). Použij před prvním posouzením nebo když máš verdikt vysvětlit.",
  input: z.strictObject({
    include_examples: z
      .boolean()
      .default(true)
      .describe("Přidat vzorové případy s jejich vstupem a očekávaným verdiktem."),
  }),
  access: "read",
  handler: async (args) =>
    jsonResult({
      criteriaVersion: CRITERIA_VERSION,
      packages: Object.entries(PACKAGES).map(([key, spec]) => ({ key, ...spec })),
      overtimeCzkPerHour: OVERTIME_CZK_PER_HOUR,
      minPackageCzk: MIN_PACKAGE_CZK,
      travel: TRAVEL,
      overnight: OVERNIGHT,
      mealOverHours: MEAL_OVER_HOURS,
      economics: ECONOMICS,
      peakMonths: PEAK_MONTHS,
      zones: ZONE_LABEL,
      factors: [
        {
          key: "ekonomika",
          max: 35,
          rule: "čistý výdělek ÷ všechny hodiny práce vs. cílová hodinovka",
        },
        { key: "balicek", max: 15, rule: "celý den a prémiový 15, obřad a hostina 10, obřad 5" },
        {
          key: "logistika",
          max: 15,
          rule: "zóna A 15; Čechy bez přespání 11, s přespáním 5–8; Morava 3–6; zahraničí 2",
        },
        {
          key: "termin",
          max: 15,
          rule: "všední den −5 (dovolená), krátká zakázka v sezónní sobotu −6, svatba den vedle −4, jiná nabídka na termín −3",
        },
        {
          key: "rozpocet",
          max: 10,
          rule: "pokryje cenu 10, neuveden 6, těsně pod 6, výrazně pod 2",
        },
        { key: "shoda", max: 5, rule: "základ 3; statek nebo mlýn +1; anglicky mluvící pár +1" },
        {
          key: "poptavka",
          max: 5,
          rule: "podrobnost zprávy 0–3, doporučení +2, web/reklama/sítě +1, 8+ nabídek konkurence −2",
        },
      ],
      hardStops: [
        "termín obsazený jinou zakázkou",
        "svatba už proběhla",
        "shánějí jen kameramana (doporuč kameradan.cz)",
        "trvají na dvou fotografech",
        `rozpočet pod ${MIN_PACKAGE_CZK} Kč`,
      ],
      verdictThresholds: VERDICT_THRESHOLDS,
      assumptions: ASSUMPTIONS,
      ...(args.include_examples ? { examples: MODEL_EXAMPLES } : {}),
    }),
});

export const INQUIRY_TOOLS = [inquiryAssess, inquiryCriteriaGet];
