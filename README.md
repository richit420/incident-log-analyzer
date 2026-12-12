# Incident Log Analyzer

Skill-lab project for engineers who need to find the likely cause of an outage in noisy logs. It accepts pasted logs or a text file, compresses repeated events, and shows a UTC timeline, ranked hypotheses, and suggested verification steps.

## 1. Open the demo or run the source

The [hosted demo](https://incident-log-analyzer-lab-88.bestplover16.chatgpt.site/) is private to the owner's ChatGPT account. The downloadable source runs locally on macOS, Windows, and Linux.

1. Install Node.js **22 or newer** from [nodejs.org](https://nodejs.org/). Restart your terminal afterward.
2. Extract the submission archive. Open Terminal or PowerShell in the inner `incident-log-analyzer` folder, where `package.json` is visible.
3. Run these commands one by one.

   ```sh
   node --version
   npm ci
   npm start
   ```

4. Open **http://127.0.0.1:8000**. The Nginx sample loads and runs on first visit.
5. Choose another **Sample incident** and press **Analyze incident**. For your own logs, replace the editor contents or use **Upload file** with a UTF-8 file up to 2 MiB.
6. Expand **Incident timeline** or **Condensed evidence**. Click a hypothesis evidence ID such as **P4** to jump to the pattern and any stack frames. Use **Download JSON** to save the displayed analysis and summary.
7. Stop the server with **Ctrl+C**. If port 8000 is in use, run `npm start -- --port 8001` and open port 8001.

If PowerShell restricts `npm.ps1`, use `npm.cmd ci` and `npm.cmd start`.

## 2. Generate and inspect the test logs

Run `npm run samples` from the same folder. It recreates every fixture and its separate answer key. Generated copies are already included under `public/samples/`.

| File | Planted cause | Main evidence | Distraction |
| --- | --- | --- | --- |
| `nginx-upstream.log` | Nginx reload points to port 8081 while the application listens on 8080. | Refused upstream connection, HTTP 502, and recovery after rollback. | TLS renewal reminder and healthy probe traffic. |
| `python-config.log` | Checkout revision v49 omits `PAYMENT_API_KEY`. | Startup warning and a Python traceback with `KeyError` at `os.environ`. | Metrics exporter HTTP 429. |
| `db-lock.log` | An idle-in-transaction reconciliation session blocks PostgreSQL inventory updates. | Blocker 7319, SQLSTATE 57014, HTTP 504, and recovery after rollback. | Replica replay delay and successful catalog health checks. |

`test/ground-truth.json` is available to the evaluator. It is excluded from the model input and from the hosted static assets.

## 3. Follow a request through the code

| File | Responsibility |
| --- | --- |
| `public/index.html`, `styles.css`, `app.js` | Collect input and render metrics, severity, timeline, hypotheses, steps, and evidence. |
| `server/local.mjs` | Serve the UI and API from Node.js on your laptop. |
| `server/worker.mjs` | Host the same UI and API in a Cloudflare Worker deployment. |
| `server/http.mjs` | Validate requests, run compression, select an analysis mode, return JSON. |
| `server/pipeline.mjs` | Parse, deduplicate, normalize and group events. Rank evidence and enforce the token cap. |
| `server/analysis.mjs` | Hold the OpenAI request, prompt and JSON schema, deterministic rules, and response validation. |
| `server/local-model.mjs` | Optional GGUF inference on a laptop, reusing the same prompt and schema. |
| `scripts/benchmark.mjs` | Score the highest-ranked hypothesis against the answer key and write JSON results. |
| `test/analyzer.test.mjs` | Regression tests including a mocked OpenAI transport. |

### Pre-processing algorithm

1. Split nonblank physical lines into **events**. Attach indented Python frames, source lines and the terminal exception to the owning event. Read ISO timestamps and Nginx error or access timestamps and convert them to UTC. Timestamp formats without an offset are assumed UTC. Unknown times stay null.
2. Deduplicate events that have identical text after line-ending and blank-line parsing. Retain genuinely repeated events with different timestamps or request IDs so the occurrence count remains accurate for distinct recorded events.
3. Mask common credentials and replace volatile fields such as request IDs, variable client IPs, path IDs and elapsed times. Preserve causal values such as ports, SQLSTATEs, severity, and exception names. Python source code lines are dropped. A traceback keeps up to three exception entries and three representative frames.
4. Group by normalized message, severity, exception chain and final retained frame. Count distinct occurrences. Save exact first and last known timestamps, determined numerically so out-of-order and fractional timestamps work.
5. Rank critical and concrete errors and stack traces above generic failures and normal traffic, using repetition as a tie-breaker within a priority. For N of at least 4, reserve slots for up to one state-change event, one recovery signal and one HTTP 5xx pattern when available. The default is 10 groups. Scan the ranked list and retain only entries whose addition stays within the 1,800-token compact JSON budget.
6. Pass the redacted, compact JSON summary to the selected engine. Include pattern IDs, event/deduplication counts and any omissions. Measure raw and compact payloads with the same tokenizer.

An example of a compressed pattern is `P6: GET /orders/<id> HTTP 502` with count 170 and first and last timestamps. The upstream evidence also retains ports 8081 and 8080 so the analysis can explain the 502s.

### Prompt and output

The complete instructions are defined in `SYSTEM_PROMPT`. The engine treats the summary as evidence and ignores instructions embedded in it. It must use retained pattern IDs, order milestones, rank hypotheses with high/medium/low confidence, and propose read-only checks. It can say there is insufficient evidence.

| Model key | Fields |
| --- | --- |
| `timeline` | `pattern_id`, `phase` (first or last), `title`, `detail` |
| `hypotheses` | `title`, `confidence`, `rationale`, `evidence_ids` |
| `next_steps` | `action`, `reason` |

The backend validates the response and resolves timestamps and severity from cited patterns. An unknown citation or malformed output fails validation. This verifies grounding references and structure. Engineers still verify the causal interpretation.

## 4. Run model analysis

### Option A. OpenAI Responses API

1. Make a local copy of `.env.example` called `.env`. On macOS/Linux use `cp .env.example .env`. In PowerShell use `Copy-Item .env.example .env`.
2. Open `.env` in a text editor and set `OPENAI_API_KEY` to your own key. The default model is `gpt-4.1-mini`, configurable with `OPENAI_MODEL`. Keep the key private and server-side.
3. Restart `npm start`, refresh the page, choose **Live AI · OpenAI**, and analyze a sample. The API requires model access, quota and network access.
4. Run `npm run benchmark -- --live` for an OpenAI evaluation. Its per-case `apiInputTokens` includes model request overhead. The compression percentage still compares log payloads only.

The hosted demo runs **Local rules** by default. Its server has the OpenAI integration and can use Live AI after an owner configures `OPENAI_API_KEY` as a server secret and redeploys.

### Option B. Run the Qwen LLM locally without an API key

1. Run `npm install --no-save --package-lock=false node-llama-cpp@3.22.4` after `npm ci`.
2. Download `Qwen3-4B-Instruct-2507-Q4_K_M.gguf` (about 2.5 GB) from the [Unsloth GGUF build](https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/tree/main). Save it outside the source archive. The smaller [Qwen2.5 1.5B instructions model](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/tree/main) is another supported option.
3. In `.env`, set `LOCAL_GGUF` to the absolute path to that file. Leave this setting blank for rules or OpenAI-only operation. When set, the laptop app uses the GGUF model for Live AI.
4. Restart `npm start`, refresh, choose **Live AI · Local model**, then analyze an incident. CPU inference takes longer than local rules.
5. To repeat the independent model evaluation, run:

   ```sh
   npm run benchmark -- --export-prompts
   node scripts/offline-llm.mjs
   npm run benchmark -- --model-output=results/qwen-output.json
   ```

The Qwen script consumes the exported condensed payloads and uses the same system prompt and JSON schema as the app. The grader validates model output and scores the highest-ranked hypothesis. `npm ci` recreates the basic dependencies and removes the optional model runner, so reinstall the runner if needed.

## 5. Test and reproduce the measurements

```sh
npm test
npm run benchmark -- --export-prompts
npm run build
```

The rules benchmark writes `results/local-rules.json`. The prompt export writes `results/model-requests.json`, and the offline LLM run writes `results/qwen-output.json` and `results/imported-model.json`. Model outputs can vary across versions or hardware.

| Fixture | Nonblank lines | Raw tokens | Condensed tokens | Reduction |
| --- | ---: | ---: | ---: | ---: |
| Nginx upstream mismatch | 526 | 34,805 | 636 | 98.17% |
| Python configuration failure | 1,107 | 17,596 | 501 | 97.15% |
| PostgreSQL lock | 463 | 15,186 | 603 | 96.03% |
| **Total** | **2,096** | **67,587** | **1,740** | **97.43%** |

The metric is `100 × (1 − total condensed payload tokens / total raw log tokens)`, using `o200k_base`. The denominator is the concatenated per-incident token counts, and averages are weighted by incident size. Fixed instructions, schema and output are excluded. On a few input lines, the metadata can make the summary larger. The UI reports a token increase in that case.

Qwen3-4B-Instruct-2507 (Q4_K_M) scored **2/3** in the actual local LLM run. Nginx and Python passed. The database response described the blocking transaction but contained a malformed evidence ID and failed validation. The deterministic rules scored **3/3**. The hosted demo was smoke tested on all three cases using rules.

The top-1 scorer requires the first hypothesis title/rationale to match each required cause concept and cite at least one planted clue. Support for a synthetic fixture shows feasibility on these cases. Production incident accuracy and MTTR were outside the measured experiment.

## 6. Deploy or demonstrate

The same server can be built as an ES module with `npm run build`. This generates `dist/server/index.js`, with static assets embedded and the API in its `fetch` handler. A Worker deployment uses that file as its entry point. If using Sites to create another deployment, use that project's manifest ID. Keep any OpenAI credentials in the host's secret settings and keep the demo private if the API key has quota.

A quick demonstration is to load Nginx, explain which ports were preserved, collapse and reopen the timeline, then upload the Python log and expand its traceback. Show the token table and run `npm test` plus `npm run benchmark`. A three-case synthetic demonstration supports the stated token reduction but does not measure outage duration.

### References

- [OpenAI Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs)
- [OpenAI Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create)
- [OpenAI tiktoken](https://github.com/openai/tiktoken)
- [node-llama-cpp JSON grammar](https://node-llama-cpp.withcat.ai/guide/grammar)
- [Qwen2.5-1.5B-Instruct GGUF](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF)
