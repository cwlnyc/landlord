import type { Ai } from "./ai.js";
import { landlordAnswered } from "./alerts.js";
import { asksToStop, handleKeyword, optOut, prepareOutbound } from "./compliance.js";
import { townCommand, townWords } from "./town.js";
import { LANDLORD_COMMANDS, type TextHints, awaitingTroubleshoot, troubleshootStep, bookingFromReply, handleText, isNewRepair, needsHelp, planFind, awaitingOrActive, complainsAgain, plainlyUrgent, toSort, searchFromTown, searchFromYes, alreadySearching, townForHome, showFound, tenantAsks, digits, sameReply, usableReply, placeOf } from "./engine.js";
import { safetyTip } from "./intake.js";
import { tradeForProblem } from "./match.js";
import { lifeSafety } from "./troubleshoot.js";
import type { Photo } from "./troubleshoot.js";
import { bankAlert, notYetReply, paidFromReply, rentFromWords } from "./rent.js";
import { offerImport } from "./people.js";
import { phonesIn } from "./phones.js";
import type { InFile } from "./read-files.js";
import { readAll, readFile, readText } from "./read-files.js";
import { asksSomething, isPlainCommand, landlordContext, remember, safeReply, tenantContext } from "./talk.js";
import { languageFromWords, translateIn, translateOut } from "./translate.js";
import type { Outbound, State } from "./types.js";

/**
 * One incoming text, start to finish, with the slow outside work: the AI
 * rewrites a messy text into a fixed reply first (when it can), and FIND
 * runs a web search before the engine formats the results.
 *
 * `understoodAs` is what the AI turned the text into, so the simulator can
 * show it and you can see when it reads something wrong.
 */
export async function receive(
  state: State,
  from: string,
  body: string,
  now: Date,
  ai: Ai,
  /** True on the live line, where Twilio answers STOP/START/HELP itself. */
  carrierReplies = false,
  /**
   * Sends texts right away, before the rest is ready (the "looking now" note
   * before a slow search). Without it they go first in the returned list.
   */
  sendNow?: (out: Outbound[]) => Promise<void>,
  /** Photos or videos that came with the text (links), for a picture message. */
  media: string[] = [],
  /** Downloads whatever was attached: only used when a landlord sends a photo or file of people to add. */
  files?: () => Promise<InFile[]>,
  /** Runs a slow search off to the side and sends what it returns, so no other text waits for it. Without it the search finishes first. */
  later?: (job: () => Promise<Outbound[]>) => void,
): Promise<{ out: Outbound[]; understoodAs?: string }> {
  landlordAnswered(state, from, now);
  state.lastTalk = { ...state.lastTalk, [digits(from)]: now.toISOString() };
  const keyword = handleKeyword(state, from, body, now, carrierReplies);
  const toSenderFirst = (keyword: Outbound[]) => {
    // The STOP/START confirmation always reaches the sender, with no welcome
    // in front (and counts as their welcome). Notices to others follow the rules.
    const d = digits(from);
    state.welcomed = [...new Set([...(state.welcomed ?? []), d])];
    const toSender = keyword.filter((o) => digits(o.to) === d);
    const others = keyword.filter((o) => digits(o.to) !== d);
    return { out: [...toSender, ...prepareOutbound(state, others, now)] };
  };
  if (keyword) return toSenderFirst(keyword);
  // In English for the engine; each reply goes back out in its reader's language.
  const heard = await translateIn(state, from, body, ai.translate);
  // "Please stop texting me" counts as STOP, in any language the line reads.
  const stop = asksToStop(heard.english);
  if (stop === "yes" || (stop === "maybe" && (await reallyStop(heard.english, ai)))) {
    return toSenderFirst(optOut(state, from, heard.english, now, true));
  }
  const quoted = heard.original
    ? { english: heard.english.trim(), original: heard.original.trim(), language: heard.language!, who: nameOf(state, from) }
    : undefined;
  const early: Outbound[] = [];
  const now_ = async (out: Outbound[]) => {
    const ready = await translateOut(state, prepareOutbound(state, out, now), ai.translate, quoted);
    if (sendNow) await sendNow(ready);
    else early.push(...ready);
  };
  const result = await respond(state, from, heard.english, now, ai, now_, media, files, later && ((job) => later(async () => translateOut(state, prepareOutbound(state, await job(), now), ai.translate))));
  const out = await translateOut(state, prepareOutbound(state, [...heard.notices, ...result.out], now), ai.translate, quoted);
  return { ...result, out: [...early, ...out] };
}

