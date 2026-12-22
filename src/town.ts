/**
 * Which town a home is in, and taking it back. The line once read "what's
 * taking the search so long" as a town, and nothing could undo it. So every
 * change is remembered, UNDO reverses the last one (and drops a search that
 * was using it), and TOWN sets the right one. Pure, like the engine.
 */
import { isTown, placeOfAddress, readPlace } from "./address.js";
import type { State, Unit } from "./types.js";

const HOUR = 60 * 60_000;
const label = (p: { town?: string; state?: string }) => [p.town, p.state].filter(Boolean).join(", ");
const street = (u: Unit) => u.address.split(",")[0]!.trim();
const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Saves a home's town and remembers what it was. */
export function setTown(state: State, unit: Unit, place: { town: string; state?: string }, now: Date, search?: { repairId: number; trade: string }): void {
  if (unit.town === place.town && unit.state === (place.state ?? unit.state)) return;
  // A town saved before the check existed can be nonsense: never go back to that.
  const was = unit.town && isTown(unit.town) ? { town: unit.town, ...(unit.state ? { state: unit.state } : {}) } : undefined;
  state.townChange = { unitId: unit.id, at: now.toISOString(), ...(was ? { was } : {}), ...(search ? { search } : {}) };
  delete unit.state;
  Object.assign(unit, place);
}

/** "wrong town", "undo that", "4 Trails End is in Hamden, CT" -> UNDO or TOWN. Null when it isn't about that. */
export function townWords(state: State, body: string): string | null {
  const text = body.trim().replace(/[’‘]/g, "'");
  if (/^(?:(?:no|wait|bro|hey|please|can you)[\s,]+)*undo(?:\s+(?:that|it|this|the town|please))*[.!?]*$/i.test(text)) return "UNDO";
  const wrong = text.match(/^(?:(?:no|wait|bro|hey)[\s,]+)*(?:(?:that'?s|thats|it'?s|its|that is)\s+)?(?:the\s+)?(?:wrong town|not (?:the right |a |the )?town)\b[\s,.!:;-]*(.*)$/i);
  if (wrong) {
    const said = wrong[1]!.replace(/^(?:it'?s|its)\s+/i, "").replace(/^(?:in|near)\s+/i, "").replace(/[.!]+$/, "");
    return said && readPlace(said).town ? `TOWN ${said}` : "UNDO";
  }
  const is = text.match(/^(.+?)\s+is\s+in\s+(.+?)[.!]*$/i);
  const unit = is && state.units.find((u) => words(is[1]!) === words(street(u)) || words(is[1]!) === words(u.address));
  return unit && readPlace(is![2]!).town ? `TOWN ${is![2]} FOR ${street(unit)}` : null;
}

/** Stops waiting on a search near the wrong town: its results are dropped when they come. */
function dropSearch(state: State, unit: Unit): { repairId: number; trade: string } | undefined {
  const s = state.searching;
  if (!s || state.repairs.find((r) => r.id === s.repairId)?.unitId !== unit.id) return undefined;
  s.dropped = true;
  delete state.searching;
  return { repairId: s.repairId, trade: s.trade };
}

/** UNDO and TOWN. `find` is a search to run now that the town is right. */
export function townCommand(state: State, from: string, text: string, now: Date): { reply: string } | { find: string } | null {
  const word = text.trim().match(/^(UNDO|TOWN)\b/i)?.[1]?.toUpperCase();
  if (!word) return null;
  const change = state.townChange && now.getTime() - new Date(state.townChange.at).getTime() < 24 * HOUR ? state.townChange : undefined;
  const changed = state.units.find((u) => u.id === change?.unitId) ?? state.units.find((u) => u.town && !isTown(u.town));
  const stillNew = (s?: { repairId: number; trade: string }) => (s && state.repairs.some((r) => r.id === s.repairId && r.status === "new") ? s : undefined);
  const key = from.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  const forget = (id: number) => {
    if (state.found) delete state.found[id]; // names near the wrong town
    if (state.lastFound === id) delete state.lastFound;
    for (const [k, b] of Object.entries(state.pendingBook ?? {})) if (b.repairId === id) delete state.pendingBook![k];
  };

  if (word === "UNDO") {
    if (!changed) return { reply: "There's no town to undo. If something else is wrong, tell me what and I'll help you fix it." };
    const search = stillNew(dropSearch(state, changed) ?? change?.search);
    delete state.townChange;
    delete changed.town;
    delete changed.state;
    if (search) forget(search.repairId);
    if (change?.was) {
      Object.assign(changed, change.was);
      return { reply: `Undone. ${street(changed)} is back to ${label(change.was)}.${search ? ` To search there, text: find ${search.trade} ${search.repairId}` : ""}` };
    }
    if (placeOfAddress(changed.address).town) return { reply: `Undone. ${changed.address} is what I have now.` };
    state.pendingTown = { ...state.pendingTown, [key]: search ?? { unitId: changed.id } };
    return { reply: `Undone, sorry about that. What town is ${street(changed)} in? (Like: Hamden, CT)${search ? ` Then I'll look for ${search.trade} there.` : ""}` };
  }

  const m = text.trim().match(/^TOWN\b[\s:]*(?:is\s+)?(?:in\s+)?(.*?)(?:\s+FOR\s+(.+))?$/i)!;
  const place = readPlace(m[1]!.replace(/[.!]+$/, ""));
  if (!place.town) return { reply: "Which town? Text it like: town Hamden, CT" };
  const at = m[2] ? words(m[2]) : "";
  const asked = state.pendingTown?.[key];
  const askedFor = asked && ("unitId" in asked ? asked.unitId : state.repairs.find((r) => r.id === asked.repairId)?.unitId);
  const unit = at
    ? state.units.find((u) => words(u.address).startsWith(at))
    : (state.units.find((u) => u.id === askedFor) ?? changed ?? (state.units.length === 1 ? state.units[0] : undefined));
  if (!unit) return { reply: `Which home is in ${label(place)}? Text it like: town ${m[1]} for ${street(state.units[0] ?? { address: "4 Main St" } as Unit)}` };
  const search = stillNew(dropSearch(state, unit) ?? (asked && "trade" in asked ? asked : undefined) ?? (unit.id === change?.unitId ? change.search : undefined));
  if (state.pendingTown) delete state.pendingTown[key];
  setTown(state, unit, place, now, search);
  if (!search) return { reply: `Got it, ${street(unit)} is in ${label(place)}.` };
  forget(search.repairId);
  return { find: `FIND ${search.trade} #${search.repairId}` };
}
