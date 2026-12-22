import { readFileSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { deflateRawSync } from "node:zlib";
import type { Ai } from "./ai.js";
import { prepareOutbound } from "./compliance.js";
import { tick } from "./engine.js";
import "./inflate.js";
import { receive } from "./interpret.js";
import { addRows, checkRows } from "./people.js";
import { readFile, readText, type InFile } from "./read-files.js";
import { startSetupPage } from "./setup-page.js";
import type { Outbound, State } from "./types.js";

const MOM = "+1 203 555 0101";
const DAD = "+1 203 555 0102";
const NOON = new Date(2026, 10, 10, 12, 0);
const NIGHT = new Date(2026, 10, 10, 22, 0);
const empty = (): State => ({ landlords: [{ name: "Mom", phone: MOM }, { name: "Dad", phone: DAD }], units: [], vendors: [], repairs: [], nextId: 1, welcomed: ["2035550101", "2035550102"] });
const to = (out: Outbound[], phone: string) => out.filter((o) => o.to === phone).map((o) => o.body);
const offline: Ai = { understand: null, live: false, find: async () => [] };
const file = (name: string, data: string | Buffer): InFile => ({ name, type: "", data: Buffer.from(data as string) });

/** A small real zip, for .xlsx and .docx. */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [], central: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = deflateRawSync(Buffer.from(text)), n = Buffer.from(name);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(8, 8); l.writeUInt32LE(raw.length, 18); l.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(raw.length, 20); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    locals.push(l, n, raw); central.push(c, n); at += 30 + n.length + raw.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, dir, end]);
}

