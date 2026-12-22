/** Someone with a phone: a landlord or a tenant. */
export type Person = {
  name: string;
  phone: string;
  /** The language they text in ("Spanish"); missing means English. */
  lang?: string;
};

/** A rental unit and who lives there. */
export type Unit = {
  id: string;
  address: string;
  /** Where to search for repair people. Read from the address if missing. */
  town?: string;
  /** The state, spelled out, if the landlord named it. */
  state?: string;
  tenant: Person;
  /** Monthly rent in dollars. No rent, no reminders for this unit. */
  rent?: number;
  /** Day of the month rent is due (default 1; 31 means the last day). */
  rentDue?: number;
};

/** A business the search turned up, for the landlord to call. */
export type Found = {
  name: string;
  phone: string;
  rating?: number | null;
  reviews?: number | null;
  /** Short and useful: "open 24 hours", "emergency service". */
  note?: string | null;
  /** The trade searched for; set when results are saved. */
  trade?: string;
};

/**
 * A repair person. `code` is the short word a landlord texts to pick them,
 * like "JOHN" or "HVAC", the same way Mom names them in her phone.
 */
export type Vendor = {
  code: string;
  name: string;
  trade: string;
  town: string;
  phone: string;
  /** The language they text in ("Spanish"); missing means English. */
  lang?: string;
  /**
   * False for a business found by search and booked by phone: it never
   * signed up for texts and may be a landline, so the bot never texts it.
   */
  textable?: boolean;
};

export type RepairStatus =
  | "new" // tenant reported it; nobody asked yet
  | "asking-vendor" // waiting for the repair person to name a time
  | "asking-tenant" // waiting for the tenant to say they'll be home
  | "confirmed" // time agreed by both
  | "done"
  | "cancelled";

export type Repair = {
  id: number;
  unitId: string;
  text: string;
  status: RepairStatus;
  createdAt: string;
  vendorCode?: string;
  /** The proposed or agreed visit, as an ISO time. */
  slot?: string;
  /** Set once the day-before reminder went out. */
  reminded?: boolean;
  /** Set once the landlord was asked whether it got fixed. */
  checkedBack?: boolean;
  /** Who the bot suggested, waiting on the landlord's YES. */
  suggested?: string;
  /** Someone's needed today: from the AI, the landlord ("it can wait"), or the words. */
  urgent?: boolean;
  /** The trade the job needs, from the words or the AI; else read from `text`. */
  trade?: string;
  /** Started by routine upkeep rather than a tenant's report. */
  upkeep?: boolean;
  /** Repair people who already said no, so they aren't suggested again. */
  tried?: string[];
  /** What the tenant added after reporting it ("kitchen sink, since this morning"). */
  details?: string[];
  /** How many more texts from the tenant count as details of this repair, not new ones. */
  intakeLeft?: number;
  /** Photos and videos the tenant sent about it (links), passed on to the repair person. */
  photos?: string[];
  /**
   * The repair person asked something ("what's the issue? can I see a pic?").
   * Until they text again, the tenant's texts go to them, photos included.
   */
  question?: string;
  /** Set once the tenant's first answer to `question` went over. */
  answered?: boolean;
  /** What talking with the tenant turned up, for whoever comes. */
  findings?: string;
  /** The line walking the tenant through a simple fix first (troubleshoot.ts). */
  troubleshoot?: import("./troubleshoot.js").TroubleshootState;
  /** Times the repair person offered (ISO), when there was more than one; the tenant picks. */
  offers?: string[];
};

