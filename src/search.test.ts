import { makeAi } from "./ai.js";
import type { FindPlan } from "./engine.js";

const plan: FindPlan = { repairId: 1, trade: "plumber", town: "Brooklyn", state: "New York", problem: "sink leaking", urgent: true, when: "now" };
const usage = { input_tokens: 10, output_tokens: 10, server_tool_use: { web_search_requests: 1 } };
const report = (businesses: unknown[]) => ({ type: "tool_use", id: "t1", name: "report_businesses", input: { businesses } });
const JOE = { name: "Joe's", phone: "718-555-0190", rating: 4.8, reviews: 90, note: "24/7" };

/** A stand-in API: answers with these replies in order and keeps what it was sent. */
function api(...replies: object[]) {
  const sent: Record<string, any>[] = [];
  vi.stubGlobal("fetch", async (_url: unknown, init: { body: string }) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "x", usage, ...replies[sent.length - 1] }), {
      headers: { "content-type": "application/json" },
    });
  });
  return sent;
}
afterEach(() => vi.unstubAllGlobals());
const quiet = () => {};

it("searches the town and state it was given, not always Connecticut", async () => {
  const sent = api({ stop_reason: "tool_use", content: [report([JOE])] });
  expect(await makeAi("k", quiet).find(plan)).toEqual([JOE]);
  expect(JSON.stringify(sent[0]!.messages)).toContain("Brooklyn, New York");
  expect(JSON.stringify(sent[0]!.messages)).not.toContain("Connecticut");
});

it("resumes a paused search in the same sandbox", async () => {
  const sent = api(
    { stop_reason: "pause_turn", container: { id: "c1", expires_at: "2026-12-31T00:00:00Z" }, content: [{ type: "text", text: "looking" }] },
    { stop_reason: "tool_use", content: [report([JOE])] },
  );
  expect(await makeAi("k", quiet).find(plan)).toEqual([JOE]);
  expect(sent[0]).not.toHaveProperty("container");
  expect(sent[1]!.container).toBe("c1");
});

it("a search that failed is an error, not \"none found\"", async () => {
  const failed = { type: "web_search_tool_result", tool_use_id: "s1", content: { type: "web_search_tool_result_error", error_code: "unavailable" } };
  const sent = api({ stop_reason: "tool_use", content: [failed, report([])] });
  await expect(makeAi("k", quiet).find(plan)).rejects.toThrow("web search failed: unavailable");
  expect(sent).toHaveLength(1);
});
