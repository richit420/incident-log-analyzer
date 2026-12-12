import { compress, MAX_LOG_BYTES } from "./pipeline.mjs";
import { analyzeWithModel, analyzeWithRules } from "./analysis.mjs";

const json = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
const maxBody = 6 * MAX_LOG_BYTES + 1024;

async function readJson(request) {
  if (Number(request.headers.get("content-length")) > maxBody || !request.body) throw new Error("Invalid request body size.");
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let body = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > maxBody) {
      await reader.cancel();
      throw new Error("Invalid request body size.");
    }
    body += decoder.decode(value, { stream: true });
  }
  return JSON.parse(body + decoder.decode());
}

export async function api(request, env = {}, send = fetch) {
  const url = new URL(request.url);
  if (url.pathname === "/api/health" && request.method === "GET") {
    return json({ status: "ok", liveAI: Boolean(env.OPENAI_API_KEY || env.localAnalyze), ...(env.localAnalyze && { provider: "Local model" }) });
  }
  if (url.pathname !== "/api/analyze") return json({ error: "Route not found." }, 404);
  if (request.method !== "POST") return json({ error: "Use POST for incident analysis." }, 405);
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return json({ error: "Use application/json for incident analysis." }, 415);
  const origin = request.headers.get("origin");
  if (origin && origin !== url.origin) return json({ error: "Send analysis requests from this site." }, 403);
  let compressed;
  let mode;
  try {
    const body = await readJson(request);
    mode = body.mode ?? "rules";
    if (!["rules", "live"].includes(mode)) throw new Error("Choose rules or live mode.");
    compressed = compress(body.logs, { topN: body.topN });
  } catch (error) {
    return json({ error: error instanceof SyntaxError ? "Request contains malformed JSON." : error.message }, 400);
  }
  if (mode === "rules") {
    return json({ ...compressed, mode, analysis: analyzeWithRules(compressed.summary) });
  }
  if (!env.OPENAI_API_KEY && !env.localAnalyze) return json({ error: "Live AI requires a configured model. Choose Local rules to run without one." }, 503);
  try {
    const result = env.localAnalyze ? await env.localAnalyze(compressed.summary) : await analyzeWithModel(compressed.summary, env, send);
    return json({ ...compressed, mode, ...result });
  } catch (error) {
    const message = error.name === "TimeoutError" ? "The AI request timed out. Retry or choose Local rules." : error.message;
    return json({ error: message }, 502);
  }
}
