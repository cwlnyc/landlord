import { readFileSync } from "node:fs";
import type { Ai } from "./ai.js";
import { handleText } from "./engine.js";
import { receive } from "./interpret.js";
import { GUIDE, type LandlordTalk, type TalkRequest, type TenantTalk, asksSomething, isPlainCommand, safeReply } from "./talk.js";
import type { Outbound, State } from "./types.js";

const MOM = "+1 203 555 0101";
const MARIA = "+1 203 555 0201";
const NOON = new Date(2026, 10, 10, 12, 0);
const fresh = (): State => {
  const s: State = JSON.parse(readFileSync(new URL("../data/example.json", import.meta.url), "utf8"));
  s.welcomed = [...s.landlords, ...s.units.map((u) => u.tenant), ...s.vendors].map((p) => p.phone.replace(/\D/g, "").slice(1));
  return s;
};
const to = (out: Outbound[], phone: string) => out.filter((o) => o.to === phone).map((o) => o.body);
/** Answers with these in turn and keeps what it was asked. */
function talker(...says: LandlordTalk[]) {
  const asked: TalkRequest[] = [];
  const ai: Ai = { understand: null, live: true, find: async () => [], talk: async (r) => (asked.push(r), says[asked.length - 1]!) };
  return { ai, asked };
}
const HOW = "Open Contacts, tap John, tap Share Contact, choose Messages, and send it to this number.";

describe("what's a command and what's just talking", () => {
  it.each(["yes", "YES 3", "yes please", "send john", "SEND JOHN 3", "list", "done 3", "find plumber in Hamden, CT", "add maria 203-555-0201 12 Oak St", "paid maria 600 cash", "rent", "#3 can wait", "no rush", "remove maria"])("command: %s", (t) => expect(isPlainCommand(t)).toBe(true));
  it.each(["how can i add a repairmans contact", "add a repair person", "add contact?", "find out who's coming", "send him tomorrow instead of john", "list the ways to add someone", "yes but not until friday", "no that's the wrong guy", "ok thanks", "what can you do", "rent?"])("talk: %s", (t) => expect(isPlainCommand(t)).toBe(false));
  it("knows a question", () => {
    expect(asksSomething("when is he coming")).toBe(true);
    expect(asksSomething("bro how do i add someone")).toBe(true);
    expect(asksSomething("the sink is leaking")).toBe(false);
  });
});

