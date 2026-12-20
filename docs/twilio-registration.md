# Registering the repair line with Twilio

US carriers block business texts from numbers that aren't registered (A2P 10DLC). Approval takes
days to a couple of weeks, so it's the first thing to start. Everything below is ready to paste;
the parts only an adult can do are marked **Dad**. Pat, Maria and Sam in the samples are example names; leave them.

Why Dad and not you: Twilio's account holder has to be an adult who agrees to its terms, and the
registration verifies a real person by texting a code to *their* phone. Don't sign up in his name
yourself, even with his OK; have him do those steps (or sit with him while he does).

---

## Part 1: you, now (15 min)

1. **Fill in `legal/config.json`:**
   - `operator`: Dad's full legal name (ask him how it should read)
   - `contactEmail`: an email one of you actually checks
   - `effectiveDate`: today's date, e.g. `November 30, 2026`
2. **Put the legal pages online:** `npm run legal:publish`
   (needs `npx --yes wrangler login` once). It prints three addresses; you'll paste them in Part 2:
   - Privacy policy: `https://repairline-legal.pages.dev/privacy`
   - Terms: `https://repairline-legal.pages.dev/terms`
   - How people opt in: `https://repairline-legal.pages.dev/opt-in`
3. **Open each page** and read it once. Carriers reject campaigns whose links don't load.
4. **Don't reword the samples below.** They're word for word what the opt-in page shows (Pat,
   Maria and Sam are the example landlord, tenant and plumber), and carriers check that the
   campaign's samples match the page.

## Part 2: Dad, tonight (about 20 min)

1. **Make the account:** twilio.com → Sign up, with his email and his mobile number.
2. **Upgrade it** (Console → Billing → Upgrade, add a card, about $20 of credit). Trial accounts
   can't register.
3. **Buy a number:** Phone Numbers → Buy a number → a Connecticut area code, with SMS. About
   $1–2 a month.
4. **Register:** Messaging → Regulatory Compliance → Onboarding → **Sole Proprietor**.
   Twilio's form wording changes; the answers below match its usual fields.
   - **His details:** legal first and last name, home address, email, and **his own mobile
     number**. Twilio texts a code to it that he must confirm within 24 hours, or the
     registration fails.
   - **Brand / business name:** `Landlord Line` (the same name as the legal pages; his name is fine too)
   - **Vertical / industry:** Real Estate
   - **Website** (if asked): `https://repairline-legal.pages.dev`
5. **Campaign** (it comes right after the brand). Paste:

**Campaign description**
> Repair and rent line for a family's rental properties. Tenants text to report repairs. The line
> texts tenants about repair visit times, asks whether they'll be home, and sends monthly rent
> reminders. It also texts the landlord's repair contractors to schedule jobs. No marketing.

**Sample messages** (up to 5; word for word as on the opt-in page; [brackets] mark what changes)

1. > Hi [Maria], this is Landlord Line, [Pat]'s repair and rent line. You'll get texts here about repairs and rent at [12 Oak St, Unit 1]. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out.
2. > Landlord Line: [Sam (HVAC)] can come [Mon, Nov 9, 8:00 AM] about: "[heat not working]". Will you be home then?
3. > Landlord Line: Hi [Maria], a reminder from [Pat]: [December] rent ([$1,450]) is due [Tue, Dec 1]. Thanks!
4. > Landlord Line: Hi [Sam], this is the repair line for [Pat]. Job at [12 Oak St, Unit 1]: "[heat not working]". When could you go?
5. > Landlord Line, [Pat]'s repair and rent line. Text a problem with your home to report it, or reply to the texts you get. Msg frequency varies. Msg & data rates may apply. Reply STOP to opt out.

**How do end users consent / message flow** (sign-up type: Verbal; at most 1,000 characters)
> Tenants and repair contractors opt in verbally or in writing when their landlord reads them this script: "We now use Landlord Line, a text line for repairs and rent. You'll get texts from Landlord Line about repair visits and rent reminders for your home. Message frequency varies. Message and data rates may apply. Reply STOP to opt out, HELP for help. Privacy: repairline-legal.pages.dev/privacy Terms: repairline-legal.pages.dev/terms. This is optional and doesn't affect your lease. Do you agree?" Only people who say yes are added. The landlord adds them by texting the line, which asks the landlord to confirm the person agreed and records it with the date. People can also opt in by texting the number. The first message names Landlord Line and gives frequency, rates, HELP and STOP. Script: https://repairline-legal.pages.dev/opt-in

**Opt-in keywords:** START · **Opt-out keywords:** STOP, UNSUBSCRIBE, CANCEL, END, QUIT ·
**Help keywords:** HELP

**Help message**
> Landlord Line, [Pat]'s repair and rent line. Text a problem with your home to report it, or reply to the texts
> you get. Msg frequency varies. Msg & data rates may apply. Reply STOP to opt out.

**Opt-out message**
> You have successfully been unsubscribed. You will not receive any more messages from this
> number. Reply START to resubscribe.

**Contains links?** No · **Contains phone numbers?** No · **Age-gated content?** No ·
**Direct lending / loans?** No

6. **Attach the number** to the campaign once it's approved (Messaging → Services → the
   service the campaign made → Sender pool → add the number).

## Part 3: wait

Twilio emails when it's approved, usually within a few days and sometimes up to two weeks. If it's
**rejected**, the email says why (most often: a link that didn't load, or samples missing the
brand name or STOP). Fix that one thing and resubmit. Paste the reason to Claude if it's unclear.

Costs: a small one-time fee for the brand and the campaign review, then a couple of dollars a
month for the campaign and the number, plus under a cent per text. The console shows the exact
amounts before he pays anything.

Once it's approved, the rest is in the README under "Going live" (steps 3–6).
