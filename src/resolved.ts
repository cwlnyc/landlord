/**
 * "False alarm", "never mind", "it's working now": a tenant taking back a
 * repair. Read from the words here; anything less plain goes to the AI
 * (ai.ts). Either way nothing closes on a tenant's word alone: the landlord
 * hears it and decides. Pure like the engine.
 */
const FALSE_ALARM = /\bfalse alarms?\b|\bfalse alert\b|\bnever ?mind\b|\bnvm\b|^(?:please |pls )?(?:ignore|disregard) (?:that|this|it|my (?:last )?(?:text|message))\b/i;
const FIXED =
  /\b(?:fixed itself|(?:i|we|he|she|they) (?:just )?fixed it|got it (?:working|fixed)|(?:it|that|this|everything|heat|water|power|toilet|sink)(?:'?s| is| are)? (?:all )?(?:fixed|(?:working|running|fine|ok|okay|good|back|back on)(?: again)? now|working again|back on)|(?:started|came) (?:working|back on)(?: again)?|stopped (?:leaking|dripping|beeping|chirping))\b/i;
// "it's NOT a false alarm", "fixed but now the sink...": not plainly over.
const NOT_OVER = /\b(?:but|except|however|still|not|never(?! ?mind)|also|again and again|keeps?)\b|n'?t\b/i;

/** "alarm": taken back outright. "fixed": works now. "ask": not plain either way. */
export function readResolved(text: string): "alarm" | "fixed" | "ask" {
  if (text.length > 160 || NOT_OVER.test(text)) return "ask";
  if (FALSE_ALARM.test(text)) return "alarm";
  if (FIXED.test(text)) return "fixed";
  return "ask";
}

/** Someone could be hurt (gas, smoke, sparks), unlike a leak, which only does damage. "False alarm" about one of these gets a phone call first. */
export const isHazard = (text: string) =>
  /\b(?:gas+|carbon monoxide|co (?:alarm|detector)|smok\w*|fire|flames?|burn\w*|spark\w*|shock\w*|electrocut\w*|explo\w*|sewage|dizzy|headache|unconscious)\b/i.test(text);
