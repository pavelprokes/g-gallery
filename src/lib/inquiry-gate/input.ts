import { z } from "zod";
import { PACKAGE_KEYS, REGIONS } from "./criteria";

/** A calendar day; `new Date("2027-02-30")` would roll over, so it must read back unchanged. */
const dayString = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Datum musí mít tvar RRRR-MM-DD.")
  .refine((value) => {
    const date = new Date(value);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }, "Takový den v kalendáři není.");

const czk = (what: string) => z.number().int().min(0).max(1_000_000).describe(what);

/**
 * What the gate needs to know about one inquiry. Everything but the date is
 * optional: the answer lists what is missing as questions for the client, so
 * an agent can assess a bare portal post and refine it after the first reply.
 * The MCP tool shows this schema to clients (docs/MCP.md: Zod is both halves).
 */
export const inquiryInput = z.strictObject({
  wedding_date: dayString.describe("Den svatby, RRRR-MM-DD."),
  venue: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe("Místo svatby, jak ho klient napsal."),
  distance_km: z
    .number()
    .min(0)
    .max(5_000)
    .optional()
    .describe("Vzdálenost z Prahy po silnici, jedna cesta, km (z mapy, ne vzdušnou čarou)."),
  drive_minutes: z
    .number()
    .int()
    .min(0)
    .max(3_000)
    .optional()
    .describe("Doba jízdy z Prahy, jedna cesta, minuty (z mapy). Chybí-li, odhadne se z km."),
  region: z
    .enum(REGIONS)
    .optional()
    .describe("Kraj místa svatby (nebo „zahranici“), když vzdálenost neznáš."),
  package: z
    .enum(PACKAGE_KEYS)
    .optional()
    .describe(
      "Balíček: intimni (obřad), oslava (obřad a hostina), kompletni (celý den), dedictvi (prémiový celý den), vlastni (jiný rozsah).",
    ),
  hours: z
    .number()
    .min(0.5)
    .max(24)
    .optional()
    .describe(
      "Kolik hodin chtějí fotit (podle harmonogramu). U vlastního rozsahu povinné pro výpočet.",
    ),
  end_time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Čas musí mít tvar HH:MM.")
    .optional()
    .describe("Do kolika se fotí, HH:MM (např. 23:30)."),
  quoted_price_czk: czk(
    "Cena, kterou jsi nabídl nebo chceš nabídnout, bez dopravného. Chybí-li, počítá se ceník.",
  ).optional(),
  travel_included_in_quote: z
    .boolean()
    .default(false)
    .describe("Nabídnutá cena už v sobě dopravné má (vlastní paušál)."),
  budget_max_czk: czk("Horní hranice rozpočtu klienta, pokud ji napsal.").optional(),
  date_status: z
    .enum(["volny", "predbezne", "obsazeno", "nevim"])
    .default("nevim")
    .describe(
      "Termín podle přehledu zakázek (ne podle Google kalendáře, kde zakázky nejsou): volny, predbezne (jiná nabídka běží), obsazeno, nevim.",
    ),
  adjacent_booking: z.boolean().default(false).describe("Den před nebo po už fotíš jinou svatbu."),
  accommodation: z
    .enum(["zajisti_klient", "v_cene", "nezajisteno", "nevim"])
    .default("nevim")
    .describe("Ubytování pro fotografa, pokud bude potřeba přespat."),
  guests: z.number().int().min(1).max(2_000).optional().describe("Počet hostů."),
  venue_type: z
    .enum(["statek", "mlyn", "zamek", "hotel", "restaurace", "priroda", "urad", "jine"])
    .optional()
    .describe("Typ místa."),
  language: z.enum(["cs", "en", "jiny"]).default("cs").describe("Jazyk páru."),
  wants_video: z.boolean().default(false).describe("Chtějí i video."),
  video_only: z.boolean().default(false).describe("Shánějí jen kameramana, ne fotografa."),
  requires_second_shooter: z.boolean().default(false).describe("Trvají na dvou fotografech."),
  lead_source: z
    .enum(["doporuceni", "web", "google", "instagram", "facebook", "portal", "jine"])
    .optional()
    .describe("Odkud poptávka přišla."),
  message_detail: z
    .enum(["zadny", "zakladni", "podrobny"])
    .optional()
    .describe(
      "Jak konkrétní je zpráva: zadny (jen datum), zakladni (datum, místo, balíček), podrobny (harmonogram, představy, počet hostů).",
    ),
  competing_offers: z
    .number()
    .int()
    .min(0)
    .max(500)
    .optional()
    .describe("Kolik nabídek už mají od jiných fotografů (portály to ukazují)."),
});

export type InquiryInput = z.output<typeof inquiryInput>;
