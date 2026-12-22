import { readFileSync } from "node:fs";
import type { Ai } from "./ai.js";
import { handleText } from "./engine.js";
import { receive } from "./interpret.js";
import { readResolved } from "./resolved.js";
import type { Outbound, State } from "./types.js";

const MOM = "+1 203 555 0101";
const MARIA = "+1 203 555 0201";
const JOHN = "+1 203 555 0302";
const NOON = new Date(2026, 10, 10, 12, 0);
const fresh = (): State => {
  const s: State = JSON.parse(readFileSync(new URL("../data/example.json", import.meta.url), "utf8"));
  s.welcomed = [...s.landlords, ...s.units.map((u) => u.tenant), ...s.vendors].map((p) => p.phone.replace(/\D/g, "").slice(1));
  return s;
};
const to = (out: Outbound[], phone: string) => out.filter((o) => o.to === phone).map((o) => o.body);
const say = (s: State, from: string, text: string) => handleText(s, from, text, NOON);

describe("reading that it's over", () => {
  it.each(["false alarm", "Sorry, false alarm!", "nvm", "never mind, I found it", "ignore that"])("%s", (t) => expect(readResolved(t)).toBe("alarm"));
  it.each(["it's working now", "it fixed itself", "I fixed it", "heat is back on", "it stopped leaking"])("%s", (t) => expect(readResolved(t)).toBe("fixed"));
  it.each(["it's not a false alarm", "false alarm on the sink but the toilet is broken", "it's not working now", "it still isn't fixed", "it's under the sink", "it came back"])(
    "not plainly over: %s",
    (t) => expect(readResolved(t)).toBe("ask"),
  );
});

describe("a tenant says false alarm", () => {
  it("tells the landlord what they said, and closes only on the landlord's YES", () => {
    const s = fresh();
    say(s, MARIA, "kitchen sink is leaking");
    const out = say(s, MARIA, "false alarm");
    expect(s.repairs).toHaveLength(1); // not a second repair
    expect(s.repairs[0]!.status).toBe("new");
    expect(to(out, MARIA)[0]).toMatch(/I've told your landlord/);
    expect(to(out, MOM)[0]).toMatch(/Maria says 12 Oak St, Unit 1 \(#1\) is OK now: "false alarm"[\s\S]*"kitchen sink is leaking"[\s\S]*Reply YES to close it/);
    expect(to(say(s, MOM, "yes"), MOM)[0]).toMatch(/marked cancelled/);
    expect(s.repairs[0]!.status).toBe("cancelled");
  });

  it("NO keeps it open and goes back to who to send", () => {
    const s = fresh();
    say(s, MARIA, "bedroom door won't close");
    say(s, MARIA, "never mind");
    expect(to(say(s, MOM, "no"), MOM)[0]).toMatch(/keeping 12 Oak St, Unit 1 \(#1\) open\. Send John/);
    say(s, MOM, "yes");
    expect(s.repairs[0]!.status).toBe("asking-vendor");
  });

  it("a gas report isn't waved away: call first, and get out if it's back", () => {
    const s = fresh();
    say(s, MARIA, "I smell gas");
    const out = say(s, MARIA, "false alarm, the gas smell was my neighbor cooking");
    expect(to(out, MARIA)[0]).toMatch(/get everyone out first and call 911/);
    expect(to(out, MOM)[0]).toMatch(/safety report, so call Maria to make sure first/);
    expect(s.repairs[0]!.status).toBe("new");
  });

  it("a new danger next to \"false alarm\" is still a danger", () => {
    const s = fresh();
    say(s, MARIA, "kitchen sink is leaking");
    const out = say(s, MARIA, "false alarm on the sink, I smell gas");
    expect(to(out, MOM)[0]).not.toMatch(/OK now/);
    expect(to(out, MOM)[0]).toMatch(/I smell gas/);
  });

  it("closing one that's booked tells the repair person not to come", () => {
    const s = fresh();
    say(s, MARIA, "bedroom door won't close");
    say(s, MOM, "yes");
    say(s, JOHN, "thursday 9am");
    say(s, MARIA, "yes");
    expect(s.repairs[0]!.status).toBe("confirmed");
    expect(to(say(s, MARIA, "it's fixed"), MOM)[0]).toMatch(/John is booked for Thu/);
    const out = say(s, MOM, "yes");
    expect(to(out, JOHN)[0]).toMatch(/called off, so no need to come Thu/);
    expect(to(out, MARIA)[0]).toMatch(/visit on Thu.*called off/);
  });

  it("with nothing open, it's not a new repair", () => {
    const s = fresh();
    const out = say(s, MARIA, "never mind");
    expect(s.repairs).toHaveLength(0);
    expect(to(out, MOM)).toEqual([]);
  });

  it("the AI reads the less obvious ones; when it says no, or fails, it's a detail", async () => {
    const asked: string[] = [];
    const ai = (over: (t: string) => Promise<boolean>): Ai => ({ understand: null, live: true, find: async () => [], sort: async ({ text }) => ({ kind: (await over(text)) ? "over" : "more", id: 1 }) });
    const s = fresh();
    say(s, MARIA, "kitchen sink is leaking");
    let r = await receive(s, MARIA, "it's under the cabinet", NOON, ai(async (t) => (asked.push(t), false)));
    expect(to(r.out, MOM)[0]).toMatch(/added about/);
    r = await receive(s, MARIA, "omg it was just my kid's cup, so embarrassing", NOON, ai(async () => true));
    expect(asked).toEqual(["it's under the cabinet"]);
    expect(to(r.out, MOM)[0]).toMatch(/OK now: "omg it was just my kid's cup/);
    const s2 = fresh();
    say(s2, MARIA, "kitchen sink is leaking");
    r = await receive(s2, MARIA, "turns out nothing was wrong", NOON, ai(async () => { throw new Error("down"); }));
    expect(to(r.out, MOM)[0]).toMatch(/added about/);
  });
});
