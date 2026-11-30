// npm run init: starts data/real.json with just the landlords. Everyone else is added by text
// (ADD for tenants, a shared contact card for repair people), so nobody has to edit the file.
import { existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { formatPhone } from "./setup.js";
import type { State } from "./types.js";

const FILE = new URL("../data/real.json", import.meta.url);
if (existsSync(FILE)) {
  console.log("data/real.json already exists, so nothing changed. Add people by text instead (text HELP to the line).");
  process.exit(0);
}
const rl = createInterface({ input: process.stdin, terminal: false });
const lines = rl[Symbol.asyncIterator]();
/** One answer per line; reading the lines as a stream also works when answers are piped in. */
async function ask(prompt: string): Promise<string> {
  process.stdout.write(prompt);
  const next = await lines.next();
  if (next.done) {
    console.log("\nStopped before finishing; nothing saved.");
    process.exit(1);
  }
  return next.value;
}
const landlords: State["landlords"] = [];
console.log("Who runs the rentals? Everyone you add here gets every update and can answer. Press Enter on an empty name when done.\n");
for (;;) {
  const name = (await ask(`Landlord ${landlords.length + 1} name${landlords.length ? " (Enter if that's everyone)" : ""}: `)).trim();
  if (!name) {
    if (landlords.length) break;
    continue;
  }
  let phone = "";
  while (phone.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "").length !== 10) phone = await ask(`${name}'s cell number: `);
  landlords.push({ name, phone: formatPhone(phone) });
}
rl.close();
const state: State = { landlords, units: [], vendors: [], repairs: [], nextId: 1 };
writeFileSync(FILE, JSON.stringify(state, null, 2) + "\n");
console.log(`\nSaved data/real.json with ${landlords.map((l) => l.name).join(" and ")}.`);
console.log("Once the line is running, text it from a landlord's phone:");
console.log("  ADD MARIA 203-555-0201 12 Oak St, Naugatuck, Unit 1   (each tenant, after they've agreed)");
console.log("  share a repair person's contact card                   (each plumber, electrician...)");
console.log("  TENANTS                                                 (check who's on)");
