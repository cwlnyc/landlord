import { holdForMorning } from "./alerts.js";
import { digits } from "./engine.js";
import type { Outbound, State } from "./types.js";

/**
 * The texting rules that keep the line on the right side of the law
 * (the TCPA and carrier rules), in one place, applied to every text the
 * simulator and the live line send:
 *
 * - STOP works: whoever texts STOP (or UNSUBSCRIBE, CANCEL, END, QUIT,
 *   STOPALL) gets nothing more until they text START. The landlord is told,
 *   so they know to reach that person another way.
 * - The first text to anyone says who it's from, what it's for, and how to
 *   stop, then is recorded so it's never repeated.
 * - Automatic texts (reminders, check-backs) never go out at night; they
 *   wait until 8am. Replies to someone who just texted go out right away.
 *
 * Carriers treat those keywords as exact, whole-message words, so "cancel 3"
 * is a command and "cancel" alone is an opt-out.
 */

export const OPT_OUT = /^(stop|stopall|unsubscribe|cancel|end|quit|revoke|optout|opt out)$/i;
/**
 * Asking to stop in ordinary words. The FCC lets people opt out any
 * reasonable way, not just with STOP. "yes": plainly that. "maybe": mentions
 * stopping texts but could mean less ("don't text me before 9"), so the AI
 * reads it; with no AI it counts as a yes, since texting on is the worse mistake.
 */