/** A landlord sending more than one person at once, in any form. Null when that isn't what this is. */
async function peopleSent(state: State, from: string, text: string, ai: Ai, sendNow: (out: Outbound[]) => Promise<void>, files?: () => Promise<InFile[]>): Promise<Outbound[] | null> {
  const reply = (body: string): Outbound[] => [{ to: from, body }];
  const typed = (text.match(/BEGIN:VCARD/gi)?.length ?? 0) > 1 || (!/^\s*BEGIN:VCARD/i.test(text) && phonesIn(text).length > 1);
  let sent: InFile[] = [];
  try {
    sent = files ? await files() : [];
  } catch (error) {
    console.error("couldn't download the attachment:", error);
    return reply("I couldn't open that attachment. Try sending it again.");
  }
  if (!typed && !sent.length) return null;
  const list = text.replace(/^\s*add\b[\s:]*(?:tenants?\b[\s:]*)?/i, "");
  const read = [...(typed ? [readText(list)] : []), ...sent.map(readFile)];
  if (read.some((r) => r.forAi && !("text" in r.forAi)) && ai.readPeople) await sendNow(reply("Reading that now. Give me a minute."));
  const { people, problems } = await readAll(read, ai.readPeople);
  // A photo with words and nobody in it: the words are the message.
  if (!people.length && text && !typed) return null;
  if (!people.length && problems.length) return reply(problems.join("\n"));
  return offerImport(state, from, people);
}

/** A tenant's pictures, for the AI to look at. One that won't load is no reason to stop helping. */
async function photosFrom(files: () => Promise<InFile[]>): Promise<Photo[]> {
  try {
    return (await files()).map((f) => readFile(f).forAi).filter((f): f is Photo => !!f && "data" in f && f.type !== "application/pdf").slice(0, 4);
  } catch (error) {
    console.error("couldn't load the photo:", error);
    return [];
  }
}

/** Unclear whether they want no more texts at all: the AI reads it, and if it can't, they're taken at their word. */
async function reallyStop(text: string, ai: Ai): Promise<boolean> {
  if (!ai.stops) return true;
  try {
    return await ai.stops(text);
  } catch (error) {
    console.error("stops failed:", error);
    return true;
  }
}

