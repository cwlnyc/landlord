import { createServer } from "node:http";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { makeAi } from "./ai.js";
import { dueCalls, landlordAnswered } from "./alerts.js";
import { digits, tick } from "./engine.js";
import { safetyTip } from "./intake.js";
import { lifeSafety } from "./troubleshoot.js";
import { prepareOutbound } from "./compliance.js";
import { receive } from "./interpret.js";
import "./inflate.js";
import { startSetupPage } from "./setup-page.js";
import { findCloudflared, startTunnel } from "./tunnel.js";
import { translateOut } from "./translate.js";
import { EMPTY_TWIML, isFromTwilio, placeCall, pressedTwiml, readInbound, sendSms, setWebhook, toE164, type TwilioConfig } from "./twilio.js";
import type { Outbound, State } from "./types.js";

/**
 * The real repair line: Twilio posts each text to /sms, the same engine as
 * the simulator decides what to send, and the replies go out as real
 * texts. Reminders are checked every minute.
 *
 *   npm run live
 *
 * Needs in .env.local: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_NUMBER.
 * With PUBLIC_URL empty it starts its own Cloudflare quick tunnel and points
 * the Twilio webhook at it, so nothing is copied by hand; set PUBLIC_URL
 * only when the line has a fixed address (a host, or a tunnel you run). Starts from
 * data/real.json; keeps its state in data/live-state.json. Both gitignored.
 *
 * While testing, set ALLOW_ONLY to a comma-separated list of numbers: texts
 * to anyone else are logged instead of sent.
 */

try {
  process.loadEnvFile(new URL("../.env.local", import.meta.url));
} catch {
  // Checked below.
}

function need(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    console.error(`Missing ${name} in .env.local. See .env.example.`);
    process.exit(1);
  }
  return value;
}

const cfg: TwilioConfig = {
  accountSid: need("TWILIO_ACCOUNT_SID"),
  authToken: need("TWILIO_AUTH_TOKEN"),
  from: toE164(need("TWILIO_NUMBER")),
};
// Set before the server listens: from PUBLIC_URL, or from the tunnel below.
let WEBHOOK_URL = "";
/** Where Twilio says which key was pressed on a call. */
const CALL_URL = () => WEBHOOK_URL.replace(/\/sms$/, "/call");
const PORT = Number(process.env.PORT ?? 4301);
const ALLOW_ONLY = (process.env.ALLOW_ONLY ?? "")
  .split(",")
  .map((p) => digits(p))
  .filter(Boolean);

const SEED = new URL("../data/real.json", import.meta.url);
const STATE = new URL("../data/live-state.json", import.meta.url);
if (!existsSync(STATE) && !existsSync(SEED)) {
  console.error("Missing data/real.json: run npm run init first and answer its questions to the end (it saves when you press Enter on an empty name).");
  process.exit(1);
}
let state: State = JSON.parse(readFileSync(existsSync(STATE) ? STATE : SEED, "utf8"));
delete state.searching; // whatever was running stopped with the last run

function save() {
  // Write then rename, so a crash mid-write never leaves half a file.
  const tmp = new URL("../data/live-state.json.tmp", import.meta.url);
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, STATE);
}

const ai = makeAi();

/** Every number the line may text: landlords, tenants, saved repair people. */
function known(phone: string): boolean {
  const d = digits(phone);
  return (
    state.landlords.some((l) => digits(l.phone) === d) ||
    state.units.some((u) => digits(u.tenant.phone) === d) ||
    state.vendors.some((v) => v.textable !== false && digits(v.phone) === d)
  );
}

/** What matters most goes first, and nobody waits for someone else's texts to finish sending. */
async function deliver(out: Outbound[], since?: number) {
  const people = new Map<string, Outbound[]>();
  for (const o of [...out.filter((x) => x.level), ...out]) if (!people.has(digits(o.to))) people.set(digits(o.to), []);
  for (const o of out) people.get(digits(o.to))!.push(o); // each person's own texts stay in order
  await Promise.all([...people.values()].map((theirs) => deliverTo(theirs, since)));
}