export function asksToStop(text: string): "yes" | "maybe" | "no" {
  const t = text.toLowerCase().replace(/[’`]/g, "'").trim();
  if (/^(?:(?:please|pls|plz|just|ok|okay|no|hey|hi|sorry|yo)[\s,.!]+)*stop(?:[\s,.!]+(?:it|this|now|please|pls|plz|already|thanks|thank you))*[\s.!]*$/.test(t)) return "yes";
  const ACT = "(?:text|messag|contact|spam|bother|writ)(?:e|es|ing|ting|ming)?";
  const END = "(?:\\s+(?:any ?more|again|ever|please|pls|thanks|thank you|from now on|at all|now|already))*\\s*(?:[.!,;\\n]|$)";
  const TO_ME = "(?:\\s+(?:me|us|this (?:number|phone)|my (?:number|phone|cell)))";
  const plain = [
    `\\b(?:stop|quit)\\s+${ACT}${TO_ME}${END}`,
    `\\b(?:stop|quit)\\s+(?:sending|with)\\s+(?:me\\s+)?(?:all\\s+)?(?:these|the|this|your|any|more)?\\s*(?:texts?|messages?|msgs?)${END}`,
    `\\b(?:do not|don't|dont|never)\\s+(?:ever\\s+)?${ACT}${TO_ME}${END}`,
    `\\b(?:don't|dont|do not)\\s+want\\s+(?:to (?:get|receive) )?(?:any\\s+)?(?:more\\s+)?(?:these |your |the )?(?:texts?|messages?)(?: from (?:you|this))?${END}`,
    `\\bno more\\s+(?:texts?|messages?)${END}`,
    `\\b(?:take|remove|delete)\\s+(?:me|my (?:number|phone))(?:\\s+(?:off|from|out))?(?:\\s+(?:of\\s+)?(?:this|the|your|these)?\\s*(?:(?:texting|text|message|contact|phone)\\s+)?(?:list|texts?|messages?|number|system|line|thing|this))?${END}`,
    `\\b(?:unsubscribe|opt)\\s+me(?:\\s+out)?\\b`,
    `\\b(?:i (?:want|would like|'d like) to|how do i|let me) (?:unsubscribe|opt out)\\b`,
    `\\bleave me alone\\b`,
    `\\blose my number\\b`,
  ];
  if (plain.some((p) => new RegExp(p).test(t))) return "yes";
  return new RegExp(`\\b(?:stop|quit|don't|dont|do not|no more|never|enough)\\b[^.!?]{0,30}\\b(?:${ACT}|texts|messages)\\b`).test(t) && /\b(?:me|us|my|texts|messages|texting|messaging)\b/.test(t) ? "maybe" : "no";
}

export const OPT_IN = /^(start|unstop|yes start)$/i;
export const HELP_WORDS = /^(help|info)$/i;

/** No automatic texts from 9pm to 8am, the window carriers and state laws expect. */
export const QUIET_START = 21;
export const QUIET_END = 8;
export const isQuietHour = (now: Date) => now.getHours() >= QUIET_START || now.getHours() < QUIET_END;

type Who = { name: string; role: "landlord" | "tenant" | "repair person"; about: string };

function whoIs(state: State, phone: string): Who | undefined {
  const d = digits(phone);
  const landlordName = state.landlords[0]?.name ?? "your landlord";
  const landlord = state.landlords.find((l) => digits(l.phone) === d);
  if (landlord) return { name: landlord.name, role: "landlord", about: "your rentals" };
  const unit = state.units.find((u) => digits(u.tenant.phone) === d);
  if (unit) return { name: unit.tenant.name, role: "tenant", about: `repairs and rent at ${unit.address}` };
  const vendor = state.vendors.find((v) => digits(v.phone) === d);
  if (vendor) return { name: vendor.name, role: "repair person", about: `repair jobs at ${landlordName}'s rentals` };
  return undefined;
}

export function isOptedOut(state: State, phone: string): boolean {
  return (state.optedOut ?? []).includes(digits(phone));
}

/** The first text anyone gets: who, why, how often, and how to stop. */
export function welcomeText(state: State, phone: string): string | null {
  const who = whoIs(state, phone);
  if (!who) return null;
  const landlordName = state.landlords[0]?.name ?? "your landlord";
  if (who.role === "landlord") {
    return `This is Landlord Line, your repair and rent line. Your tenants and repair people text this number; I'll keep you posted here. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out.`;
  }
  return `Hi ${who.name}, this is Landlord Line, ${landlordName}'s repair and rent line. You'll get texts here about ${who.about}. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out.`;
}

/**
 * Applies the rules to texts about to go out: drops anything to someone
 * who opted out, and puts the welcome text before anyone's first one.
 */
/** The registered brand name (Twilio A2P), as the texts say it. */
export const BRAND = "Landlord Line";

/** "I've told your landlord" has to be true. If every landlord turned texts off, say so instead: someone could be waiting on help that isn't coming. */
function noFalseComfort(state: State, o: Outbound): Outbound {
  if (whoIs(state, o.to)?.role === "landlord" || !state.landlords.every((l) => isOptedOut(state, l.phone))) return o;
  const body = o.body.replace(/I've (?:told your landlord|let your landlord know|passed it all to your landlord|passed it on)(?: this is urgent)?/g, "I can't reach your landlord by text, so please call them yourself");
  return body === o.body ? o : { ...o, body };
}

/** Whether they've texted with the line in the last few hours, so they know who this is. */
function inConversation(state: State, phone: string, now: Date): boolean {
  const last = state.lastTalk?.[digits(phone)];
  return !!last && now.getTime() - new Date(last).getTime() < 12 * 3_600_000;
}

export function prepareOutbound(state: State, out: Outbound[], now: Date): Outbound[] {
  const welcomed = new Set(state.welcomed ?? []);
  const ready: Outbound[] = [];
  const offers: Outbound[] = [];
  for (const raw of out) {
    const o = noFalseComfort(state, raw);
    const d = digits(o.to);
    if (isOptedOut(state, o.to)) {
      // Someone who opted out but just told us they smell gas still gets the safety step, and nothing else.
      if (o.safety) ready.push(noFalseComfort(state, o));
      continue;
    }
    if (holdForMorning(state, o, now)) {
      state.held = [...(state.held ?? []), o];
      continue;
    }
    if (!welcomed.has(d)) {
      const hello = welcomeText(state, o.to);
      if (hello) {
        ready.push({ to: o.to, body: hello });
        state.lastTalk = { ...state.lastTalk, [d]: now.toISOString() }; // it says who we are
      }
      welcomed.add(d);
      state.consent = {
        ...state.consent,
        [d]: state.consent?.[d] ?? { at: now.toISOString(), how: "added by the landlord, who agreed to tell them first; first text explained STOP" },
      };
    }
    // Carriers want the registered brand on texts that start a conversation. In the middle of one it's just noise.
    const talking = o.body.includes(BRAND) || inConversation(state, o.to, now);
    // A landlord sees at a glance which ones matter.
    const landlord = whoIs(state, o.to)?.role === "landlord";
    const branded = landlord ? (o.level ? { ...o, body: `${o.level.toUpperCase()}: ${o.body}` } : o) : talking ? o : { ...o, body: `${BRAND}: ${o.body}` };
    ready.push(branded);
    state.lastTalk = { ...state.lastTalk, [d]: now.toISOString() };
    // Once, and as its own text, so YES still plainly answers "Send Sam?".
    if (landlord && o.level && !state.callMe?.length && !state.callsOffered) {
      offers.push({ to: o.to, body: "By the way, want me to phone you for ones like this, so you hear it even on Do Not Disturb? Reply CALLS ON." });
    }
    state.lastSent = { ...state.lastSent, [d]: branded.body };
  }
  if (offers.length) state.callsOffered = true;
  state.welcomed = [...welcomed];
  return [...ready, ...offers];
}

/** Takes someone off the line. `sayIt`: whether the one confirmation the rules allow is ours to send (Twilio sends it for STOP itself). */
export function optOut(state: State, from: string, said: string, now: Date, sayIt: boolean): Outbound[] {
  const d = digits(from);
  const who = whoIs(state, from);
  const word = OPT_OUT.test(said.trim());
  const quote = said.trim().slice(0, 200);
  state.optedOut = [...new Set([...(state.optedOut ?? []), d])];
  state.consent = { ...state.consent, [d]: { at: now.toISOString(), how: word ? `opted out by texting ${quote.toUpperCase()}` : `opted out in their own words: "${quote}"` } };
  const out: Outbound[] = [];
  if (sayIt) {
    out.push({
      to: from,
      body: word
        ? "You have successfully been unsubscribed. You will not receive any more messages from this number. Reply START to resubscribe."
        : `${BRAND}: OK, you're unsubscribed and won't get any more texts from this number. For repairs, reach your landlord directly. Reply START to come back.`,
    });
  }
  if (who && who.role !== "landlord") {
    const told = word ? `texted ${quote.toUpperCase()}` : `asked to stop getting texts ("${quote}")`;
    const body = `${who.name} (${who.role}) ${told}: the line won't text them anymore. Reach them directly; they can text START to come back.`;
    out.push(...state.landlords.filter((l) => digits(l.phone) !== d && !isOptedOut(state, l.phone)).map((l) => ({ to: l.phone, body })));
  }
  return out;
}

/**
 * STOP / START / HELP from anyone. Returns null for any other text.
 * `carrierReplies`: on the live line Twilio itself answers these words, so
 * the line only records them; the simulator answers the way Twilio would.
 */
export function handleKeyword(
  state: State,
  from: string,
  text: string,
  now: Date,
  carrierReplies: boolean,
): Outbound[] | null {
  const word = text.trim();
  const d = digits(from);
  const who = whoIs(state, from);
  const toLandlords = (body: string) =>
    state.landlords.filter((l) => digits(l.phone) !== d && !isOptedOut(state, l.phone)).map((l) => ({ to: l.phone, body }));

  if (OPT_OUT.test(word)) return optOut(state, from, word, now, !carrierReplies);
  if (OPT_IN.test(word)) {
    state.optedOut = (state.optedOut ?? []).filter((p) => p !== d);
    state.consent = { ...state.consent, [d]: { at: now.toISOString(), how: `opted back in by texting ${word.toUpperCase()}` } };
    const out: Outbound[] = carrierReplies
      ? []
      : [{ to: from, body: "You have successfully been re-subscribed to messages from this number. Reply HELP for help. Reply STOP to unsubscribe." }];
    if (who && who.role !== "landlord") out.push(...toLandlords(`${who.name} (${who.role}) texted START: the line can text them again.`));
    return out;
  }
  if (HELP_WORDS.test(word) && who?.role !== "landlord") {
    // Landlords' HELP is the command list (the engine); everyone else gets this.
    if (carrierReplies) return [];
    const landlordName = state.landlords[0]?.name ?? "your landlord";
    return [
      {
        to: from,
        body: `Landlord Line, ${landlordName}'s repair and rent line. Text a problem with your home to report it, or reply to the texts you get. Msg frequency varies. Msg & data rates may apply. Reply STOP to opt out.`,
      },
    ];
  }
  return null;
}
