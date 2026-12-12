import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { loadEnvFile } from "node:process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import { api } from "./http.mjs";
import { assetResponse } from "./static.mjs";

try { loadEnvFile(); } catch (error) { if (error.code !== "ENOENT") throw error; }
const { values: args } = parseArgs({
  options: { host: { type: "string" }, port: { type: "string" }, strictPort: { type: "boolean" } },
});
const host = args.host || process.env.HOST || "127.0.0.1";
const port = Number(args.port || process.env.PORT || 8000);
const env = { ...process.env };
if (env.LOCAL_GGUF) {
  const { createLocalAnalyzer } = await import("./local-model.mjs");
  const model = await createLocalAnalyzer(env.LOCAL_GGUF);
  env.localAnalyze = model.analyze;
}

const server = createServer(async (incoming, outgoing) => {
  try {
    const proxyHost = args.strictPort ? incoming.headers["x-forwarded-host"] : undefined;
    const protocol = args.strictPort && incoming.headers["x-forwarded-proto"] === "https" ? "https" : "http";
    const origin = `${protocol}://${proxyHost || incoming.headers.host || `${host}:${port}`}`;
    const url = new URL(incoming.url, origin);
    const options = { method: incoming.method, headers: incoming.headers };
    if (!["GET", "HEAD"].includes(incoming.method)) Object.assign(options, { body: Readable.toWeb(incoming), duplex: "half" });
    const request = new Request(url, options);
    let response;
    if (url.pathname.startsWith("/api/")) {
      response = await api(request, env);
    } else {
      const path = url.pathname === "/" ? "/index.html" : url.pathname;
      let content;
      if (/^\/(?:samples\/)?[\w-]+\.(?:html|svg|css|js|log)$/.test(path)) {
        try { content = await readFile(new URL(`../public${path}`, import.meta.url), "utf8"); }
        catch (error) { if (error.code !== "ENOENT") throw error; }
      }
      response = assetResponse(request, content);
    }
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) await pipeline(Readable.fromWeb(response.body), outgoing);
    else outgoing.end();
  } catch (error) {
    if (!outgoing.headersSent) outgoing.writeHead(500, { "Content-Type": "text/plain" });
    outgoing.end("Unexpected server error.");
  }
});
server.listen(port, host, () => console.log(`Incident Log Analyzer at http://${host}:${port}`));
