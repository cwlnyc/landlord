import { isTown, placeOfAddress, readPlace } from "./address.js";
import { setTown } from "./town.js";
import { pickVendor, readContactCard, readContactName, tradeForProblem, tradeLabel } from "./match.js";
import { followUpQuestion, intakeReply, safetyTip } from "./intake.js";
import { GENERAL, MAX_QUESTIONS, MAX_STEPS, clip, isDanger, lifeSafety, topicById, topicFor, type TroubleshootResult } from "./troubleshoot.js";
import { tickUpkeep, upkeepCommand } from "./upkeep.js";
import { isHazard, readResolved } from "./resolved.js";
import { type Level, callsCommand, holdForMorning, raiseAlert } from "./alerts.js";
import { introduce, offerImport } from "./people.js";
import { asksSomething } from "./talk.js";
import { answerSetup, dropPending, listPeople, pendingFor, readAdd, startAdd, startRemove } from "./setup.js";
import { formatOffers, formatSlot, mentionsTime, offersTime, parseOffers, parseVisitTime, pickOffer } from "./parse-time.js";
import { isOptedOut, isQuietHour } from "./compliance.js";
import { isRentText, landlordPaid, rentStatus, setRent, tenantRentText, tickRent } from "./rent.js";
import type { Found, Outbound, Person, Repair, State, Unit, Vendor } from "./types.js";

/**
 * The whole repair flow, as plain functions over State. No network, no
 * clock, no storage: the caller feeds texts in with `handleText`, calls
 * `tick` as time passes, and does the slow outside work (AI, web search)
 * itself, using `needsHelp`, `planFind` and `showFound` on either side.
 *
 * The flow is Mom's two chases, done by text:
 *   tenant reports -> landlord picks a repair person (SEND JOHN)
 *   -> repair person names a time -> tenant confirms they'll be home
 *   -> reminders the day before -> landlord asked if it's fixed.
 * And her 6am Google search, when the usual person can't come:
 *   FIND HVAC -> numbered list of businesses to call
 *   -> landlord calls, then BOOKED 1 TOMORROW 8AM -> tenant check as above.
 *
 * The engine itself only reads fixed replies (SEND JOHN, 1/2, TUE 9AM).
 * Messy texts are turned into those by the AI layer first; without it they
 * get a short "reply like this" instead of a guess.
 */

const OPEN: Repair["status"][] = ["new", "asking-vendor", "asking-tenant", "confirmed"];
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

// First words that mean yes or no, so a normal reply works without the AI:
// "sure", "go ahead", "sounds good", "nah", "not him".
const YES_WORDS = ["YES", "Y", "YEP", "YUP", "YEAH", "YEA", "YA", "OK", "OKAY", "SURE", "K", "GO", "PLEASE", "PLS", "SOUNDS", "ABSOLUTELY", "DEFINITELY"];
const NO_WORDS = ["NO", "N", "NOPE", "NAH", "DONT", "NOT"];
export const LANDLORD_COMMANDS = ["SEND", "LIST", "STATUS", "DONE", "CANCEL", "DROP", "FIND", "BOOKED", "HELP", "PAID", "RENT", "UPKEEP", "ADD", "REMOVE", "TENANTS", "TELL", "ASK", "CALLS", "UNDO", "TOWN", ...YES_WORDS, ...NO_WORDS];

export function digits(phone: string): string {
  return phone.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
}

const same = (a: string, b: string) => digits(a) === digits(b);

function unitOf(state: State, repair: Repair): Unit {
  const unit = state.units.find((u) => u.id === repair.unitId);
  if (!unit) throw new Error(`Repair #${repair.id} points at unknown unit ${repair.unitId}`);
  return unit;
}

/**
 * How a landlord's texts name a repair: the place first, the number after as a
 * short handle for commands ("12 Oak St, Unit 1 (#3)"). With 30 units, "#3"
 * alone means nothing; the street and unit do.
 */
export function placeOf(state: State, repairOrId: Repair | number): string {
  const repair = typeof repairOrId === "number" ? state.repairs.find((r) => r.id === repairOrId) : repairOrId;
  if (!repair) return `#${repairOrId}`;
  const unit = state.units.find((u) => u.id === repair.unitId);
  if (!unit) return `#${repair.id}`;
  const town = townOf(unit).toLowerCase();
  const short = unit.address
    .split(",")
    .map((p) => p.trim())
    .filter((p, i) => p && !(i > 0 && p.toLowerCase() === town))
    .join(", ");
  return `${short} (#${repair.id})`;
}

export function townOf(unit: Unit): string {
  // One saved before the check existed can be nonsense, and then it has to be asked again.
  return unit.town && isTown(unit.town) ? unit.town : placeOfAddress(unit.address).town;
}

function vendorOf(state: State, repair: Repair): Vendor | undefined {
  return state.vendors.find((v) => v.code === repair.vendorCode);
}

/** Vendors the bot may text. Businesses booked by phone are left out. */
function textable(state: State): Vendor[] {
  return state.vendors.filter((v) => v.textable !== false);
}

function toLandlords(state: State, body: string, level?: Level): Outbound[] {
  return state.landlords.map((l) => ({ to: l.phone, body, ...(level ? { level } : {}) }));
}

function vendorList(state: State): string {
  return textable(state).map((v) => `${v.code} (${v.trade}, ${v.town})`).join(", ");
}

function landlordOf(state: State, from: string): Person | undefined {
  return state.landlords.find((l) => same(l.phone, from));
}
function vendorFrom(state: State, from: string): Vendor | undefined {
  return state.vendors.find((v) => same(v.phone, from));
}
function unitFrom(state: State, from: string): Unit | undefined {
  return state.units.find((u) => same(u.tenant.phone, from));
}

const HELP = [
  "Just text me in your own words, or ask me how to do something. These also work:",
  "YES = send the person I suggested (YES 3 for repair #3)",
  "SEND JOHN = ask John to fix the newest repair (SEND JOHN 3 for repair #3)",
  "FIND HVAC = search for HVAC near the rental, for you to call",
  "BOOKED 1 TUE 9AM = you booked result 1 (or BOOKED JOHN TUE 9AM)",
  "LIST = open repairs",
  "DONE 3 = mark #3 fixed",
  "DROP 3 = drop #3 (never text just CANCEL or STOP: that turns this line off for you)",
  "PAID MARIA = Maria's rent came in (PAID MARIA 600 CASH for part of it)",
  "RENT = who's paid this month (RENT MARIA 1200 DUE 1 sets Maria's rent)",
  "MARIA SPEAKS SPANISH = I'll text Maria in Spanish and translate for you",
  "UPKEEP = reminders for furnace service, smoke detectors, gutters and more",
  "Forward a bank's payment alert here and I'll mark that rent paid.",
  "ADD MARIA 203-555-0201 12 Oak St, Unit 1 = add a tenant (ADD LANDLORD DAD 203-555-0102 for another landlord)",
  "TENANTS = everyone on the line",
  "REMOVE MARIA = take a tenant or repair person off",
  "To add a repair person, share their contact with this number, or text: ADD JOHN PLUMBER 203-555-0302",
  "To add several people at once, send their contact cards, a photo of your list, or type one per line.",
].join("\n");

/** One incoming text. Returns the texts to send back out. */
export type TextHints = {
  /** The trade a new repair needs, when the AI read it ("burning smell" -> HVAC). */
  trade?: string | null;
  /** Whether the AI judged it urgent; null or missing falls back to the word list. */
  urgent?: boolean | null;
  /** Photos or videos that came with the text (links). */
  media?: string[];
  /** The AI can walk a tenant through a simple fix, so a new repair on the safe list starts with that. */
  canTroubleshoot?: boolean;
  /** Which open repair a tenant's text is about, or "new": from the AI, when they have one open already. */
  about?: number | "new";
  /** The AI read this as the tenant saying their repair is over. */
  resolved?: boolean;
};

export function handleText(state: State, from: string, body: string, now: Date, hints: TextHints = {}): Outbound[] {
  const text = body.trim();
  const landlord = landlordOf(state, from);
  if (landlord) return fromLandlord(state, landlord, text, now);
  const vendor = vendorFrom(state, from);
  if (vendor) return fromVendor(state, vendor, text, now, hints.media ?? []);
  const unit = unitFrom(state, from);
  if (unit) return fromTenant(state, unit, text, now, hints);
  return [{ to: from, body: "Sorry, this number isn't set up. Please text your landlord directly." }];
}

/* ------------------------- help from the AI ------------------------- */

export type Role = "landlord" | "tenant" | "vendor";
export type HelpRequest = { role: Role; context: string };

/**
 * Whether a text needs the AI to turn it into a fixed reply first, and what
 * it needs to know to do that. Null when the engine already understands it
 * (or the text is a free-form repair report, which needs no translating).
 */
export function needsHelp(state: State, from: string, body: string, now: Date): HelpRequest | null {
  const help = needsHelpWithout(state, from, body, now);
  const last = state.lastSent?.[digits(from)];
  return help && last ? { ...help, context: `${help.context}\nThe last text the line sent them, which their message may be answering:\n"${last}"` } : help;
}

