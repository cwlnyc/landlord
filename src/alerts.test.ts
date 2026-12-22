import { readFileSync } from "node:fs";
import type { Ai } from "./ai.js";
import { callScript, dueCalls } from "./alerts.js";
import { prepareOutbound } from "./compliance.js";
import { tick } from "./engine.js";
import { receive } from "./interpret.js";
import { callTwiml, placeCall } from "./twilio.js";
import type { Outbound, State } from "./types.js";

const MOM = "+1 203 555 0101";
const DAD = "+1 203 555 0102";
const MARIA = "+1 203 555 0201";
const JOHN = "+1 203 555 0302";
const DAY = new Date(2026, 10, 10, 12, 0);
const NIGHT = new Date(2026, 10, 10, 23, 30);
const after = (d: Date, min: number) => new Date(d.getTime() + min * 60_000);
const off: Ai = { understand: null, live: false, find: async () => [] };
const to = (out: Outbound[], phone: string) => out.filter((o) => o.to === phone).map((o) => o.body);
const fresh = (callsOn = true): State => {
  const s: State = JSON.parse(readFileSync(new URL("../data/example.json", import.meta.url), "utf8"));
  for (const u of s.units) delete u.rent;
  s.welcomed = [...s.landlords, ...s.units.map((u) => u.tenant), ...s.vendors].map((p) => p.phone.replace(/\D/g, "").slice(1));
  if (callsOn) s.callMe = ["2035550101"];
  return s;
};
const say = async (s: State, from: string, text: string, now = DAY) => (await receive(s, from, text, now, off, true)).out;

describe("how loud a text is", () => {
  it("emergency, urgent and ordinary look different", async () => {
    expect(to(await say(fresh(), MARIA, "I smell gas"), MOM)[0]).toMatch(/^EMERGENCY: New repair/);
    expect(to(await say(fresh(), MARIA, "heat not working"), MOM)[0]).toMatch(/^URGENT: New repair/);
    expect(to(await say(fresh(), MARIA, "bedroom door won't close"), MOM)[0]).toMatch(/^New repair/);
  });
  it("offers calls once, as its own text, and never calls anyone who didn't say yes", async () => {
    const s = fresh(false);
    const first = to(await say(s, MARIA, "I smell gas"), MOM);
    expect(first.at(-1)).toMatch(/want me to phone you.*CALLS ON/);
    expect(first[0]).not.toMatch(/CALLS ON/);
    expect(dueCalls(s, DAY)).toEqual([]);
    expect(to(await say(s, MARIA, "there's smoke coming from the oven now"), MOM).join()).not.toMatch(/CALLS ON/);
  });
});

describe("calls", () => {
  it("an emergency calls right away, then again inside three minutes to get through Do Not Disturb", async () => {
    const s = fresh();
    await say(s, MARIA, "I smell gas", NIGHT);
    expect(dueCalls(s, NIGHT)).toEqual([{ to: MOM, again: false, say: expect.stringMatching(/with an emergency\. Maria, at 12 Oak Street, Naugatuck, Unit 1, texted: "I smell gas"\. That could be a gas leak\..*call Maria right now/) }]); // Dad didn't ask for calls
    expect(dueCalls(s, after(NIGHT, 0.5))).toEqual([]);
    expect(dueCalls(s, after(NIGHT, 2))).toHaveLength(1);
    expect(dueCalls(s, after(NIGHT, 3))).toEqual([]);
    expect(dueCalls(s, after(NIGHT, 12))).toHaveLength(1);
    expect(dueCalls(s, after(NIGHT, 14))).toHaveLength(1);
    expect(dueCalls(s, after(NIGHT, 30))).toEqual([]);
  });
  it("an urgent one calls only if nobody answers in 15 minutes", async () => {
    const s = fresh();
    await say(s, MARIA, "heat not working");
    expect(dueCalls(s, after(DAY, 14))).toEqual([]);
    expect(dueCalls(s, after(DAY, 15))).toHaveLength(1);
    const s2 = fresh();
    await say(s2, MARIA, "heat not working");
    await say(s2, DAD, "yes", after(DAY, 5)); // either landlord will do
    expect(dueCalls(s2, after(DAY, 20))).toEqual([]);
  });
  it("old alerts and ordinary repairs never ring", async () => {
    const s = fresh();
    await say(s, MARIA, "bedroom door won't close");
    expect(dueCalls(s, after(DAY, 20))).toEqual([]);
    await say(s, MARIA, "I smell gas");
    expect(dueCalls(s, after(DAY, 180))).toEqual([]); // the computer was asleep
  });
  it("says it in XML that a tenant's words can't break", async () => {
    let body = "";
    vi.stubGlobal("fetch", async (_u: string, init: { body: URLSearchParams }) => ((body = init.body.get("Twiml")!), new Response("{}", { status: 201 })));
    await placeCall({ accountSid: "AC1", authToken: "t", from: "+12035550000" }, MOM, "Maria says: </Say><Dial>+1900</Dial> & help", "https://line.test/call");
    vi.unstubAllGlobals();
    expect(body).toContain("&lt;/Say&gt;&lt;Dial&gt;+1900&lt;/Dial&gt; &amp; help");
  });
});

