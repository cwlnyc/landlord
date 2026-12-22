/**
 * Adding many people at once, wherever they came from (contacts, a
 * spreadsheet, a photo of a lease). The readers (read-files.ts, ai.ts) only
 * ever produce a list to check; nobody is added until the landlord has seen it
 * and said the tenants agreed to get texts, and a row that isn't complete is
 * left out rather than guessed at. Pure like the engine.
 */
import { placeOfAddress } from "./address.js";
import { isQuietHour } from "./compliance.js";
import { codeFor } from "./engine.js";
import { readContactName, tradeLabel } from "./match.js";
import { formatPhone, newUnitId, sameAddress, tidyName, whoHas } from "./setup.js";
import type { Outbound, State } from "./types.js";

const digits = (phone: string) => phone.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");

/** One person as read, before anyone checked it. Anything the source didn't say is missing, never made up. */
export type Found = {
  kind?: "tenant" | "repair" | null;
  name?: string | null;
  phone?: string | null;
  address?: string | null;
  rent?: number | null;
  rentDue?: number | null;
  trade?: string | null;
  town?: string | null;
};
/** The same, tidied, with what's wrong with it (nothing means it can be added). */
export type Row = Found & { name: string; phone: string; problem?: string; note?: string };

/** Real US numbers don't start an area code or exchange with 0 or 1. A misread digit often breaks this. */
const realPhone = (raw: string) => /^[2-9]\d{2}[2-9]\d{6}$/.test(digits(raw));

