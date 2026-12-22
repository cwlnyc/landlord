import { readFileSync } from "node:fs";
import type { Ai } from "./ai.js";
import { asksToStop } from "./compliance.js";
import { receive } from "./interpret.js";
import type { State } from "./types.js";

const MOM = "+1 203 555 0101";
const MARIA = "+1 203 555 0201";
const NOON = new Date(2026, 10, 10, 12, 0);
const fresh = (): State => JSON.parse(readFileSync(new URL("../data/example.json", import.meta.url), "utf8"));
const offline: Ai = { understand: null, live: false, find: async () => [] };

describe("asking to stop in ordinary words", () => {
  it.each([
    "please stop texting me", "Stop texting me!!", "stop messaging me please", "don't text me anymore", "dont text me", "Please don’t contact me again",
    "take me off this list", "remove me from this list", "unsubscribe me", "no more texts", "stop sending me messages", "please stop", "ok stop now please",
    "leave me alone", "I don't want these texts", "my sink is fine. stop texting me", "opt me out", "quit spamming me", "how do i unsubscribe",
  ])("yes: %s", (t) => expect(asksToStop(t)).toBe("yes"));
  it.each([
    "the toilet won't stop running", "how do I stop the water", "please stop the leak", "it stopped working", "can you text me when he's coming",
    "I don't have heat", "text me the time", "remove the old fridge", "take me off the 9am slot, 2pm works", "the alarm won't stop beeping", "please don't stop by before noon",
  ])("no: %s", (t) => expect(asksToStop(t)).toBe("no"));
  it.each(["don't text me before 9am", "stop texting me so late at night"])("maybe: %s", (t) => expect(asksToStop(t)).toBe("maybe"));
});

describe("what happens then", () => {
  it("they get one confirmation, the landlord hears it, and nothing goes to them after", async () => {
    const s = fresh();
    const { out } = await receive(s, MARIA, "please stop texting me", NOON, offline, true);
    const hers = out.filter((o) => o.to === MARIA);
    expect(hers).toHaveLength(1); // no welcome in front, and sent by us: Twilio only answers the word STOP
    expect(hers[0]!.body).toMatch(/you're unsubscribed.*START/);
    expect(out.filter((o) => o.to === MOM).at(-1)!.body).toMatch(/Maria \(tenant\) asked to stop getting texts \("please stop texting me"\)/);
    expect(s.repairs).toHaveLength(0);
    const later = await receive(s, MARIA, "kitchen sink is leaking", NOON, offline, true);
    expect(later.out.filter((o) => o.to === MARIA)).toEqual([]);
    expect(later.out.some((o) => o.to === MOM)).toBe(true); // the landlord still hears about repairs
  });
  it("an unclear one is read by the AI, and counts as stop if it can't be", async () => {
    const said = "don't text me before 9am";
    const s = fresh();
    await receive(s, MARIA, said, NOON, { ...offline, stops: async () => false }, true);
    expect(s.optedOut ?? []).toEqual([]);
    await receive(s, MARIA, said, NOON, { ...offline, stops: async () => { throw new Error("down"); } }, true);
    expect(s.optedOut).toEqual(["2035550201"]);
  });
  it("works after translating", async () => {
    const s = fresh();
    s.units[0]!.tenant.lang = "Spanish";
    const translate = { toEnglish: async () => ({ language: "Spanish", english: "Please stop texting me." }), fromEnglish: async (t: string) => t } as unknown as NonNullable<Ai["translate"]>;
    await receive(s, MARIA, "por favor dejen de escribirme", NOON, { ...offline, translate }, true);
    expect(s.optedOut).toEqual(["2035550201"]);
  });
});
