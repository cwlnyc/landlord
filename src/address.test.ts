import { readFileSync } from "node:fs";
import { placeOfAddress, readPlace } from "./address.js";
import type { Ai } from "./ai.js";
import { type FindPlan, handleText } from "./engine.js";
import { receive } from "./interpret.js";
import type { Outbound, State } from "./types.js";

const MOM = "+1 203 555 0101";
const MARIA = "+1 203 555 0201";
const NOON = new Date(2026, 10, 10, 12, 0);

function noTown(): State {
  const s: State = JSON.parse(readFileSync(new URL("../data/example.json", import.meta.url), "utf8"));
  s.units[0]!.address = "12 Oak St, Unit 1";
  delete s.units[0]!.town;
  s.vendors = [];
  s.welcomed = ["2035550101", "2035550102", "2035550201"];
  return s;
}
const to = (out: Outbound[], phone: string) => out.filter((o) => o.to === phone).map((o) => o.body);
/** Stands in for the web search and remembers what it was asked. */
function finder() {
  const plans: FindPlan[] = [];
  const ai: Ai = { understand: null, live: true, find: async (p) => (plans.push(p), [{ name: "Joe's", phone: "203-555-0190" }]) };
  return { plans, ai };
}

describe("the town in an address", () => {
  it.each([
    ["12 Oak St, Naugatuck, Unit 1", "Naugatuck", undefined],
    ["12 Oak St, Unit 1", "", undefined],
    ["12 Oak St", "", undefined],
    ["5 Main St, Apt 2B, Brooklyn, NY 11201", "Brooklyn", "New York"],
    ["5 Main St, #3, New Haven CT", "New Haven", "Connecticut"],
    ["5 Main St, 2nd floor, Hoboken, New Jersey", "Hoboken", "New Jersey"],
    ["5 Main St, New York, NY", "New York", "New York"],
    ["5 Main St, Upper unit, Hamden", "Hamden", undefined],
  ])("%s", (address, town, state) => {
    expect(placeOfAddress(address)).toEqual({ town, ...(state ? { state } : {}) });
  });
  it("reads a bare answer", () => expect(readPlace("brooklyn, ny")).toEqual({ town: "brooklyn", state: "New York" }));
});

describe("searching when the address has no town", () => {
  it("asks for the town instead of searching near \"Unit 1\", then searches there", async () => {
    const s = noTown();
    const { plans, ai } = finder();
    expect(to(handleText(s, MARIA, "kitchen sink is leaking", NOON), MOM)[0]).toMatch(/Search for plumbers nearby\?/);
    const asked = await receive(s, MOM, "yes", NOON, ai);
    expect(to(asked.out, MOM).at(-1)).toMatch(/^What town is 12 Oak St, Unit 1 \(#1\) in\?/);
    expect(plans).toHaveLength(0);
    const found = await receive(s, MOM, "Brooklyn, NY", NOON, ai);
    expect(plans[0]).toMatchObject({ repairId: 1, trade: "plumber", town: "Brooklyn", state: "New York" });
    expect(to(found.out, MOM).at(-1)).toMatch(/PLUMBER near Brooklyn.*\n?.*1\. Joe's/s);
    // It's remembered: the next search doesn't ask again.
    await receive(s, MOM, "find electrician", NOON, ai);
    expect(plans[1]).toMatchObject({ trade: "electrician", town: "Brooklyn", state: "New York" });
  });

  it("takes the town in the command, and isn't fooled by a time", async () => {
    const s = noTown();
    const { plans, ai } = finder();
    handleText(s, MARIA, "kitchen sink is leaking", NOON);
    await receive(s, MOM, "find plumber in the morning", NOON, ai);
    expect(plans).toHaveLength(0);
    await receive(s, MOM, "find plumber in Hamden, CT", NOON, ai);
    expect(plans[0]).toMatchObject({ trade: "plumber", town: "Hamden", state: "Connecticut" });
  });

  it("a command instead of a town is still a command", async () => {
    const s = noTown();
    const { plans, ai } = finder();
    handleText(s, MARIA, "kitchen sink is leaking", NOON);
    await receive(s, MOM, "find plumber", NOON, ai);
    expect(to((await receive(s, MOM, "LIST", NOON, ai)).out, MOM)[0]).toMatch(/kitchen sink/);
    expect(plans).toHaveLength(0);
  });
});

describe("a search never holds anything up", () => {
  const put = (s: State) => handleText(s, MARIA, "kitchen sink is leaking", NOON);
  it("runs to the side: the landlord can ask about it, and gets the names when it's done", async () => {
    const s = noTown();
    s.units[0]!.address = "12 Oak St, Hamden, CT";
    put(s);
    let finish!: (f: { name: string; phone: string }[]) => void;
    const ai: Ai = { understand: null, live: true, find: () => new Promise((r) => (finish = r)) };
    let job: (() => Promise<Outbound[]>) | undefined;
    const go = (text: string) => receive(s, MOM, text, NOON, ai, true, undefined, [], undefined, (j) => (job = j));
    expect(to((await go("yeah, search")).out, MOM)[0]).toMatch(/Looking for plumber near Hamden/); // back at once
    const running = job!();
    expect(to((await go("find plumber")).out, MOM)[0]).toMatch(/Still looking for plumber near Hamden/);
    finish([{ name: "Joe's", phone: "203-555-0190" }]);
    expect(to(await running, MOM)[0]).toMatch(/1\. Joe's/);
    expect(s.searching).toBeUndefined();
  });
  it("a question isn't a town, and the town question still stands", async () => {
    const s = noTown();
    put(s);
    const { plans, ai } = finder();
    await receive(s, MOM, "yes", NOON, ai);
    await receive(s, MOM, "what's taking the search so long", NOON, ai);
    expect(plans).toHaveLength(0);
    await receive(s, MOM, "Hamden, CT", NOON, ai);
    expect(plans[0]).toMatchObject({ town: "Hamden", state: "Connecticut" });
  });
  it("asks for a missing town when the tenant is added, not in the middle of a repair", async () => {
    const s = noTown();
    const { plans, ai } = finder();
    await receive(s, MOM, "ADD jose 203-555-0299 4 Trails End", NOON, ai);
    expect(to((await receive(s, MOM, "yes", NOON, ai)).out, MOM)[0]).toMatch(/What town is 4 Trails End in\?/);
    expect(to((await receive(s, MOM, "Hamden, CT", NOON, ai)).out, MOM)[0]).toMatch(/4 Trails End is in Hamden, Connecticut/);
    handleText(s, "+1 203 555 0299", "toilet is clogged", NOON);
    await receive(s, MOM, "find plumber", NOON, ai);
    expect(plans[0]).toMatchObject({ town: "Hamden" });
  });
});