describe("nights, with calls on", () => {
  it("ordinary texts wait until 8am and the tenant is told so; urgent ones don't wait", async () => {
    const s = fresh();
    const out = await say(s, MARIA, "bedroom door won't close", NIGHT);
    expect(to(out, MOM)).toEqual([]);
    expect(to(out, DAD)).toHaveLength(1); // he didn't turn this on
    s.landlords = s.landlords.slice(0, 1);
    expect(to(prepareOutbound(s, tick(s, new Date(2026, 10, 11, 8, 0)), new Date(2026, 10, 11, 8, 0)), MOM)[0]).toMatch(/New repair/);
    expect(s.held).toBeUndefined();
    const s2 = fresh();
    s2.landlords = s2.landlords.slice(0, 1);
    expect(to(await say(s2, MARIA, "bedroom door won't close", NIGHT), MARIA)[0]).toMatch(/will see this at 8am. If it can't wait, reply URGENT/);
    expect(to(await say(s2, MARIA, "urgent", NIGHT), MOM)[0]).toMatch(/^URGENT: Maria says .* can't wait: "bedroom door won't close"/);
    expect(s2.repairs).toHaveLength(1);
  });
  it("a landlord who's up and texting gets answers right away", async () => {
    const s = fresh();
    await say(s, MARIA, "bedroom door won't close", DAY);
    await say(s, MOM, "yes", NIGHT);
    expect(to(await say(s, JOHN, "thursday 9am", after(NIGHT, 10)), MOM)[0]).toMatch(/John offered/);
  });
  it("CALLS ON and OFF", async () => {
    const s = fresh(false);
    expect(to(await say(s, MOM, "calls on"), MOM)[0]).toMatch(/I'll call you right away.*Emergency Bypass/);
    expect(s.callMe).toEqual(["2035550101"]);
    await say(s, MOM, "CALLS OFF");
    expect(s.callMe).toEqual([]);
  });
});

describe("how fast the landlord hears", () => {
  /** An AI where every call is written down, and the landlord's text too, in order. */
  const run = async (texts: [string, number][]) => {
    const order: string[] = [];
    const ai = {
      understand: async () => null, live: true, find: async () => [],
      sort: async () => (order.push("AI sort"), { kind: "more", id: 1 }), triage: async () => (order.push("AI triage"), { trade: "HVAC", urgent: true }),
      tenantTalk: async () => (order.push("AI talk"), { kind: "answer", reply: "ok" }), troubleshoot: async () => (order.push("AI step"), { reply: "Is it on?", status: "continue", summary: "" }),
    } as unknown as Ai;
    const s = fresh(false);
    for (const [text, min] of texts) {
      order.length = 0;
      await receive(s, MARIA, text, after(DAY, min), ai, true, async (sent) => void (sent.some((o) => o.to === MOM) && order.push("MOM")));
    }
    return order;
  };
  it("no AI call comes before her text when the words are plain", async () => {
    expect(await run([["my heat aint workinh", 0]])).toEqual(["MOM", "AI step"]);
    expect(await run([["my kitchen sink is leaking", 0], ["my heat aint workinh", 5]])).toEqual(["MOM", "AI step"]);
    expect(await run([["my heat is not working", 0], ["my heat aint workinh", 120]])).toEqual(["MOM", "AI step"]);
  });
  it("things that could go either way still get asked about", async () => {
    expect((await run([["the heater makes a small noise sometimes", 0]]))[0]).toBe("AI triage");
  });
});

describe("a danger text never waits and never gets silence", () => {
  const stuck = () => new Promise<never>(() => {}); // an AI that never answers
  const hung = { understand: stuck, live: true, find: stuck, sort: stuck, triage: stuck, tenantTalk: stuck, talk: stuck, stops: stuck, troubleshoot: stuck } as unknown as Ai;
  const gas = (s: State, from = MARIA, text = "I smell gas") => receive(s, from, text, DAY, hung, true).then((r) => r.out);
  it("goes out even if the AI never answers", async () => {
    for (const text of ["I smell gas", "i smel gass", "theres smoke in the kitchen", "the outlet is sparking"]) {
      const out = await gas(fresh(), MARIA, text);
      expect(to(out, MARIA)[0]).toMatch(/911/);
      expect(to(out, MOM)[0]).toMatch(/^EMERGENCY[\s\S]*Call Maria now: \+1 203 555 0201/);
    }
  });
  it("reaches someone who opted out earlier, with only the safety step", async () => {
    const s = fresh();
    s.optedOut = ["2035550201"];
    expect(to(await gas(s), MARIA)).toEqual([expect.stringMatching(/leave right away and call 911/)]);
    expect(to(await say(s, MARIA, "bedroom door won't close", after(DAY, 5)), MARIA)).toEqual([]);
  });
  it("never claims the landlord was told when none can be", async () => {
    const s = fresh();
    s.optedOut = ["2035550101", "2035550102"];
    expect(to(await gas(s), MARIA)[0]).toMatch(/can't reach your landlord by text, so please call them yourself/);
    s.optedOut = ["2035550101"]; // Dad still can
    expect(to(await gas(s, "+1 860 555 0202"), "+1 860 555 0202")[0]).toMatch(/I've told your landlord/);
  });
  it("answers a landlord who says it, too", async () => {
    expect(to(await gas(fresh(), MOM), MOM)[0]).toMatch(/leave right away and call 911.*call them right now/);
  });
});

describe("what the call says", () => {
  const unit = { id: "u", address: "4 Trails End Rd, Apt 2, Hamden, CT 06514", tenant: { name: "Mason", phone: MARIA } };
  it("leads with who, where and their own words", () => {
    expect(callScript(unit, "emergency", "i saw a spark from the outlet")).toBe(
      'This is Landlord Line, with an emergency. Mason, at 4 Trails End Road, Apartment 2, Hamden, texted: "i saw a spark from the outlet". That could be an electrical danger. I told Mason to get somewhere safe and call 911. Please call Mason right now.',
    );
    expect(callScript(unit, "urgent", "no heat")).toMatch(/urgent repair\. Mason.*"no heat"\. Nobody has answered yet/);
  });
  it("says the newest thing if there's more before the next call", async () => {
    const s = fresh();
    await say(s, MARIA, "I smell gas");
    dueCalls(s, DAY);
    await say(s, MARIA, "now there are sparks from the outlet", after(DAY, 1));
    expect(dueCalls(s, after(DAY, 2)).at(-1)).toMatchObject({ say: expect.stringMatching(/sparks from the outlet/) });
  });
  it("sounds like a person, with the proven voice on the second call, and offers 1 to stop", () => {
    const first = callTwiml("Hello", "https://line.test/call");
    expect(first).toContain('voice="Polly.Joanna-Generative">Hello<');
    expect(first).toMatch(/numDigits="1".*action="https:\/\/line\.test\/call".*press 1/);
    expect(callTwiml("Hello", "https://line.test/call", true)).not.toContain("Generative");
  });
});