function needsHelpWithout(state: State, from: string, body: string, now: Date): HelpRequest | null {
  const text = body.trim();
  if (landlordOf(state, from)) {
    const word = (text.split(/\s+/)[0] ?? "").toUpperCase().replace(/[^A-Z]/g, "");
    if (LANDLORD_COMMANDS.includes(word) || readContactCard(text) || state.pendingContact || state.pendingFind?.[digits(from)]) return null;
    return { role: "landlord", context: landlordFacts(state, from) };
  }

  const vendor = vendorFrom(state, from);
  if (vendor) {
    const ask = state.repairs.find((r) => r.vendorCode === vendor.code && r.status === "asking-vendor");
    if (!ask) return null;
    const bare = text.replace(/^#\d+\s+/, "");
    if (isRefusal(bare) || parseOffers(bare, now).length || isVendorQuestion(bare)) return null;
    const unit = unitOf(state, ask);
    return {
      role: "vendor",
      context: `This repair person (${vendor.name}, ${vendor.trade}) was asked when they can fix repair #${ask.id} at ${unit.address}: "${ask.text}". Answer with the day and time they offer (several joined with "or" if they give more than one), or NO if they can't do it.`,
    };
  }

  const unit = unitFrom(state, from);
  if (unit) {
    if (saysResolved(state, from, text, now) === true) return null;
    if (questionFor(state, unit) || (!state.repairs.some((r) => r.unitId === unit.id && r.status === "asking-tenant") && intakeFor(state, unit, now))) return null;
    const waiting = state.repairs.find((r) => r.unitId === unit.id && r.status === "asking-tenant");
    if (!waiting) return null;
    if (waiting.offers?.length) {
      if (pickOffer(waiting.offers, text, now) !== null) return null;
      return {
        role: "tenant",
        context: `This tenant (${unit.tenant.name}) was asked which repair visit time works about "${waiting.text}": ${waiting.offers.map((o, i) => `${i + 1}. ${formatSlot(o)}`).join(", ")}. Reply with the number of the time they picked, or NO if none works.`,
      };
    }
    if (isYes(text) || isNo(text)) return null;
    return {
      role: "tenant",
      context: `This tenant (${unit.tenant.name}) was asked whether they'll be home for a repair visit on ${formatSlot(waiting.slot!)} about "${waiting.text}". Reply 1 means yes, 2 means no.`,
    };
  }
  return null;
}

/** What the AI needs to know to read or answer a landlord. */
export function landlordFacts(state: State, from: string): string {
  const landlord = landlordOf(state, from)!;
  const found = state.lastFound !== undefined ? state.found?.[state.lastFound] : undefined;
  const setup = pendingFor(state, landlord);
  return [
    `This landlord is ${landlord.name}.`,
    "Open repairs:",
    describeRepairs(state),
    ...state.repairs.filter((r) => OPEN.includes(r.status) && r.troubleshoot?.turns.length).map((r) => `What's been said with ${unitOf(state, r).tenant.name} about #${r.id}:\n${r.troubleshoot!.turns.slice(-10).map((t) => `${t.who === "tenant" ? unitOf(state, r).tenant.name : "The line"}: "${t.text}"`).join("\n")}`),
    `Repair people the bot can text, by code: ${vendorList(state) || "(none)"}`,
    `Tenants: ${state.units.map((u) => `${u.tenant.name} (${u.address}${townOf(u) && !u.address.toLowerCase().includes(townOf(u).toLowerCase()) ? `, in ${townOf(u)}` : ""}${u.rent ? `, rent $${u.rent} due day ${u.rentDue ?? 1}` : ""})`).join("; ") || "(none)"}`,
    found ? `Latest search results (for repair #${state.lastFound}):\n${found.map((f, i) => `${i + 1}. ${f.name}`).join("\n")}` : "No search results yet.",
    ...(state.searching ? [`A web search for ${state.searching.trade} near ${state.searching.town} is running right now, started ${new Date(state.searching.at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}. It takes one to three minutes, and the names are texted when it's done.`] : []),
    ...(setup ? [`The line just asked them to confirm adding or removing ${setup.name}; a yes or no answers that (YES or NO).`] : []),
    ...(state.pendingClose?.[digits(from)] !== undefined ? [`The line just asked whether to close repair #${state.pendingClose[digits(from)]}; a yes or no answers that (YES or NO).`] : []),
  ].join("\n");
}

/** Every open repair in words, for the landlord. */
export function describeRepairs(state: State): string {
  return state.repairs.filter((r) => OPEN.includes(r.status)).map((r) => describe(state, r)).join("\n") || "(none)";
}

/** One home's open repairs, as its tenant may hear them. */
export function describeForTenant(state: State, unit: Unit): string {
  const lines = state.repairs.filter((r) => r.unitId === unit.id && OPEN.includes(r.status) && !r.upkeep).map((r) => {
    const who = vendorOf(state, r)?.name.split(" ")[0] ?? "a repair person";
    const where =
      r.status === "new" ? "the landlord has been told; nobody is booked yet"
      : r.status === "asking-vendor" ? `${who} was asked for a time; no answer yet`
      : r.status === "asking-tenant" ? `${who} offered ${r.offers?.length ? formatOffers(r.offers) : formatSlot(r.slot!)}; waiting for this tenant to say if that works`
      : `confirmed: ${who} is coming ${formatSlot(r.slot!)}`;
    return `"${r.text}": ${where}`;
  });
  return lines.join("\n") || "(none)";
}

/**
 * Whether an AI's rewrite of a text is one the line can act on: a real
 * landlord command, a time it can read or a NO from a repair person, a 1 or 2
 * from a tenant. A cheap model's answer that fails this goes to the strong one.
 */
export function usableReply(role: Role, command: string, now: Date): boolean {
  const text = command.trim();
  if (role === "landlord") {
    const word = (text.split(/\s+/)[0] ?? "").toUpperCase().replace(/[^A-Z]/g, "");
    return LANDLORD_COMMANDS.includes(word) || !!readsUrgency(text);
  }
  if (role === "vendor") return isRefusal(text) || parseOffers(text.replace(/^#\d+\s+/, ""), now).length > 0;
  return /^([123]|no)$/i.test(text);
}

/** Whether two rewrites mean the same thing: same time, same command words. */
export function sameReply(role: Role, a: string, b: string, now: Date): boolean {
  const norm = (t: string) => t.replace(/#/g, "").trim().toUpperCase().replace(/\s+/g, " ");
  if (norm(a) === norm(b)) return true;
  if (role === "vendor") {
    if (isRefusal(a) && isRefusal(b)) return true;
    const ta = parseOffers(a.replace(/^#\d+\s+/, ""), now).map((d) => d.getTime());
    const tb = parseOffers(b.replace(/^#\d+\s+/, ""), now).map((d) => d.getTime());
    return ta.length > 0 && ta.length === tb.length && ta.every((t, i) => t === tb[i]);
  }
  return false;
}

/* ------------------------------ tenant ------------------------------ */

function isYes(text: string) {
  return /^(1|y|yes|yeah|yep|ok|okay|sure)\b/i.test(text);
}
function isNo(text: string) {
  return /^(2|n|no|nope|cant|can't|cannot)\b/i.test(text);
}
/** A repair person's flat no. "cant tmrw, thurs ok?" is an offer, not a no. */
function isRefusal(text: string) {
  // "No sorry, booked today" is a no; "can't tmrw, thurs ok?" is an offer.
  return isNo(text) && !offersTime(text);
}

/** Whether a tenant's text will start a new repair (not a reply, not rent). */
export function isNewRepair(state: State, from: string, body: string, about?: TextHints["about"]): boolean {
  const unit = unitFrom(state, from);
  if (!unit || landlordOf(state, from) || vendorFrom(state, from)) return false;
  const text = body.trim();
  if (readsUrgency(text)?.[3] && openFor(state, unit)) return false;
  if (startsNew(state, unit, text, about)) return true;
  if (typeof about === "number" || troubleshooting(state, unit) || complainsAgain(state, from, text)) return false;
  if (saysResolved(state, from, text, new Date()) === true) return false;
  if (questionFor(state, unit) || intakeFor(state, unit, new Date())) return false;
  const waiting = state.repairs.find((r) => r.unitId === unit.id && r.status === "asking-tenant");
  if (waiting?.offers?.length && (pickOffer(waiting.offers, text, new Date()) !== null || isYes(text))) return false;
  return !(waiting && (isYes(text) || isNo(text))) && !isRentText(text);
}

/** The trade a repair needs: what the AI or the words said, else a guess from its text. */
export function needOf(repair: Repair): string | null {
  return repair.trade ?? tradeForProblem(repair.text);
}

const COMPLAINT = /\b(?:no|not|ain'?t|isn'?t|aren'?t|won'?t|doesn'?t|don'?t|can'?t|stopped|broken?|leak\w*|clog\w*|dead|stuck|out|dripping|flood\w*|crack\w*|locked)\b/i;

/**
 * Whether a tenant with something open is reporting something else. "My heat
 * isn't working" an hour after "the sink is leaking" is its own repair, never
 * a detail of the sink. Danger always is.
 */
function startsNew(state: State, unit: Unit, text: string, about?: TextHints["about"]): boolean {
  const open = openFor(state, unit);
  if (!open || !text) return false;
  // In the middle of working on something, danger stops that instead (troubleshootTurn).
  if (lifeSafety(text)) return !lifeSafety(open.text) && !troubleshooting(state, unit);
  if (about !== undefined) return about === "new";
  const trade = tradeForProblem(text);
  const all = state.repairs.filter((r) => r.unitId === unit.id && OPEN.includes(r.status) && !r.upkeep);
  return !!trade && COMPLAINT.test(text) && all.every((r) => needOf(r) !== null && needOf(r) !== trade);
}

/** A tenant's open repairs, for the AI to say which one a text is about. Empty when there's nothing to sort. */
export function toSort(state: State, from: string, body: string, now: Date): { id: number; text: string }[] {
  const unit = unitFrom(state, from);
  const text = body.trim();
  if (!unit || !text || landlordOf(state, from) || vendorFrom(state, from) || isRentText(text) || lifeSafety(text) || readsUrgency(text)?.[3]) return [];
  if (saysResolved(state, from, text, now) === true) return [];
  // The words already say: a different trade is a new problem, the same complaint is the same one.
  if (startsNew(state, unit, text) || complainsAgain(state, from, text)) return [];
  const open = state.repairs.filter((r) => r.unitId === unit.id && OPEN.includes(r.status) && !r.upkeep);
  const waiting = open.find((r) => r.status === "asking-tenant");
  if (waiting && (isYes(text) || isNo(text) || (waiting.offers?.length && pickOffer(waiting.offers, text, now) !== null))) return [];
  // "yes", "it's blank": an answer to what the line just asked.
  if ((troubleshooting(state, unit) || questionFor(state, unit)) && text.split(/\s+/).length <= 3) return [];
  return open.map((r) => ({ id: r.id, text: r.text }));
}

/** A tenant's text. If the landlord had just messaged them through the line, the landlord hears the answer too. */
function fromTenant(state: State, unit: Unit, text: string, now: Date, hints: TextHints = {}): Outbound[] {
  const key = digits(unit.tenant.phone);
  if (!state.relay?.includes(key) || !text) return tenantText(state, unit, text, now, hints);
  state.relay = state.relay.filter((p) => p !== key);
  const answer = toLandlords(state, `${unit.tenant.name} says: "${text}"`);
  const busy = hints.about === "new" || lifeSafety(text) || startsNew(state, unit, text, hints.about) || troubleshooting(state, unit) || questionFor(state, unit) || state.repairs.some((r) => r.unitId === unit.id && r.status === "asking-tenant");
  return busy ? [...answer, ...tenantText(state, unit, text, now, hints)] : [{ to: unit.tenant.phone, body: "Thanks, I passed that on." }, ...answer];
}

function tenantText(state: State, unit: Unit, text: string, now: Date, hints: TextHints = {}): Outbound[] {
  const media = hints.media ?? [];
  // "False alarm": before anything reads it as an answer, a detail or a new repair.
  if (hints.resolved || saysResolved(state, unit.tenant.phone, text, now) === true) return tenantResolved(state, unit, text, media, typeof hints.about === "number" ? hints.about : undefined);
  const isNew = startsNew(state, unit, text, hints.about);
  // The repair person asked something: pass the answer (and any photos) on.
  const asked = isNew ? undefined : questionFor(state, unit);
  if (asked && (text || media.length)) return relayToVendor(state, asked, unit, text, media);
  // Walking through a simple fix together: their texts are answers to it.
  const fixing = isNew || readsUrgency(text)?.[3] ? undefined : troubleshooting(state, unit, hints.about);
  if (fixing && (text || media.length)) return troubleshootTurn(state, fixing, unit, text, media, now);

  const waiting = state.repairs.find(
    (r) => r.unitId === unit.id && r.status === "asking-tenant",
  );
  if (waiting?.offers?.length) {
    const pick = pickOffer(waiting.offers, text, now);
    if (pick === "none") return tenantDeclines(state, waiting);
    if (typeof pick === "number") {
      waiting.slot = waiting.offers[pick];
      delete waiting.offers;
      return tenantConfirms(state, waiting, now);
    }
    if (isYes(text)) {
      return [{ to: unit.tenant.phone, body: `Which one works for you: ${formatOffers(waiting.offers)}?` }];
    }
  } else if (waiting && (isYes(text) || isNo(text))) {
    return isYes(text) ? tenantConfirms(state, waiting, now) : tenantDeclines(state, waiting);
  }
  // "it's urgent": the tenant can say so too, and the landlord hears it now.
  const pressing = readsUrgency(text)?.[3] ? openFor(state, unit) : undefined;
  if (pressing) {
    pressing.urgent = true;
    raiseAlert(state, pressing, unit, "urgent", pressing.text, now);
    return [
      { to: unit.tenant.phone, body: "OK, I'm letting your landlord know right now that it's urgent. If anyone could get hurt, call 911." },
      ...toLandlords(state, `${unit.tenant.name} says ${placeOf(state, pressing)} can't wait: "${pressing.text}"${pressing.findings ? `\n${pressing.findings}` : ""}${pressing.status === "new" ? `\n${suggest(state, pressing)}` : ""}`, "urgent"),
    ];
  }
  if (isRentText(text)) return tenantRentText(state, unit, text, now);
  // Just reported something: what they send next is more about it.
  const about = state.repairs.find((r) => r.id === hints.about && r.unitId === unit.id && OPEN.includes(r.status));
  const same = state.repairs.find((r) => r.unitId === unit.id && OPEN.includes(r.status) && !r.upkeep && reportsAgain(r, text));
  const open = isNew ? undefined : (about ?? intakeFor(state, unit, now) ?? same);
  if (open && (text || media.length)) return addDetails(state, open, unit, text, media, now);
  if (!text && media.length) {
    return [{ to: unit.tenant.phone, body: "Thanks for the photo. What's the problem? Text a few words and I'll tell your landlord." }];
  }

  const repair: Repair = {
    id: state.nextId++,
    unitId: unit.id,
    text,
    status: "new",
    createdAt: now.toISOString(),
    ...(tradeForProblem(text) ?? hints.trade ? { trade: (tradeForProblem(text) ?? hints.trade)! } : {}),
    urgent: hints.urgent ?? URGENT.test(text),
    ...(media.length ? { photos: media } : {}),
    intakeLeft: 2,
  };
  state.repairs.push(repair);
  const level: Level | undefined = lifeSafety(text) ? "emergency" : repair.urgent ? "urgent" : undefined;
  if (level) raiseAlert(state, repair, unit, level, text, now);
  // At night a landlord with calls on gets this at 8am, so don't say they've been told.
  const waits = state.landlords.every((l) => holdForMorning(state, { to: l.phone, body: "", ...(level ? { level } : {}) }, now));
  const told = (body: string) => (waits ? body.replace("I've told your landlord.", "Your landlord will see this at 8am. If it can't wait, reply URGENT.") : body);
  // With the AI on, every report gets worked on with the tenant, except danger: that goes straight out.
  const topic = hints.canTroubleshoot && !lifeSafety(text) ? (topicFor(text, repair.trade) ?? GENERAL) : null;
  if (topic === GENERAL) {
    const tip = safetyTip(text);
    repair.intakeLeft = 0;
    repair.troubleshoot = { topic: topic.id, turns: [], status: "active", lastAt: now.toISOString() };
    return [
      { to: unit.tenant.phone, body: told(`Got it, thanks ${unit.tenant.name}. I've told your landlord.${tip ? ` ${tip}` : ""} A couple of quick questions, so the right person comes ready.`) },
      ...toLandlords(
        state,
        `New repair at ${unit.address} (#${repair.id}), from ${unit.tenant.name}:\n"${text}"\n\nI'm asking ${unit.tenant.name} a few questions to pin it down, and I'll tell you what it looks like. To send someone now instead: ${suggest(state, repair)}`,
        level,
      ).map((o) => (media.length ? { ...o, media } : o)),
    ];
  }
  if (topic) {
    // Try the everyday fix first. The landlord can still send someone at once.
    repair.intakeLeft = 0;
    repair.troubleshoot = { topic: topic.id, turns: [], status: "active", lastAt: now.toISOString() };
    return [
      { to: unit.tenant.phone, body: told(`Got it, thanks ${unit.tenant.name}. I've told your landlord. This is often something quick, so let's check a couple of things together first.`) },
      ...toLandlords(
        state,
        `New repair at ${unit.address} (#${repair.id}), from ${unit.tenant.name}:\n"${text}"\n\nI'm walking ${unit.tenant.name} through the usual quick fix first (${topic.label}) and I'll tell you how it goes. To send someone now instead: ${suggest(state, repair)}`,
        level,
      ).map((o) => (media.length ? { ...o, media } : o)),
    ];
  }
  return [
    { to: unit.tenant.phone, body: told(intakeReply(unit.tenant.name, text, needOf(repair), media.length > 0, lifeSafety(text))), ...(lifeSafety(text) ? { safety: true } : {}) },
    ...toLandlords(
      state,
      `New repair at ${unit.address} (#${repair.id}), from ${unit.tenant.name}:\n"${text}"\n\n${level === "emergency" ? `Call ${unit.tenant.name} now: ${unit.tenant.phone}. I told them to get safe and call 911.${needOf(repair) ? ` Once everyone is safe: ${suggest(state, repair)}` : " Once everyone is safe, text me who to send."}` : suggest(state, repair)}`,
      level,
    ).map((o) => (media.length ? { ...o, media } : o)),
  ];
}

/** The tenant's repair they'd mean by "it": the newest one still open. */
function openFor(state: State, unit: Unit): Repair | undefined {
  return [...state.repairs].reverse().find((r) => r.unitId === unit.id && OPEN.includes(r.status) && !r.upkeep);
}

/**
 * Whether a tenant is saying their repair is over ("false alarm", "it's
 * working now"). true or false when the words settle it; "ask" when there's
 * an open repair and the AI should read it.
 */
export function saysResolved(state: State, from: string, body: string, now: Date): boolean | "ask" {
  const unit = unitFrom(state, from);
  const text = body.trim();
  if (!unit || !text || landlordOf(state, from) || vendorFrom(state, from)) return false;
  const repair = openFor(state, unit);
  // A new danger is never waved off, even next to "false alarm about the sink".
  if (isHazard(text) && !(repair && isHazard(repair.text))) return false;
  const said = readResolved(text);
  // In a walkthrough "it works now" is an answer to the last step; only "false alarm" ends it here.
  if (repair && troubleshooting(state, unit)) return said === "alarm";
  if (said !== "ask") return true;
  if (!repair || isDanger(text) || isRentText(text)) return false;
  const waiting = repair.status === "asking-tenant";
  if (waiting && (isYes(text) || isNo(text) || (repair.offers?.length && pickOffer(repair.offers, text, now) !== null))) return false;
  return "ask";
}

/** Whether a tenant's text is a question to answer, not a reply the line is waiting for, a danger, or about rent. */
export function tenantAsks(state: State, from: string, body: string, now: Date): boolean {
  const unit = unitFrom(state, from);
  const text = body.trim();
  if (!unit || landlordOf(state, from) || vendorFrom(state, from) || !asksSomething(text)) return false;
  if (isDanger(text) || isHazard(text) || isRentText(text) || questionFor(state, unit) || troubleshooting(state, unit)) return false;
  const waiting = state.repairs.find((r) => r.unitId === unit.id && r.status === "asking-tenant");
  return !waiting || !(isYes(text) || isNo(text) || (waiting.offers?.length && pickOffer(waiting.offers, text, now) !== null));
}

/** Passed to the landlord, who decides whether to close it. A tenant's word alone never does. */
function tenantResolved(state: State, unit: Unit, text: string, media: string[], id?: number): Outbound[] {
  const repair = state.repairs.find((r) => r.id === id && r.unitId === unit.id && OPEN.includes(r.status)) ?? openFor(state, unit);
  const name = unit.tenant.name;
  if (!repair) return [{ to: unit.tenant.phone, body: "No problem! Nothing's open for you right now. If something comes up, just text me." }];
  if (repair.troubleshoot?.status === "active") repair.troubleshoot.status = "stopped";
  delete repair.suggested; // YES now answers "close it?", not "send John?"
  repair.intakeLeft = 0;
  state.pendingClose = Object.fromEntries(state.landlords.map((l) => [digits(l.phone), repair.id]));
  const danger = isHazard([repair.text, ...(repair.details ?? [])].join(". "));
  const vendor = vendorOf(state, repair);
  const visit = !vendor || repair.status === "new" ? "" : repair.status === "confirmed" && repair.slot ? ` ${vendor.name} is booked for ${formatSlot(repair.slot)}.` : ` ${vendor.name} has been asked to come.`;
  return [
    {
      to: unit.tenant.phone,
      body: danger
        ? "Thanks for telling me. I've let your landlord know. If you notice any sign of it again, get everyone out first and call 911, then text me."
        : "Good to know, thanks! I've told your landlord. If it comes back, just text me.",
    },
    ...toLandlords(
      state,
      `${name} says ${placeOf(state, repair)} is OK now: "${text}"\nThe report was: "${repair.text}".${visit}\n\n${danger ? `This was a safety report, so call ${name} to make sure first. ` : ""}Close it${visit ? ` and tell ${vendor!.name}` : ""}? Reply YES to close it or NO to keep it open.`,
    ).map((o) => (media.length ? { ...o, media } : o)),
  ];
}

/** Closes a repair that isn't needed, and tells anyone who'd otherwise turn up or wait in. */
function callOff(state: State, repair: Repair): Outbound[] {
  const was = repair.status;
  const vendor = vendorOf(state, repair);
  const unit = unitOf(state, repair);
  repair.status = "cancelled";
  delete repair.suggested;
  const out: Outbound[] = [];
  let note = "";
  if (vendor && was !== "new") {
    if (vendor.textable === false) note = ` ${vendor.name} doesn't get texts, so call them at ${vendor.phone} to cancel.`;
    else {
      note = ` I've told ${vendor.name}.`;
      out.push({ to: vendor.phone, body: `The job at ${unit.address} is called off${was === "confirmed" && repair.slot ? `, so no need to come ${formatSlot(repair.slot)}` : ""}. Sorry for the change, and thanks!` });
    }
  }
  if (was === "confirmed" && repair.slot) out.push({ to: unit.tenant.phone, body: `The repair visit on ${formatSlot(repair.slot)} is called off. If you still need it, text me.` });
  return [...toLandlords(state, `${placeOf(state, repair)} marked cancelled.${note}`), ...out];
}

const INTAKE_HOURS = 12;

/** The repair this tenant just reported, while their next texts still count as details of it. */
function intakeFor(state: State, unit: Unit, now: Date): Repair | undefined {
  return [...state.repairs]
    .reverse()
    .find(
      (r) =>
        r.unitId === unit.id &&
        (r.intakeLeft ?? 0) > 0 &&
        (r.status === "new" || r.status === "asking-vendor") &&
        now.getTime() - new Date(r.createdAt).getTime() < INTAKE_HOURS * HOUR,
    );
}

/** More about a repair from the tenant: saved, and passed to the landlord and any repair person on it. */
function addDetails(state: State, repair: Repair, unit: Unit, text: string, media: string[], now: Date): Outbound[] {
  const danger = lifeSafety(text);
  if (danger) raiseAlert(state, repair, unit, "emergency", text, now);
  // Said again and nobody's been sent: as pressing as the first time.
  else if (repair.status === "new" && isUrgent(repair) && reportsAgain(repair, text)) raiseAlert(state, repair, unit, "urgent", text, now);
  if (text) repair.details = [...(repair.details ?? []), text];
  if (media.length) repair.photos = [...(repair.photos ?? []), ...media];
  // Words and a photo is all the repair person needs; otherwise one more text counts.
  repair.intakeLeft = repair.details?.length && repair.photos?.length ? 0 : (repair.intakeLeft ?? 1) - 1;
  const name = unit.tenant.name;
  const said = text ? `"${text}"` : `a ${media.length > 1 ? "few photos" : "photo"}`;
  const withMedia = (o: Outbound): Outbound => (media.length ? { ...o, media } : o);
  const askPhoto = !repair.photos?.length && (repair.intakeLeft ?? 0) > 0;
  const out: Outbound[] = [
    { to: unit.tenant.phone, body: lifeSafety(text) ? `${safetyTip(text) ?? "Please get somewhere safe, and call 911 if anyone could be hurt."} I've told your landlord.` : `Thanks, that helps. I've passed it on.${askPhoto ? " A photo would help too, if you can." : ""}`, ...(lifeSafety(text) ? { safety: true } : {}) },
    // Still waiting on the landlord's answer: ask again, so the newest text has the question.
    ...toLandlords(
      state,
      `${name} added about ${placeOf(state, repair)}: ${said}${repair.status === "new" && repair.suggested ? `\n\n${suggest(state, repair)}` : ""}`,
      danger ? "emergency" : isUrgent(repair) ? "urgent" : undefined,
    ).map(withMedia),
  ];
  const vendor = vendorOf(state, repair);
  if (vendor && vendor.textable !== false && repair.status !== "new") {
    out.push(withMedia({ to: vendor.phone, body: `${name} added about ${unit.address}: ${said}` }));
  }
  return out;
}

/** The repair whose repair person is waiting on this tenant's answer. */
function questionFor(state: State, unit: Unit): Repair | undefined {
  return state.repairs.find((r) => r.unitId === unit.id && r.status === "asking-vendor" && r.question);
}

function relayToVendor(state: State, repair: Repair, unit: Unit, text: string, media: string[]): Outbound[] {
  const vendor = vendorOf(state, repair);
  if (media.length) repair.photos = [...(repair.photos ?? []), ...media];
  const first = !repair.answered;
  repair.answered = true;
  if (!vendor) return [];
  const said = text ? `${unit.tenant.name} says: "${text}"` : `${unit.tenant.name} sent ${media.length > 1 ? "these" : "this"}`;
  return [
    { to: unit.tenant.phone, body: `Thanks, I sent that to ${vendor.name}.` },
    { to: vendor.phone, body: `${said}${first ? `\n\nWhen could you go to ${unit.address}?` : ""}`, ...(media.length ? { media } : {}) },
  ];
}

/**
 * A routine upkeep job (upkeep.ts) started like a tenant's repair, so YES
 * books it the usual way. It's never urgent: searches look for someone in
 * the next couple of days, not 24/7.
 */
export function startUpkeep(state: State, unit: Unit, text: string, trade: string, why: (id: number) => string, now: Date): Outbound[] {
  const repair: Repair = {
    id: state.nextId++,
    unitId: unit.id,
    text,
    status: "new",
    createdAt: now.toISOString(),
    trade,
    urgent: false,
    upkeep: true,
  };
  state.repairs.push(repair);
  return toLandlords(state, `${why(repair.id)}\n\n${suggest(state, repair)}`);
}

/** "plumber" -> "plumbers", "HVAC" -> "HVAC companies". */
function plural(trade: string): string {
  const special: Record<string, string> = {
    HVAC: "HVAC companies",
    handyman: "handymen",
    cleaning: "cleaners",
    appliance: "appliance repair shops",
    locksmith: "locksmiths",
  };
  return special[trade] ?? `${trade}s`;
}

/** What `repair.suggested` holds when the suggestion is a web search. */
export const SUGGEST_SEARCH = "FIND";

/**
 * The next step, asked like a person would: "Send Sam (HVAC)?" or "Search
 * for plumbers near Naugatuck?". Any normal yes or no answers it (the
 * suggestion is remembered), and "send Rob instead" picks someone else.
 */
function suggest(state: State, repair: Repair): string {
  delete state.pendingClose; // a newer question: YES answers this one
  const unit = unitOf(state, repair);
  const need = needOf(repair);
  const town = townOf(unit);
  const pick = pickVendor(state.vendors, need, town, repair.tried);
  if (pick) {
    repair.suggested = pick.code;
    return `Send ${pick.name} (${pick.trade})?`;
  }
  if (need) {
    // Nobody saved fits: the next step is a search, one "yes" away.
    repair.suggested = SUGGEST_SEARCH;
    const lead = repair.tried?.length ? `No one else saved does ${need} work.` : `No saved ${need} for this.`;
    return `${lead} Search for ${plural(need)} ${town ? `near ${town}` : "nearby"}?`;
  }
  delete repair.suggested;
  // The answer ("an electrician") is read as what to search for.
  state.pendingFind = { ...state.pendingFind, ...Object.fromEntries(state.landlords.map((l) => [digits(l.phone), repair.id])) };
  return `What kind of repair person should I look for${town ? `, near ${town}` : ""}?`;
}

/**
 * When a landlord's YES means "search": the FIND command it stands for
 * (e.g. "FIND plumber #3"), so the caller can run the search. Else null.
 */
export function searchFromYes(state: State, from: string, body: string): string | null {
  if (!landlordOf(state, from) || state.pendingClose?.[digits(from)] !== undefined) return null;
  const [word = "", idWord] = body.trim().split(/\s+/);
  if (!YES_WORDS.includes(word.toUpperCase().replace(/[^A-Z]/g, ""))) return null;
  const id = idArg(idWord);
  const repair = Number.isNaN(id)
    ? [...state.repairs].reverse().find((r) => r.status === "new" && r.suggested)
    : state.repairs.find((r) => r.id === id && r.status === "new" && r.suggested);
  if (!repair || repair.suggested !== SUGGEST_SEARCH) return null;
  delete repair.suggested;
  return `FIND ${needOf(repair)} #${repair.id}`;
}

/** Asking or complaining about the wait. */
const HURRY = /\b(?:taking|takes|forever|so long|too long|hurry|slow|waiting|search\w*)\b/i;

/** The answer to "What town is it in?", as the FIND command it completes. Asked once; anything else drops it. */
export function searchFromTown(state: State, from: string, body: string): string | null {
  const key = digits(from);
  const ask = state.pendingTown?.[key];
  if (!ask || !("trade" in ask)) return null;
  if (asksSomething(body) || HURRY.test(body)) return null; // "what's taking so long?" isn't a town; the question still stands
  const { [key]: _, ...others } = state.pendingTown!;
  state.pendingTown = others;
  const text = body.trim().replace(/^(?:it'?s\s+)?(?:in|near)\s+/i, "").replace(/[.!]+$/, "");
  const first = text.split(/\s+/)[0]!.toUpperCase().replace(/[^A-Z]/g, "");
  if (LANDLORD_COMMANDS.includes(first) || text.length > 40 || text.split(/\s+/).length > 5 || !/^[a-z]/i.test(text) || !readPlace(text).town) return null;
  return `FIND ${ask.trade} in ${text} #${ask.repairId}`;
}

/** The answer to "what town is that in?" right after adding a tenant. Null when that isn't what this is. */
export function townForHome(state: State, from: string, body: string, now = new Date()): string | null {
  const key = digits(from);
  const ask = state.pendingTown?.[key];
  if (!ask || !("unitId" in ask) || asksSomething(body) || HURRY.test(body)) return null;
  const { [key]: _, ...others } = state.pendingTown!;
  state.pendingTown = others;
  const text = body.trim().replace(/^(?:it'?s\s+)?(?:in|near)\s+/i, "").replace(/[.!]+$/, "");
  const first = text.split(/\s+/)[0]!.toUpperCase().replace(/[^A-Z]/g, "");
  const place = readPlace(text);
  const unit = state.units.find((u) => u.id === ask.unitId);
  if (!unit || LANDLORD_COMMANDS.includes(first) || text.split(/\s+/).length > 5 || !/^[a-z]/i.test(text) || !place.town) return null;
  setTown(state, unit, place, now);
  return `Got it, ${unit.address} is in ${place.town}${place.state ? `, ${place.state}` : ""}. I'll look for repair people around there. (Wrong town? Text UNDO.)`;
}

/** What to say if they ask for a search that's already going. Null if there isn't one (or it died with the program). */
export function alreadySearching(state: State, repairId: number, now: Date): string | null {
  const s = state.searching;
  if (!s || s.repairId !== repairId || now.getTime() - new Date(s.at).getTime() > 4 * MINUTE) return null;
  return `Still looking for ${s.trade} near ${s.town}. I'll text you the names as soon as I have them.`;
}

function tenantConfirms(state: State, repair: Repair, now: Date): Outbound[] {
  const unit = unitOf(state, repair);
  const vendor = vendorOf(state, repair);
  repair.status = "confirmed";
  const when = formatSlot(repair.slot!);
  // Already inside the reminder window: this confirmation is the reminder,
  // so no second text seconds later.
  repair.reminded = new Date(repair.slot!).getTime() - now.getTime() <= 24 * HOUR;
  const out: Outbound[] = [
    {
      to: unit.tenant.phone,
      body: `Great, you're confirmed for ${when}.${repair.reminded ? "" : " I'll remind you the day before."}`,
    },
    ...toLandlords(state, `Confirmed: ${vendor?.name ?? "repair person"} at ${placeOf(state, repair)}, ${when}.`),
  ];
  if (vendor && vendor.textable !== false) {
    out.push({
      to: vendor.phone,
      body: `Confirmed: ${when} at ${unit.address}. The tenant will be home. Thanks!`,
    });
  }
  return out;
}

function tenantDeclines(state: State, repair: Repair): Outbound[] {
  const unit = unitOf(state, repair);
  const vendor = vendorOf(state, repair);
  const when = repair.offers?.length ? formatOffers(repair.offers) : formatSlot(repair.slot!);
  delete repair.slot;
  delete repair.offers;

  // Booked by phone: the landlord has to call them back.
  if (vendor && vendor.textable === false) {
    repair.status = "new";
    askBooking(state, repair.id, vendor.code);
    return [
      { to: unit.tenant.phone, body: "No problem. Your landlord will find another time." },
      ...toLandlords(
        state,
        `${unit.tenant.name} can't do ${when} at ${placeOf(state, repair)}. Call ${vendor.name} at ${vendor.phone} for another time, then tell me the new day and time.`,
      ),
    ];
  }

  repair.status = "asking-vendor";
  const out: Outbound[] = [
    { to: unit.tenant.phone, body: "No problem. I'll ask for another time." },
    ...toLandlords(state, `${unit.tenant.name} can't do ${when} at ${placeOf(state, repair)}. Asking ${vendor?.name ?? "the repair person"} for another time.`),
  ];
  if (vendor) {
    out.push({
      to: vendor.phone,
      body: `The tenant at ${unit.address} can't do ${when}. What other day and time could work?`,
    });
  }
  return out;
}

/** Offer a time to the tenant. Shared by a texted reply and a phone booking. */
function offerToTenant(state: State, repair: Repair, vendor: Vendor, slot: Date): Outbound[] {
  const unit = unitOf(state, repair);
  repair.vendorCode = vendor.code;
  repair.slot = slot.toISOString();
  delete repair.offers;
  repair.status = "asking-tenant";
  repair.reminded = false;
  repair.checkedBack = false;
  return [
    {
      to: unit.tenant.phone,
      body: `${vendor.name} (${vendor.trade}) can come ${formatSlot(repair.slot)} about: "${repair.text}". Will you be home then?`,
    },
  ];
}

/* ------------------------------ vendor ------------------------------ */

/** "What's the issue?", "can I see a pic?": the repair person wants to know more first. */
function isVendorQuestion(text: string): boolean {
  if (WANTS_PHOTO.test(text)) return true;
  // "thurs after 2 ok?" offers a time: that's for the AI to read, not the tenant to answer.
  if (offersTime(text)) return false;
  return /\?\s*$/.test(text) || /^(what|which|where|how|is|are|does|do|did|has|have|any)\b/i.test(text);
}
const WANTS_PHOTO = /\b(pics?|pictures?|photos?|videos?|vids?|images?|footage)\b/i;

function fromVendor(state: State, vendor: Vendor, raw: string, now: Date, media: string[] = []): Outbound[] {
  // "#3 tue 9am" picks a repair; otherwise their oldest open ask.
  // Needs the "#": a bare "9 am" is a time, not repair #9.
  const idMatch = raw.match(/^#(\d+)\s+(?=\S)/);
  const asks = state.repairs.filter(
    (r) => r.vendorCode === vendor.code && r.status === "asking-vendor",
  );
  const picked = idMatch ? asks.find((r) => r.id === Number(idMatch[1])) : undefined;
  const repair = picked ?? asks[0];
  const text = picked && idMatch ? raw.slice(idMatch[0].length) : raw;

  if (!repair) {
    state.relay = state.relay?.filter((p) => p !== digits(vendor.phone));
    // "running 20 min late": nothing the line acts on, but the landlord needs to know.
    if (/^(?:ok(?:ay)?|k|thanks?(?: you)?|thx|got it|sounds good|great|perfect|cool|will do|\W+)[\s.!]*$/i.test(text)) return [];
    return [{ to: vendor.phone, body: "Thanks, I passed that on." }, ...toLandlords(state, `${vendor.name} says: "${text || "(sent a photo)"}"`).map((o) => (media.length ? { ...o, media } : o))];
  }
  const unit = unitOf(state, repair);
  // Whatever they say next, the tenant's answers stop going to them.
  delete repair.question;
  delete repair.answered;

  if (isRefusal(text)) {
    repair.status = "new";
    delete repair.vendorCode;
    repair.tried = [...(repair.tried ?? []), vendor.code];
    return [
      { to: vendor.phone, body: "No problem, thanks for letting us know." },
      ...toLandlords(state, `${vendor.name} can't do ${placeOf(state, repair)}. ${suggest(state, repair)}`),
    ];
  }

  const offers = parseOffers(text, now);
  if (offers.length > 1) {
    const isos = offers.map((d) => d.toISOString());
    const list = formatOffers(isos);
    repair.vendorCode = vendor.code;
    repair.offers = isos;
    delete repair.slot;
    repair.status = "asking-tenant";
    repair.reminded = false;
    repair.checkedBack = false;
    return [
      { to: vendor.phone, body: "Thanks! Checking those times with the tenant. I'll text you when one is confirmed." },
      { to: unit.tenant.phone, body: `${vendor.name} (${vendor.trade}) can come ${list} about: "${repair.text}". Which works for you?` },
      ...toLandlords(state, `${vendor.name} offered ${list} at ${placeOf(state, repair)}. Asking ${unit.tenant.name} which works.`),
    ];
  }
  const slot = offers[0];
  if (!slot) {
    if (isVendorQuestion(text) || (!text && media.length)) return vendorAsks(state, vendor, repair, unit, text);
    return [
      {
        to: vendor.phone,
        body: "Sorry, I didn't catch the day and time. When could you go? (Like: Tue 9am)",
      },
    ];
  }

  const when = formatSlot(slot.toISOString());
  return [
    { to: vendor.phone, body: `Thanks! Checking ${when} with the tenant. I'll text you when it's confirmed.` },
    ...offerToTenant(state, repair, vendor, slot),
    ...toLandlords(state, `${vendor.name} offered ${when} at ${placeOf(state, repair)}. Checking with ${unit.tenant.name}.`),
  ];
}

/**
 * The repair person wants to know more. Photos the tenant already sent go
 * straight over; otherwise the question goes to the tenant, and their
 * answers come back through the line until the repair person texts again.
 */
function vendorAsks(state: State, vendor: Vendor, repair: Repair, unit: Unit, text: string): Outbound[] {
  const tenant = unit.tenant.name;
  const wantsPhoto = WANTS_PHOTO.test(text);
  if (wantsPhoto && repair.photos?.length) {
    return [{ to: vendor.phone, body: `Here's what ${tenant} sent about "${repair.text}". When could you go?`, media: repair.photos }];
  }
  repair.question = text || "(sent a photo)";
  repair.answered = false;
  return [
    { to: vendor.phone, body: `I'll ask ${tenant} and send you ${wantsPhoto ? "the photos" : "the answer"} here.` },
    {
      to: unit.tenant.phone,
      body: `${vendor.name} (${vendor.trade}), about "${repair.text}", asks: "${text}"\n\n${wantsPhoto ? "You can send a photo or video right here. " : ""}Just reply and I'll pass it on.`,
    },
    ...toLandlords(state, `${vendor.name} asked ${tenant} about ${placeOf(state, repair)}: "${text}". I'm passing the answers along.`),
  ];
}

/* ----------------------------- landlord ----------------------------- */

const idArg = (s: string | undefined) => (s && /^#?\d+$/.test(s) ? Number(s.replace(/^#/, "")) : NaN);

/** The repair a command means: the one named, else the newest still unbooked. */
function pickRepair(state: State, id: number): Repair | undefined {
  if (!Number.isNaN(id)) return state.repairs.find((r) => r.id === id && OPEN.includes(r.status));
  return [...state.repairs].reverse().find((r) => r.status === "new" || r.status === "asking-vendor");
}

function sendTo(state: State, vendor: Vendor, repair: Repair): Outbound[] {
  const unit = unitOf(state, repair);
  // The landlord chose to send someone: the walkthrough stops.
  const wasFixing = repair.troubleshoot?.status === "active";
  if (wasFixing) repair.troubleshoot!.status = "stopped";
  repair.vendorCode = vendor.code;
  repair.status = "asking-vendor";
  delete repair.slot;
  delete repair.suggested;
  repair.reminded = false;
  return [
    {
      to: vendor.phone,
      body: `Hi ${vendor.name}, this is the repair line for ${state.landlords[0]?.name ?? "your landlord"}. Job at ${unit.address}: "${repair.text}".${repair.details?.length ? ` ${unit.tenant.name} adds: "${repair.details.join(" / ")}".` : ""}${repair.findings ? ` What we know: ${repair.findings}` : ""} When could you go?`,
      ...(repair.photos?.length ? { media: repair.photos } : {}),
    },
    ...toLandlords(state, `Asked ${vendor.name} about ${placeOf(state, repair)}. I'll text you when they reply.`),
    ...(wasFixing ? [{ to: unit.tenant.phone, body: repair.troubleshoot!.topic === GENERAL.id ? "Your landlord is sending someone. I'll text you when they have a time." : "Your landlord is sending someone, so no need to keep trying. I'll text you when they have a time." }] : []),
  ];
}

/** TELL MASON I'll come by at 5: a landlord's message to someone on the line, and their answer comes back. */
function passOn(state: State, landlord: Person, text: string, now: Date): Outbound[] {
  const [, name = "", message = ""] = text.match(/^\S+\s+(\S+)\s*([\s\S]*)$/) ?? [];
  const wanted = name.replace(/[^\p{L}'-]/gu, "").toUpperCase();
  const first = (n: string) => n.split(/\s+/)[0]!.toUpperCase();
  const unit = state.units.find((u) => first(u.tenant.name) === wanted);
  const vendor = unit ? undefined : textable(state).find((v) => v.code === wanted || first(v.name) === wanted);
  const who = unit?.tenant ?? vendor;
  if (!who || !message.trim()) return [{ to: landlord.phone, body: who ? `What should I tell ${who.name}?` : `I don't have anyone called ${name || "that"}. Reply TENANTS to see who's on the line.` }];
  if (isOptedOut(state, who.phone)) return [{ to: landlord.phone, body: `${who.name} asked not to get texts from this line, so reach them directly at ${who.phone}.` }];
  state.relay = [...new Set([...(state.relay ?? []), digits(who.phone)])];
  // If the line is working on something with them, it's part of that conversation.
  const fixing = unit && troubleshooting(state, unit);
  if (fixing) {
    fixing.troubleshoot!.turns.push({ who: "line", text: `(from ${landlord.name}, the landlord) ${message.trim()}` });
    fixing.troubleshoot!.lastAt = now.toISOString();
  }
  return [
    { to: who.phone, body: `${landlord.name} says: "${message.trim()}"` },
    { to: landlord.phone, body: `Sent to ${who.name}. I'll pass on what they say.` },
  ];
}

/** "it can wait", "#3 isn't urgent", "asap". */
export const readsUrgency = (text: string) =>
  text.match(
    /^(?:#?(\d+)\s+)?(?:it|that|this|#?\d+)?\s*(?:can wait|isn'?t urgent|is not urgent|not urgent|no rush)|^(?:#?(\d+)\s+)?(?:it'?s |that'?s |this is |#?\d+ is )?(urgent|an emergency|asap|emergency)\b/i,
  );

function fromLandlord(state: State, landlord: Person, text: string, now: Date): Outbound[] {
  const reply = (body: string): Outbound[] => [{ to: landlord.phone, body }];
  const [word = "", ...rest] = text.split(/\s+/);
  const command = word.toUpperCase().replace(/[^A-Z]/g, "");

  const card = readContactCard(text);
  if (card) return saveContact(state, landlord, card.name, card.phone);
  if (/^BEGIN:VCARD/i.test(text)) return reply("I couldn't read a name and number on that contact. Try sharing it again.");

  // An ADD or REMOVE asked "have they agreed?": a bare YES or NO answers it ("YES 3" is still a repair).
  if (pendingFor(state, landlord)) {
    const answer = YES_WORDS.includes(command) ? true : NO_WORDS.includes(command) ? false : null;
    // "YES 1 3" picks from an import's list; for anything else, "YES 3" is about repair 3.
    const importing = pendingFor(state, landlord)!.kind === "import";
    const pick = importing ? (text.match(/\d+/g) ?? []).map(Number) : [];
    if (answer !== null && (importing || !/^\d/.test(rest[0] ?? ""))) return answerSetup(state, landlord, answer, now, pick)!;
    dropPending(state, landlord);
  }
  const closing = state.pendingClose?.[digits(landlord.phone)];
  if (closing !== undefined && (YES_WORDS.includes(command) || NO_WORDS.includes(command))) {
    const id = idArg(rest[0]);
    const repair = state.repairs.find((r) => r.id === closing && OPEN.includes(r.status));
    if (repair && (Number.isNaN(id) || id === closing)) {
      delete state.pendingClose;
      if (YES_WORDS.includes(command)) return callOff(state, repair);
      return toLandlords(state, `OK, keeping ${placeOf(state, repair)} open.${repair.status === "new" ? ` ${suggest(state, repair)}` : ""}`);
    }
  }
  if (command === "ADD") {
    // "add John the plumber 203-555-0302": a trade and no street means a repair person.
    const who = readAdd(rest.join(" "));
    if (who.phone && !who.landlord && !/\d/.test(who.address) && tradeLabel(`${who.name} ${who.address}`)) {
      return saveContact(state, landlord, `${who.name} ${who.address}`.replace(/[,;]/g, " ").replace(/\b(?:an?|as|my|is|new|repairman|repair ?(?:person|guy)?)\b/gi, " ").replace(/\s+/g, " ").trim(), who.phone);
    }
  }
  if (command === "ADD") return startAdd(state, landlord, rest.join(" "));
  if (command === "REMOVE") return startRemove(state, landlord, rest.join(" "));
  if (command === "TENANTS") return reply(listPeople(state));
  if (command === "CALLS") return reply(callsCommand(state, landlord.phone, rest[0]));
  if (command === "TELL" || command === "ASK") return passOn(state, landlord, text, now);

  if (state.pendingContact && !LANDLORD_COMMANDS.includes(command)) {
    const { name, phone } = state.pendingContact;
    delete state.pendingContact;
    // "tenant, 12 Oak St, Naugatuck" or just an address: they live there.
    const home = text.replace(/^(?:she'?s |he'?s |they'?re |it'?s )?(?:an? |my |the )?tenant\b[\s,:-]*(?:at |in )?/i, "");
    if (home !== text || /^\d+\w*\s+[a-z]/i.test(text)) return startAdd(state, landlord, `${name} ${phone} ${home}`);
    const towns = state.units.map(townOf);
    const said = readContactName(text, towns);
    const trade = said.trade ?? text.split(/\s+/)[0]?.toLowerCase();
    return saveContact(state, landlord, name, phone, trade, said.town ?? "all");
  }

  // "it can wait", "no rush", "#3 isn't urgent" / "it's urgent", "asap".
  const urgency = readsUrgency(text);
  if (urgency) {
    const wait = !urgency[3];
    const id = idArg(urgency[1] ?? urgency[2] ?? text.match(/#?(\d+)/)?.[1]);
    const repair = Number.isNaN(id)
      ? [...state.repairs].reverse().find((r) => OPEN.includes(r.status) && r.status !== "confirmed")
      : state.repairs.find((r) => r.id === id && OPEN.includes(r.status));
    if (repair) {
      repair.urgent = !wait;
      return toLandlords(
        state,
        wait
          ? `Got it, ${placeOf(state, repair)} can wait. Searches will look for someone in the next couple of days.`
          : `Got it, ${placeOf(state, repair)} is urgent. Searches will look for someone who can come now or 24/7.`,
      );
    }
  }

  if (command === "UPKEEP") return upkeepCommand(state, landlord, rest);
  if (command === "PAID") return landlordPaid(state, landlord, rest, now);
  if (command === "RENT") return rest.length ? setRent(state, landlord, rest) : reply(rentStatus(state, now));

  if (YES_WORDS.includes(command) || NO_WORDS.includes(command)) {
    const id = idArg(rest[0]);
    const repair = Number.isNaN(id)
      ? [...state.repairs].reverse().find((r) => r.status === "new" && r.suggested)
      : state.repairs.find((r) => r.id === id && r.status === "new" && r.suggested);
    if (!repair) return reply("Nothing's waiting on you right now. Text LIST to see open repairs.");
    if (NO_WORDS.includes(command)) {
      const declined = repair.suggested;
      delete repair.suggested;
      const unit = unitOf(state, repair);
      if (declined === SUGGEST_SEARCH) {
        return reply(`OK, no search. Reply SEND + who to ask (${vendorList(state)}), or FIND + another trade.`);
      }
      // Skip the person they turned down, and offer the next step as a YES:
      // the next saved person who fits, or a search.
      repair.tried = [...(repair.tried ?? []), declined!];
      return reply(`OK, not ${state.vendors.find((v) => v.code === declined)?.name ?? "them"}. ${suggest(state, repair)}`);
    }
    const vendor = state.vendors.find((v) => v.code === repair.suggested);
    if (!vendor) return reply(`Who should I ask? Reply SEND + one of: ${vendorList(state)}`);
    return sendTo(state, vendor, repair);
  }

  if (command === "SEND") {
    const code = (rest[0] ?? "").toUpperCase();
    // By code or by first name: "send rob instead" works.
    const vendor =
      textable(state).find((v) => v.code === code) ??
      textable(state).find((v) => v.name.split(/\s+/)[0]!.toUpperCase() === code);
    if (!vendor) return reply(`Who should I ask? ${textable(state).map((v) => `${v.name} (${v.trade})`).join(", ")}`);
    const id = idArg(rest[1]);
    const repair = Number.isNaN(id)
      ? [...state.repairs].reverse().find((r) => r.status === "new")
      : state.repairs.find((r) => r.id === id && OPEN.includes(r.status));
    if (!repair) return reply(Number.isNaN(id) ? "No new repairs waiting. Reply LIST to see open ones." : `There's no open repair #${id}.`);
    return sendTo(state, vendor, repair);
  }

  if (command === "BOOKED") return booked(state, landlord, rest.join(" "), now);

  if (command === "FIND") {
    // The caller runs the search; reaching here means nobody did.
    const plan = planFind(state, text);
    return reply("reply" in plan ? plan.reply : "Search isn't available right now. Try again in a minute.");
  }

  if (command === "LIST" || command === "STATUS") {
    const open = state.repairs.filter((r) => OPEN.includes(r.status));
    if (open.length === 0) return reply("No open repairs.");
    return reply(open.map((r) => describe(state, r)).join("\n"));
  }

  // "CANCEL" alone is a carrier opt-out word, so DROP is the safer name.
  if (command === "DROP") return fromLandlord(state, landlord, `CANCEL ${rest.join(" ")}`, now);
  if (command === "DONE" || command === "CANCEL") {
    const id = idArg(rest[0]);
    const repair = state.repairs.find((r) => r.id === id && OPEN.includes(r.status));
    if (!repair) return reply(`Which one? Reply ${command} + the repair number, e.g. ${command} 3.`);
    if (command === "CANCEL") return callOff(state, repair);
    repair.status = "done";
    return toLandlords(state, `${placeOf(state, repair)} marked done.`);
  }

  return reply(HELP);
}

/* ------------------------- fixing it together ------------------------- */

/** The repair this tenant is walking through with the line right now. */
function troubleshooting(state: State, unit: Unit, about?: TextHints["about"]): Repair | undefined {
  const active = state.repairs.filter((r) => r.unitId === unit.id && r.status === "new" && r.troubleshoot?.status === "active");
  if (typeof about === "number") return active.find((r) => r.id === about);
  // Two going at once: the one the line texted about last.
  return active.sort((a, b) => b.troubleshoot!.lastAt.localeCompare(a.troubleshoot!.lastAt) || b.id - a.id)[0];
}

/**
 * The walkthrough waiting on the line's next text (the AI writes it), or
 * undefined. The caller asks the AI, then passes its answer to `troubleshootStep`.
 */
export function awaitingTroubleshoot(state: State, from: string):
  | { repairId: number; name: string; problem: string; topic: NonNullable<ReturnType<typeof topicById>>; turns: NonNullable<Repair["troubleshoot"]>["turns"]; before: string[] }
  | undefined {
  const unit = unitFrom(state, from);
  // Whichever is waiting on the line's next text; the other one waits on the tenant.
  const repair = unit && state.repairs.filter((r) => r.unitId === unit.id && r.status === "new" && r.troubleshoot?.status === "active" && r.troubleshoot.turns.at(-1)?.who !== "line").at(-1);
  const tr = repair?.troubleshoot;
  const topic = tr && topicById(tr.topic);
  if (!repair || !tr || !topic) return undefined;
  if (tr.turns.length && tr.turns[tr.turns.length - 1]!.who !== "tenant") return undefined;
  return { repairId: repair.id, name: unit!.tenant.name, problem: repair.text, topic, turns: tr.turns, before: state.repairs.filter((r) => r.unitId === repair.unitId && r.status === "done").slice(-3).map((r) => r.findings ?? r.text) };
}

/** Whether the line is in the middle of working on something with this tenant. */
export const awaitingOrActive = (state: State, from: string): boolean => {
  const unit = unitFrom(state, from);
  return !!unit && !!troubleshooting(state, unit);
};

/** A tenant's text during a walkthrough: danger stops it at once; anything else waits for the line's next step. */
function troubleshootTurn(state: State, repair: Repair, unit: Unit, text: string, media: string[], now: Date): Outbound[] {
  if (media.length) repair.photos = [...(repair.photos ?? []), ...media];
  // Questions only: a leak is what they're about, not a reason to stop. With steps to try, any danger is.
  if (repair.troubleshoot!.topic === GENERAL.id ? lifeSafety(text) : isDanger(text)) return stopUnsafe(state, repair, text, now);
  const idle = now.getTime() - new Date(repair.troubleshoot!.lastAt).getTime();
  repair.troubleshoot!.turns.push({ who: "tenant", text: text || "(sent a photo)" });
  repair.troubleshoot!.lastAt = now.toISOString();
  // Reporting it all over again after a break isn't just an answer: the landlord should know it's still going on.
  if (idle >= 10 * MINUTE && reportsAgain(repair, text)) {
    if (isUrgent(repair)) raiseAlert(state, repair, unit, "urgent", text, now);
    return toLandlords(
      state,
      `${unit.tenant.name} texted again about ${placeOf(state, repair)}: "${text}"\nI'm still working on it with them. To send someone now instead: ${suggest(state, repair)}`,
      isUrgent(repair) ? "urgent" : undefined,
    );
  }
  return [];
}

/** "my heat ain't working" about a repair that's already open: the same complaint, said again in full. */
function reportsAgain(repair: Repair, text: string): boolean {
  return text.split(/\s+/).length >= 3 && COMPLAINT.test(text) && tradeForProblem(text) !== null && tradeForProblem(text) === needOf(repair);
}

/** Whether a tenant's text is plainly the same complaint about their one open repair of that kind. */
export function complainsAgain(state: State, from: string, body: string): boolean {
  const unit = unitFrom(state, from);
  return !!unit && state.repairs.filter((r) => r.unitId === unit.id && OPEN.includes(r.status) && !r.upkeep && reportsAgain(r, body.trim())).length === 1;
}

function stopUnsafe(state: State, repair: Repair, said: string, now: Date): Outbound[] {
  const unit = unitOf(state, repair);
  raiseAlert(state, repair, unit, "emergency", said, now);
  repair.troubleshoot!.status = "stopped";
  repair.urgent = true;
  repair.details = [...(repair.details ?? []), said]; // whoever comes hears it too
  return [
    { to: unit.tenant.phone, body: `${safetyTip(said) ?? "Please stop and stay safe; don't try anything else."} I've told your landlord this is urgent.`, safety: true },
    ...toLandlords(state, `Stopped the walkthrough at ${placeOf(state, repair)}: ${unit.tenant.name} says "${said}". This sounds urgent.\n${suggest(state, repair)}`, "emergency"),
  ];
}

function handOff(state: State, repair: Repair, why: string, cause?: string | null): Outbound[] {
  const unit = unitOf(state, repair);
  const asked = repair.troubleshoot!.topic === GENERAL.id;
  repair.troubleshoot!.status = "pro";
  repair.intakeLeft = 2; // what they send next still belongs to this
  return [
    { to: unit.tenant.phone, body: asked ? `Thanks ${unit.tenant.name}, that helps. I've passed it all to your landlord, and I'll text you when there's a time.` : `Thanks for trying that, ${unit.tenant.name}. I'll have your landlord send someone.` },
    ...toLandlords(state, `${placeOf(state, repair)}: ${why}. It ${asked ? "needs" : "still needs"} a repair person.${cause ? `\nMost likely: ${cause}. They'll need to confirm it.` : ""}\n${suggest(state, repair)}`, isUrgent(repair) ? "urgent" : undefined),
  ];
}

/** The AI couldn't be reached before it asked anything: the fixed question instead, so the tenant still gets asked something useful. */
function askPlainly(state: State, repair: Repair): Outbound[] {
  const unit = unitOf(state, repair);
  repair.troubleshoot!.status = "pro";
  repair.intakeLeft = 2;
  return [
    { to: unit.tenant.phone, body: `To help the repair person: ${followUpQuestion(repair.text, needOf(repair))}${repair.photos?.length ? "" : " A photo or short video helps too. You can send it right here."}` },
    ...toLandlords(state, `I couldn't work through ${placeOf(state, repair)} with ${unit.tenant.name} just now (the AI isn't answering), so I asked them for the details and I'll pass those on.\n${suggest(state, repair)}`, isUrgent(repair) ? "urgent" : undefined),
  ];
}

/**
 * The AI's next step (or null if it couldn't answer): the text to the tenant,
 * and the walkthrough ends fixed, handed to a repair person, or stopped as unsafe.
 */
export function troubleshootStep(state: State, repairId: number, step: TroubleshootResult | null, now: Date): Outbound[] {
  const repair = state.repairs.find((r) => r.id === repairId);
  const tr = repair?.troubleshoot;
  if (!repair || !tr || tr.status !== "active" || repair.status !== "new") return [];
  const unit = unitOf(state, repair);
  const summary = clip(step?.summary ?? "", 220);
  // Unsafe wins over everything else, even a reply that came back empty.
  if (step?.status === "unsafe") return stopUnsafe(state, repair, tr.turns.filter((t) => t.who === "tenant").pop()?.text ?? repair.text, now);
  const steps = tr.turns.filter((t) => t.who === "line").length;
  const general = tr.topic === GENERAL.id;
  const cause = clip(step?.cause ?? "", 120).replace(/[.\s]+$/, "") || null;
  if (summary) repair.findings = `${summary}${cause ? ` Possibly ${cause}.` : ""}`;
  if (step?.urgent) repair.urgent = true;
  const trade = step?.trade ? tradeLabel(step.trade) : null;
  if (trade) repair.trade = trade;
  if (!step || (!step.reply.trim() && step.status === "continue")) return steps ? handOff(state, repair, `I couldn't finish working through it with ${unit.tenant.name} just now${repair.findings ? `. So far: ${repair.findings.replace(/[.\s]+$/, "")}` : ""}`) : askPlainly(state, repair);
  if (step.status === "needs_pro" || (step.status === "continue" && steps >= (general ? MAX_QUESTIONS : MAX_STEPS))) {
    if (general) return handOff(state, repair, summary ? `here's what I found out from ${unit.tenant.name}. ${summary.replace(/[.\s]+$/, "")}` : `I asked ${unit.tenant.name} about it: "${tr.turns.filter((t) => t.who === "tenant").map((t) => t.text).join(" / ").slice(0, 300) || repair.text}"`, cause);
    return handOff(state, repair, `${unit.tenant.name} and I tried the quick fixes${summary ? ` (${summary.replace(/[.\s]+$/, "")})` : ""}`, cause);
  }
  const reply = clip(step.reply, 480);
  tr.turns.push({ who: "line", text: reply });
  tr.lastAt = now.toISOString();
  if (step.status === "fixed") {
    tr.status = "fixed";
    repair.status = "done";
    delete repair.suggested;
    return [
      { to: unit.tenant.phone, body: reply },
      ...toLandlords(state, `Fixed at ${placeOf(state, repair)} with ${unit.tenant.name}, no repair person needed. ${summary || "It's working again."}`),
    ];
  }
  return [{ to: unit.tenant.phone, body: reply }];
}

/* --------------------------- contacts --------------------------- */

/**
 * A repair person shared as a contact card. Mom saves them as
 * "John handyman Hamden", so the name usually carries the trade and town;
 * when it doesn't, the bot asks once.
 */
function saveContact(
  state: State,
  landlord: Person,
  fullName: string,
  phone: string,
  trade?: string,
  town?: string,
): Outbound[] {
  const reply = (body: string): Outbound[] => [{ to: landlord.phone, body }];
  if (state.landlords.some((l) => same(l.phone, phone)) || state.units.some((u) => same(u.tenant.phone, phone))) {
    return reply(`${fullName} is already a landlord or tenant here, so I didn't add them as a repair person.`);
  }
  const said = readContactName(fullName, state.units.map(townOf));
  const finalTrade = trade ?? said.trade;
  if (!finalTrade) {
    state.pendingContact = { name: said.name, phone };
    return reply(`Got ${said.name}'s number. If they're a repair person, what do they do and where? (Like: plumber, Hamden) If they're a tenant, reply with their address. (Like: 12 Oak St, Naugatuck, Unit 1)`);
  }
  const label = tradeLabel(finalTrade) ?? finalTrade;
  const where = town ?? said.town ?? "all";
  const existing = state.vendors.find((v) => same(v.phone, phone));
  if (existing) {
    Object.assign(existing, { name: said.name, trade: label, town: where, textable: true });
    return reply(`Updated ${existing.name}: ${label}, ${where === "all" ? "all towns" : where} (code ${existing.code}).`);
  }
  const vendor: Vendor = { code: codeFor(state, said.name), name: said.name, trade: label, town: where, phone };
  state.vendors.push(vendor);
  return reply(
    `Saved ${vendor.name}: ${label}, ${where === "all" ? "all towns" : where} (code ${vendor.code}). I'll suggest them for ${label} jobs. Share another contact, or you're all set.`,
  );
}

/* ------------------------- find and booked ------------------------- */

export type FindPlan = {
  repairId: number;
  trade: string;
  town: string;
  /** The state, if the address or the landlord named it. */
  state?: string;
  problem: string;
  /** No heat, no water, a leak, sparks: someone is needed now, nights and weekends included. */
  urgent: boolean;
  /** When they're needed, in words for the search: "now (Sunday 9:00 PM)" or "Monday or Tuesday". */
  when: string;
};

// Word stems on purpose: "waters", "water's", "leaking", "flooded" all count.
const URGENT = /\b(heat\w*|furnace|boiler|water\w*|leak\w*|flood\w*|burst\w*|sewage|backed up|no power|power out|spark\w*|smoke|gas|locked out)/i;

/**
 * So plainly urgent that asking the AI would only keep the landlord waiting:
 * danger, no heat, water or power, a burst pipe, locked out. "The heater
 * makes a small noise sometimes" isn't.
 */
export function plainlyUrgent(text: string): boolean {
  if (lifeSafety(text)) return true;
  if (/\b(?:small|little|slight\w*|sometimes|occasional\w*|once in a while|a bit|nois\w*)\b/i.test(text)) return false;
  if (/\b(?:burst|flood\w*|pouring|gushing|locked out)\b/i.test(text)) return true;
  return (
    /\b(?:heat|heating|heater|furnace|boiler|water|power|electricity)\b/i.test(text) &&
    !/\b(?:dryer|fridge|dishwasher|washer|stove|oven|filter|pressure)\b/i.test(text) &&
    /\b(?:no|ain'?t|isn'?t|not|won'?t|doesn'?t|stopped|out|dead|off|broken?|died)\b/i.test(text)
  );
}

/** When a repair person is needed, for the search: now if urgent, else the next couple of days. */
/** Urgent if the AI or the landlord said so; else from the words. */
export function isUrgent(repair: Repair): boolean {
  return repair.urgent ?? URGENT.test(repair.text);
}

function neededWhen(repair: Repair, now: Date): { urgent: boolean; when: string } {
  const day = (d: Date) => d.toLocaleDateString("en-US", { weekday: "long" });
  if (isUrgent(repair)) {
    const time = now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    return { urgent: true, when: `now (${day(now)} ${time}), or first thing tomorrow (${day(new Date(now.getTime() + 864e5))}) at the latest` };
  }
  const next = [1, 2].map((n) => day(new Date(now.getFullYear(), now.getMonth(), now.getDate() + n)));
  return { urgent: false, when: `in the next couple of days (${next.join(" or ")})` };
}

/**
 * Reads "FIND HVAC", "FIND plumber 3" or "FIND #3 plumber" into what to
 * search for. The search itself is outside the engine (it's slow and costs
 * money); its results come back through `showFound`.
 */
export function planFind(state: State, text: string, from?: string, now = new Date()): FindPlan | { reply: string } {
  // "FIND plumber in Hamden": the place comes off first, and is remembered below.
  const said = text.trim().replace(/\s+#?\d+$/, "").match(/\s(?:in|near|around)\s+((?!(?:the|an?|my|me|here|morning|afternoon|evening)\b)[a-z].*)$/i);
  const words = (said ? text.replace(said[0], " ") : text).trim().split(/\s+/).slice(1);
  const idWord = words.find((w) => /^#?\d+$/.test(w));
  const repair = pickRepair(state, idArg(idWord));
  if (!repair) return { reply: "Which repair? Reply LIST, then FIND + a trade + the repair number, e.g. FIND HVAC 3." };
  // What they said, else who was asked before, else what the problem needs
  // ("sink leaking" is a plumber): only ask when none of those says.
  const trade =
    words.filter((w) => w !== idWord).join(" ") || vendorOf(state, repair)?.trade || needOf(repair) || "";
  if (!trade) {
    // Remember the question, so a bare "plumber" next is read as the answer.
    if (from) state.pendingFind = { ...state.pendingFind, [digits(from)]: repair.id };
    return { reply: `What kind of repair person at ${placeOf(state, repair)} ("${repair.text}")?` };
  }
  const unit = unitOf(state, repair);
  if (said) {
    const place = readPlace(said[1]!);
    if (place.town) setTown(state, unit, place, now, { repairId: repair.id, trade });
  }
  const town = townOf(unit);
  if (!town) {
    // "12 Oak St, Unit 1" names no town, and a search near "Unit 1" finds nothing.
    if (from) state.pendingTown = { ...state.pendingTown, [digits(from)]: { repairId: repair.id, trade } };
    return { reply: `What town is ${placeOf(state, repair)} in? Reply with the town and state, like: Hamden, CT` };
  }
  const area = unit.state ?? placeOfAddress(unit.address).state;
  return { repairId: repair.id, trade, town, ...(area ? { state: area } : {}), problem: repair.text, ...neededWhen(repair, now) };
}

/**
 * What a landlord's reply means right after the line asked them something
 * that needs a booking answer: "1 tomorrow 8am" after a search list, or
 * "tue 10am" after "call them back for another time". Null when it isn't one.
 */
export function bookingFromReply(state: State, from: string, body: string, now: Date): string | null {
  const ask = state.pendingBook?.[digits(from)];
  if (!ask) return null;
  const text = body.trim().replace(/^booked\s+/i, "");
  if (ask.code) return parseVisitTime(text, now) ? `BOOKED ${ask.code} ${text} #${ask.repairId}` : null;
  const m = text.match(/^#?(\d)\b[\s,]*(.+)$/);
  return m && parseVisitTime(m[2]!, now) ? `BOOKED ${m[1]} ${m[2]} #${ask.repairId}` : null;
}

function askBooking(state: State, repairId: number, code?: string) {
  state.pendingBook = {
    ...state.pendingBook,
    ...Object.fromEntries(state.landlords.map((l) => [digits(l.phone), { repairId, ...(code ? { code } : {}) }])),
  };
}

/** Shows search results as a numbered list to call. Keeps them for BOOKED. */
/**
 * How a landlord picks from a list (Mom: "number of reviews and the rating"):
 * the rating, pulled toward an ordinary 4.0 until enough reviews back it up.
 * So 4.9 from 190 reviews beats 5.0 from 3. No rating at all goes last.
 */
export function standing(f: Found): number {
  if (!f.rating) return -1;
  const reviews = f.reviews ?? 0;
  return (f.rating * reviews + 4.0 * 20) / (reviews + 20);
}

export function showFound(state: State, plan: FindPlan, found: Found[], sample = false): Outbound[] {
  // Best first, so "1" is the one to call first. Stable: equal scores keep the search's order.
  const results = [...found].sort((a, b) => standing(b) - standing(a));
  if (results.length === 0) {
    return toLandlords(state, `I couldn't find any ${plan.trade} near ${plan.town}. Try FIND with a different trade or a bigger town nearby.`);
  }
  state.found = { ...state.found, [plan.repairId]: results.map((f) => ({ ...f, trade: plan.trade })) };
  state.lastFound = plan.repairId;
  askBooking(state, plan.repairId);
  const lines = results.map((f, i) => {
    const stars = f.rating ? ` ${f.rating}★${f.reviews ? ` (${f.reviews} reviews)` : ""}` : "";
    return `${i + 1}. ${f.name}${stars}${f.note ? `, ${f.note}` : ""}\n   ${f.phone}`;
  });
  return toLandlords(
    state,
    [
      `${sample ? "SAMPLE RESULTS (not real businesses). " : ""}${plan.trade.toUpperCase()} near ${plan.town} for ${placeOf(state, plan.repairId)}, ${plan.urgent ? "who can come now or offer 24/7 service" : "open in the next couple of days"}:`,
      ...lines,
      "",
      `Call them, then tell me who you booked and when (like: 1, tomorrow 8am). Numbers and hours come from the web, so double-check before you rely on one.`,
    ].join("\n"),
  );
}

export function codeFor(state: State, name: string): string {
  const base = (name.match(/[A-Za-z0-9]+/)?.[0] ?? "PRO").toUpperCase();
  let code = base;
  for (let n = 2; state.vendors.some((v) => v.code === code); n++) code = `${base}${n}`;
  return code;
}

/**
 * "BOOKED 1 TOMORROW 8AM": the landlord called result 1 from the latest
 * search and agreed a time. "BOOKED JOHN TUE 9AM" works for any saved
 * repair person booked by phone. An optional "#3" names the repair.
 */
function booked(state: State, landlord: Person, args: string, now: Date): Outbound[] {
  const reply = (body: string): Outbound[] => [{ to: landlord.phone, body }];
  const usage = "Reply like BOOKED 1 TOMORROW 8AM (result 1 from your last search) or BOOKED JOHN TUE 9AM.";
  const idMatch = args.match(/(?:^|\s)#(\d+)\b/);
  const rest = args.replace(/(?:^|\s)#\d+\b/, " ").trim();
  const [who = "", ...timeWords] = rest.split(/\s+/);

  let vendor: Vendor | undefined;
  let repair: Repair | undefined;
  if (/^\d+$/.test(who)) {
    const forRepair = idMatch ? Number(idMatch[1]) : state.lastFound;
    const results = forRepair !== undefined ? state.found?.[forRepair] : undefined;
    const pick = results?.[Number(who) - 1];
    if (!pick || forRepair === undefined) return reply(`There's no result ${who} to book. ${usage}`);
    repair = state.repairs.find((r) => r.id === forRepair && OPEN.includes(r.status));
    vendor = state.vendors.find((v) => same(v.phone, pick.phone));
    if (!vendor && repair) {
      vendor = {
        code: codeFor(state, pick.name),
        name: pick.name,
        trade: pick.trade ?? "repair",
        town: townOf(unitOf(state, repair)),
        phone: pick.phone,
        textable: false,
      };
      state.vendors.push(vendor);
    }
  } else {
    vendor = state.vendors.find((v) => v.code === who.toUpperCase());
    if (!vendor) return reply(`I don't know ${who || "who that is"}. ${usage}`);
    repair = pickRepair(state, idMatch ? Number(idMatch[1]) : NaN);
  }
  if (!repair) return reply("Which repair? Add its number, e.g. BOOKED 1 TOMORROW 8AM #3.");
  if (!vendor) return reply(usage);

  const slot = parseVisitTime(timeWords.join(" "), now);
  if (!slot) return reply(`What time did you book? ${usage}`);

  const unit = unitOf(state, repair);
  return [
    ...offerToTenant(state, repair, vendor, slot),
    ...toLandlords(
      state,
      `Booked ${vendor.name} for ${placeOf(state, repair)}, ${formatSlot(slot.toISOString())}. Checking with ${unit.tenant.name}. (Saved as ${vendor.code}; I won't text them.)`,
    ),
  ];
}

function describe(state: State, r: Repair): string {
  const unit = unitOf(state, r);
  const who = vendorOf(state, r)?.name;
  const where = `${placeOf(state, r)}: "${r.text}"${r.findings ? ` (${r.findings})` : ""}`;
  switch (r.status) {
    case "new":
      return r.suggested
        ? r.suggested === SUGGEST_SEARCH ? `${where} - waiting on your YES to search for someone` : `${where} - suggested ${state.vendors.find((v) => v.code === r.suggested)?.name}, waiting on your YES`
        : `${where} - nobody booked yet`;
    case "asking-vendor":
      return r.question ? `${where} - ${who} asked the tenant something, waiting on their answer` : `${where} - waiting on ${who}`;
    case "asking-tenant":
      return `${where} - ${who} offered ${r.offers?.length ? formatOffers(r.offers) : formatSlot(r.slot!)}, waiting on tenant`;
    case "confirmed":
      return `${where} - ${who}, ${formatSlot(r.slot!)}`;
    default:
      return `${where} - ${r.status}`;
  }
}

/* ------------------------------- time ------------------------------- */

/**
 * Call as the clock moves. Sends the day-before reminders, asks the
 * landlord whether it got fixed a few hours after the visit, and sends
 * the rent reminders (rent.ts).
 */
export function tick(state: State, now: Date): Outbound[] {
  const out: Outbound[] = [];
  // Automatic texts wait for daytime; everything here is retried each tick.
  if (isQuietHour(now)) return out;
  // What waited overnight, first.
  if (state.held?.length) {
    out.push(...state.held);
    delete state.held;
  }
  for (const r of state.repairs) {
    if (r.status !== "confirmed" || !r.slot) continue;
    const at = new Date(r.slot).getTime();
    const unit = unitOf(state, r);
    const vendor = vendorOf(state, r);
    const when = formatSlot(r.slot);

    if (!r.reminded && at - now.getTime() <= 24 * HOUR && at > now.getTime()) {
      r.reminded = true;
      out.push({ to: unit.tenant.phone, body: `Reminder: ${vendor?.name ?? "the repair person"} is coming ${when}.` });
      if (vendor && vendor.textable !== false) {
        out.push({ to: vendor.phone, body: `Reminder: ${when} at ${unit.address}.` });
      }
    }
    if (!r.checkedBack && now.getTime() - at >= 4 * HOUR) {
      r.checkedBack = true;
      out.push(...toLandlords(state, `Did ${vendor?.name ?? "the repair person"} fix ${placeOf(state, r)}? Reply DONE ${r.id} if so.`));
    }
  }
  for (const r of state.repairs) {
    const tr = r.troubleshoot;
    if (r.status !== "new" || tr?.status !== "active") continue;
    const quiet = now.getTime() - new Date(tr.lastAt).getTime();
    if (quiet >= (r.urgent ? 45 * MINUTE : 3 * HOUR)) out.push(...handOff(state, r, `${unitOf(state, r).tenant.name} stopped replying partway through`));
  }
  out.push(...introduce(state, now));
  out.push(...tickRent(state, now));
  out.push(...tickUpkeep(state, now));
  return out;
}
