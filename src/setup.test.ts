import { readFileSync } from "node:fs";
import { handleText } from "./engine.js";
import { prepareOutbound } from "./compliance.js";
import { readAdd } from "./setup.js";
import type { Outbound, State } from "./types.js";

// Fake 555 numbers only, like the other tests.
const MOM = "+1 203 555 0101";
const DAD = "+1 203 555 0102";
const MARIA = "+1 203 555 0201";
const NEW = "+1 203 555 0299";
const SAM = "+1 203 555 0301";
const NOW = new Date(2026, 10, 30, 15, 0);
const fresh = (): State => JSON.parse(readFileSync(new URL("../data/example.json", import.meta.url), "utf8"));
const to = (out: Outbound[], phone: string) => out.filter((o) => o.to === phone).map((o) => o.body);
const say = (s: State, from: string, text: string) => handleText(s, from, text, NOW);

describe("reading ADD", () => {
  it("splits name, number and address however they're typed", () => {
    expect(readAdd("maria 203-555-0299 12 Oak St, Naugatuck, Unit 1")).toEqual({
      landlord: false, name: "Maria", phone: NEW, address: "12 Oak St, Naugatuck, Unit 1",
    });
    expect(readAdd("tenant Jose Ruiz (203) 555-0299, at 5 Main St Apt 2").address).toBe("5 Main St Apt 2");
    expect(readAdd("tenant Jose Ruiz (203) 555-0299, at 5 Main St Apt 2").name).toBe("Jose Ruiz");
    expect(readAdd("LANDLORD dad +1 203.555.0299")).toMatchObject({ landlord: true, name: "Dad", phone: NEW });
    expect(readAdd("maria").phone).toBeNull();
  });
});