async function respond(
  state: State,
  from: string,
  body: string,
  now: Date,
  ai: Ai,
  sendNow: (out: Outbound[]) => Promise<void>,
  media: string[],
  files?: () => Promise<InFile[]>,
  later?: (job: () => Promise<Outbound[]>) => void,
): Promise<{ out: Outbound[]; understoodAs?: string }> {
  let text = body.trim();
  const isLandlord = state.landlords.some((l) => digits(l.phone) === digits(from));

  // Contacts, a photo of a list, or several people typed out: read them all and ask once.
  const people = isLandlord ? await peopleSent(state, from, text, ai, sendNow, files) : null;
  if (people) return { out: people };

  // The line just asked this landlord "what kind of repair person?": a reply
  // that isn't a command is the answer, never read some other way.
  const pending = state.pendingFind?.[digits(from)];
  if (pending !== undefined && !(ai.talk && asksSomething(text))) {
    const { [digits(from)]: _, ...rest } = state.pendingFind!;
    state.pendingFind = rest;
    const word = (text.split(/\s+/)[0] ?? "").toUpperCase().replace(/[^A-Z]/g, "");
    if (isLandlord && !LANDLORD_COMMANDS.includes(word)) text = `FIND ${text} #${pending}`;
  }
  let understoodAs: string | undefined;

  // "Maria speaks Spanish": from now on the line translates for her.
  const language = languageFromWords(state, from, text);
  if (language) return { out: [{ to: from, body: language }] };

  // Rent said plainly: "got it" after "let me know once it's in", or
  // "Kevin paid 600 cash" / "Maria's rent is 1450" any time.
  if (isLandlord) {
    const notYet = notYetReply(state, from, text);
    const paid = paidFromReply(state, from, text);
    if (state.pendingPaid?.[digits(from)]) {
      const { [digits(from)]: _, ...others } = state.pendingPaid;
      state.pendingPaid = others;
    }
    if (notYet) return { out: [{ to: from, body: notYet }] };
    // A forwarded bank alert ("KEVIN SMITH sent you $1,200.00 with Zelle").
    const alert = paid ? null : bankAlert(state, text);
    if (alert && "reply" in alert) return { out: [{ to: from, body: alert.reply }] };
    const plain = paid ?? (alert ? alert.command : rentFromWords(state, text));
    if (plain) text = plain;
  }

  // "wrong town", "undo that", "4 Trails End is in Hamden, CT".
  const aboutTown = isLandlord ? townWords(state, text) : null;
  if (aboutTown) text = aboutTown;

  // After a search list or a call-back, "1 tomorrow 8am" is a booking.
  const booking = bookingFromReply(state, from, text, now);
  if (state.pendingBook?.[digits(from)]) {
    const { [digits(from)]: _, ...others } = state.pendingBook;
    state.pendingBook = others;
  }
  if (booking) text = booking;

  // "Search for plumbers near Naugatuck?": a yes runs the search.
  const search = booking ? null : (searchFromTown(state, from, text) ?? searchFromYes(state, from, text));
  if (search) text = search;

  // A tenant with something open: is this more about it, a new problem, or "it's fine now"?
  // Plain words are read by the engine; the AI settles the rest.
  let resolved = false;
  let about: TextHints["about"];
  let chat = false;
  const open = isLandlord || !ai.sort ? [] : toSort(state, from, text, now);
  if (open.length) {
    try {
      const s = await ai.sort!({ text, open, lastSent: state.lastSent?.[digits(from)] });
      const id = open.find((r) => r.id === s?.id)?.id ?? (open.length === 1 ? open[0]!.id : undefined);
      if (s?.kind === "new") about = "new";
      else if (s) about = id;
      const talking = !!awaitingOrActive(state, from);
      // In the middle of working on it, "it works now" is an answer to that.
      resolved = s?.kind === "over" && !talking;
      // A complaint is never small talk: the landlord hears it.
      chat = s?.kind === "chat" && !talking && !complainsAgain(state, from, text);
    } catch (error) {
      console.error("sort failed:", error); // the engine's own rules decide
    }
  }

  // Danger from a landlord's own phone: the safety step, at once, never the AI's words.
  if (isLandlord && lifeSafety(text) && !isPlainCommand(text)) {
    return { out: [{ to: from, body: `${safetyTip(text) ?? "Get everyone somewhere safe, and call 911 if anyone could be hurt."} If this is about a tenant, call them right now and tell them the same.`, level: "emergency" }] };
  }

  const placed = isLandlord ? townForHome(state, from, text, now) : null;
  if (placed) return { out: [{ to: from, body: placed }] };

  // Anything that isn't plainly a command: the AI picks the one they mean, or just answers.
  if (isLandlord && ai.talk && text && !search && !booking && !isPlainCommand(text) && (!state.pendingContact || asksSomething(text))) {
    const context = landlordContext(state, from);
    try {
      const said = await ai.talk({ role: "landlord", context, text, now });
      const command = said.command?.trim();
      if (command && usableReply("landlord", command, now)) {
        remember(state, from, text, `(did: ${command})`);
        // "yeah go look": a YES to "Search for plumbers?" is a search, however it was put.
        text = searchFromYes(state, from, command) ?? command;
        understoodAs = command;
      } else {
        const reply = safeReply(said.reply, context);
        if (reply) {
          remember(state, from, text, reply);
          return { out: [{ to: from, body: reply }] };
        }
      }
    } catch (error) {
      console.error("talk failed:", error); // the fixed reader still gets it
    }
  }
  // A tenant asking something ("when is he coming?") isn't reporting a repair.
  if (!isLandlord && ai.tenantTalk && !resolved && about !== "new" && (chat || tenantAsks(state, from, text, now))) {
    const context = tenantContext(state, from);
    try {
      const said = await ai.tenantTalk({ role: "tenant", context, text, now });
      const reply = safeReply(said.reply, context);
      const unit = state.units.find((u) => digits(u.tenant.phone) === digits(from))!;
      if (said.kind === "answer" && reply) {
        remember(state, from, text, reply);
        return { out: [{ to: from, body: reply }] };
      }
      if (said.kind === "pass") {
        const body = "That's one for your landlord. I've passed it on, and they'll get back to you.";
        remember(state, from, text, body);
        return { out: [{ to: from, body }, ...state.landlords.map((l) => ({ to: l.phone, body: `${unit.tenant.name} (${unit.address}) asks: "${text}"\nI can't answer that one. Text or call them back at ${unit.tenant.phone}.` }))] };
      }
    } catch (error) {
      console.error("tenantTalk failed:", error);
    }
  }

  const help = understoodAs || resolved || search || booking || !text ? null : needsHelp(state, from, text, now);
  if (help && ai.understand) {
    try {
      const command = await ai.understand({ ...help, text, now, valid: (c) => usableReply(help.role, c, now), same: (a, b) => sameReply(help.role, a, b, now) });
      if (command) {
        text = command;
        understoodAs = command;
      }
    } catch (error) {
      // An AI outage must not drop the text: fall through to the fixed reader.
      console.error("understand failed:", error);
    }
  }

  const town = isLandlord ? townCommand(state, from, text, now) : null;
  if (town && "reply" in town) return { out: [{ to: from, body: town.reply }], understoodAs };
  if (town) text = town.find;
  // They've done something else since: "undo" would mean that, not an old town.
  else if (isLandlord && /^(?:done|drop|cancel|booked|paid|rent|add|remove|send)\b/i.test(text)) delete state.townChange;

  if (isLandlord && /^find\b/i.test(text)) {
    const plan = planFind(state, text, from, now);
    if ("reply" in plan) return { out: [{ to: from, body: plan.reply }], understoodAs };
    const going = alreadySearching(state, plan.repairId, now);
    if (going) return { out: [{ to: from, body: going }], understoodAs };
    // A web search takes a while; say so at once, or it looks broken.
    await sendNow([{ to: from, body: `Looking for ${plan.trade} near ${plan.town} for ${placeOf(state, plan.repairId)} now. This takes a minute or two.${state.townChange?.at === now.toISOString() ? " (Wrong town? Text UNDO.)" : ""}` }]);
    const started: NonNullable<State["searching"]> = { repairId: plan.repairId, trade: plan.trade, town: plan.town, at: now.toISOString() };
    state.searching = started;
    const run = async (): Promise<Outbound[]> => {
      try {
        const found = await ai.find(plan);
        return started.dropped ? [] : showFound(state, plan, found, !ai.live);
      } catch (error) {
        if (started.dropped) return [];
        console.error("find failed:", error);
        return [{ to: from, body: `The search for ${plan.trade} didn't work just now. Text me "find ${plan.trade}" to try again.` }];
      } finally {
        if (state.searching === started) delete state.searching;
      }
    };
    if (!later) return { out: await run(), understoodAs };
    later(run);
    return { out: [], understoodAs };
  }

  // A new repair: the AI judges whether it's urgent ("it's freezing in
  // here" is; "the heater makes a small noise" isn't), and picks the trade
  // when the words don't say ("half the apartment went dark").
  let hints: TextHints = { media };
  // What the words already settle doesn't wait: the landlord should hear "no heat" in seconds.
  const plain = lifeSafety(text) || (tradeForProblem(text) !== null && plainlyUrgent(text));
  if (plain) hints = { media, urgent: true };
  else if (!resolved && ai.triage && text && isNewRepair(state, from, text, about)) {
    try {
      const t = await ai.triage(text);
      if (t) hints = { media, trade: tradeForProblem(text) ? null : t.trade, urgent: t.urgent };
    } catch (error) {
      console.error("triage failed:", error);
    }
  }
  const out = handleText(state, from, text, now, { ...hints, resolved, ...(about !== undefined ? { about } : {}), canTroubleshoot: !!ai.troubleshoot });
  // Walking the tenant through a simple fix: the AI writes the next step. If it
  // fails, the step is null and the landlord is offered a repair person instead.
  const fixing = ai.troubleshoot ? awaitingTroubleshoot(state, from) : undefined;
  if (fixing) {
    // "Got it" and the landlord's alert go out now; the AI's part follows in a few seconds.
    if (out.length) await sendNow(out.splice(0));
    let step = null;
    try {
      const photos = media.length && files ? await photosFrom(files) : [];
      step = await ai.troubleshoot!({ name: fixing.name, problem: fixing.problem, topic: fixing.topic, turns: fixing.turns, before: fixing.before, ...(photos.length ? { photos } : {}) });
    } catch (error) {
      console.error("troubleshoot failed:", error);
    }
    out.push(...troubleshootStep(state, fixing.repairId, step, now));
  }
  return { out, understoodAs };
}

function nameOf(state: State, phone: string): string {
  const d = digits(phone);
  const person =
    state.landlords.find((l) => digits(l.phone) === d) ??
    state.units.find((u) => digits(u.tenant.phone) === d)?.tenant ??
    state.vendors.find((v) => digits(v.phone) === d);
  return person?.name.split(/\s+/)[0] ?? "They";
}
