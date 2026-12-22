/**
 * Reading the town and state out of an address as people text it:
 * "12 Oak St, Naugatuck, Unit 1", "5 Main St, Apt 2B, Brooklyn, NY 11201",
 * or just "12 Oak St, Unit 1", which names no town at all. A search needs a
 * real town, so an unknown one is "" and the landlord is asked.
 */
const STATES: Record<string, string> = Object.fromEntries(
  ("AL Alabama|AK Alaska|AZ Arizona|AR Arkansas|CA California|CO Colorado|CT Connecticut|DE Delaware|DC Washington DC|FL Florida|GA Georgia|HI Hawaii|ID Idaho|IL Illinois|IN Indiana|IA Iowa|KS Kansas|KY Kentucky|LA Louisiana|ME Maine|MD Maryland|MA Massachusetts|MI Michigan|MN Minnesota|MS Mississippi|MO Missouri|MT Montana|NE Nebraska|NV Nevada|NH New Hampshire|NJ New Jersey|NM New Mexico|NY New York|NC North Carolina|ND North Dakota|OH Ohio|OK Oklahoma|OR Oregon|PA Pennsylvania|RI Rhode Island|SC South Carolina|SD South Dakota|TN Tennessee|TX Texas|UT Utah|VT Vermont|VA Virginia|WA Washington|WV West Virginia|WI Wisconsin|WY Wyoming")
    .split("|")
    .map((s) => [s.slice(0, 2), s.slice(3)]),
);

/** "Unit 1", "Apt 2B", "#3", "2nd floor", "basement", "2B": not a town. */
const UNIT = /^(?:#|(?:unit|apt|apartment|suite|ste|floor|fl|room|rm|bldg|building)\b|\d|(?:first|second|third|fourth|top|upper|lower|front|rear|left|right|basement|attic|upstairs|downstairs|ground)\b)/i;

/** Words no town is made of. Anything with one is someone talking: "this is taking so long", "idk", "wrong town". */
const TALK = /\b(?:what|whats|how|hows|why|when|whens|where|wheres|who|whos|is|isnt|are|arent|was|do|does|doesnt|did|didnt|done|can|cant|could|will|wont|would|should|this|that|thats|these|those|it|its|im|ive|i|you|your|youre|my|me|we|they|he|she|him|her|so|too|not|no|yes|yeah|yep|nope|ok|okay|taking|takes|took|forever|search|searching|searches|looking|find|finding|hurry|slow|wait|waiting|still|already|yet|just|now|later|today|tonight|tomorrow|soon|please|pls|plz|thanks|thank|thx|ty|cool|awesome|perfect|hello|hey|hi|bro|dude|lol|lmao|wtf|tf|idk|dunno|know|dont|need|want|got|get|undo|wrong|right now|nvm|nevermind|never mind|sounds|call|calling|tell|text|send|help|fix|fixed|sorry|stupid|town|tenant|landlord|plumber|electrician)\b/i;
/** Fine inside a name (Long Beach, Great Neck), but not one alone. */
const ONLY = /^(?:long|great|good|nice|sure|fine|bad|hold|on|up|and|but|the|a|same|here|there|home|nothing|something|anything|really|very|\s)+$/i;

/** Whether this could be a town's name at all. Strict, because the answer is saved and searched with. */
export function isTown(text: string): boolean {
  const t = text.trim();
  return t.length <= 30 && t.split(/\s+/).length <= 4 && /^\p{L}[\p{L}.'’ -]+$/u.test(t) && !TALK.test(t.replace(/['’]/g, "")) && !ONLY.test(t);
}

/** "Brooklyn, NY 11201" / "Hamden CT" / "Naugatuck" -> the town, and the state if it's named. */
export function readPlace(text: string): { town: string; state?: string } {
  let town = "";
  let state: string | undefined;
  for (const raw of text.split(",")) {
    let part = raw.trim().replace(/\s*\b\d{5}(?:-\d{4})?$/, "").replace(/\b(?:usa|united states)$/i, "").trim();
    if (!part || UNIT.test(part)) continue;
    const abbr = part.match(/(?:^|\s)([A-Za-z]{2})\.?$/)?.[1]?.toUpperCase();
    if (abbr && STATES[abbr]) {
      state = STATES[abbr];
      part = part.slice(0, -2).trim();
    } else if (town && Object.values(STATES).some((s) => s.toLowerCase() === part.toLowerCase())) {
      state = Object.values(STATES).find((s) => s.toLowerCase() === part.toLowerCase());
      part = "";
    }
    if (part && !town) {
      if (!isTown(part)) return { town: "" };
      town = part;
    }
  }
  return { town, ...(state ? { state } : {}) };
}

/** The same, for a full address: the first part is the street. */
export const placeOfAddress = (address: string) => readPlace(address.split(",").slice(1).join(","));
