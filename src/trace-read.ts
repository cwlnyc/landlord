/** Turns what Twilio says about recent texts into plain words. Pure; trace.ts does the asking. */
export type Msg = { direction: string; from: string; to: string; body: string; status: string; error_code: number | null; date_created: string };

/** Only the last four digits, so the output is safe to paste anywhere. */
export const short = (phone: string) => `…${phone.replace(/\D/g, "").slice(-4)}`;

const WHY: Record<number, string> = {
  21610: "that phone texted STOP, so the carrier blocks everything. Text START from it.",
  30003: "that phone was off or had no signal.",
  30004: "that phone has this number blocked.",
  30005: "that number doesn't exist or isn't in service.",
  30006: "that number can't get texts (a landline?).",
  30007: "the carrier's spam filter blocked it. Sending the same words over and over can do that: wait a while, then change the wording.",
  30034: "the number isn't fully tied to the approved campaign yet.",
  11200: "Twilio couldn't reach your Mac: npm run live wasn't running, the Mac was asleep, or the tunnel died.",
};
export const why = (code: number) => WHY[code] ?? `Twilio error ${code} (twilio.com/docs/api/errors/${code}).`;

/** One line for each text, oldest first, and what looks wrong. */
export function readMessages(list: Msg[]): { lines: string[]; problems: string[] } {
  const msgs = [...list].sort((a, b) => Date.parse(a.date_created) - Date.parse(b.date_created));
  const problems = new Set<string>();
  const lines = msgs.map((m) => {
    const inbound = m.direction === "inbound";
    const at = new Date(m.date_created).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" });
    const lost = !inbound && ["failed", "undelivered"].includes(m.status);
    if (lost) problems.add(`A text to ${short(m.to)} was never delivered: ${m.error_code ? why(m.error_code) : "Twilio gave no reason."}`);
    return `${at}  ${inbound ? `from ${short(m.from)}` : `to   ${short(m.to)}`}  ${inbound ? "arrived" : m.status}${m.error_code ? ` (${m.error_code})` : ""}  "${m.body.replace(/\s+/g, " ").slice(0, 45)}"`;
  });
  for (const m of msgs.filter((x) => x.direction === "inbound")) {
    const t = Date.parse(m.date_created);
    // Too fresh to judge: an answer can take a few seconds.
    if (Date.now() - t < 20_000) continue;
    if (!msgs.some((x) => x.direction !== "inbound" && x.to === m.from && Date.parse(x.date_created) >= t && Date.parse(x.date_created) - t < 3 * 60_000)) {
      problems.add(`"${m.body.slice(0, 40)}" from ${short(m.from)} reached Twilio, but the line sent nothing back to that phone.`);
    }
  }
  return { lines, problems: [...problems] };
}
