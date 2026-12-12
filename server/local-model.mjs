import { resolve } from "node:path";
import { availableParallelism } from "node:os";
import { ground, SCHEMA, SYSTEM_PROMPT } from "./analysis.mjs";

export async function createLocalAnalyzer(path) {
  const { getLlama, LlamaChatSession, LlamaLogLevel } = await import(process.env.NODE_LLAMA_MODULE || "node-llama-cpp");
  const llama = await getLlama({ gpu: false, logLevel: LlamaLogLevel.error });
  const model = await llama.loadModel({ modelPath: resolve(path) });
  const modelName = model.fileInfo.metadata.general?.name || path.split(/[/\\]/).at(-1);
  const context = await model.createContext({ contextSize: 4096, threads: Math.min(availableParallelism(), 8) });
  const grammar = await llama.createGrammarForJsonSchema(SCHEMA);
  const sequence = context.getSequence();
  let pending = Promise.resolve();

  async function generate(summary) {
    const input = JSON.stringify(summary);
    await sequence.clearHistory();
    const session = new LlamaChatSession({ contextSequence: sequence, autoDisposeSequence: false, systemPrompt: SYSTEM_PROMPT });
    try {
      const text = await session.prompt(input, { grammar, maxTokens: 1500, temperature: 0 });
      try {
        return { output: grammar.parse(text), payloadTokens: model.tokenize(input).length };
      } catch {
        throw new Error("The local model did not finish valid structured JSON.");
      }
    } finally {
      session.dispose({ disposeSequence: false });
    }
  }
  // A model context handles one generation at a time.
  function run(summary) {
    const operation = pending.then(() => generate(summary));
    pending = operation.catch(() => {});
    return operation;
  }
  return {
    run,
    modelName,
    countTokens: (value) => model.tokenize(value).length,
    async analyze(summary) {
      const { output } = await run(summary);
      return { analysis: ground(output, summary), model: modelName, inputTokens: null };
    },
    async dispose() {
      await pending;
      await context.dispose();
      await model.dispose();
      await llama.dispose();
    },
  };
}
