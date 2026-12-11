import type { z } from "zod";
import type { Verdict } from "./assess";
import type { inquiryInput } from "./input";

/**
 * Model examples: the active bookings of December 2026, anonymised — no
 * names, no e-mails, the venue as a kind of place and a region. They calibrate
 * the gate (unit tests pin each verdict) and are returned by
 * `inquiry_criteria_get`, so an agent sees how a real inquiry maps to inputs.
 *
 * Distances and drive times are road estimates from Prague; only B's 132,3 km
 * is the booking system's own figure. `known` says what Pavel actually did.
 * A–G are real; X1 and X2 are made up, because none of the active bookings is
 * one the gate turns down, and an agent needs to see what a "no" looks like.
 */
export interface ModelExample {
  id: string;
  title: string;
  input: z.input<typeof inquiryInput>;
  expected: Verdict;
  known: string;
  lesson: string;
}

export const MODEL_EXAMPLES: readonly ModelExample[] = [
  {
    id: "A",
    title: "Statek u Benešova, sobota v červnu, celý den",
    input: {
      wedding_date: "2027-06-12",
      venue: "statek u Divišova (Benešovsko)",
      distance_km: 50,
      drive_minutes: 50,
      region: "stredocesky",
      package: "kompletni",
      quoted_price_czk: 24_000,
      date_status: "volny",
      guests: 80,
      venue_type: "statek",
      lead_source: "instagram",
      message_detail: "podrobny",
    },
    expected: "vzit",
    known: "Nabídka odeslána, klient neodpovídá od srpna, follow-up 5. 12.",
    lesson: "Ideální zakázka: celý den, statek, zóna A, podrobná zpráva. Jen ji dotáhnout.",
  },
  {
    id: "B",
    title: "Mlýn v Krušných horách, sobota v červenci, celý den",
    input: {
      wedding_date: "2027-07-17",
      venue: "mlýn u Vejprt (Krušné hory)",
      distance_km: 132.3,
      drive_minutes: 110,
      region: "ustecky",
      package: "kompletni",
      quoted_price_czk: 24_000,
      date_status: "volny",
      accommodation: "nevim",
      venue_type: "mlyn",
      lead_source: "google",
      message_detail: "zadny",
    },
    expected: "vzit_s_podminkami",
    known: "Potvrzeno za 24 400 Kč (balíček + 400 Kč dopravné).",
    lesson:
      "Přes 1,5 h jízdy: po zábavě se domů nejede. Dopravné 400 Kč sedí se systémem, ubytování ale není vyřešené.",
  },
  {
    id: "C",
    title: "Venkovská hospoda na jižní Moravě, sobota v červenci, celý den",
    input: {
      wedding_date: "2027-07-03",
      venue: "kocanda u Znojma",
      distance_km: 215,
      drive_minutes: 150,
      region: "jihomoravsky",
      package: "kompletni",
      quoted_price_czk: 24_000,
      date_status: "volny",
      accommodation: "nevim",
      lead_source: "web",
      message_detail: "zakladni",
    },
    expected: "vzit_s_podminkami",
    known: "Ozval se, po 2 měsících ticha klientka 9. 12. napsala, že asi nemají zájem.",
    lesson:
      "Zóna C s přespáním: i za celý den sotva na hraně. Nabídka byla bez dopravného (1 400 Kč) a bez ubytování.",
  },
  {
    id: "D",
    title: "Statek u Vlašimi, sobota v červnu, celý den",
    input: {
      wedding_date: "2027-06-05",
      venue: "statek na Vlašimsku",
      distance_km: 75,
      drive_minutes: 65,
      region: "stredocesky",
      package: "kompletni",
      quoted_price_czk: 24_000,
      date_status: "volny",
      venue_type: "statek",
      lead_source: "web",
      message_detail: "zakladni",
      guests: 70,
    },
    expected: "vzit",
    known: "Potvrzeno za 24 000 Kč.",
    lesson: "Zóna A, hodina cesty, celý den – bere se bez podmínek.",
  },
  {
    id: "E",
    title: "Mlýn v Berouně, sobota v červnu, celý den",
    input: {
      wedding_date: "2027-06-19",
      venue: "mlýn v Berouně",
      distance_km: 35,
      drive_minutes: 35,
      region: "stredocesky",
      package: "kompletni",
      quoted_price_czk: 24_000,
      date_status: "volny",
      venue_type: "mlyn",
      lead_source: "web",
      message_detail: "podrobny",
    },
    expected: "vzit",
    known: "Ozval se, klienti chtějí schůzku, čeká se na termín kávy.",
    lesson: "Nejlepší poměr cesta/výdělek. Priorita na schůzku.",
  },
  {
    id: "F",
    title: "Obřad v Praze se svědky, pátek v květnu",
    input: {
      wedding_date: "2027-05-07",
      venue: "obřadní místo v Praze-Modřanech",
      distance_km: 15,
      drive_minutes: 30,
      region: "praha",
      package: "intimni",
      hours: 3,
      quoted_price_czk: 9_500,
      date_status: "volny",
      guests: 6,
      venue_type: "urad",
      lead_source: "google",
      message_detail: "podrobny",
    },
    expected: "vzit",
    known: "Smlouva odeslána 5. 12.",
    lesson:
      "Malá zakázka, ale pátek mimo sobotu a v Praze: hodinově se vyplatí, jen stojí den dovolené.",
  },
  {
    id: "G",
    title: "Chata v Krkonoších, sobota v prosinci, 2 hodiny",
    input: {
      wedding_date: "2027-12-11",
      venue: "horská chata v Krkonoších",
      distance_km: 150,
      drive_minutes: 120,
      region: "kralovehradecky",
      package: "vlastni",
      hours: 2,
      quoted_price_czk: 9_900,
      travel_included_in_quote: true,
      date_status: "volny",
      accommodation: "nevim",
      venue_type: "priroda",
      lead_source: "web",
      message_detail: "podrobny",
    },
    expected: "vzit_s_podminkami",
    known: "Nabídka 9 900 Kč přijata, smlouva se dolaďuje.",
    lesson:
      "Dvě hodiny focení stojí čtyři hodiny za volantem a noc venku. Mimo sezónu to sobotu neblokuje, ale vyplatí se jen s ubytováním od klienta.",
  },
  {
    id: "X1",
    title: "Ukázka: obřad na Olomoucku, sobota v červnu",
    input: {
      wedding_date: "2027-06-26",
      venue: "zámek na Olomoucku",
      distance_km: 280,
      drive_minutes: 170,
      region: "olomoucky",
      package: "intimni",
      date_status: "volny",
      lead_source: "portal",
      message_detail: "zadny",
      competing_offers: 9,
    },
    expected: "spis_ne",
    known: "Smyšlená ukázka, ne skutečná zakázka.",
    lesson:
      "Šest hodin za volantem za obřad, k tomu sezónní sobota, kterou by šlo prodat na celý den. Efektivně pod 500 Kč/h.",
  },
  {
    id: "X2",
    title: "Ukázka: rozpočet 8 000 Kč na celý den",
    input: {
      wedding_date: "2027-08-14",
      region: "praha",
      package: "kompletni",
      budget_max_czk: 8_000,
      date_status: "nevim",
      lead_source: "portal",
      message_detail: "zakladni",
    },
    expected: "odmitnout",
    known: "Smyšlená ukázka, ne skutečná zakázka.",
    lesson: "Rozpočet pod nejlevnějším balíčkem – žádná varianta se do něj nevejde.",
  },
];
