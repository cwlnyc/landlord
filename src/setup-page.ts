/**
 * The setup page: drop in contacts, a spreadsheet, a photo or a PDF, check
 * what was read, and add everyone at once. Served by npm run live on this
 * computer only. It shows and changes everyone on the line, so it never
 * listens beyond 127.0.0.1 and refuses requests from any other site.
 */
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Ai } from "./ai.js";
import { isQuietHour } from "./compliance.js";
import { addRows, checkRows, type Found, type Row } from "./people.js";
import { readAll, readFile, readText } from "./read-files.js";
import type { Outbound, State } from "./types.js";

const PAGE = new URL("../public/setup.html", import.meta.url);
const MAX = 40_000_000;

export type SetupPage = {
  port: number;
  ai: Pick<Ai, "readPeople">;
  state: () => State;
  /** Runs `work` in turn with incoming texts, saves, and sends what it returns. */
  add: (work: () => Outbound[]) => Promise<void>;
};

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX) throw new Error("too big");
    parts.push(chunk as Buffer);
  }
  const body: unknown = JSON.parse(Buffer.concat(parts).toString("utf8"));
  return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 300) : null);
const num = (v: unknown) => (typeof v === "number" || (typeof v === "string" && v.trim()) ? Number(String(v).replace(/[$,]/g, "")) || null : null);
/** Only the fields a row has, whatever the page sent. */
const asRows = (v: unknown): Found[] =>
  (Array.isArray(v) ? v : []).slice(0, 2000).map((r: Record<string, unknown>) => ({
    kind: r?.kind === "tenant" || r?.kind === "repair" ? r.kind : null,
    name: str(r?.name), phone: str(r?.phone), address: str(r?.address), rent: num(r?.rent), rentDue: num(r?.rentDue), trade: str(r?.trade), town: str(r?.town),
  }));

export function startSetupPage(page: SetupPage): Server {
  const server = createServer(async (req, res) => {
    const json = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
    // The Host check stops another site from pointing its own name at this computer.
    const host = req.headers.host ?? "";
    const { port } = server.address() as { port: number };
    if (![`localhost:${port}`, `127.0.0.1:${port}`].includes(host)) return void res.writeHead(403).end();
    if (req.method === "GET" && req.url === "/") {
      return void res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY", "referrer-policy": "no-referrer" }).end(readFileSync(PAGE));
    }
    if (req.method === "GET" && req.url === "/people") {
      const s = page.state();
      return json(200, {
        landlords: s.landlords.map((l) => l.name),
        tenants: s.units.map((u) => ({ name: u.tenant.name, address: u.address })),
        repair: s.vendors.filter((v) => v.textable !== false).map((v) => ({ name: v.name, trade: v.trade })),
      });
    }
    if (req.method !== "POST" || req.headers.origin !== `http://${host}` || !/^application\/json/.test(req.headers["content-type"] ?? "")) return void res.writeHead(404).end();
    try {
      const body = await readJson(req);
      if (req.url === "/read") {
        const files = (Array.isArray(body.files) ? body.files : []).slice(0, 20).map((f: Record<string, unknown>) => ({ name: String(f?.name ?? ""), type: String(f?.type ?? ""), data: Buffer.from(String(f?.data ?? ""), "base64") }));
        const text = typeof body.text === "string" ? body.text.trim() : "";
        const read = [...files.map((f) => ({ ...readFile(f), name: f.name })), ...(text ? [{ ...readText(text), name: "" }] : [])];
        const named = read.map((r) => (r.problem && r.name ? { ...r, problem: `${r.name}: ${r.problem}` } : r));
        const { people, problems } = await readAll(named, page.ai.readPeople);
        return json(200, { rows: checkRows(page.state(), people), problems });
      }
      if (req.url === "/check") return json(200, { rows: checkRows(page.state(), asRows(body.rows)) });
      if (req.url === "/add") {
        const rows = asRows(body.rows);
        const checked = checkRows(page.state(), rows);
        if (!rows.length || checked.some((r) => r.problem)) return json(400, { rows: checked, error: "Some rows still need fixing." });
        if (checked.some((r) => r.kind === "tenant") && body.agreed !== true) return json(400, { rows: checked, error: "Tenants have to agree to get texts first." });
        let added: Row[] = [];
        await page.add(() => {
          const s = page.state();
          const done = addRows(s, checked, "The landlord, on the setup page,", new Date());
          added = done.added;
          return [...(added.length ? s.landlords.map((l) => ({ to: l.phone, body: `Added to the line: ${added.map((r) => r.name).join(", ")}.`.slice(0, 1500) })) : []), ...done.out];
        });
        return json(200, { added: added.length, later: isQuietHour(new Date()) && added.some((r) => r.kind === "tenant") });
      }
      res.writeHead(404).end();
    } catch (error) {
      console.error("setup page:", error);
      json(400, { error: "That didn't work. Try again, or try fewer files at once." });
    }
  });
  server.on("error", (error) => console.error(`The setup page couldn't start: ${error.message}`));
  server.listen(page.port, "127.0.0.1", () => {
    if (page.port) console.log(`Add people from contacts, spreadsheets or photos: http://localhost:${page.port}`);
  });
  return server;
}
