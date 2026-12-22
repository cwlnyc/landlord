import { createHmac, timingSafeEqual } from "node:crypto";
import type { InFile } from "./read-files.js";

/**
 * The few pieces of Twilio the repair line needs, with no SDK: check that
 * an incoming text really came from Twilio, read it, and send a text.
 */

export type TwilioConfig = {
  accountSid: string;
  authToken: string;
  /** The repair line's own number, e.g. +12035550100. */
  from: string;
};

/** "+1 203 555 0101" or "(203) 555-0101" -> "+12035550101". */
export function toE164(phone: string): string {
  const d = phone.replace(/\D/g, "");
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d.startsWith("1")) return `+${d}`;
  return phone.trim().startsWith("+") ? `+${d}` : phone.trim();
}

/**
 * Twilio signs each webhook: HMAC-SHA1 of the full URL followed by every
 * POST field (sorted by name, name then value), keyed with the auth token,
 * base64. Anything that fails this check didn't come from Twilio, and
 * acting on it would let anyone on the internet send texts as the line.
 */
export function signatureFor(authToken: string, url: string, params: Record<string, string>): string {
  const data = Object.keys(params)
    .sort()
    .reduce((acc, key) => acc + key + params[key], url);
  return createHmac("sha1", authToken).update(data, "utf8").digest("base64");
}

export function isFromTwilio(
  authToken: string,
  url: string,
  params: Record<string, string>,
  signature: string | undefined,
): boolean {
  if (!signature) return false;
  const expected = Buffer.from(signatureFor(authToken, url, params));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/**
 * The text a webhook carries. A shared contact arrives as a picture
 * message with a vCard attached, so its card is fetched and used as the
 * body (the engine reads cards that start with BEGIN:VCARD).
 */
export async function readInbound(
  cfg: TwilioConfig,
  params: Record<string, string>,
): Promise<{ from: string; text: string; media: string[]; files: () => Promise<InFile[]> }> {
  const from = params.From ?? "";
  let text = params.Body ?? "";
  const count = Number(params.NumMedia ?? 0);
  const media: string[] = [];
  const cards: string[] = [];
  const attached: { type: string; url: string }[] = [];
  for (let i = 0; i < count; i++) {
    const type = params[`MediaContentType${i}`] ?? "";
    const url = params[`MediaUrl${i}`];
    if (!url) continue;
    if (/vcard|x-vcard|text\/directory/i.test(type)) {
      const res = await fetch(url, { headers: { authorization: basic(cfg) } });
      if (res.ok) cards.push(await res.text());
      continue;
    }
    if (!/^(video|audio)\//i.test(type)) attached.push({ type, url });
    if (/^(image|video)\//i.test(type)) {
      // A tenant's photo of the problem: passed on to the repair person as is.
      media.push(url);
    }
  }
  // Several contacts shared at once come as several cards; all of them count.
  if (cards.length) text = cards.join("\n");
  /** Downloads what was attached, for a landlord sending a photo or file of who to add. Only called for landlords. */
  const files = async () => {
    const got: InFile[] = [];
    for (const a of attached) {
      const res = await fetch(a.url, { headers: { authorization: basic(cfg) } });
      if (res.ok) got.push({ type: a.type, data: Buffer.from(await res.arrayBuffer()) });
    }
    return got;
  };
  return { from, text, media, files };
}

function basic(cfg: TwilioConfig): string {
  return `Basic ${Buffer.from(`${cfg.accountSid}:${cfg.authToken}`).toString("base64")}`;
}

/** Sends one text. Throws with Twilio's message if it's refused. */
export async function sendSms(cfg: TwilioConfig, to: string, body: string, media: string[] = []): Promise<void> {
  const form = new URLSearchParams({ From: cfg.from, To: toE164(to), Body: body });
  // A picture message: Twilio fetches each link and attaches it (MMS costs more than a plain text).
  for (const url of media) form.append("MediaUrl", url);
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${cfg.accountSid}/Messages.json`, {
    method: "POST",
    headers: {
      authorization: basic(cfg),
      "content-type": "application/x-www-form-urlencoded",
    },
    body: form,
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Twilio refused the text to ${toE164(to)} (${res.status}): ${detail}`);
  }
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** Sounds like a person. Twilio still calls these voices a beta, so the second call of each pair uses the older, proven one. */
const VOICE = "Polly.Joanna-Generative";
const PLAIN_VOICE = "Polly.Joanna";

/** The call: the message, a chance to press 1, then once more. Nothing pressed (or voicemail) still hears it all. */
export function callTwiml(say: string, answerUrl: string, plain = false): string {
  const voice = plain ? PLAIN_VOICE : VOICE;
  const once = `<Gather input="dtmf" numDigits="1" timeout="4" action="${xml(answerUrl)}" method="POST"><Say voice="${voice}">${xml(say)}</Say><Pause length="1"/><Say voice="${voice}">To stop these calls, press 1.</Say></Gather>`;
  return `<Response><Pause length="1"/>${once}<Pause length="1"/>${once}</Response>`;
}

/** What they hear after pressing something. */
export const pressedTwiml = (gotIt: boolean) =>
  `<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="${PLAIN_VOICE}">${gotIt ? "Got it. I'll stop calling. The phone number is in your texts. Goodbye." : "Sorry, press 1 on the next call to stop them. Goodbye."}</Say></Response>`;

/**
 * Calls someone and reads them a short message. Only for landlords who said
 * CALLS ON: alerts.ts decides who and when.
 */
export async function placeCall(cfg: TwilioConfig, to: string, say: string, answerUrl: string, plain = false): Promise<void> {
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${cfg.accountSid}/Calls.json`, {
    method: "POST",
    headers: { authorization: basic(cfg), "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ From: cfg.from, To: toE164(to), Timeout: "40", Twiml: callTwiml(say, answerUrl, plain) }),
  });
  if (!res.ok) throw new Error(`Twilio refused the call to ${toE164(to)} (${res.status}): ${await res.text()}`);
}

/**
 * Points the number's "A message comes in" webhook at `url` (HTTP POST),
 * the same as doing it in the console. Returns what it was before.
 */
export async function setWebhook(cfg: TwilioConfig, url: string): Promise<string> {
  const base = `https://api.twilio.com/2010-04-01/Accounts/${cfg.accountSid}/IncomingPhoneNumbers`;
  const list = await fetch(`${base}.json?PhoneNumber=${encodeURIComponent(cfg.from)}`, {
    headers: { authorization: basic(cfg) },
  });
  if (!list.ok) throw new Error(`Twilio wouldn't list numbers (${list.status}): check the SID and Auth Token.`);
  const found = ((await list.json()) as { incoming_phone_numbers: { sid: string; sms_url: string }[] })
    .incoming_phone_numbers[0];
  if (!found) throw new Error(`${cfg.from} isn't a number on this Twilio account: check TWILIO_NUMBER.`);
  const res = await fetch(`${base}/${found.sid}.json`, {
    method: "POST",
    headers: { authorization: basic(cfg), "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ SmsUrl: url, SmsMethod: "POST" }),
  });
  if (!res.ok) throw new Error(`Twilio wouldn't update the webhook (${res.status}): ${await res.text()}`);
  return found.sms_url;
}

/** An empty reply: the line answers by sending its own texts instead. */
export const EMPTY_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';
