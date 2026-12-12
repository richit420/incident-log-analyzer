import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { BUDGET, compress, MAX_LOG_BYTES, tokenCount } from "../server/pipeline.mjs";
import { analyzeWithRules, ground, SCHEMA, SYSTEM_PROMPT } from "../server/analysis.mjs";
import { api } from "../server/http.mjs";

test("deduplicates exact events, normalizes identifiers and orders observed timestamps", () => {
  const log = [
    "2026-12-02T10:14:01.055Z ERROR task failed request_id=abc elapsed=701ms",
    "2026-12-02T10:14:01Z ERROR task failed request_id=xyz elapsed=526ms",
    "2026-12-02T10:14:01.055Z ERROR task failed request_id=abc elapsed=701ms",
  ].join("\n");
  const { summary } = compress(log);
  assert.equal(summary.exact_duplicates_removed, 1);
  assert.equal(summary.event_count, 2);
  assert.equal(summary.patterns[0].count, 2);
  assert.equal(summary.patterns[0].first, "2026-12-02T10:14:01Z");
  assert.equal(summary.patterns[0].last, "2026-12-02T10:14:01.055Z");
});

test("groups Nginx access records and converts their timezone", () => {
  const log = '192.0.2.10 - - [02/Dec/2026:15:44:00 +0530] "GET /orders/81242?token=secret HTTP/1.1" 502 157 "-" "-"';
  const [{ first, severity, pattern }] = compress(log).summary.patterns;
  assert.equal(first, "2026-12-02T10:14:00Z");
  assert.equal(severity, "ERROR");
  assert.equal(pattern, "GET /orders/<id> HTTP 502");
});

test("keeps Python exceptions and selected frames while excluding source text", async () => {
  const log = await readFile("public/samples/python-config.log", "utf8");
  const { summary } = compress(log);
  const [trace] = summary.patterns.filter((item) => item.stack);
  assert.equal(trace.count, 115);
  assert.equal(trace.stack.exceptions.at(-1).type, "KeyError");
  assert.match(trace.stack.exceptions.at(-1).message, /PAYMENT_API_KEY/);
  assert.ok(trace.stack.frames.some((frame) => frame.includes("payments.py:28")));
  assert.doesNotMatch(JSON.stringify(trace), /return Client/);
});

test("preserves useful identifiers, masks common credentials, and abstains on unknown signals", () => {
  const log = "ERROR retry password=visible token=blob api_key=abc Authorization: Bearer foo database=postgres://fred:pass@example.com:5432/inv contact=alice@example.net sqlstate=57014";
  const { summary } = compress(log);
  const payload = JSON.stringify(summary);
  assert.doesNotMatch(payload, /visible|blob|api_key=abc|Bearer foo|fred:pass|alice@example.net/);
  assert.match(payload, /sqlstate=57014/);
  assert.equal(summary.untimed_events, 1);
  assert.deepEqual(analyzeWithRules(summary).timeline, []);
  assert.equal(analyzeWithRules(summary).hypotheses[0].confidence, "low");
});

test("honors requested top N and the exact condensed token budget", () => {
  const log = Array.from({ length: 28 }, (_, i) => `2026-12-02T10:14:01Z ERROR worker=${i} ${("aaa xyz ; / abc 0091 _Q ").repeat(13)}`).join("\n");
  const { metrics, summary } = compress(log, { topN: 20 });
  assert.equal(summary.unique_patterns, 28);
  assert.ok(summary.patterns.length < 20);
  assert.equal(metrics.summaryTokens, tokenCount(JSON.stringify(summary)));
  assert.ok(metrics.summaryTokens <= BUDGET);
  assert.equal(compress(log, { topN: 3 }).summary.patterns.length, 3);
  assert.throws(() => compress(log, { topN: 0 }), /Top patterns/);
  assert.throws(() => compress("a".repeat(MAX_LOG_BYTES + 1)), /2 MiB/);
});

test("each fixture preserves its causal clues and yields the planned local-rule diagnosis", async () => {
  const expected = JSON.parse(await readFile("test/ground-truth.json", "utf8"));
  for (const [id, { terms, evidence }] of Object.entries(expected)) {
    const { metrics, summary } = compress(await readFile(`public/samples/${id}.log`, "utf8"));
    assert.ok(metrics.reduction > 90);
    assert.ok(evidence.every((term) => JSON.stringify(summary.patterns).includes(term)));
    const { timeline, hypotheses: [first] } = analyzeWithRules(summary);
    assert.ok(terms.every((set) => set.some((term) => (first.title + first.rationale).toLowerCase().includes(term))));
    assert.ok(timeline.every((event, i) => i === 0 || Date.parse(event.timestamp) >= Date.parse(timeline[i-1].timestamp)));
  }
});

const request = (body, headers = {}) => new Request("http://localhost/api/analyze", {
  method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
});
const knownLog = "2026-12-02T10:14:01Z ERROR upstream unavailable request_id=12345";

test("API validates requests and exposes provider availability", async () => {
  assert.equal((await api(request({ logs: "" }))).status, 400);
  assert.equal((await api(request({ logs: knownLog, mode: "invalid" }))).status, 400);
  assert.equal((await api(request({ logs: knownLog }, { "Origin": "https://example.com" }))).status, 403);
  assert.equal((await api(request({ logs: knownLog, mode: "live" }))).status, 503);
  const health = await api(new Request("http://localhost/api/health"));
  assert.deepEqual(await health.json(), { status: "ok", liveAI: false });
});

test("live integration sends only the condensed evidence and grounds structured output (mock transport)", async () => {
  const response = await api(request({ logs: knownLog, mode: "live" }), { OPENAI_API_KEY: "fake-test-key" }, async (url, options) => {
    assert.equal(url, "https://api.openai.com/v1/responses");
    const body = JSON.parse(options.body);
    assert.equal(body.instructions, SYSTEM_PROMPT);
    assert.equal(body.store, false);
    assert.deepEqual(body.text.format.schema, SCHEMA);
    assert.equal(body.text.format.strict, true);
    assert.doesNotMatch(body.input, /12345/);
    const pattern = JSON.parse(body.input).patterns[0].id;
    const mock = {
      timeline: [{ pattern_id: pattern, phase: "first", title: "Upstream error", detail: "Dependency unavailable" }],
      hypotheses: [{ title: "Dependency unavailable", confidence: "medium", rationale: "Directly seen in the log.", evidence_ids: [pattern] }],
      next_steps: [{ action: "Check service health", reason: "Follow the failing dependency." }],
    };
    return Response.json({
      status: "completed", model: "test-model", usage: { input_tokens: 123 },
      output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(mock) }] }],
    });
  });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.mode, "live");
  assert.equal(data.inputTokens, 123);
  assert.equal(data.analysis.timeline[0].timestamp, "2026-12-02T10:14:01Z");
});

test("rejects unknown or invented evidence IDs", () => {
  const { summary } = compress(knownLog);
  assert.throws(() => ground({
    timeline: [], next_steps: [{ action: "Check health", reason: "Verify" }],
    hypotheses: [{ title: "Unsupported", rationale: "Claim", confidence: "high", evidence_ids: ["made-up"] }],
  }, summary), /missing evidence/);
});