async function deliverTo(out: Outbound[], since?: number) {
  for (const o of out) {
    if (!known(o.to)) {
      console.warn(`Not sent (unknown number ${o.to}): ${o.body}`);
      continue;
    }
    if (ALLOW_ONLY.length && !ALLOW_ONLY.includes(digits(o.to))) {
      console.log(`[ALLOW_ONLY, not sent] to ${o.to}: ${o.body}`);
      continue;
    }
    try {
      await sendSms(cfg, o.to, o.body, o.media).catch(async (error) => {
        if (/refused/.test(String(error))) throw error; // Twilio said no: asking again won't help
        await new Promise((r) => setTimeout(r, 1000));
        await sendSms(cfg, o.to, o.body, o.media);
      });
      console.log(`-> ${o.to}: ${o.body.split("\n")[0]}${o.media?.length ? ` [+${o.media.length} photo]` : ""}${since ? `  (${((Date.now() - since) / 1000).toFixed(1)}s)` : ""}`);
    } catch (error) {
      console.error(String(error));
    }
  }
}

const early = new Set<string>();
/** A tenant texted and no landlord is being told: says why, since that's the first thing anyone would ask. */
function whyNoLandlord(from: string, out: Outbound[]) {
  const texted = [...early, ...out.map((o) => digits(o.to))];
  early.clear();
  if (!state.units.some((u) => digits(u.tenant.phone) === digits(from))) return;
  for (const l of state.landlords) {
    const d = digits(l.phone);
    if (texted.includes(d)) continue;
    if (state.optedOut?.includes(d)) console.log(`   ${l.name} isn't told: they texted STOP. They have to text START to come back.`);
    else if (state.held?.some((o) => digits(o.to) === d)) console.log(`   ${l.name} is told at 8am (nothing urgent, and calls are on).`);
    else console.log(`   ${l.name} isn't told about this one: it's part of a conversation that's still going.`);
  }
}

/** Handling a danger text broke: the safety step and the landlords' alert still go out, with nothing clever in between. */
async function lastResort(from: string, text: string, error: unknown) {
  console.error("Failed on a danger text, sending the basics:", error);
  const who = state.units.find((u) => digits(u.tenant.phone) === digits(from));
  if (!who) return;
  await deliver([
    { to: from, body: `${safetyTip(text) ?? "Get everyone somewhere safe."} Call 911 now if anyone could be hurt.` },
    ...state.landlords.filter((l) => !state.optedOut?.includes(digits(l.phone))).map((l) => ({ to: l.phone, body: `EMERGENCY at ${who.address}: ${who.tenant.name} says "${text}". Call them at ${who.tenant.phone}.`, level: "emergency" as const })),
  ]);
}

/** Calls landlords about emergencies nobody has answered yet. */
async function ring() {
  const calls = dueCalls(state, new Date());
  if (!calls.length) return;
  save();
  for (const c of calls) {
    if (ALLOW_ONLY.length && !ALLOW_ONLY.includes(digits(c.to))) {
      console.log(`[ALLOW_ONLY, not called] ${c.to}: ${c.say}`);
      continue;
    }
    try {
      await placeCall(cfg, c.to, c.say, CALL_URL(), c.again);
      console.log(`Calling ${c.to}: ${c.say}`);
    } catch (error) {
      console.error(String(error));
    }
  }
}

// One text at a time for each person, so their own stay in order. Nobody waits for
// anyone else: one stuck AI call once held up every text on the line for 15 minutes.
// Safe because the engine changes the state in one go, never halfway through a wait.
const queues = new Map<string, Promise<void>>();
const inLine = (who: string, job: () => Promise<void>) => {
  const next = (queues.get(who) ?? Promise.resolve()).then(job).catch((error) => console.error("Failed:", error));
  queues.set(who, next);
  return next;
};


