import { existsSync } from "node:fs";
import { readMessages, short, why, type Msg } from "./trace-read.js";
import { toE164 } from "./twilio.js";

/**
 * npm run trace: what happened to the last texts, from Twilio's side. The line
 * only knows Twilio took a text, not whether it arrived, and it can't see one
 * that never reached it. Only reads: it sends nothing and changes nothing.
 * Safe to paste: no keys, and only the last four digits of phone numbers.
 */
const ENV = new URL("../.env.local", import.meta.url);
if (existsSync(ENV)) process.loadEnvFile(ENV);
const env = (n: string) => process.env[n]?.trim() ?? "";
const sid = env("TWILIO_ACCOUNT_SID"), token = env("TWILIO_AUTH_TOKEN"), number = toE164(env("TWILIO_NUMBER"));
if (!sid || !token || !env("TWILIO_NUMBER")) {
  console.error("The Twilio settings are missing from .env.local. Run npm run check.");
  process.exit(1);
}
const get = async (url: string) => {
  const res = await fetch(url, { headers: { authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}` }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`Twilio said ${res.status}`);
  return res.json() as Promise<any>;
};
const base = `https://api.twilio.com/2010-04-01/Accounts/${sid}`;
const up = async (url: string) => {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(8000) })).ok;
  } catch {
    return false;
  }
};
const problems: string[] = [];

try {
  const [sent, got, calls, alerts, numbers, here] = await Promise.all([
    get(`${base}/Messages.json?PageSize=20&From=${encodeURIComponent(number)}`),
    get(`${base}/Messages.json?PageSize=10&To=${encodeURIComponent(number)}`),
    get(`${base}/Calls.json?PageSize=5&From=${encodeURIComponent(number)}`),
    get("https://monitor.twilio.com/v1/Alerts?PageSize=10").catch(() => ({ alerts: [] })),
    get(`${base}/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(number)}`),
    up(`http://localhost:${env("PORT") || "4301"}/health`),
  ]);

  console.log("\nIs the line reachable?");
  const hook: string = numbers.incoming_phone_numbers?.[0]?.sms_url ?? "";
  const reachable = /\/sms$/.test(hook) && (await up(hook.replace(/\/sms$/, "/health")));
  console.log(`  ${here ? "✓" : "✗"} npm run live is running on this Mac`);
  console.log(`  ${reachable ? "✓" : "✗"} Twilio's address for it works`);
  if (!here) problems.push("npm run live isn't running, so nothing can answer. Start it.");
  else if (!reachable) problems.push("The line is running, but Twilio can't reach it. Press Ctrl + C in its window and run npm run live again.");

  const read = readMessages([...sent.messages, ...got.messages] as Msg[]);
  problems.push(...read.problems);
  console.log("\nLast texts:");
  for (const l of read.lines) console.log(`  ${l}`);

  console.log("\nLast calls:");
  for (const c of [...calls.calls].reverse()) console.log(`  ${new Date(c.start_time ?? c.date_created).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}  to ${short(c.to)}  ${c.status}, ${c.duration ?? 0}s`);

  const recent = (alerts.alerts as { error_code: string; date_created: string }[]).filter((a) => Date.now() - Date.parse(a.date_created) < 2 * 3600_000);
  if (recent.length) {
    console.log("\nErrors Twilio logged in the last 2 hours:");
    for (const a of recent) console.log(`  ${new Date(a.date_created).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}  ${a.error_code}: ${why(Number(a.error_code))}`);
  }

  console.log(problems.length ? `\nWhat looks wrong:\n${[...new Set(problems)].map((p) => `  ✗ ${p}`).join("\n")}` : "\nNothing looks wrong from Twilio's side.");
} catch (error) {
  console.error(`Couldn't ask Twilio: ${error instanceof Error ? error.message : error}. If it said 401, the SID or Auth Token in .env.local is wrong.`);
  process.exit(1);
}