describe("adding a tenant by text", () => {
  it("asks for their OK first, then adds them and texts them the number", () => {
    const s = fresh();
    let out = say(s, MOM, "ADD jose 203-555-0299 5 Main St, Hamden, Unit 2");
    expect(to(out, MOM)[0]).toMatch(/Add Jose \(\+1 203 555 0299\) as the tenant at 5 Main St, Hamden, Unit 2\?.*agreed.*Reply YES/);
    expect(s.units).toHaveLength(3); // nothing saved before the YES

    out = say(s, MOM, "yes");
    expect(s.units).toHaveLength(4);
    expect(s.units[3]).toMatchObject({ address: "5 Main St, Hamden, Unit 2", tenant: { name: "Jose", phone: NEW } });
    expect(s.consent?.["2035550299"]?.how).toMatch(/Mom confirmed by text that Jose agreed/);
    expect(to(out, MOM)[0]).toMatch(/Added Jose at 5 Main St, Hamden, Unit 2\. For rent reminders: RENT JOSE/);
    expect(to(out, DAD)[0]).toMatch(/Mom added Jose as the tenant/);

    // Their first text from the line is the welcome (who, why, STOP), then how to report.
    const sent = prepareOutbound(s, out, NOW);
    expect(to(sent, NEW)[0]).toMatch(/^Hi Jose, this is Landlord Line, Mom's repair and rent line\..*STOP to opt out/);
    expect(to(sent, NEW)[1]).toBe("Landlord Line: To report a repair at 5 Main St, Hamden, Unit 2, just text it to this number.");

    // And from now on their texts are repairs.
    out = say(s, NEW, "the kitchen sink is leaking");
    expect(to(out, MOM)[0]).toMatch(/New repair.*5 Main St.*from Jose/);
  });

  it("NO adds nobody", () => {
    const s = fresh();
    say(s, MOM, "ADD jose 203-555-0299 5 Main St");
    expect(to(say(s, MOM, "no"), MOM)[0]).toBe("OK, didn't add Jose.");
    expect(s.units).toHaveLength(3);
    expect(s.pendingSetup?.["2035550101"]).toBeUndefined();
  });

  it("asks for what's missing", () => {
    const s = fresh();
    expect(to(say(s, MOM, "ADD jose"), MOM)[0]).toMatch(/name, number and address/);
    expect(to(say(s, MOM, "ADD jose 203-555-0299"), MOM)[0]).toMatch(/Where does Jose live\?/);
  });

  it("won't add a number that's already on the line", () => {
    const s = fresh();
    expect(to(say(s, MOM, `ADD maria ${SAM} 9 Elm St`), MOM)[0]).toMatch(/already on the line: Sam \(HVAC\)/);
  });

  it("the same address means a new tenant moved in", () => {
    const s = fresh();
    expect(to(say(s, MOM, "ADD jose 203-555-0299 12 oak st naugatuck unit 1"), MOM)[0]).toMatch(/That replaces Maria there/);
    say(s, MOM, "YES");
    expect(s.units).toHaveLength(3);
    expect(s.units[0]!.tenant).toEqual({ name: "Jose", phone: NEW });
    expect(to(say(s, MARIA, "heat not working"), MARIA)[0]).toMatch(/isn't set up/); // Maria's number is off the line
  });

  it("anything else drops the question, and YES 3 is still about repair #3", () => {
    const s = fresh();
    say(s, MOM, "ADD jose 203-555-0299 5 Main St");
    say(s, MOM, "LIST");
    say(s, MOM, "YES");
    expect(s.units).toHaveLength(3);

    say(s, MARIA, "heat not working"); // repair #1, with a suggestion waiting on YES
    say(s, MOM, "ADD jose 203-555-0299 5 Main St");
    say(s, MOM, "YES 1");
    expect(s.units).toHaveLength(3);
    expect(s.repairs[0]!.status).toBe("asking-vendor");
  });
});

describe("other setup texts", () => {
  it("adds another landlord, who then gets the updates", () => {
    const s = fresh();
    say(s, MOM, "ADD LANDLORD grandma 203-555-0299");
    const out = say(s, MOM, "yes");
    expect(s.landlords.map((l) => l.name)).toEqual(["Mom", "Dad", "Grandma"]);
    expect(to(out, NEW)[0]).toMatch(/Mom added you to Landlord Line, their repair and rent line/);
    expect(to(say(s, MARIA, "heat not working"), NEW)[0]).toMatch(/New repair/);
  });

  it("removes a tenant only once their repairs are closed", () => {
    const s = fresh();
    say(s, MARIA, "heat not working");
    expect(to(say(s, MOM, "REMOVE maria"), MOM)[0]).toMatch(/open repair/);
    say(s, MOM, "DROP 1");
    expect(to(say(s, MOM, "REMOVE maria"), MOM)[0]).toMatch(/Remove Maria and 12 Oak St/);
    say(s, MOM, "yes");
    expect(s.units.map((u) => u.tenant.name)).toEqual(["Kevin", "Priya"]);
    expect(s.repairs).toHaveLength(0);
  });

  it("removes a repair person by name or code", () => {
    const s = fresh();
    say(s, MOM, "REMOVE hvac");
    say(s, MOM, "yes");
    expect(s.vendors.map((v) => v.name)).toEqual(["John", "Rob"]);
  });

  it("TENANTS lists everyone", () => {
    const s = fresh();
    s.units[0]!.rent = 1450;
    const text = to(say(s, MOM, "tenants"), MOM)[0]!;
    expect(text).toMatch(/Tenants:\nMaria: 12 Oak St, Naugatuck, Unit 1, \$1,450 due the 1st\nKevin/);
    expect(text).toMatch(/Repair people:\nSam \(HVAC, code HVAC\)/);
    expect(text).toMatch(/Landlords: Mom, Dad/);
  });
});

describe("starting from nothing (npm run init)", () => {
  it("sets up a tenant and a repair person by text, then runs a repair", () => {
    const s: State = { landlords: [{ name: "Mom", phone: MOM }], units: [], vendors: [], repairs: [], nextId: 1 };
    expect(to(say(s, MOM, "tenants"), MOM)[0]).toMatch(/No tenants yet/);
    say(s, MOM, "add maria 203-555-0201 12 Oak St, Naugatuck, Unit 1");
    say(s, MOM, "yes");
    // A shared contact card, the way repair people were already added.
    say(s, MOM, `BEGIN:VCARD\nVERSION:3.0\nFN:Sam HVAC\nTEL;TYPE=CELL:${SAM}\nEND:VCARD`);
    expect(s.vendors[0]).toMatchObject({ name: "Sam", phone: SAM });

    let out = say(s, MARIA, "heat not working");
    expect(to(out, MOM)[0]).toMatch(/New repair.*12 Oak St.*Send Sam \(HVAC\)\?/s);
    out = say(s, MOM, "yes");
    expect(to(out, SAM)[0]).toMatch(/heat not working/);
  });
});