export type State = {
  /** Everyone who runs the rentals. All get the updates; any can reply. */
  landlords: Person[];
  units: Unit[];
  vendors: Vendor[];
  repairs: Repair[];
  nextId: number;
  /** Search results per repair id, numbered as the landlord saw them. */
  found?: Record<string, Found[]>;
  /** The repair the latest search was for, so "BOOKED 1 …" needs no id. */
  lastFound?: number;
  /** The last text the line sent each number, so a short answer is read in context. */
  lastSent?: Record<string, string>;
  /** Landlords (digits) who said yes to being called about emergencies. */
  callMe?: string[];
  /** Repairs to call the landlords about until one of them answers. */
  alerts?: import("./alerts.js").Alert[];
  /** When each landlord last texted, so a reply at 11pm isn't held until morning. */
  awake?: Record<string, string>;
  /** Texts to landlords waiting for 8am. */
  held?: Outbound[];
  /** Whether the landlords were told about emergency calls. */
  callsOffered?: boolean;
  /** When the line and each tenant or repair person last texted, either way: mid-conversation, texts don't repeat who's writing. */
  lastTalk?: Record<string, string>;
  /** People a landlord just sent a message through the line: their next text goes back to the landlords. */
  relay?: string[];
  /** The last few things said in conversation with someone, by number. */
  chat?: Record<string, { who: "them" | "line"; text: string }[]>;
  /** Landlords the line just asked "what kind of repair person?", by number, with the repair. */
  pendingFind?: Record<string, number>;
  /** A tenant said a repair is over: landlord number -> the repair they were asked to close. */
  pendingClose?: Record<string, number>;
  /** Asked "what town is it in?" before a search: landlord number -> what to search for once they answer. */
  pendingTown?: Record<string, { repairId: number; trade: string } | { unitId: string }>;
  /** The web search running right now, so nobody has to wonder. */
  searching?: { repairId: number; trade: string; town: string; at: string; /** The town was wrong: don't send the results. */ dropped?: boolean };
  /** The last town saved for a home and what it was before, so UNDO can take it back. */
  townChange?: { unitId: string; at: string; was?: { town: string; state?: string }; search?: { repairId: number; trade: string } };
  /** Landlords the line asked who they booked (after a search, or a call-back). */
  pendingBook?: Record<string, { repairId: number; code?: string }>;
  /** Landlords asked whether a tenant's rent came in, by number, with the unit. */
  pendingPaid?: Record<string, string>;
  /** An ADD or REMOVE waiting on the landlord's YES, by landlord number (setup.ts). */
  pendingSetup?: Record<string, import("./setup.js").PendingSetup>;
  /** Newly imported tenants (digits) still to get their first text, once it's daytime. */
  toIntroduce?: string[];
  /** A shared contact whose trade the bot asked about. */
  pendingContact?: { name: string; phone: string };
  /** Rent the landlord marked paid. Tracking only; no money moves. */
  payments?: import("./rent.js").Payment[];
  /** When rent tracking began; nothing due before it gets a notice. */
  rentSince?: string;
  /** Rent texts already sent, by "unitId|2026-11". */
  rentNotices?: Record<string, string[]>;
  /** Numbers (digits) that texted STOP. Never texted until they text START. */
  optedOut?: string[];
  /** Numbers that got the first-text explanation (who, why, how to stop). */
  welcomed?: string[];
  /** How and when each number agreed or opted out, kept as a record. */
  consent?: Record<string, { at: string; how: string }>;
  /**
   * Routine upkeep the landlord turned on (upkeep.ts keys), and the month each
   * job was last started at each building ("furnace|12 Oak St, Naugatuck").
   */
  upkeep?: { on: string[]; sent: Record<string, string>; lastAt?: string };
  /** Defaults: remind 3 days before, late notice 5 days after, at 9am. */
  rentSettings?: { remindDaysBefore?: number; graceDays?: number; hour?: number };
};

/** A text to send. The simulator shows it; later Twilio sends it. */
export type Outbound = {
  to: string;
  body: string;
  /** Links to photos or videos sent along (a picture message). */
  media?: string[];
  /** How much it matters to a landlord (alerts.ts). Nothing means it can wait. */
  level?: import("./alerts.js").Level;
  /** The answer to someone reporting danger: goes out even if they had opted out. */
  safety?: boolean;
};
