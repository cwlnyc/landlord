/**
 * Setting the line up by text, so a landlord never edits a file:
 *
 *   ADD MARIA 203-555-0201 12 Oak St, Naugatuck, Unit 1   a tenant (and their unit)
 *   ADD LANDLORD DAD 203-555-0102                         another landlord
 *   TENANTS                                               who's on the line
 *   REMOVE MARIA                                          a tenant (and unit) or a repair person
 *
 * Nobody is added until the landlord answers YES to "have they agreed to get
 * texts?": the law needs that agreement first, and the answer is kept as the
 * consent record. Pure like the engine: state in, texts out, `now` passed in.
 */
import { isTown, placeOfAddress } from "./address.js";
import { acceptImport } from "./people.js";
import type { Outbound, Person, State, Unit } from "./types.js";

const digits = (phone: string) => phone.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
const same = (a: string, b: string) => digits(a) === digits(b);
const PHONE = /(?:\+?1[\s.-]*)?\(?\d{3}\)?[\s.-]*\d{3}[\s.-]*\d{4}\b/;

export type PendingSetup =
  | { kind: "tenant"; name: string; phone: string; address: string; unitId?: string; replaces?: string }
  | { kind: "landlord"; name: string; phone: string }
  | { kind: "import"; name: string; rows: import("./people.js").Row[] }
  | { kind: "remove-tenant"; unitId: string; name: string }
  | { kind: "remove-vendor"; code: string; name: string };

/** What's waiting on this landlord's YES or NO, if anything. */
export function pendingFor(state: State, landlord: Person): PendingSetup | undefined {
  return state.pendingSetup?.[digits(landlord.phone)];
}

/** Drops a waiting question, when the landlord moved on to something else. */
export function dropPending(state: State, landlord: Person): void {
  if (state.pendingSetup) delete state.pendingSetup[digits(landlord.phone)];
}

/** "+1 203 555 0201", the way the example data writes numbers. */
export function formatPhone(raw: string): string {
  const d = digits(raw);
  return `+1 ${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`;
}

export const tidyName = (s: string) =>
  s
    .trim()
    .replace(/[,:;-]+$/, "")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");