describe("reading files", () => {
  it("a spreadsheet, with separate unit and town columns", () => {
    const { people } = readFile(file("rent.csv", 'Rent roll 2026\nTenant Name,Unit #,Property Address,City,Cell Phone,Email,Monthly Rent,Due Date\n"Lopez, Maria",1,12 Oak St,Naugatuck,(203) 555-0201,m@x.com,"$1,450.00",1st\nKevin Smith,2B,12 Oak St,Naugatuck,860.555.0202,,1200,\n'));
    expect(people).toEqual([
      { name: "Lopez, Maria", phone: "(203) 555-0201", address: "12 Oak St, Unit 1, Naugatuck", trade: null, rent: 1450, rentDue: 1 },
      { name: "Kevin Smith", phone: "860.555.0202", address: "12 Oak St, Unit 2B, Naugatuck", trade: null, rent: 1200, rentDue: null },
    ]);
  });
  it("cells pasted from a spreadsheet, and a Google Contacts export", () => {
    expect(readText("Name\tPhone\tTrade\nJohn\t203-555-0302\tplumber").people[0]).toMatchObject({ name: "John", trade: "plumber" });
    const g = readFile(file("contacts.csv", "First Name,Last Name,Organization Name,Phone 1 - Label,Phone 1 - Value,Address 1 - Formatted\nJohn,Handyman Hamden,,Mobile,+1 203-555-0302,\n")).people;
    expect(checkRows(empty(), g)[0]).toMatchObject({ kind: "repair", trade: "handyman", phone: "+1 203 555 0302" });
  });
  it("an Excel file, with phones stored as numbers", () => {
    const sheet = '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="inlineStr"><is><t>Address</t></is></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>2.035550201E9</v></c><c r="C2"/><c r="D2" t="str"><v>5 Main &amp; Elm St, Hamden</v></c></row></sheetData></worksheet>';
    const book = zip({ "xl/sharedStrings.xml": "<sst><si><t>Name</t></si><si><r><t>Pho</t></r><r><t>ne</t></r></si><si><t>Maria</t></si></sst>", "xl/worksheets/sheet1.xml": sheet });
    expect(readFile(file("t.xlsx", book)).people).toMatchObject([{ name: "Maria", phone: "2035550201", address: "5 Main & Elm St, Hamden" }]);
  });
  it("every contact in a contacts file, mobile number first", () => {
    const vcf = "BEGIN:VCARD\r\nVERSION:3.0\r\nN:Lopez;Maria;;;\r\nFN:Maria Lopez\r\nitem1.TEL;type=HOME:203-555-0999\r\nTEL;type=CELL:+1 (203) 555-0201\r\nitem2.ADR;type=HOME:;;12 Oak St\\, Unit 1;Naug\r\n atuck;CT;06770;USA\r\nEND:VCARD\r\nBEGIN:VCARD\r\nFN:Joe\r\nTITLE:Electrician\r\nTEL:2035550303\r\nEND:VCARD\r\n";
    const rows = checkRows(empty(), readFile(file("c.vcf", vcf)).people);
    expect(rows).toMatchObject([
      { kind: "tenant", name: "Maria", phone: "+1 203 555 0201", address: "12 Oak St, Unit 1, Naugatuck, CT 06770" },
      { kind: "repair", name: "Joe", trade: "electrician" },
    ]);
  });
  it("photos, PDFs, Word files and loose notes go to the AI; others say what to do", () => {
    expect(readFile(file("a.pdf", "%PDF-1.7")).forAi).toMatchObject({ type: "application/pdf" });
    expect(readFile(file("a.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))).forAi).toMatchObject({ type: "image/jpeg" });
    expect(readFile(file("a.docx", zip({ "word/document.xml": "<w:p><w:r><w:t>Maria 203-555-0201</w:t></w:r></w:p>" }))).forAi).toEqual({ text: "Maria 203-555-0201" });
    expect(readFile(file("a.numbers", zip({ x: "y" }))).problem).toMatch(/Export To > CSV/);
    expect(readFile(file("broken.xlsx", "PK\x03\x04nope")).problem).toMatch(/couldn't open/);
  });
});

describe("checking before anyone's added", () => {
  it("says what's wrong instead of guessing", () => {
    const s = empty();
    s.optedOut = ["2035550207"];
    const why = checkRows(s, [
      { name: "Maria", phone: "203-555-0201", address: "12 Oak St, Naugatuck, Unit 1" },
      { name: "Ann", phone: "203-555-0201", address: "9 Elm St, Hamden" },
      { name: "Luis", phone: "203-555-0203", address: "12 oak st, naugatuck, apt 1" },
      { name: "Kev", phone: "555-0204", address: "1 A St, Hamden" },
      { name: "Bo", phone: "103-555-0205", address: "2 A St, Hamden" },
      { name: "Grandma", phone: "203-555-0206" },
      { name: "Out", phone: "203-555-0207", address: "3 A St, Hamden" },
      { name: "Mom", phone: MOM, address: "4 A St, Hamden" },
      { kind: "repair", name: "Pat", phone: "203-555-0208" },
    ]).map((r) => r.problem);
    expect(why).toEqual([undefined, "same number as someone above", "someone above lives there (one contact per home)", "that isn't a full US phone number", "that isn't a full US phone number", "tenant or repair person?", "asked not to get texts (they can text START)", "already on the line: Mom (a landlord)", "what do they do?"]);
  });
  it("greets people by first name, however the list writes it", () => {
    const at = (n: number) => `${n} Oak St, Naugatuck`;
    const names = (...list: string[]) => checkRows(empty(), list.map((name, i) => ({ name, phone: `203-555-020${i}`, address: at(i + 1) }))).map((r) => r.name);
    expect(names("Lopez, Maria", "KEVIN SMITH")).toEqual(["Maria", "Kevin"]);
    expect(names("Maria Lopez", "Maria Ruiz")).toEqual(["Maria Lopez", "Maria Ruiz"]);
  });
  it("introduces new tenants by day; at night they wait for morning", () => {
    const s = empty();
    const row = [{ name: "Maria", phone: "+1 203 555 0201", address: "12 Oak St, Naugatuck", rent: 1450, rentDue: 1 }];
    expect(addRows(s, row, "Mom", NIGHT).out).toEqual([]);
    expect(s.units[0]).toMatchObject({ rent: 1450, rentDue: 1 });
    expect(s.consent!["2035550201"]!.how).toMatch(/Mom confirmed that Maria agreed/);
    expect(tick(s, NIGHT)).toEqual([]);
    const morning = prepareOutbound(s, tick(s, new Date(2026, 10, 11, 8, 1)), NOON);
    expect(to(morning, "+1 203 555 0201")).toEqual([expect.stringMatching(/^Hi Maria, this is Landlord Line.*STOP/), expect.stringMatching(/To report a repair/)]);
    expect(tick(s, new Date(2026, 10, 11, 8, 2))).toEqual([]);
  });
});

describe("by text", () => {
  const LIST = "Maria 203-555-0201 12 Oak St, Naugatuck, Unit 1\nKevin, 860-555-0202, 40 Elm Rd, Tolland\nJohn plumber 203-555-0302\nBob 203-555-0304";
  it("a typed list: shown, asked once, then YES 1 3 adds only those", async () => {
    const s = empty();
    const asked = (await receive(s, MOM, `ADD\n${LIST}`, NOON, offline)).out;
    expect(to(asked, MOM).join("\n")).toMatch(/I found 3 people[\s\S]*1\. Maria, 12 Oak St.*\(203\) 555-0201[\s\S]*3\. John, plumber[\s\S]*Left out:\n- Bob.*tenant or repair person\?[\s\S]*have they agreed/);
    expect(s.units).toHaveLength(0);
    const { out } = await receive(s, MOM, "yes 1 3", NOON, offline);
    expect(s.units.map((u) => u.tenant.name)).toEqual(["Maria"]);
    expect(s.vendors.map((v) => v.name)).toEqual(["John"]);
    expect(to(out, "+1 203 555 0201")[0]).toMatch(/^Hi Maria/);
    expect(to(out, DAD)[0]).toMatch(/Mom added Maria, John/);
  });
  it("NO adds nobody", async () => {
    const s = empty();
    await receive(s, MOM, LIST, NOON, offline);
    await receive(s, MOM, "no", NOON, offline);
    await receive(s, MOM, "yes", NOON, offline);
    expect(s.units).toHaveLength(0);
  });
  it("several contact cards at once", async () => {
    const s = empty();
    const card = (n: string, t: string) => `BEGIN:VCARD\nFN:${n}\nTEL;CELL:${t}\nEND:VCARD`;
    await receive(s, MOM, `${card("John plumber", "203-555-0302")}\n${card("Sam HVAC", "203-555-0301")}`, NOON, offline);
    await receive(s, MOM, "yes", NOON, offline);
    expect(s.vendors.map((v) => v.trade)).toEqual(["plumber", "HVAC"]);
  });
  it("one card can be a tenant: reply with their address", async () => {
    const s = empty();
    await receive(s, MOM, "BEGIN:VCARD\nFN:Maria\nTEL;CELL:203-555-0201\nEND:VCARD", NOON, offline);
    const { out } = await receive(s, MOM, "tenant at 12 Oak St, Naugatuck, Unit 1", NOON, offline);
    expect(to(out, MOM)[0]).toMatch(/Add Maria .* as the tenant at 12 Oak St, Naugatuck, Unit 1\?.*agreed/);
  });
  it("a landlord's photo of a list is read by the AI; a tenant's photo never is", async () => {
    const s = empty();
    const photo = async () => [file("", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))];
    const readPeople = vi.fn(async () => [{ kind: "tenant" as const, name: "Maria Lopez", phone: "2035550201", address: "12 Oak St, Naugatuck" }]);
    const { out } = await receive(s, MOM, "", NOON, { ...offline, readPeople }, true, undefined, ["https://x/1"], photo);
    expect(to(out, MOM).at(-1)).toMatch(/I found 1 person to add:\n1\. Maria/);
    await receive(s, MOM, "yes", NOON, offline);
    const opened = vi.fn(photo);
    await receive(s, "+1 203 555 0201", "sink leaking", NOON, { ...offline, readPeople }, true, undefined, ["https://x/2"], opened);
    expect(opened).not.toHaveBeenCalled();
    expect(readPeople).toHaveBeenCalledTimes(1);
  });
});

describe("the setup page", () => {
  const s = empty();
  const sent: Outbound[] = [];
  const server = startSetupPage({ port: 0, ai: {}, state: () => s, add: async (work) => void sent.push(...work()) });
  beforeAll(() => new Promise<void>((r) => (server.listening ? r() : server.once("listening", () => r()))));
  afterAll(() => void server.close());
  const call = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    new Promise<{ status: number; body: any }>((ok, no) => {
      const { port } = server.address() as AddressInfo;
      const req = request({ port, host: "127.0.0.1", path, method: "POST", headers: { host: `localhost:${port}`, origin: `http://localhost:${port}`, "content-type": "application/json", ...headers } }, (res) => {
        let t = ""; res.on("data", (d) => (t += d)); res.on("end", () => ok({ status: res.statusCode!, body: t ? JSON.parse(t) : null }));
      });
      req.on("error", no); req.end(JSON.stringify(body));
    });

  it("only answers its own page on this computer", async () => {
    expect((server.address() as AddressInfo).address).toBe("127.0.0.1");
    expect((await call("/add", {}, { origin: "https://evil.example" })).status).toBe(404);
    expect((await call("/check", {}, { host: "evil.example" })).status).toBe(403);
  });
  it("reads a file, and adds tenants only once they've agreed", async () => {
    const data = Buffer.from("Name,Phone,Address\nMaria,203-555-0201,\"12 Oak St, Naugatuck\"").toString("base64");
    const { rows } = (await call("/read", { files: [{ name: "a.csv", type: "text/csv", data }] })).body;
    expect((await call("/add", { rows })).status).toBe(400);
    expect(s.units).toHaveLength(0);
    expect((await call("/add", { rows, agreed: true })).body).toMatchObject({ added: 1 });
    expect(s.units[0]!.tenant.name).toBe("Maria");
  });
});
