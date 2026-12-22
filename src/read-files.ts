/**
 * Reads people out of files without the AI where the format says what's what:
 * contact cards, and spreadsheets with a header row. Everything else (photos,
 * PDFs, notes, odd spreadsheets) comes back as `forAi`.
 */
import { tradeLabel } from "./match.js";
import type { Found } from "./people.js";
import { phonesIn } from "./phones.js";
import { readAdd } from "./setup.js";

export type InFile = { name?: string; type: string; data: Buffer };
/** What the AI has to read: text, or a picture or PDF as is. */
export type ForAi = { text: string } | { type: "application/pdf" | "image/jpeg" | "image/png" | "image/gif" | "image/webp"; data: Buffer };
export type ReadFile = { people: Found[]; forAi?: ForAi; problem?: string };

/** Everything read, with the AI doing the parts it has to. Without it, typed lists still work a line at a time. */
export async function readAll(read: ReadFile[], ai: ((items: ForAi[]) => Promise<Found[]>) | null | undefined): Promise<{ people: Found[]; problems: string[] }> {
  const people = read.flatMap((r) => r.people);
  const problems = read.flatMap((r) => (r.problem ? [r.problem] : []));
  const forAi = read.flatMap((r) => (r.forAi ? [r.forAi] : []));
  if (forAi.length && ai) {
    try {
      people.push(...(await ai(forAi)));
      return { people, problems };
    } catch (error) {
      console.error("reading people failed:", error);
      problems.push("The AI couldn't read that just now. Try again in a minute.");
    }
  }
  for (const f of forAi) {
    if ("text" in f) people.push(...readLines(f.text));
    else if (!ai) problems.push("Reading photos and PDFs needs the AI, which is off right now.");
  }
  return { people, problems };
}

/** "Maria 203-555-0201 12 Oak St, Naugatuck" on each line. */
function readLines(text: string): Found[] {
  return text.split(/\n+/).filter((l) => phonesIn(l).length === 1).map((line): Found => {
    const { name, phone, address } = readAdd(line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, ""));
    const trade = tradeLabel(`${name} ${address}`);
    return trade ? { kind: "repair", name, phone, trade, town: null } : { name, phone, address: address || null };
  });
}

export function readFile(f: InFile): ReadFile {
  const ext = f.name?.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  const { data } = f;
  const magic = data.subarray(0, 12).toString("latin1");
  if (magic.startsWith("%PDF")) return { people: [], forAi: { type: "application/pdf", data } };
  if (magic.startsWith("\xff\xd8\xff")) return { people: [], forAi: { type: "image/jpeg", data } };
  if (magic.startsWith("\x89PNG")) return { people: [], forAi: { type: "image/png", data } };
  if (magic.startsWith("GIF8")) return { people: [], forAi: { type: "image/gif", data } };
  if (magic.startsWith("RIFF") && magic.endsWith("WEBP")) return { people: [], forAi: { type: "image/webp", data } };
  if (/^.{4}ftyp(?:hei|hev|mif|msf)/s.test(magic)) return { people: [], problem: "That's an iPhone photo format (HEIC) I can't read. Take a screenshot of it and use that." };
  if (magic.startsWith("PK")) {
    if (ext === "numbers" || ext === "pages") return { people: [], problem: `In ${ext === "numbers" ? "Numbers" : "Pages"}, use File > Export To > ${ext === "numbers" ? "CSV" : "PDF"} and add that file instead.` };
    try {
      const files = unzip(data);
      if (files["word/document.xml"]) return readText(docxText(files["word/document.xml"]()));
      const sheets = xlsxRows(files);
      if (sheets.length) return combine(sheets.map(readRows));
    } catch {
      // Falls through to the message below.
    }
    return { people: [], problem: "I couldn't open that file. Save it as CSV or PDF and try again." };
  }
  if (magic.startsWith("\xd0\xcf\x11\xe0")) return { people: [], problem: "That's an old Excel or Word file. Open it, save it as .xlsx or CSV, and try again." };
  if (data.includes(0)) {
    // Excel's "Unicode Text" is UTF-16.
    if (data[0] === 0xff && data[1] === 0xfe) return readText(data.toString("utf16le").replace(/^\ufeff/, ""));
    return { people: [], problem: "I can't read that kind of file. Try a CSV, a PDF, a photo or a contact card." };
  }
  return readText(data.toString("utf8").replace(/^\ufeff/, ""));
}