describe("a landlord talking to the line", () => {
  it("asking how gets the how, not the command list, and changes nothing", async () => {
    const s = fresh();
    const before = structuredClone({ v: s.vendors, u: s.units, r: s.repairs });
    const { ai } = talker({ command: null, reply: HOW });
    const { out } = await receive(s, MOM, "how can i add a repairmans contact", NOON, ai);
    expect(to(out, MOM)).toEqual([HOW]);
    expect({ v: s.vendors, u: s.units, r: s.repairs }).toEqual(before);
  });
  it("wanting something done runs the command, in the code's own words", async () => {
    const s = fresh();
    handleText(s, MARIA, "bedroom door won't close", NOON);
    const { ai } = talker({ command: "SEND JOHN 1", reply: null });
    const { out, understoodAs } = await receive(s, MOM, "get john over there for the door", NOON, ai);
    expect(understoodAs).toBe("SEND JOHN 1");
    expect(s.repairs[0]!.status).toBe("asking-vendor");
    expect(out.length).toBeGreaterThan(1);
  });
  it("plain commands skip the AI", async () => {
    const { ai, asked } = talker();
    await receive(fresh(), MOM, "list", NOON, ai);
    expect(asked).toHaveLength(0);
  });
  it("remembers what was just said, and a question doesn't lose what was waiting", async () => {
    const s = fresh();
    const { ai, asked } = talker({ command: null, reply: "The law needs their OK first." }, { command: "YES", reply: null });
    await receive(s, MOM, "add jose 203-555-0299 5 Main St, Hamden", NOON, ai);
    await receive(s, MOM, "why do they have to agree?", NOON, ai);
    await receive(s, MOM, "ok yeah he said its fine", NOON, ai);
    expect(asked[1]!.context).toMatch(/They said: "why do they have to agree\?"[\s\S]*The law needs their OK/);
    expect(s.units.some((u) => u.tenant.name === "Jose")).toBe(true);
  });
  it("asking how, right after sharing a contact, doesn't become the trade", async () => {
    const s = fresh();
    const { ai } = talker({ command: null, reply: "Just reply plumber." });
    await receive(s, MOM, "BEGIN:VCARD\nFN:Dave Smith\nTEL;CELL:203-555-0399\nEND:VCARD", NOON, ai);
    await receive(s, MOM, "what do you mean?", NOON, ai);
    await receive(s, MOM, "plumber", NOON, ai);
    expect(s.vendors.at(-1)).toMatchObject({ name: "Dave Smith", trade: "plumber" });
  });
  it("a made-up phone number or an outage falls back to the fixed list", async () => {
    const { ai } = talker({ command: null, reply: "Call Joe at 203-555-7777." });
    expect(to((await receive(fresh(), MOM, "who fixes roofs", NOON, ai)).out, MOM)[0]).toMatch(/Just text me in your own words/);
    const down: Ai = { ...ai, talk: async () => { throw new Error("down"); } };
    expect(to((await receive(fresh(), MOM, "who fixes roofs", NOON, down)).out, MOM)[0]).toMatch(/Just text me/);
    expect(safeReply("Text: add Maria 203-555-0201 12 Oak St", "")).not.toBeNull(); // the guide's own example
  });
  it("what the guide says works: a repair person in one text", () => {
    expect(GUIDE).toContain("add John, plumber, 203-555-0302");
    const s = fresh();
    s.vendors = [];
    expect(to(handleText(s, MOM, "add John, plumber, 203-555-0302", NOON), MOM)[0]).toMatch(/Saved John: plumber/);
    handleText(s, MOM, "ADD SAM 203-555-0301 HVAC", NOON);
    expect(s.vendors.map((v) => [v.name, v.trade])).toEqual([["John", "plumber"], ["Sam", "HVAC"]]);
  });
});

describe("a tenant asking something", () => {
  const tenant = (say: TenantTalk) => {
    const asked: TalkRequest[] = [];
    const ai: Ai = { understand: null, live: true, find: async () => [], tenantTalk: async (r) => (asked.push(r), say) };
    return { ai, asked };
  };
  it("gets an answer from their own repairs, and it isn't a new repair", async () => {
    const s = fresh();
    handleText(s, MARIA, "bedroom door won't close", NOON);
    const { ai, asked } = tenant({ kind: "answer", reply: "Nobody is booked yet. Your landlord knows about it." });
    const { out } = await receive(s, MARIA, "when is someone coming?", NOON, ai);
    expect(to(out, MARIA)[0]).toMatch(/Nobody is booked yet/);
    expect(s.repairs).toHaveLength(1);
    expect(asked[0]!.context).toMatch(/nobody is booked yet/);
    expect(asked[0]!.context).not.toMatch(/Kevin|Tolland/); // never anyone else's business
  });
  it("what only the landlord can answer goes to the landlord", async () => {
    const { ai } = tenant({ kind: "pass", reply: null });
    const { out } = await receive(fresh(), MARIA, "can I get a dog?", NOON, ai);
    expect(to(out, MARIA)[0]).toMatch(/passed it on/);
    expect(to(out, MOM)[0]).toMatch(/Maria .* asks: "can I get a dog\?"/);
  });
  it("a repair put as a question is still a repair, and danger never waits for the AI", async () => {
    const s = fresh();
    const { ai, asked } = tenant({ kind: "repair", reply: null });
    await receive(s, MARIA, "can someone fix my bedroom door?", NOON, ai);
    expect(s.repairs).toHaveLength(1);
    const { out } = await receive(fresh(), MARIA, "why does it smell like gas in here?", NOON, ai);
    expect(asked).toHaveLength(1);
    expect(to(out, MARIA)[0]).toMatch(/911|gas company|leave/i);
  });
});
