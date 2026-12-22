# CLAUDE.md

See README.md for what this is and how to run it. Rules that matter when changing it:

- `src/engine.ts` stays pure: State in, texts out. No network, timers, file access or `Date.now()` inside it; the caller passes `now`. That is what lets the simulator and a future Twilio webhook share it, and what makes the tests possible.
- Slow or paid work (Claude, web search) lives in `src/ai.ts` and is called from `src/interpret.ts`, never from the engine. Tests use stub `Ai` objects; never call the real API in tests.
- The bot never texts a business found by search (`textable: false`). The landlord calls them.
- A repair person's "no" that mentions a day or time is an offer, not a refusal, and a text naming two days is never parsed: the AI or the sender sorts it out.
- `ANTHROPIC_API_KEY` lives only in `.env.local` (gitignored). Never commit it or print it.
- Never guess a visit time. `parseVisitTime` returns null on anything unclear and the bot asks again; every time it reads is echoed to the tenant to confirm.
- Times are local to America/New_York: `npm run sim` and `npm test` set `TZ`. Don't remove that from the scripts.
- Real phone numbers live only in `data/real.json` and `data/state.json`, both gitignored. Never commit them, never put them in tests.
- Run `npm test` and `npm run typecheck` before committing.
- `npm run live` sends real texts. Never weaken its Twilio signature check, its "only text known numbers" rule, or the STOP/HELP keyword pass-through. Never run it from tests.
- Twilio credentials live only in `.env.local`. Never commit or print them.
- Rent is tracking only: never collect, request or move money. Only the landlord's PAID marks rent paid; a tenant saying so just tells the landlord.
- Never send a rent notice about a month due before `rentSince` (the line's first run): turning the line on must not tell every tenant they're late.
- Every outgoing text goes through `prepareOutbound` (src/compliance.ts): it drops texts to anyone who opted out and sends the first-text welcome. Never send around it. Scheduled texts (anything from `tick`) must respect quiet hours.
- If a message wording changes, the sample on the legal opt-in page must change with it; compliance.test.ts checks the key ones. Carriers compare them.
- What a tenant may be walked through is decided in `src/troubleshoot.ts` (`TOPICS`, `isDanger`), never by the AI. Danger (gas, CO, smoke, fire, sparks, water near electricity) always stops it (`lifeSafety`), leaks may be asked about but never walked through (`GENERAL`: questions only), and an AI "unsafe" wins over everything else in `troubleshootStep`. Add a topic only with its written guide and tests, and never one that involves gas, wiring, or opening an appliance or panel.
- Importing people (`src/people.ts`, `src/read-files.ts`): what was read is only ever a list for the landlord to check. Never add anyone without the landlord's yes that tenants agreed, never fill in a missing digit or address, and never let the setup page (`src/setup-page.ts`) listen beyond 127.0.0.1 or go through the tunnel.
- "Please stop texting me" counts as STOP (`asksToStop`). When it's unclear and the AI can't say, treat it as a stop.
- Free-form texts go through `src/talk.ts`: the AI returns a command or an answer, never both, and only the engine acts. When a feature is added or changes, update `GUIDE` (the AI only knows what it says) and `LANDLORD_COMMAND_LIST` in ai.ts. `tenantContext` must never include anyone else's name, number or home.
- Never just forward a tenant's problem while the AI is on: every report starts a `troubleshoot` (a guide or `GENERAL`), and a different problem is always its own repair (`startsNew`).
- Only landlords who texted CALLS ON are ever phoned (`src/alerts.ts`), never tenants or repair people: automated calls need consent. Anything about an emergency or urgent repair must carry its `level`, or it can be held until 8am.
- The brand name goes on a text that starts a conversation with a tenant or repair person (nothing either way in 12 hours), not on replies. The registered samples are all openers, so keep it there.
- A text that reports danger (`lifeSafety`) is answered by code alone: no AI call may run before it, it skips the queue, and it goes out even to someone who opted out. Never tell a tenant their landlord was told unless one can be (`noFalseComfort`).
- Texts are handled in order per person (`inLine` in live.ts), never one queue for everyone, and a web search runs to the side (`later`). Never await slow work in a way that makes someone else wait, and never change the state halfway through an await.
- A town is only saved if `isTown` (src/address.ts) says it could be one, and only through `setTown` (src/town.ts), so UNDO can take it back. The line once saved "what's taking the search so long" as a town. Any new question whose answer gets saved needs the same two things: a strict check and a way back.