/** Text from a file or the paste box: contact cards, a table, or something for the AI. */
export function readText(text: string): ReadFile {
  if (/^\s*BEGIN:VCARD/i.test(text)) return { people: readCards(text) };
  const table = readTable(text);
  if (table) return table;
  return { people: [], forAi: { text } };
}

const combine = (all: ReadFile[]): ReadFile => {
  const texts = all.flatMap((r) => (r.forAi && "text" in r.forAi ? [r.forAi.text] : []));
  return { people: all.flatMap((r) => r.people), ...(texts.length ? { forAi: { text: texts.join("\n\n") } } : {}) };
};

/* --------------------------- contact cards --------------------------- */

/** Every card in a .vcf export or a shared contact, mobile number first. */
export function readCards(text: string): Found[] {
  // Long lines are folded: a line starting with a space continues the last one.
  const cards = text.replace(/=\r?\n(?=[^\r\n]*)/g, "").replace(/\r?\n[ \t]/g, "").split(/BEGIN:VCARD/i).slice(1);
  return cards.map((card): Found => {
    const lines = card.split(/\r?\n/).map((l) => {
      const at = l.indexOf(":");
      const head = l.slice(0, at).replace(/^item\d+\./i, "").toUpperCase();
      let value = l.slice(at + 1).trim();
      if (/QUOTED-PRINTABLE/.test(head)) value = Buffer.from(value.replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), "latin1").toString("utf8");
      return { key: head.split(";")[0]!, head, value: value.replace(/\\n/gi, ", ").replace(/\\([,;\\])/g, "$1") };
    });
    const get = (key: string) => lines.find((l) => l.key === key && l.value)?.value;
    const tels = lines.filter((l) => l.key === "TEL" && l.value && !/FAX|PAGER/.test(l.head));
    const tel = tels.find((l) => /CELL|MOBILE|IPHONE/.test(l.head)) ?? tels[0];
    const adr = get("ADR")?.split(";").map((p) => p.trim()) ?? [];
    const n = get("N")?.split(";").filter(Boolean).slice(0, 2).reverse().join(" ");
    const name = get("FN") || n || get("ORG")?.replace(/;+/g, " ").trim();
    const trade = [name, get("TITLE"), get("ORG"), get("NOTE")].map((t) => tradeLabel(t ?? "")).find(Boolean);
    return {
      name,
      phone: tel?.value.replace(/^tel:/i, ""),
      address: [adr[2], adr[1], adr[3], [adr[4], adr[5]].filter(Boolean).join(" ")].filter(Boolean).join(", ") || null,
      trade: trade ?? null,
    };
  });
}

/* ---------------------------- spreadsheets ---------------------------- */

/** Splits CSV or tab-separated text into cells, quotes and all. */
export function parseCsv(text: string, sep: string): string[][] {
  const rows: string[][] = [[]];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === sep) rows.at(-1)!.push(cell), (cell = "");
    else if (c === "\n") rows.at(-1)!.push(cell), rows.push([]), (cell = "");
    else if (c !== "\r") cell += c;
  }
  rows.at(-1)!.push(cell);
  return rows.map((r) => r.map((x) => x.trim())).filter((r) => r.some(Boolean));
}

function readTable(text: string): ReadFile | null {
  const first = text.trim().split(/\r?\n/)[0] ?? "";
  const sep = first.includes("\t") ? "\t" : first.split(";").length > first.split(",").length ? ";" : ",";
  const rows = parseCsv(text, sep);
  if (!findHeader(rows)) return null;
  return readRows(rows);
}

