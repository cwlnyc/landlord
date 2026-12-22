/**
 * Talking like a person. The commands are what the code acts on, not
 * something anyone has to know: a landlord's text that isn't plainly one goes
 * to the AI, which either picks the command it means or just answers. The AI
 * never does anything itself, so an answer can't change what's on the line.
 */
import { LANDLORD_COMMANDS, describeForTenant, digits, landlordFacts, readsUrgency } from "./engine.js";
import { phonesIn } from "./phones.js";
import type { State } from "./types.js";

export type TalkRequest = { role: "landlord" | "tenant"; context: string; text: string; now: Date };
export type LandlordTalk = { command: string | null; reply: string | null };
/** repair: it's a report or details, carry on as usual. pass: only the landlord can answer. */
export type TenantTalk = { kind: "repair" | "answer" | "pass"; reply: string | null };

/** "how do I...", "when is John coming", anything with a question mark. */
export const asksSomething = (text: string) =>
  /\?\s*$|\?\s+\S/.test(text) || /^(?:(?:hey|hi|hello|so|ok|okay|and|but|wait|um|yo|bro)[\s,]+)*(?:how|what|whats|what's|when|where|why|who|whos|who's|which|can|could|do|does|did|is|are|am|will|would|should|explain|tell me|help me)\b/i.test(text);