const server = createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200).end("ok");
    return;
  }
  const path = req.url?.split("?")[0];
  if (req.method !== "POST" || (path !== "/sms" && path !== "/call")) {
    res.writeHead(404).end();
    return;
  }

  let raw = "";
  for await (const chunk of req) raw += chunk;
  const params = Object.fromEntries(new URLSearchParams(raw));
  const signature = req.headers["x-twilio-signature"];
  if (!isFromTwilio(cfg.authToken, path === "/call" ? CALL_URL() : WEBHOOK_URL, params, typeof signature === "string" ? signature : undefined)) {
    console.warn("Rejected a request that wasn't signed by Twilio (the Twilio webhook must be exactly " + WEBHOOK_URL + ").");
    res.writeHead(403).end();
    return;
  }
  if (path === "/call") {
    // On a call the line placed, To is the landlord who picked up.
    const gotIt = params.Digits === "1";
    if (gotIt) {
      landlordAnswered(state, params.To ?? "", new Date());
      save();
      console.log(`${params.To} pressed 1: no more calls about this.`);
    }
    res.writeHead(200, { "content-type": "text/xml" }).end(pressedTwiml(gotIt));
    return;
  }
  // Answer Twilio right away; the work and the replies happen after.
  res.writeHead(200, { "content-type": "text/xml" }).end(EMPTY_TWIML);

  const since = Date.now();
  const { from, text, media, files } = await readInbound(cfg, params);
  // Danger never waits in line behind a web search. It needs no AI, so it can't get tangled with one.
  const inTurn = lifeSafety(text) ? (job: () => Promise<void>) => job().catch((error) => lastResort(from, text, error)) : (job: () => Promise<void>) => inLine(digits(from), job);
  await inTurn(async () => {
    console.log(`<- ${from}: ${text.split("\n")[0]}${media.length ? ` [+${media.length} photo]` : ""}`);
    // "Looking for plumbers now" goes out as a real text before the search ends.
    const { out, understoodAs } = await receive(state, from, text, new Date(), ai, true, async (sent) => {
      save();
      for (const o of sent) early.add(digits(o.to));
      await deliver(sent, since);
    }, media, files, (job) => {
      const began = Date.now();
      void job()
        .then(async (found) => {
          console.log(`Search finished in ${Math.round((Date.now() - began) / 1000)}s`);
          save();
          await deliver(found);
        })
        .catch((error) => console.error("Failed:", error));
    });
    if (understoodAs) console.log(`   AI read it as: ${understoodAs}`);
    whyNoLandlord(from, out);
    save();
    await deliver(out, since);
    await ring();
  });
});

const fixedUrl = process.env.PUBLIC_URL?.trim().replace(/\/+$/, "").replace(/\/sms$/, "");
if (fixedUrl) {
  WEBHOOK_URL = `${fixedUrl}/sms`;
  console.log(`Using PUBLIC_URL. Twilio webhook must be: ${WEBHOOK_URL} (A message comes in -> Webhook, HTTP POST)`);
} else {
  const bin = findCloudflared();
  if (!bin) {
    console.error("No cloudflared found (looked in ~/bin and the usual places). Download it (see README), or set PUBLIC_URL.");
    process.exit(1);
  }
  console.log("Starting a tunnel...");
  try {
    const tunnel = await startTunnel(bin, PORT);
    WEBHOOK_URL = `${tunnel.url}/sms`;
    tunnel.child.on("exit", () => {
      console.error("\nThe tunnel stopped, so texts can't reach the line. Restart npm run live.");
      process.exit(1);
    });
    process.on("exit", () => tunnel.child.kill());
    await setWebhook(cfg, WEBHOOK_URL);
    console.log(`Tunnel up and Twilio webhook set to ${WEBHOOK_URL}`);
  } catch (error) {
    console.error(String(error instanceof Error ? error.message : error));
    process.exit(1);
  }
}
process.on("SIGINT", () => process.exit(0));

server.listen(PORT, () => {
  console.log(`Repair line LIVE on port ${PORT}, number ${cfg.from}`);
  console.log(ai.live ? "AI on" : "AI off (no ANTHROPIC_API_KEY)");
  for (const l of state.landlords) if (state.optedOut?.includes(digits(l.phone))) console.log(`WARNING: ${l.name} texted STOP, so they get nothing. They have to text START.`);
  if (ALLOW_ONLY.length) for (const l of state.landlords) if (!ALLOW_ONLY.includes(digits(l.phone))) console.log(`WARNING: ${l.name} isn't in ALLOW_ONLY, so they get nothing.`);
  if (ALLOW_ONLY.length) console.log(`Test mode: only texting ${ALLOW_ONLY.length} allowed number(s).`);
});

// Its own port, only on this computer: the tunnel forwards PORT, so the internet can't reach this one.
startSetupPage({
  port: PORT + 1,
  ai,
  state: () => state,
  add: (work) =>
    inLine("setup page", async () => {
      const out = await translateOut(state, prepareOutbound(state, work(), new Date()), ai.translate);
      save();
      void deliver(out); // after answering the page: a long list takes a second a text
    }),
});

setInterval(() => {
  void inLine("clock", async () => {
    const out = await translateOut(state, prepareOutbound(state, tick(state, new Date()), new Date()), ai.translate);
    if (out.length) {
      save();
      await deliver(out);
    }
    await ring();
  });
}, 60_000);
