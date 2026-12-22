import { type Msg, readMessages, why } from "./trace-read.js";

const LINE = "+12035550000", ME = "+12035550123", MOM = "+12035550101";
const m = (inbound: boolean, who: string, sec: number, over: Partial<Msg> = {}): Msg => ({
  direction: inbound ? "inbound" : "outbound-api", from: inbound ? who : LINE, to: inbound ? LINE : who, body: "i see smoke",
  status: inbound ? "received" : "delivered", error_code: null, date_created: new Date(Date.UTC(2026, 10, 10, 17, 0, sec)).toUTCString(), ...over,
});

it("nothing wrong when the text was answered, and no full phone number is printed", () => {
  const r = readMessages([m(false, ME, 2), m(true, ME, 0)]);
  expect(r.problems).toEqual([]);
  expect(r.lines[0]).toMatch(/from …0123 {2}arrived/);
  expect(r.lines.join()).not.toMatch(/\d{7}/);
});
it("says when the line never answered, even if someone else was texted", () => {
  expect(readMessages([m(true, ME, 0), m(false, MOM, 1)]).problems[0]).toMatch(/reached Twilio, but the line sent nothing back/);
});
it("says when the answer was blocked on the way, and why", () => {
  const r = readMessages([m(true, ME, 0), m(false, ME, 1, { status: "undelivered", error_code: 30007 })]);
  expect(r.problems).toEqual([expect.stringMatching(/…0123 was never delivered: the carrier's spam filter/)]);
});
it("an error it doesn't know still points somewhere", () => expect(why(99999)).toMatch(/errors\/99999/));
