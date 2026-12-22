# Repair line

Landlords' repair coordination by text message. A tenant texts a problem,
the landlord texts back who to send, the repair person texts a time, the
tenant confirms they'll be home, and everyone gets a reminder. Nobody
downloads an app.

It does by text the two chases a landlord does by hand on every repair:
chasing the repair person for a time, then chasing the tenant to be home.

## v0: the simulator

Nothing is texted yet. A local page shows three phones (landlord, tenant,
repair person) driving the real logic, with a fake clock to fast-forward
reminders.

```bash
npm install
npm run dev        # http://localhost:4300; pulls updates every 30s and restarts itself
npm run sim        # same simulator, no auto-updating
npm test
npm run typecheck
```

Try it: as the tenant, text `heat not working`. As the landlord, `SEND HVAC`.
As the repair person, `tomorrow 8am`. As the tenant, `1`. Then press
**+1 day**.

### Talking to it

With the AI on, nobody has to know the commands. A landlord texts in their own
words: the AI either picks the command they mean or answers them ("how do I add
a plumber?" gets the steps). It never does anything itself, so an answer can't
change what's on the line. What it knows about how things work is `GUIDE` in
`src/talk.ts`. Tenants can ask about their own repairs, and questions only the
landlord can answer are passed on. About a cent a text; plain commands skip it.

### Commands

| Who | Texts | Does |
|---|---|---|
| Tenant | anything | reports a repair |
| Tenant | `1` / `2` | will / won't be home for the offered time |
| Landlord | `YES` | sends the person the bot suggested (`YES 3` for #3); `NO` to pick yourself |
| Landlord | *shares a contact card* | saves a repair person; "John handyman Hamden" gives name, trade and town |
| Landlord | `SEND JOHN` | asks John about the newest repair (`SEND JOHN 3` for #3) |
| Tenant | `false alarm`, `never mind`, `it's working now` | the landlord hears it and is asked whether to close the repair; YES also tells a booked repair person not to come. After a gas or smoke report they're told to call first |
| Landlord | `ADD MARIA 203-555-0201 12 Oak St, Unit 1` | adds a tenant (and their unit) once you answer YES to "have they agreed to texts?"; the same address means a new tenant moved in |
| Landlord | `ADD LANDLORD DAD 203-555-0102` | adds another landlord |
| Landlord | `TENANTS` | everyone on the line |
| Landlord | `REMOVE MARIA` | takes a tenant (and unit) or a repair person off, after a YES |
| Landlord | `LIST` | open repairs |
| Landlord | `DONE 3` / `CANCEL 3` | close a repair |
| Repair person | `TUE 9AM`, `tomorrow 2pm`, `11/12 10am` | offers a time |
| Repair person | `NO` | can't do it; goes back to the landlord |

| Landlord | `UNDO` or "wrong town" | takes back the last town saved, drops the search using it, asks again |
| Landlord | `TOWN Hamden, CT` | sets the home's town, and searches again if one was waiting |
| Landlord | `FIND HVAC` | searches the web for HVAC near the rental, lists 3 to call |
| Landlord | `BOOKED 1 TOMORROW 8AM` | you called result 1 and agreed a time; checks with the tenant |
| Landlord | `BOOKED JOHN TUE 9AM` | same, for someone already saved |

Every landlord on the list (e.g. both parents) gets every update, and
either can reply.

### Who to send

The goal: the landlord's whole job is answering YES. Each new repair comes
with a suggestion: "heat not working" is an HVAC job, "my water's not
working" a plumber's, a sticking door a handyman's (`src/match.ts`
keywords; when they can't tell, Claude picks the trade). It prefers someone
who covers the rental's town, never offers a handyman for a specialist job,
and skips anyone who already said no.

- "Send Sam (HVAC)? Reply YES" → Sam is asked.
- Sam can't → the next saved person who fits, again one YES away.
- Nobody left → "Search for HVAC companies near Naugatuck? Reply YES" →
  "Looking for… now" → a list of businesses to call.

### Adding repair people

Share a contact card with the repair line (iPhone: open the contact, Share
Contact, pick the repair line). Names saved like "John handyman Hamden" are
read as name, trade and town; otherwise the bot asks once ("PLUMBER
HAMDEN"). A text can't read someone's whole contact list, so it's one card
per person: a minute for the 3 to 6 people a small landlord uses. In the
simulator, the landlord phone has a **Share a contact** button.

Tell your repair people the repair line will text them before it does.

### When the usual person can't come

When a repair person replies NO, the landlord is offered `FIND` + their
trade. The bot searches the web for up to 3 local businesses (best rated,
most reviews, 24/7 if it sounds urgent) and texts back names and numbers.
**The landlord calls them; the bot never texts a business it found.** Many
business numbers are landlines, and they never agreed to texts. After the
call, `BOOKED 1 …` saves them and runs the usual tenant check and
reminders, still without texting the business.

### Messy texts (AI)

With an API key, Claude reads normal texts and turns them into the fixed
replies: "cant tmrw, thurs after 2 ok?" becomes `11/12 2:00pm`, "ya ill be
here" becomes `1`, "can you find another heating guy" becomes `FIND HVAC`.
The bot's reply shows what it understood ("Asked John about #1"), and the
terminal running the simulator logs each AI reading for debugging. The engine still checks everything it's given, and when the
AI isn't sure it answers nothing and the sender is asked to rephrase.

Copy `.env.example` to `.env.local` and add `ANTHROPIC_API_KEY` (from the
Claude Console, not a claude.ai subscription). Without a key the AI is off,
fixed replies still work, and `FIND` shows sample results marked as such.

### Rent reminders

The landlord texts `RENT MARIA 1450` (due the 1st) or `RENT MARIA 1450 DUE 15`
to set a tenant's rent; it can also go in the data file as `"rent": 1450`,
`"rentDue": 1` (31 means the last day). Then the same line keeps track of rent. Tracking only: tenants
pay the way they always have and no money goes through the bot.

- **3 days before it's due, 9am:** the tenant gets a friendly reminder.
- **5 days after, 9am,** if it isn't marked paid: one nudge to the tenant,
  and one list to the landlords of everyone not marked paid.
- **`PAID MARIA`** marks it paid (`PAID MARIA 600 CASH` for part of it) and
  thanks the tenant. **`RENT`** shows who's paid this month.
- **A tenant texting "paid" / "sent it on zelle"** tells the landlord to
  check. It doesn't mark anything paid: only the landlord does.
- Paying a few days early counts toward next month's rent.
- Nothing from before the line first ran is ever called late, so turning it
  on mid-month doesn't text every tenant that they owe last month's rent.

Each text goes out once per unit per month. Timings live in
`rentSettings` in the data file (`remindDaysBefore`, `graceDays`, `hour`).
In the simulator, **+1 week** steps through every hour, so reminders fire on
their day. Tell tenants about the reminders before turning them on.

### Fixing it together first

Most "no heat" calls are a dead thermostat battery, and a service call costs
$100-200. So when a tenant reports something on the safe list, the line walks
them through the everyday fix before anyone is sent, one short text at a time:

| Report | What they try |
|---|---|
| no heat / AC | thermostat batteries and settings, the furnace breaker and switch |
| outlets or lights out | GFCI reset buttons, a tripped breaker (once) |
| smoke detector chirping | a new battery, the test button |
| garbage disposal | the reset button underneath (never a hand inside) |
| toilet running or clogged | plunger, handle, flapper chain |
| no hot water | one tap or all, wait an hour, the breaker (once) |
| slow drain | clear what's visible, plunge (never drain cleaner) |
| fridge, washer, dishwasher, dryer | power, settings, door, filters |

**Everything else** gets two to four questions instead, picked by the AI so the
right person comes once and comes ready; it may not suggest trying anything.
Leaks are handled this way too, after the shutoff-valve tip. What was found and
the likely cause go to the landlord with who to send, and to the repair person
in the job text. Photos the tenant sends are looked at along the way.

A tenant can have several problems open at once. The AI sorts each new text:
more about one of them, a new problem, over, or just chat. Without it, a
complaint that needs a different trade starts a new repair. The landlord can
join in: "ask Maria if the thermostat is on" goes to her, and her answer goes
to both the landlord and the AI.

The landlord hears about it at once, with the usual "Send Sam? Reply YES", and
can send someone any time, which ends the walkthrough. It ends one of three
ways: **fixed** (the tenant says it works; the landlord gets "Fixed at 12 Oak
St with Maria, no repair person needed: the thermostat batteries were dead"),
**needs a pro** (after the guide's steps, at most 6, or if the tenant goes
quiet: 45 minutes when urgent, 3 hours otherwise), or **unsafe**.

What's safe is decided in code (`src/troubleshoot.ts`), never by the AI: gas,
CO, smoke, fire, sparks, burning smells, water near anything electrical,
someone feeling unwell. Those are never talked through;
they get the safety step and go to the landlord as urgent, including when the
tenant says one partway through. The AI (Opus, the strong model: a few cents
a walkthrough) only words the steps inside one topic's written guide. With no
API key there are no walkthroughs and reports work exactly as before.

### Emergencies and Do Not Disturb

A text can't get past Do Not Disturb; the phone's owner decides that. A call
can, since iPhones let through a second call within three minutes. A landlord
who texts `CALLS ON` gets (`src/alerts.ts`):

| | Text | Call |
|---|---|---|
| **Emergency** (gas, smoke, sparks) | `EMERGENCY:` at once | right away, twice, and again after 12 minutes |
| **Urgent** (no heat, a leak) | `URGENT:` at once | twice, if no landlord texts back in 15 minutes |
| **Everything else** | by day; at night it waits until 8am | never |

Any text from a landlord stops the calls. The line never calls anyone who
didn't ask, since automated calls to cell phones need consent. Saving the
number as a contact with Emergency Bypass on makes sure they ring. Calls cost
a cent or two a minute, and the number needs Twilio's Voice capability
(`npm run check` says).

### What's urgent

Urgent decides how a search looks: someone who can come now or 24/7, or
someone open in the next couple of days. For each new repair the AI judges
it together with the trade (one call): urgent means someone's needed today,
even at night, for safety ("gas smell", "sparks"), spreading damage
("active leak", "flooding"), or a home that isn't livable ("it's freezing in
here", "no water", "locked out"); drips, noises and cosmetic damage can
wait. Without the AI, or when it can't tell, a word list decides. The
landlord has the last word: "it can wait", "no rush on 2", "#2 is urgent".
Texts to the landlord start with `EMERGENCY:` or `URGENT:` when they are.

### Which model, and what it costs

`src/router.ts` uses the cheapest model that gets each job right:

- **Haiku** reads texts and picks trades first (about 1/40th of Opus's
  price). Its answer is kept only if it says it's sure *and* the answer
  checks out: a real command, a time the line can read, a 1 or 2.
- **Opus** answers when Haiku isn't sure, its answer doesn't check out,
  or the call fails.
- **Spot checks.** A small model can be sure *and* wrong in a way no check
  catches ("can't do Thursday, Friday 2pm works" read as Thursday 2pm). So
  Opus double-checks every one of a job's first 10 sure Haiku answers, then
  about 1 in 20. When they disagree, Opus's answer is used for that message
  and Haiku's counts as wrong. Costs pennies a month per landlord.
- **It learns per kind of job**, from real results: when Haiku has been
  overruled (unsure, failed a check, or lost a spot check) on most of the
  last 20 of a job, that job goes straight to Opus, with Haiku still tried
  every 10th time in case it improves.
- **Sonnet** runs web searches (the cheapest model with the newest search
  tool); if it finds nothing, Opus tries once.

The terminal logs each call's model, cost and a running total, e.g.
`AI read vendor text: claude-haiku-5-5 $0.0002 · total $0.03`. Models are
set in `.env.local` (see `.env.example`); `REPAIR_MODEL` puts every job on
one model.

### Your own rentals

`npm run init` asks for the landlords' names and numbers and starts
`data/real.json` with just them. Everyone else is added by text: `ADD` for
each tenant (the line asks the landlord to confirm the tenant agreed, and
keeps that as the consent record), a shared contact card for each repair
person. Or copy `data/example.json` to `data/real.json` and fill in real units,
tenants and repair people by hand. `real.json` is gitignored so real phone numbers
never get committed. Delete `data/state.json` to start the simulator over.

## Testing on your phones, free: npm run share

No phone number yet? `npm run share` puts the simulator on everyone's
phones. It prints one link; each person opens it, taps who they are, and
gets their own texting screen with the repair line. Same bot (AI included),
real phones, no Twilio, no cost. The only difference from real texts is no
notification buzz: keep the page open.

- Uses `data/real.json` if it exists (else the example data), with its own
  saved state (`data/share-state.json`), separate from `npm run dev`.
- The link has a random key; without it the page answers 403, so a stranger
  who finds the address can't read or send anything.
- Ctrl+C ends the test and the link stops working. Each run makes a new link.
- The laptop view at `http://localhost:4310` has the clock buttons, for
  trying rent reminders together.
- **Demos to other landlords:** `npm run share -- --demo` uses the sample
  landlord instead of your family's names and numbers, and prints a direct
  link straight to the landlord's texts. On a phone call, text them that one
  link: they tap it and watch the texts arrive while you play the tenant and
  repair person on the laptop. In person or on a video call, show the laptop
  view instead.

## The always-on demo: npm run demo:publish

A link anyone can open any time, with nothing running on your computer:
`https://landlordlinedemo.pages.dev`. It's the real bot running in the
visitor's browser (same engine and wording), with the sample landlord Pat,
sample search results and no AI, so a visit costs nothing. The visitor is
Pat; the tenant (Maria) and the plumber (John) are played by the page, with
tap-to-reply buttons ("Yes", "No", "1, tomorrow 8am") for people who'd
rather not type. Buttons add another repair or a rent text, and "Behind
the scenes" shows what the tenant and plumber get.

```bash
npm run demo:build     # builds demo-site/ (open demo-site/index.html through any local server)
npm run demo:publish   # puts it on Cloudflare Pages (needs npx --yes wrangler login once)
```

If the name is taken, `DEMO_PROJECT=another-name npm run demo:publish`.
Publish again after changing the bot, so the demo shows the latest version.

## Adding everyone at once

Two ways, same rules. Nobody is added until the landlord has seen the list
and said the tenants agreed to get texts.

- **By text:** a landlord sends contact cards, a photo of a list or lease, or
  types one person per line. The line lists who it read; `YES` adds everyone,
  `YES 1 3` only those.
- **On this computer:** while `npm run live` is running, open
  http://localhost:4302. Drop in contacts (.vcf), a spreadsheet (Excel or
  CSV), a PDF, a Word file or photos, or paste a list. Fix anything marked,
  tick who to add. It answers only on this computer, never through the tunnel.

Contact cards and spreadsheets with a header row are read without the AI.
Photos, PDFs and loose notes need it (a few cents each). New tenants get
their first text right away, or at 8am if it's night.

## Going live: a real phone number

`npm run live` is the real repair line: the same engine, with texts coming
in from Twilio and real texts going out. The simulator (`npm run dev`) never
texts anyone; `live` does.

**1. Twilio (an adult's account).** At twilio.com, sign up, buy a local
number with SMS, and copy the Account SID and Auth Token.

**2. Register for business texting (A2P 10DLC).** In the Twilio console:
Messaging, Regulatory Compliance. A sole-proprietor registration is enough
for a family's rentals. US carriers block unregistered business texts, and
approval can take days to a couple of weeks, so start it first. Until then
a trial account can usually text only numbers verified in the console.

**3. Real data.** `npm run init` for the landlords; then, once live, text the
line `ADD` for each tenant and share each repair person's contact card (or copy
`data/example.json` to `data/real.json` and fill it in; gitignored). Tell everyone on it the
repair line will text them; they can reply STOP at any time.

**4. cloudflared.** Twilio has to reach your computer, through a free
Cloudflare tunnel. Download cloudflared once to `~/bin` (no Homebrew needed):

```bash
mkdir -p ~/bin && cd ~/bin
curl -L -o cloudflared.tgz "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-$( [ "$(uname -m)" = arm64 ] && echo arm64 || echo amd64 ).tgz"
tar -xzf cloudflared.tgz && rm cloudflared.tgz
```

`npm run live` starts the tunnel itself and points the Twilio webhook at it
every time, so there's no address to copy. The line is off whenever the
computer sleeps: fine for testing, not for a furnace at 9pm. Real use needs
an always-on host (then set `PUBLIC_URL` to its address).

**5. Settings.** Fill in the Twilio lines of `.env.local` (see
`.env.example`). Leave `PUBLIC_URL` empty. At first, set `ALLOW_ONLY` to
your own family's numbers.

**6. Check, then run it.** `npm run check` looks over everything `live`
needs (settings, the people file, the Twilio credentials and webhook, the AI
key, the tunnel) and says what to fix, without printing any key. Then
`npm run live` (it starts the tunnel and sets the Twilio webhook), and text
the number. Run `npm run check` again while live is running to confirm a
text can get in.

What `live` does to stay safe:
- Rejects any request not signed by Twilio, so nobody else can make the
  line send texts.
- Only ever texts numbers in its own data: landlords, tenants and repair
  people saved as textable. Businesses found by FIND are never texted.
- Leaves STOP, START, HELP and the other carrier keywords to Twilio.
- `ALLOW_ONLY` logs every other text instead of sending it.

## Staying legal

Unwanted texts can cost $500 to $1,500 each under the TCPA, so the rules are
in the code, applied to every text the simulator and the live line send
(`src/compliance.ts`, tested in `src/compliance.test.ts`):

- **Consent.** Only people a landlord added after they agreed, or who
  texted the line themselves, are ever texted.
- **First text explains everything:** who it's from, what for, frequency,
  "Msg & data rates may apply", HELP and STOP. Sent once, recorded.
- **STOP works instantly** (also UNSUBSCRIBE, CANCEL, END, QUIT): nothing
  more until START, and the landlord is told to reach them directly. On the
  live line Twilio sends the confirmation; the line records it.
- **No automatic texts 9pm to 8am.** Reminders and check-backs wait for
  morning. Replies to someone who just texted go out right away.
- **Records:** when each person was added, welcomed, opted out or back in.
- Landlords use **DROP 3**, not CANCEL: "cancel" alone is a carrier
  opt-out word and would turn the line off for them.

**Legal pages** (privacy policy, terms of service, SMS terms, how people opt
in, with the real sample messages) are templates in `legal/build.mjs`, filled
from `legal/config.json`. Fill in the TODOs (the operator must be an adult
or a business), then:

```bash
npm run legal              # builds legal-site/ to look at
npm run legal:publish      # puts it on https://repairline-legal.pages.dev
```

Twilio's registration asks for the privacy policy and opt-in description
URLs that `legal:publish` prints. A test checks the sample messages on the
pages match what the code really sends. **These are templates, not legal
advice: have a lawyer review them before charging customers.**

## Layout

```
src/engine.ts      the whole flow: handleText() for each text in, tick() as time passes,
                   needsHelp/planFind/showFound around the AI and the search
src/interpret.ts   receive(): one text start to finish, AI and search included
src/rent.ts        rent reminders, PAID and RENT, late lists (tracking only)
src/ai.ts          Claude: understand messy texts; web search for repair people
src/live.ts        the real line: Twilio webhook in, real texts out, reminders every minute
src/twilio.ts      signature check, reading a text (and shared contact cards), sending, setting the webhook
src/tunnel.ts      starts a Cloudflare quick tunnel and reads its address
src/check.ts       npm run check: what's wrong before a live test
src/trace.ts       npm run trace: what happened to the last texts, from Twilio's side
src/compliance.ts  STOP/START/HELP, first-text welcome, quiet hours, consent records
legal/             privacy policy, terms, SMS terms, opt-in page; npm run legal(:publish)
src/parse-time.ts  reads "tue 9am" style times; returns null rather than guess
src/server.ts      the simulator's local server and fake clock
public/index.html  the three-phone page
data/example.json  sample landlords, units and repair people
```

`engine.ts` has no network, clock or storage, so the same functions will sit
behind a Twilio webhook later.

## Not built yet, on purpose

- **An always-on host** for `npm run live`, so the line works when the
  computer is asleep.
- **Setup by text.** For now, units and repair people come from the JSON file.
