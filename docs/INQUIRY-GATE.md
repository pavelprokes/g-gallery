# Inquiry gate

Built 2026-12-11. The authority for `src/lib/inquiry-gate/*` and the MCP tools `inquiry_assess` and
`inquiry_criteria_get`.

An inquiry comes in (contact form, portal, Instagram, e-mail) and Pavel decides whether he wants it.
The gate makes that decision repeatable: Claude, the Paperclip agents and Scout fill in the facts,
the gate returns one explainable verdict. Pavel still answers every client himself.

## Why it is stateless

The bookings ("Zakázky: denní přehled") live in the website's booking system, not in this app, and
Google Calendar does not hold them. So the gate never looks anything up: the caller brings the facts,
including `date_status` read from the booking overview. The same input always gives the same answer,
which is what makes it testable and safe to call from any agent.

`assessInquiry(input, today)` is pure — no database, no network, no clock but `today`.

## Input

`src/lib/inquiry-gate/input.ts`, one Zod schema that is both the tool's JSON Schema and its
validation (docs/MCP.md). Only `wedding_date` is required; what is missing comes back as
`questionsForClient` (to ask the couple) or `checks` (for Pavel to look up). Distance and drive time
are one way from Prague, by road, taken from a map. Unknown fields are refused, so a typo is not
silently ignored.

## How it judges

Hard stops — the verdict is `odmitnout` whatever the score:

| Code                   | When                                                             |
| ---------------------- | ---------------------------------------------------------------- |
| `termin_obsazen`       | The booking overview already has a wedding that day              |
| `datum_v_minulosti`    | The wedding is over                                              |
| `jen_video`            | They want only a videographer — recommend kameradan.cz           |
| `druhy_fotograf`       | They insist on two photographers (FAQ: Pavel shoots alone)       |
| `rozpocet_pod_minimem` | Their budget is under the cheapest package (9 500 Kč, web/Scout) |

Score, 0–100:

| Factor      | Max | Rule                                                                                                                                        |
| ----------- | --: | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `ekonomika` |  35 | Net CZK ÷ every hour of work (shoot, both drives, editing, communication), linear 500 → 800 Kč/h                                            |
| `balicek`   |  15 | Full day / premium 15, ceremony + reception 10, ceremony 5; a custom scope by its price                                                     |
| `logistika` |  15 | Zone A 15; Bohemia without overnight 11, with 5 (8 if the client provides the bed); Moravia 3–6; abroad 2                                   |
| `termin`    |  15 | Mon–Fri −5 (a day off from the main job), short booking on a May–Sep Saturday −6, wedding the day before/after −4, another offer pending −3 |
| `rozpocet`  |  10 | Covers the price 10, unknown 6, just under 6, far under 2                                                                                   |
| `shoda`     |   5 | Base 3; farmstead or mill +1 (where he shoots most); English-speaking couple +1                                                             |
| `poptavka`  |   5 | Message detail 0–3, referral +2, web/ads/social +1, 8+ competing offers −2 (Scout's rule)                                                   |

Verdict: ≥ 70 `vzit`, 50–69 `vzit_s_podminkami`, < 50 `spis_ne`. A score ≥ 70 that still has
conditions (overnight unresolved, quote under the list price, travel fee, overtime, budget gap)
becomes `vzit_s_podminkami` — a "yes" that needs something agreed first.

Overnight (Pavel's rule): more than 90 minutes of driving one way means staying the night. The gate
then asks whether there is a bed at the venue and, unless the client provides one, adds ~1 500 Kč to
the suggested price and to the costs.

Travel fee: the first 100 km are free (web); past that 12 Kč per km (contract), one way, rounded up
to hundreds — exactly what the booking system charged for 132,3 km (24 000 + 400 Kč).

Every number lives in `criteria.ts`, marked `web`, `smlouva`, `zakázky` or `odhad`. The `odhad`
ones come back in `assumptions` with every answer; an agent never writes them to a client as terms.

## Model examples

`examples.ts` — the active bookings of December 2026 without names (A–G), plus two made-up "no"
cases (X1, X2) because none of the real ones is a "no". Unit tests pin each verdict, and
`inquiry_criteria_get` returns them so an agent sees how a real inquiry maps to inputs.

| Id  | Booking                                         | Verdict             | Score |
| --- | ----------------------------------------------- | ------------------- | ----: |
| A   | Farmstead near Benešov, June Saturday, full day | `vzit`              |    94 |
| B   | Mill in the Ore Mountains, 132 km, full day     | `vzit_s_podminkami` |    72 |
| C   | Village pub near Znojmo, 215 km, full day       | `vzit_s_podminkami` |    69 |
| D   | Farmstead near Vlašim, full day                 | `vzit`              |    93 |
| E   | Mill in Beroun, full day                        | `vzit`              |    94 |
| F   | Ceremony in Prague, Friday, 3 hours             | `vzit`              |    78 |
| G   | Mountain cabin in Krkonoše, December, 2 hours   | `vzit_s_podminkami` |    60 |
| X1  | Ceremony near Olomouc, June Saturday (made up)  | `spis_ne`           |    26 |
| X2  | Budget 8 000 Kč for a full day (made up)        | `odmitnout`         |     – |

## Open decisions (Pavel)

1. **Travel fee formula.** Booking system: kilometres past 100, one way, × 12. Contract: "km × 12
   Kč" without saying which kilometres. One past quote: the whole round trip × 12. The gate follows
   the booking system until decided.
2. **The `odhad` values** — car cost 5 Kč/km, a night 1 500 Kč, editing hours per package, target
   800 Kč/h. Calibrate against a few past weddings.
3. **2027 prices.** The web still shows 9 500 / 18 000 / 24 000 / 35 000 Kč. When the `pricing-2027`
   prices go live, change `PACKAGES` in the same deploy (web = ověřená realita).
4. **Overnight only for late finishes?** Today any drive over 90 minutes means a night away, even
   for a two-hour afternoon shoot.
5. **Wiring into the booking system.** The best place to call the gate is the booking system itself:
   on every new form inquiry, with `date_status` from its own data, the verdict shown in the daily
   overview. That lives in the website's repository, not here.