const COLUMNS = {
  first: /^(?:first|given)(?: ?name)?$/,
  last: /^(?:last|family|sur)(?: ?name)?$/,
  name: /^(?:(?:tenant|resident|renter|full|contact|display|vendor|company|business)(?:'?s)?(?: ?name)?|names?|who|person)$/,
  phone: /^(?!.*(?:type|label|fax|alt|emergency)).*(?:phone|cell|mobile|\btel\b|telephone)/,
  street: /^(?!.*(?:e-?mail|type|label|formatted)).*(?:address|street|property|building|rental|location|\bhome\b(?!.*phone))/,
  full: /^address 1 - formatted$/,
  unit: /^(?:unit|apt|apartment|suite)\.?(?: ?(?:#|no\.?|number))?$|^#$/,
  city: /(?:^|\b)(?:city|town)$/,
  state: /(?:^|\b)(?:state|region)$/,
  due: /\bdue\b(?!.*(?:amount|balance))/,
  rent: /\brent\b(?!.*(?:due|date|status|paid))|^monthly(?: ?(?:amount|payment))?$/,
  trade: /^(?:trade|job|job title|occupation|profession|category|specialty|service|type|role|title|notes?|organization title|organization name)$/,
};
type Column = keyof typeof COLUMNS;

/** The header row: within the first few, one that names a phone and a person or a place. */
function findHeader(rows: string[][]): { at: number; cols: Partial<Record<Column, number[]>> } | null {
  for (let at = 0; at < Math.min(rows.length, 8); at++) {
    const cols: Partial<Record<Column, number[]>> = {};
    rows[at]!.forEach((cell, i) => {
      const h = cell.toLowerCase().replace(/[_*:?]+/g, " ").replace(/\s+/g, " ").trim();
      if (!h || h.length > 40 || phonesIn(h).length) return;
      const col = (Object.keys(COLUMNS) as Column[]).find((c) => COLUMNS[c].test(h));
      if (col) (cols[col] ??= []).push(i);
    });
    if (cols.phone && (cols.name || cols.first || cols.last)) return { at, cols };
  }
  return null;
}

function readRows(rows: string[][]): ReadFile {
  const header = findHeader(rows);
  if (!header) {
    const text = rows.map((r) => r.join("\t")).join("\n");
    return { people: [], ...(phonesIn(text).length ? { forAi: { text } } : {}) };
  }
  const { at, cols } = header;
  const heads = rows[at]!.map((h) => h.toLowerCase());
  // A mobile column beats a plain phone column: the line texts them.
  const phones = [...cols.phone!].sort((a, b) => Number(/cell|mobile/.test(heads[b]!)) - Number(/cell|mobile/.test(heads[a]!)));
  const people = rows.slice(at + 1).map((r): Found => {
    const get = (c: Column) => (cols[c] ?? []).map((i) => r[i] ?? "").find(Boolean) ?? "";
    const phone = phones.map((i) => r[i] ?? "").find(Boolean) ?? "";
    const unit = get("unit");
    const street = get("street");
    const full = get("full").replace(/\n/g, ", ");
    const has = (part: string) => !part || street.toLowerCase().includes(part.toLowerCase());
    const address = full || (street ? [street.replace(/\n/g, ", "), !unit || /(?:\b(?:unit|apt|apartment|suite|ste|floor|fl)\b|#)/i.test(street) ? "" : /^\W?\w{1,4}$/.test(unit) ? `Unit ${unit.replace(/^#/, "")}` : unit, has(get("city")) ? "" : get("city"), get("state")].filter(Boolean).join(", ") : "");
    const trades = (cols.trade ?? []).map((i) => r[i] ?? "").filter(Boolean);
    const trade = trades.map(tradeLabel).find(Boolean) ?? null;
    const money = Number(get("rent").replace(/[$,\s]/g, "").replace(/\/?(?:mo|month)$/i, ""));
    const due = Number(get("due").match(/^\D*(\d{1,2})(?:st|nd|rd|th)?\b(?![/-])/)?.[1]);
    return {
      name: get("name") || [get("first"), get("last")].filter(Boolean).join(" ") || null,
      phone: phone.split(/\s*(?::::|[;/]| or )\s*/)[0] || null,
      address: address || null,
      trade,
      rent: money > 0 ? money : null,
      rentDue: due || null,
    };
  });
  return { people: people.filter((p) => p.name || p.phone) };
}

/* --------------------------- .xlsx and .docx --------------------------- */

/** Unpacks one file from a zip. Set by inflate.ts, so the browser demo needn't carry Node's zlib. */
let inflate: (raw: Buffer, max: number) => Buffer = () => {
  throw new Error("import ./inflate.js first");
};
export const useInflate = (fn: typeof inflate) => void (inflate = fn);

/** The files in a zip, opened when asked for. Capped, so a crafted file can't fill memory. */
function unzip(zip: Buffer): Record<string, () => string> {
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error("not a zip");
  const files: Record<string, () => string> = {};
  let p = zip.readUInt32LE(end + 16);
  for (let n = zip.readUInt16LE(end + 10); n > 0 && zip.readUInt32LE(p) === 0x02014b50; n--) {
    const method = zip.readUInt16LE(p + 10);
    const size = zip.readUInt32LE(p + 20);
    const nameLen = zip.readUInt16LE(p + 28);
    const local = zip.readUInt32LE(p + 42);
    const name = zip.toString("utf8", p + 46, p + 46 + nameLen);
    files[name] = () => {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const raw = zip.subarray(start, start + size);
      return (method === 0 ? raw : inflate(raw, 60_000_000)).toString("utf8");
    };
    p += 46 + nameLen + zip.readUInt16LE(p + 30) + zip.readUInt16LE(p + 32);
  }
  return files;
}

const unxml = (s: string) =>
  s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const textIn = (xml: string) => [...xml.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((m) => unxml(m[1]!)).join("");

const docxText = (xml: string) => xml.split(/<\/w:p>/).map((p) => p.split(/<\/w:tc>/).map(textIn).join(" ").trim()).filter(Boolean).join("\n");

function xlsxRows(files: Record<string, () => string>): string[][][] {
  const shared = files["xl/sharedStrings.xml"] ? [...files["xl/sharedStrings.xml"]().matchAll(/<(?:\w+:)?si\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/g)].map((m) => textIn((m[1] ?? "").replace(/<rPh\b[\s\S]*?<\/rPh>/g, ""))) : [];
  return Object.keys(files).filter((n) => /^xl\/worksheets\/[^/]+\.xml$/.test(n)).sort().map((n) =>
    [...files[n]!().matchAll(/<(?:\w+:)?row\b[^>]*?(?<!\/)>([\s\S]*?)<\/(?:\w+:)?row>/g)].map((row) => {
      const cells: string[] = [];
      for (const c of row[1]!.matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
        const attr = (name: string) => c[1]!.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
        const col = [...(attr("r") ?? "").replace(/\d/g, "")].reduce((t, l) => t * 26 + l.charCodeAt(0) - 64, 0) - 1;
        const v = unxml(c[2]?.match(/<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/)?.[1] ?? "");
        // A phone typed as a number is stored like 2.035550101E9.
        const value = attr("t") === "s" ? (shared[Number(v)] ?? "") : attr("t") === "inlineStr" ? textIn(c[2] ?? "") : v && !attr("t") && Number.isFinite(Number(v)) ? String(Number(v)) : v;
        cells[col >= 0 ? col : cells.length] = value.trim();
      }
      return Array.from(cells, (x) => x ?? "");
    }).filter((r) => r.some(Boolean)),
  ).filter((rows) => rows.length);
}
