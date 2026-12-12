import { mkdir, readFile, writeFile } from "node:fs/promises";
import { loadEnvFile } from "node:process";
import { createLocalAnalyzer } from "../server/local-model.mjs";

try { loadEnvFile(); } catch (error) { if (error.code !== "ENOENT") throw error; }
const path = process.argv[2] || process.env.LOCAL_GGUF;
if (!path) throw new Error("Provide the path to a supported instruction-tuned GGUF model.");
const requests = JSON.parse(await readFile("results/model-requests.json", "utf8"));
const model = await createLocalAnalyzer(path);
const result = { model: model.modelName, cases: {}, payloadTokens: {} };
try {
  for (const [id, request] of Object.entries(requests)) {
    const started = performance.now();
    let inference;
    try {
      inference = await model.run(JSON.parse(request.input));
    } catch (error) {
      result.cases[id] = null;
      result.errors ??= {};
      result.errors[id] = error.message;
      console.error(`${id}: ${error.message}`);
    }
    const { output, payloadTokens } = inference ?? {};
    const raw = await readFile(`public/samples/${id}.log`, "utf8");
    if (output) result.cases[id] = output;
    result.payloadTokens[id] = { raw: model.countTokens(raw), condensed: payloadTokens ?? model.countTokens(request.input) };
    console.log(`${id}: ${output?.hypotheses[0]?.title ?? "No hypothesis"} (${((performance.now() - started) / 1000).toFixed(1)}s)`);
    await mkdir("results", { recursive: true });
    await writeFile("results/qwen-output.json", JSON.stringify(result, null, 2) + "\n");
  }
} finally {
  await model.dispose();
}
