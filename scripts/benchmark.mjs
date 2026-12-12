import { mkdir, readFile, writeFile } from "node:fs/promises";
import { loadEnvFile } from "node:process";
import { compress } from "../server/pipeline.mjs";
import { analyzeWithModel, analyzeWithRules, ground, requestFor } from "../server/analysis.mjs";

try { loadEnvFile(); } catch (error) { if (error.code !== "ENOENT") throw error; }
const truth = JSON.parse(await readFile("test/ground-truth.json", "utf8"));
const flags = process.argv.slice(2);
const importPath = flags.find((argument) => argument.startsWith("--model-output="))?.slice("--model-output=".length);
if (flags.some((argument) => !["--live", "--export-prompts"].includes(argument) && !argument.startsWith("--model-output=")) ||
    (flags.includes("--live") && importPath)) {
  throw new Error("Use --live or --model-output=path.json to evaluate model output, or run with no flags for local rules.");
}
const imported = importPath ? JSON.parse(await readFile(importPath, "utf8")) : null;
if (flags.includes("--live") && !process.env.OPENAI_API_KEY) {
  console.error("Live run requires OPENAI_API_KEY in .env. The offline benchmark is available with npm run benchmark.");
  process.exit(1);
}

const mode = flags.includes("--live") ? "live-openai" : imported ? "imported-model" : "local-rules";
await mkdir("results", { recursive: true });
const cases = [];
const prompts = {};
for (const [id, expected] of Object.entries(truth)) {
  const raw = await readFile(`public/samples/${id}.log`, "utf8");
  const { metrics, summary } = compress(raw);
  prompts[id] = requestFor(summary);
  let analyzed;
  let analysisError;
  try {
    analyzed = mode === "live-openai" ? await analyzeWithModel(summary, process.env)
      : imported ? { analysis: ground(imported.cases[id], summary), model: imported.model }
        : { analysis: analyzeWithRules(summary) };
  } catch (error) {
    if (mode === "local-rules") throw error;
    analysisError = imported?.errors?.[id] ?? error.message;
    analyzed = { analysis: null, model: imported?.model || process.env.OPENAI_MODEL };
  }
  const first = analyzed.analysis?.hypotheses[0];
  const root = `${first?.title ?? ""} ${first?.rationale ?? ""}`.toLowerCase();
  const retained = JSON.stringify(summary.patterns).toLowerCase();
  const cited = JSON.stringify(summary.patterns.filter((item) => first?.evidence_ids.includes(item.id))).toLowerCase();
  const correct = expected.terms.every((alternatives) => alternatives.some((word) => root.includes(word)));
  const evidenceRetained = expected.evidence.every((term) => retained.includes(term.toLowerCase()));
  const citedClue = expected.evidence.some((term) => cited.includes(term.toLowerCase()));
  cases.push({
    id, name: expected.name, planted: expected.planted,
    ...metrics, recognized: correct && citedClue, evidenceRetained, citedClue,
    patternCount: summary.unique_patterns, keptPatterns: summary.patterns.length, exactDuplicates: summary.exact_duplicates_removed,
    topHypothesis: first?.title ?? null, evidenceIds: first?.evidence_ids ?? [],
    ...(analyzed.model && { model: analyzed.model }),
    ...(analyzed.inputTokens != null && { apiInputTokens: analyzed.inputTokens }),
    ...(imported?.payloadTokens?.[id] && { modelNativePayload: imported.payloadTokens[id] }),
    ...(analysisError && { analysisError }),
    analysis: analyzed.analysis,
  });
}

const rawTokens = cases.reduce((sum, item) => sum + item.rawTokens, 0);
const summaryTokens = cases.reduce((sum, item) => sum + item.summaryTokens, 0);
const output = {
  mode, method: "Top-ranked hypothesis must match every concept group and cite at least one planted clue.",
  rawTokens, summaryTokens, reduction: 100 * (1 - summaryTokens / rawTokens),
  correct: cases.filter((item) => item.recognized).length, total: cases.length, cases,
};
const dest = `results/${mode}.json`;
await writeFile(dest, JSON.stringify(output, null, 2) + "\n");
if (flags.includes("--export-prompts")) {
  await writeFile("results/model-requests.json", JSON.stringify(prompts, null, 2) + "\n");
}
console.table(cases.map(({ id, lines, rawTokens, summaryTokens, reduction, recognized }) => ({ id, lines, rawTokens, summaryTokens, reduction: reduction.toFixed(2) + "%", recognized })));
console.log(`${mode}: ${output.reduction.toFixed(2)}% fewer payload tokens and ${output.correct}/${output.total} top-1 root causes. Wrote ${dest}.`);
