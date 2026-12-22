/**
 * How loudly a landlord hears something. No text can get past Do Not
 * Disturb: the phone's owner decides that. A call can: iPhones let through a
 * second call from the same number within three minutes. So for landlords who
 * asked for it (CALLS ON):
 *
 *   emergency  gas, smoke, sparks: a text, and a call right away
 *   urgent     no heat, a leak: a text, and a call if no landlord answers in 15 minutes
 *   the rest   a text, which waits until 8am if it's night and they aren't up texting
 *
 * Only landlords who said yes are ever called: an automated voice call to a
 * cell phone needs the person's agreement. Pure: the caller places the calls.
 */
import { digits } from "./engine.js";
import { isOptedOut, isQuietHour } from "./compliance.js";
import type { Outbound, Repair, State, Unit } from "./types.js";

export type Level = "emergency" | "urgent";
export type Alert = { repairId: number; level: Level; say: string; at: string; calls: number; lastCall?: string };

const MIN = 60_000;
/** When each call is due after the report. The first two are under three minutes apart, so the second gets through. */
const CALL_AT: Record<Level, number[]> = { emergency: [0, 1.5 * MIN, 12 * MIN, 13.5 * MIN], urgent: [15 * MIN, 16.5 * MIN] };
/** A call left waiting this long (the computer slept) is old news. */
const TOO_LATE = 2 * 60 * MIN;
const AWAKE = 60 * MIN;

/** How an address is read out: "4 Trails End, Apt 2, Hamden, CT" -> "4 Trails End, Apartment 2, Hamden". */
function aloud(address: string): string {
  const words: Record<string, string> = { st: "Street", ave: "Avenue", rd: "Road", dr: "Drive", ln: "Lane", blvd: "Boulevard", ct: "Court", pl: "Place", apt: "Apartment", ste: "Suite", fl: "Floor" };
  return address
    .split(",")
    .map((p) => p.trim())
    .filter((p, n) => p && !(n > 0 && /^(?:[A-Z]{2}|\d{5})(?:\s+\d{5})?$/.test(p)))
    .map((p) => p.replace(/\b([A-Za-z]+)\b\.?/g, (w, k: string) => words[k.toLowerCase()] ?? w).replace(/#\s*/, "Unit "))
    .join(", ");
}

/** What it could be, said plainly. From the tenant's own words, by code. */
function couldBe(said: string): string {
  if (/\bcarbon monoxide|\bco (?:alarm|detector)/i.test(said)) return " That could be carbon monoxide.";
  if (/\bgas+\b/i.test(said)) return " That could be a gas leak.";
  if (/\b(?:spark\w*|shock\w*|electrocut\w*|outlet|wires?|breaker|panel)\b/i.test(said)) return " That could be an electrical danger.";
  if (/\b(?:smok\w*|fire|flames?|burn\w*)\b/i.test(said)) return " That could be a fire.";
  return "";
}

/** What the call says: who, where and their exact words come first, in case the landlord hangs up early. */
export function callScript(unit: Unit, level: Level, said: string): string {
  const quote = `"${said.replace(/["\s]+/g, " ").trim().slice(0, 200)}"`;
  const name = unit.tenant.name;
  return level === "emergency"
    ? `This is Landlord Line, with an emergency. ${name}, at ${aloud(unit.address)}, texted: ${quote}.${couldBe(said)} I told ${name} to get somewhere safe and call 911. Please call ${name} right now.`
    : `This is Landlord Line, about an urgent repair. ${name}, at ${aloud(unit.address)}, texted: ${quote}. Nobody has answered yet. The details are in your texts.`;
}

/** Marks a repair as one to call about until a landlord answers. */
export function raiseAlert(state: State, repair: Repair, unit: Unit, level: Level, said: string, now: Date): void {
  const say = callScript(unit, level, said);
  const had = state.alerts?.find((a) => a.repairId === repair.id);
  if (had && (had.level === "emergency" || had.level === level)) {
    if (had.level === level) had.say = say; // the newest thing they said is what the next call says
    return;
  }
  state.alerts = [...(state.alerts ?? []).filter((a) => a !== had), { repairId: repair.id, level, say, at: now.toISOString(), calls: 0 }];
}

/** Any text from a landlord means they've seen it: the calls stop. */
export function landlordAnswered(state: State, from: string, now: Date): void {
  if (!state.landlords.some((l) => digits(l.phone) === digits(from))) return;
  delete state.alerts;
  state.awake = { ...state.awake, [digits(from)]: now.toISOString() };
}

/** The calls to place now. Call often: each is counted as it's returned. */
export function dueCalls(state: State, now: Date): { to: string; say: string; again: boolean }[] {
  const calls: { to: string; say: string; again: boolean }[] = [];
  const who = state.landlords.filter((l) => state.callMe?.includes(digits(l.phone)) && !isOptedOut(state, l.phone));
  state.alerts = state.alerts?.filter((a) => {
    const open = state.repairs.some((r) => r.id === a.repairId && ["new", "asking-vendor", "asking-tenant"].includes(r.status));
    return open && who.length > 0 && a.calls < CALL_AT[a.level].length && now.getTime() - new Date(a.at).getTime() < TOO_LATE;
  });
  for (const a of state.alerts ?? []) {
    const since = now.getTime() - new Date(a.at).getTime();
    if (since < CALL_AT[a.level][a.calls]!) continue;
    if (a.lastCall && now.getTime() - new Date(a.lastCall).getTime() < MIN) continue; // still ringing
    a.calls++;
    a.lastCall = now.toISOString();
    calls.push(...who.map((l) => ({ to: l.phone, say: a.say, again: a.calls % 2 === 0 })));
  }
  if (!state.alerts?.length) delete state.alerts;
  return calls;
}

/** Whether a text can wait for morning: nothing urgent, it's night, and they aren't up texting. */
export function holdForMorning(state: State, o: Outbound, now: Date): boolean {
  const d = digits(o.to);
  if (o.level || !isQuietHour(now) || !state.callMe?.includes(d)) return false;
  const up = state.awake?.[d];
  return !up || now.getTime() - new Date(up).getTime() > AWAKE;
}

const HOW = "To let them through Do Not Disturb, save this number as a contact. On iPhone: open the contact, tap Edit, tap Ringtone, and turn on Emergency Bypass.";
/** CALLS ON / CALLS OFF. */
export function callsCommand(state: State, phone: string, arg: string | undefined): string {
  const d = digits(phone);
  const on = state.callMe?.includes(d) ?? false;
  const want = arg?.toUpperCase().replace(/[^A-Z]/g, "");
  if (want === "OFF") {
    state.callMe = (state.callMe ?? []).filter((p) => p !== d);
    return "OK, no calls. You'll get everything by text, day or night. CALLS ON turns them back on.";
  }
  if (want !== "ON") return on ? "Emergency calls are on. CALLS OFF turns them off." : "Emergency calls are off. Reply CALLS ON and I'll call you for gas, smoke or sparks, and for urgent repairs nobody answers in 15 minutes.";
  state.callMe = [...new Set([...(state.callMe ?? []), d])];
  return `OK, I'll call you right away for gas, smoke or sparks, and for urgent repairs nobody answers in 15 minutes. Press 1 on the call or text OK to stop them (not STOP: that turns off everything). Everything else at night waits until 8am. ${HOW} CALLS OFF turns this off.`;
}