/** Tidies a list and says what's wrong with each row. Safe to run again after the landlord edits it. */
export function checkRows(state: State, found: Found[]): Row[] {
  // "John plumber Hamden": towns where the line, or this list, has a home.
  const towns = [...state.units.map((u) => u.town ?? placeOfAddress(u.address).town), ...found.map((f) => placeOfAddress(f.address ?? "").town)].filter((t) => /^[a-z .'-]+$/i.test(t));
  const seenPhones = new Set<string>();
  const seenHomes: string[] = [];
  const rows = found.map((f): Row => {
    const address = f.address?.trim().replace(/\s+/g, " ").replace(/[,\s]+$/, "") || null;
    // "Lopez, Maria" is how spreadsheets sort names.
    const full = (f.name ?? "").trim().replace(/^([^,]+),\s*([^,]+)$/, "$2 $1");
    const said = readContactName(full, towns);
    const trade = f.kind === "tenant" ? null : (tradeLabel(f.trade ?? "") ?? said.trade ?? (f.trade?.trim() || null));
    // A trade settles it: a plumber's card often has an address too.
    const kind = f.kind ?? (trade ? "repair" : address ? "tenant" : null);
    const name = tidyName(kind === "repair" ? said.name : full);
    const phone = realPhone(f.phone ?? "") ? formatPhone(f.phone!) : (f.phone ?? "").trim();
    const rent = kind === "tenant" && f.rent && f.rent > 0 && f.rent < 100_000 ? Math.round(f.rent * 100) / 100 : null;
    const rentDue = rent && f.rentDue && Number.isInteger(f.rentDue) && f.rentDue >= 1 && f.rentDue <= 31 ? f.rentDue : null;
    const row: Row = { kind, name, phone, address: kind === "repair" ? null : address, rent, rentDue, trade, town: kind === "repair" ? (f.town?.trim() || said.town || null) : null };
    const taken = realPhone(phone) ? whoHas(state, phone) : null;
    row.problem =
      !name ? "no name"
      : !phone ? "no phone number"
      : !realPhone(phone) ? "that isn't a full US phone number"
      : taken ? `already on the line: ${taken}`
      : seenPhones.has(digits(phone)) ? "same number as someone above"
      : (state.optedOut ?? []).includes(digits(phone)) ? "asked not to get texts (they can text START)"
      : !kind ? "tenant or repair person?"
      : kind === "tenant" && !address ? "no address"
      : kind === "tenant" && !/\d/.test(address!) ? "that isn't a street address"
      : kind === "tenant" && seenHomes.some((h) => sameAddress(h, address!)) ? "someone above lives there (one contact per home)"
      : kind === "repair" && !trade ? "what do they do?"
      : undefined;
    if (!row.problem) {
      seenPhones.add(digits(phone));
      if (kind === "tenant") {
        seenHomes.push(address!);
        const there = state.units.find((u) => sameAddress(u.address, address!));
        if (there) row.note = `replaces ${there.tenant.name} there`;
        else if (!placeOfAddress(address!).town) row.note = "no town in the address";
      }
    }
    return row;
  });
  // Texts say "Hi Maria", so a tenant goes by first name unless another tenant shares it.
  const firsts = [...state.units.map((u) => u.tenant.name), ...rows.filter((r) => r.kind === "tenant").map((r) => r.name)].map((n) => n.split(" ")[0]);
  return rows.map((r) => (r.kind === "tenant" && firsts.filter((n) => n === r.name.split(" ")[0]).length === 1 ? { ...r, name: r.name.split(" ")[0]! } : r));
}

/**
 * Adds the good rows. `by` said the tenants agreed to get texts, which is kept
 * as the consent record. New tenants are introduced at once, or at 8am.
 */
export function addRows(state: State, rows: Row[], by: string, now: Date): { added: Row[]; out: Outbound[] } {
  const added: Row[] = [];
  for (const r of checkRows(state, rows)) {
    if (r.problem) continue;
    if (r.kind === "repair") {
      state.vendors.push({ code: codeFor(state, r.name), name: r.name, trade: r.trade!, town: r.town ?? "all", phone: r.phone });
    } else {
      const there = state.units.find((u) => sameAddress(u.address, r.address!));
      const tenant = { name: r.name, phone: r.phone };
      const unit = there ?? { id: newUnitId(state, r.address!), address: r.address!, tenant };
      unit.tenant = tenant;
      if (r.rent) Object.assign(unit, { rent: r.rent, rentDue: r.rentDue ?? 1 });
      if (!there) state.units.push(unit);
      state.consent = { ...state.consent, [digits(r.phone)]: { at: now.toISOString(), how: `${by} confirmed that ${r.name} agreed to get texts, when importing them` } };
      state.toIntroduce = [...(state.toIntroduce ?? []), digits(r.phone)];
    }
    added.push(r);
  }
  return { added, out: introduce(state, now) };
}

/** The first text to newly imported tenants (the welcome goes in front). Waits for daytime. */
export function introduce(state: State, now: Date): Outbound[] {
  if (!state.toIntroduce?.length || isQuietHour(now)) return [];
  const waiting = state.toIntroduce;
  delete state.toIntroduce;
  return state.units
    .filter((u) => waiting.includes(digits(u.tenant.phone)))
    .map((u) => ({ to: u.tenant.phone, body: `To report a repair at ${u.address}, just text it to this number.` }));
}

/* ------------------------------ by text ------------------------------ */

const show = (phone: string) => phone.replace(/^\+1 (\d{3}) (\d{3}) (\d{4})$/, "($1) $2-$3");
export function describeRow(r: Row): string {
  const what = r.kind === "repair" ? `${r.trade ?? "repair person"}${r.town ? `, ${r.town}` : ""}` : [r.address, r.rent ? `$${r.rent.toLocaleString("en-US")} due day ${r.rentDue ?? 1}` : ""].filter(Boolean).join(", ");
  return `${r.name || "(no name)"}${what ? `, ${what}` : ""}${r.phone ? `, ${show(r.phone)}` : ""}`;
}

/** Long lists go out as several texts: one can hold 1,600 characters. */
function inTexts(lines: string[]): string[] {
  const texts: string[] = [];
  for (const line of lines) {
    const last = texts.at(-1);
    if (last !== undefined && last.length + line.length < 1200) texts[texts.length - 1] = `${last}\n${line}`;
    else texts.push(line);
  }
  return texts;
}

/** Shows a landlord what was read and asks. Nothing is saved but the question. */
export function offerImport(state: State, landlordPhone: string, found: Found[]): Outbound[] {
  const reply = (lines: string[]): Outbound[] => inTexts(lines).map((body) => ({ to: landlordPhone, body }));
  const rows = checkRows(state, found);
  const good = rows.filter((r) => !r.problem);
  const left = rows.filter((r) => r.problem);
  const leftLines = left.length ? ["", "Left out:", ...left.slice(0, 15).map((r) => `- ${describeRow(r)}: ${r.problem}`), ...(left.length > 15 ? [`- and ${left.length - 15} more`] : [])] : [];
  if (!good.length) {
    return reply([left.length ? "I couldn't add anyone from that." : "I couldn't find any names and phone numbers in that.", ...leftLines, "", "You can always add one like this:\nADD MARIA 203-555-0201 12 Oak St, Naugatuck, Unit 1"]);
  }
  state.pendingSetup = { ...state.pendingSetup, [digits(landlordPhone)]: { kind: "import", name: `${good.length} people`, rows: good } };
  const tenants = good.some((r) => r.kind === "tenant");
  return reply([
    `I found ${good.length} ${good.length === 1 ? "person" : "people"} to add:`,
    ...good.map((r, i) => `${i + 1}. ${describeRow(r)}${r.note ? ` (${r.note})` : ""}`),
    ...leftLines,
    "",
    `Check the numbers: a wrong digit texts a stranger.${tenants ? " The law also needs the tenants' OK first: have they agreed to get repair and rent texts from this line?" : ""}`,
    good.length === 1 ? "Reply YES to add them or NO to cancel." : "Reply YES to add everyone, YES 1 3 to add only those, or NO to cancel.",
  ]);
}

/** YES to an import: everyone, or only the numbers named. */
export function acceptImport(state: State, landlord: { name: string; phone: string }, rows: Row[], pick: number[], now: Date): Outbound[] {
  const chosen = pick.length ? rows.filter((_, i) => pick.includes(i + 1)) : rows;
  const { added, out } = addRows(state, chosen, `${landlord.name}, by text,`, now);
  if (!added.length) return [{ to: landlord.phone, body: "Nobody was added. Reply TENANTS to see who's on the line." }];
  const tenants = added.filter((r) => r.kind === "tenant");
  const names = added.map((r) => r.name).join(", ");
  const told = !tenants.length ? "" : out.length ? " I've texted the tenants so they have the number." : " I'll text the tenants at 8am so they have the number.";
  return [
    { to: landlord.phone, body: `Added ${names}.${told}` },
    ...state.landlords.filter((l) => digits(l.phone) !== digits(landlord.phone)).map((l) => ({ to: l.phone, body: `${landlord.name} added ${names} to the line.` })),
    ...out,
  ];
}