export const sameAddress = (a: string, b: string) => {
  const norm = (s: string) => s.toLowerCase().replace(/\b(apt|apartment|unit|#)\b\.?/g, "unit").replace(/[^a-z0-9]/g, "");
  return norm(a) === norm(b);
};

/** "ADD MARIA 203-555-0201 12 Oak St, Unit 1" -> name, phone, address (any of them may be missing). */
export function readAdd(args: string): { landlord: boolean; name: string; phone: string | null; address: string } {
  let text = args.trim();
  const landlord = /^landlord\b/i.test(text);
  text = text.replace(/^(?:landlord|tenant)\b[\s:,-]*/i, "");
  const m = text.match(PHONE);
  if (!m) return { landlord, name: tidyName(text), phone: null, address: "" };
  const before = text.slice(0, m.index).trim();
  // ", at 5 Main St" / "lives at 5 Main St" / ": 5 Main St" -> "5 Main St"
  const after = text.slice(m.index! + m[0].length).replace(/^(?:\s*(?:[,:;-]|lives at\b|at\b|in\b))+\s*/i, "");
  return { landlord, name: tidyName(before), phone: digits(m[0]).length === 10 ? formatPhone(m[0]) : null, address: after.trim() };
}

export function whoHas(state: State, phone: string): string | null {
  const l = state.landlords.find((p) => same(p.phone, phone));
  if (l) return `${l.name} (a landlord)`;
  const u = state.units.find((x) => same(x.tenant.phone, phone));
  if (u) return `${u.tenant.name} (tenant at ${u.address})`;
  const v = state.vendors.find((x) => same(x.phone, phone));
  if (v) return `${v.name} (${v.trade})`;
  return null;
}

export function newUnitId(state: State, address: string): string {
  const street = address.replace(/^\d+\s*/, "").split(/[\s,]+/)[0]?.toLowerCase().replace(/[^a-z]/g, "").slice(0, 4) || "unit";
  for (let n = state.units.length + 1; ; n++) {
    const id = `${street}-${n}`;
    if (!state.units.some((u) => u.id === id)) return id;
  }
}

const EXAMPLE = "ADD MARIA 203-555-0201 12 Oak St, Naugatuck, Unit 1";

/** ADD … : works out who it is and asks the consent question. Nothing is saved yet. */
export function startAdd(state: State, landlord: Person, args: string): Outbound[] {
  const reply = (body: string): Outbound[] => [{ to: landlord.phone, body }];
  const { landlord: isLandlord, name, phone, address } = readAdd(args);
  if (!name || !phone) {
    return reply(
      isLandlord
        ? "Send their name and number, like: ADD LANDLORD DAD 203-555-0102"
        : `Send their name, number and address, like:\n${EXAMPLE}\n(For another landlord: ADD LANDLORD + name + number.)`,
    );
  }
  const taken = whoHas(state, phone);
  if (taken) return reply(`That number is already on the line: ${taken}.`);
  const pending = (state.pendingSetup ??= {});
  if (isLandlord) {
    pending[digits(landlord.phone)] = { kind: "landlord", name, phone };
    return reply(
      `Add ${name} (${phone}) as a landlord? They'll get every repair and rent update and can answer like you. Have they agreed to get texts from this line? Reply YES to add them, NO to cancel.`,
    );
  }
  if (!address) return reply(`Where does ${name} live? Send it again with the address, like:\n${EXAMPLE}`);
  const unit = state.units.find((u) => sameAddress(u.address, address));
  pending[digits(landlord.phone)] = { kind: "tenant", name, phone, address: unit?.address ?? address, unitId: unit?.id, replaces: unit?.tenant.name };
  const swap = unit ? ` That replaces ${unit.tenant.name} there.` : "";
  return reply(
    `Add ${name} (${phone}) as the tenant at ${unit?.address ?? address}?${swap} The law needs their OK first: has ${name} agreed to get repair and rent texts from this line? Reply YES to add them, NO to cancel.`,
  );
}

/** REMOVE MARIA: a tenant (with their unit) or a repair person, after a YES. */
export function startRemove(state: State, landlord: Person, args: string): Outbound[] {
  const reply = (body: string): Outbound[] => [{ to: landlord.phone, body }];
  const name = args.trim().toUpperCase();
  if (!name) return reply("Who? Reply REMOVE + their first name, like REMOVE MARIA.");
  const first = (s: string) => s.split(/\s+/)[0]!.toUpperCase();
  const OPEN = ["new", "asking-vendor", "asking-tenant", "confirmed"];
  const unit = state.units.find((u) => first(u.tenant.name) === name);
  const vendor = state.vendors.find((v) => v.code === name || first(v.name) === name);
  const pending = (state.pendingSetup ??= {});
  if (unit) {
    if (state.repairs.some((r) => r.unitId === unit.id && OPEN.includes(r.status))) {
      return reply(`${unit.tenant.name} has an open repair. Finish it (DONE + number) or drop it (DROP + number) first.`);
    }
    pending[digits(landlord.phone)] = { kind: "remove-tenant", unitId: unit.id, name: unit.tenant.name };
    return reply(
      `Remove ${unit.tenant.name} and ${unit.address} from the line? Rent tracking for it stops too. (New tenant moving in? Use ADD with the same address instead.) Reply YES to remove, NO to keep.`,
    );
  }
  if (vendor) {
    if (state.repairs.some((r) => r.vendorCode === vendor.code && OPEN.includes(r.status))) {
      return reply(`${vendor.name} is on an open repair. Finish or drop it first.`);
    }
    pending[digits(landlord.phone)] = { kind: "remove-vendor", code: vendor.code, name: vendor.name };
    return reply(`Remove ${vendor.name} (${vendor.trade}) from your repair people? Reply YES to remove, NO to keep.`);
  }
  return reply(`I don't have anyone called ${tidyName(name)}. Reply TENANTS to see who's on the line.`);
}

/** The YES or NO to a pending ADD or REMOVE. Null when nothing is pending for this landlord. */
export function answerSetup(state: State, landlord: Person, yes: boolean, now: Date, pick: number[] = []): Outbound[] | null {
  const key = digits(landlord.phone);
  const p = state.pendingSetup?.[key];
  if (!p) return null;
  delete state.pendingSetup![key];
  const reply = (body: string): Outbound[] => [{ to: landlord.phone, body }];
  if (!yes) return reply(p.kind.startsWith("remove") ? `OK, kept ${p.name}.` : `OK, didn't add ${p.name}.`);

  if (p.kind === "import") return acceptImport(state, landlord, p.rows, pick, now);

  const others = (body: string): Outbound[] =>
    state.landlords.filter((l) => !same(l.phone, landlord.phone)).map((l) => ({ to: l.phone, body }));
  const agreed = (phone: string, who: string) => {
    state.consent = {
      ...state.consent,
      [digits(phone)]: { at: now.toISOString(), how: `${landlord.name} confirmed by text that ${who} agreed to get texts, when adding them` },
    };
  };

  if (p.kind === "landlord") {
    if (whoHas(state, p.phone)) return reply(`That number is already on the line: ${whoHas(state, p.phone)}.`);
    const told = others(`${landlord.name} added ${p.name} as a landlord.`); // before they're on the list
    state.landlords.push({ name: p.name, phone: p.phone });
    agreed(p.phone, p.name);
    return [
      ...reply(`Added ${p.name} as a landlord.`),
      ...told,
      { to: p.phone, body: `${landlord.name} added you to Landlord Line, their repair and rent line. Text HELP for the commands.` },
    ];
  }

  if (p.kind === "remove-tenant") {
    const unit = state.units.find((u) => u.id === p.unitId);
    if (!unit) return reply(`${p.name} is already gone.`);
    state.units = state.units.filter((u) => u.id !== unit.id);
    // Finished repairs went with the unit; nothing open was left (checked before asking).
    state.repairs = state.repairs.filter((r) => r.unitId !== unit.id);
    return [...reply(`Removed ${p.name} and ${unit.address}.`), ...others(`${landlord.name} removed ${p.name} (${unit.address}) from the line.`)];
  }

  if (p.kind === "remove-vendor") {
    state.vendors = state.vendors.filter((v) => v.code !== p.code);
    return [...reply(`Removed ${p.name}.`), ...others(`${landlord.name} removed ${p.name} from the repair people.`)];
  }

  // A tenant: a new unit, or a new tenant in a unit already on the line.
  const taken = whoHas(state, p.phone);
  if (taken) return reply(`That number is already on the line: ${taken}.`);
  const tenant: Person = { name: p.name, phone: p.phone };
  const unit: Unit | undefined = p.unitId ? state.units.find((u) => u.id === p.unitId) : undefined;
  if (unit) unit.tenant = tenant;
  else state.units.push({ id: newUnitId(state, p.address), address: p.address, tenant });
  agreed(p.phone, p.name);
  const first = p.name.split(/\s+/)[0]!.toUpperCase();
  const addr = unit?.address ?? p.address;
  // Asked now, while they're setting up, not in the middle of a repair.
  const home = unit ?? state.units.at(-1)!;
  const noTown = !(home.town && isTown(home.town)) && !placeOfAddress(addr).town;
  if (noTown) state.pendingTown = { ...state.pendingTown, [digits(landlord.phone)]: { unitId: home.id } };
  return [
    ...reply(
      `Added ${p.name} at ${addr}.${unit?.rent ? "" : ` For rent reminders: RENT ${first} 1450 DUE 1 (their amount and due day).`} I've texted ${p.name} so they have the number.${noTown ? `\n\nWhat town is ${addr} in? (Like: Hamden, CT) I need it to find repair people nearby.` : ""}`,
    ),
    ...others(`${landlord.name} added ${p.name} as the tenant at ${addr}.`),
    // Goes through prepareOutbound like every text, so the welcome (who, why, STOP) comes first.
    { to: p.phone, body: `To report a repair at ${addr}, just text it to this number.` },
  ];
}

/** TENANTS: everyone on the line, by place. */
export function listPeople(state: State): string {
  const rent = (u: Unit) => (u.rent ? `, $${u.rent.toLocaleString("en-US")} due the ${ordinal(u.rentDue ?? 1)}` : "");
  const lines = [
    state.units.length ? "Tenants:" : "No tenants yet. Add one like:\n" + EXAMPLE,
    ...state.units.map((u) => `${u.tenant.name}: ${u.address}${rent(u)}`),
  ];
  const vendors = state.vendors.filter((v) => v.textable !== false);
  if (vendors.length) lines.push("", "Repair people:", ...vendors.map((v) => `${v.name} (${v.trade}, code ${v.code})`));
  lines.push("", `Landlords: ${state.landlords.map((l) => l.name).join(", ")}`);
  return lines.join("\n");
}

function ordinal(n: number): string {
  if (n === 31) return "last day";
  const s = ["th", "st", "nd", "rd"], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0])!;
}