/** Whether a landlord's text is already exactly a command, so there's nothing for the AI to read. */
export function isPlainCommand(text: string): boolean {
  const t = text.trim();
  if (/^BEGIN:VCARD/i.test(t)) return true;
  if (readsUrgency(t)) return true;
  const [first = "", ...rest] = t.split(/\s+/);
  const word = first.toUpperCase().replace(/[^A-Z]/g, "");
  if (!LANDLORD_COMMANDS.includes(word)) return false;
  if (t.includes("?")) return false;
  const ids = rest.every((w) => /^#?\d+[,.!]?$/.test(w));
  switch (word) {
    case "ADD":
      return phonesIn(t).length > 0;
    case "SEND":
      return /^\S+ \S+(?: #?\d+)?(?: instead)?[.!]?$/i.test(t);
    case "UNDO":
      return rest.length === 0;
    case "TOWN":
      return rest.length > 0 && rest.length <= 10;
    case "CALLS":
      return rest.length <= 1;
    case "LIST": case "STATUS": case "TENANTS": case "HELP": case "DONE": case "DROP": case "CANCEL":
      return ids;
    case "TELL": case "ASK":
      return rest.length > 1 && !/^(?:him|her|them|the|my|me|everyone|everybody|all)$/i.test(rest[0]!);
    case "REMOVE":
      return rest.length > 0 && rest.length <= 2;
    case "FIND":
      return rest.length > 0 && rest.length <= 7 && !/^(?:out|me|my|someone|somebody|a|an|the|where|how)$/i.test(rest[0]!);
    case "BOOKED": case "PAID": case "RENT": case "UPKEEP":
      return rest.length <= 7;
    default: // the yes and no words
      return ids || (rest.length === 1 && /^(?:please|pls)[.!]?$/i.test(rest[0]!));
  }
}

/** What the line can do and exactly how, for answering "how do I...". Keep it true: the AI only knows what's here. */
export const GUIDE = `How Landlord Line works, and how to do things. Landlords can text in ordinary words; the line works out what they mean.

ADD A REPAIR PERSON: share their contact with this number. On iPhone: open Contacts (or the Phone app), tap the person, tap Share Contact, choose Messages, and send it to this number. On Android: open Contacts, tap the person, tap Share, choose Messages, and send it here. If the contact's name doesn't say what they do, the line asks. Or without a contact card, text: add John, plumber, 203-555-0302 (their real name, trade and number). Repair people are only texted about jobs.
ADD A TENANT: text add, then their name, number and address with the town, like: add Maria 203-555-0201 12 Oak St, Naugatuck, Unit 1. The line asks if they agreed to get texts, which the law requires, and adds them after a YES.
ADD MANY PEOPLE: send several contact cards, a photo of a list or lease, or type one person per line. The line lists who it read and asks before adding anyone.
ADD ANOTHER LANDLORD: add landlord, their name and number. They get every update too.
SEE WHO'S ON THE LINE: ask for the tenants list. REMOVE SOMEONE: remove and their first name.
CHANGE SOMEONE'S NUMBER: remove them, then add them again with the new number. A repair person's contact can just be shared again under the new number, then remove the old one.
WHEN A TENANT REPORTS A REPAIR: tenants just text the problem to this number. The line tells the landlord right away, then works on it with the tenant: simple safe checks for common things (heat, power, hot water, drains, toilets, appliances, smoke detectors), or a few questions for anything else. If it's fixed, the landlord hears that and nobody needs to come. If not, the landlord gets what was found, what it most likely is, and who to send, and the repair person gets those details too. After a yes it texts the repair person, gets a time, checks the tenant will be home, confirms with everyone, reminds them the day before, and asks afterwards if it got fixed.
PICK SOMEONE ELSE: say who to send instead. FIND SOMEONE NEW: ask it to find a plumber (or any trade), with a town if needed, while a repair is open. It lists up to 3 to call; the line never texts them. After calling, say which one and when, like: booked 1 tomorrow 9am.
FIX A WRONG TOWN: text undo to take back the last town the line saved (it also drops a search near it), or text the right one, like: town Hamden, CT. With several homes, add which: town Hamden, CT for 4 Main St. Undo only works for towns, and a text that was sent can't be unsent.
CLOSE A REPAIR: say it's done, or to drop it, with the repair's number if there are several. Dropping one tells a booked repair person not to come. Never text only the word stop or cancel: phone carriers treat that as turning off all texts.
RENT: set it with rent, first name, amount and due day, like: rent Maria 1450 due 1. The line reminds the tenant and tracks it. Say when it's paid, or forward the bank's payment alert. It never collects or moves money.
SEND SOMEONE A MESSAGE: say tell or ask, their first name and the message, like: tell Maria I'll stop by at 5. Their answer comes back to the landlords. This also works in the middle of a repair, like: ask Maria if the thermostat screen is on.
EMERGENCIES AND DO NOT DISTURB: texts that matter start with EMERGENCY (gas, smoke, sparks) or URGENT (no heat, leaks). No text can get past Do Not Disturb by itself, but calls can: say calls on, and the line phones the landlord right away for an emergency, and for an urgent repair nobody answers in 15 minutes. It calls twice within 3 minutes because iPhones let a repeated call through (Settings, Focus, Do Not Disturb, People, Allow Repeated Calls). To be sure, save this number as a contact, tap Edit, tap Ringtone and turn on Emergency Bypass; the same switch under Text Tone lets its texts through too. On Android, star the contact and allow starred contacts in Do Not Disturb. Pressing 1 on the call or texting OK stops the calls (never STOP, which turns off all texts). With calls on, everything else at night waits until 8am. Calls off turns it off.
LANGUAGES: say Maria speaks Spanish and the line translates both ways.
UPKEEP: ask about upkeep for reminders such as furnace service, smoke detectors and gutters.
TEXTS STOPPED: anyone can text STOP to get no more texts and START to come back. Automatic texts wait between 9pm and 8am.
NOT POSSIBLE YET: two tenants in one home, answering phone calls, collecting rent, moving a confirmed visit (text the person directly for these).`;

/** Everything the landlord may ask about, plus the last few things said. */
export function landlordContext(state: State, from: string): string {
  return `${landlordFacts(state, from)}\n\n${recent(state, from)}`;
}

/** Only this tenant's own home and repairs: nobody else's names, numbers or homes. */
export function tenantContext(state: State, from: string): string {
  const unit = state.units.find((u) => digits(u.tenant.phone) === digits(from))!;
  return [`The tenant is ${unit.tenant.name}, at ${unit.address}. Landlord: ${state.landlords.map((l) => l.name).join(" and ")}.`, "Their open repairs:", describeForTenant(state, unit), "", recent(state, from)].join("\n");
}

function recent(state: State, from: string): string {
  const key = digits(from);
  const said = (state.chat?.[key] ?? []).map((m) => `${m.who === "them" ? "They said" : "The line said"}: "${m.text}"`);
  const last = state.lastSent?.[key];
  if (last && !said.at(-1)?.includes(last)) said.push(`The last text the line sent them, which they may be answering: "${last}"`);
  return said.length ? `Earlier in this conversation:\n${said.join("\n")}` : "Nothing said yet.";
}

/** Keeps the last few turns, so "and what about tenants?" makes sense. */
export function remember(state: State, from: string, said: string, reply: string): void {
  const key = digits(from);
  const turns = [...(state.chat?.[key] ?? []), { who: "them" as const, text: said.slice(0, 300) }, { who: "line" as const, text: reply.slice(0, 600) }];
  state.chat = { ...state.chat, [key]: turns.slice(-8) };
}

/** An answer fit to send: short, and with no phone number the AI made up. */
export function safeReply(reply: string | null, context: string): string | null {
  const text = reply?.trim().replace(/\n{3,}/g, "\n\n");
  if (!text || text.length > 900) return null;
  const known = `${GUIDE} ${context}`.replace(/\D/g, "");
  return phonesIn(text).every((p) => known.includes(digits(p))) ? text : null;
}
