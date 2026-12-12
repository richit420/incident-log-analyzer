const $ = (id) => document.getElementById(id);
const format = new Intl.NumberFormat("en");
const maxBytes = 2 * 1024 * 1024;
let result;
let inputVersion = 0;
let analyzing = false;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function announce(message, error = false) {
  $("message").textContent = message;
  $("message").dataset.error = error;
}

function refreshLines() {
  $("line-count").textContent = format.format($("logs").value.split(/\r?\n/).filter((line) => line.trim()).length) + " lines";
}

function invalidate() {
  inputVersion++;
  $("results").hidden = true;
  $("result-caption").textContent = "";
  result = undefined;
}

function setLogs(logs, label) {
  invalidate();
  $("logs").value = logs;
  $("source-name").textContent = label;
  refreshLines();
}

function timestamp(value) {
  return value?.replace("T", " ").replace("Z", "") ?? "Unknown";
}

function evidenceBadge(impact) {
  return element("span", impact, "severity " + impact.toLowerCase());
}

function render(data) {
  const { metrics, summary, analysis } = data;
  $("metric-raw").textContent = format.format(metrics.rawTokens);
  $("metric-condensed").textContent = format.format(metrics.summaryTokens);
  $("metric-reduction").textContent = (metrics.reduction < 0 ? "+" : "") + Math.abs(metrics.reduction).toFixed(1) + "%";
  $("metric-reduction").previousElementSibling.textContent = metrics.reduction < 0 ? "Token increase" : "Token reduction";
  $("metric-dedup").textContent = format.format(summary.exact_duplicates_removed);
  $("result-caption").textContent = data.mode === "live" ? `Live AI · ${data.model}${data.inputTokens == null ? "" : " · " + format.format(data.inputTokens) + " API input tokens"}` : "Local rules · token counts use o200k_base";
  $("timeline-count").textContent = analysis.timeline.length + " milestones · UTC";
  $("pattern-count").textContent = `${summary.patterns.length} of ${summary.unique_patterns} patterns retained · ${summary.untimed_events} events without timestamps`;

  $("timeline").replaceChildren(...analysis.timeline.map((event) => {
    const item = element("li", null, event.severity.toLowerCase());
    const time = element("time", timestamp(event.timestamp));
    time.dateTime = event.timestamp;
    const meta = element("div", null, "event-meta");
    meta.append(time, evidenceBadge(event.severity));
    item.append(meta, element("strong", event.title, "event-title"), element("p", event.detail, "event-detail"));
    return item;
  }));
  if (!analysis.timeline.length) $("timeline").append(element("li", "No timestamped evidence in the retained patterns."));

  $("hypotheses").replaceChildren(...analysis.hypotheses.map((hypothesis, index) => {
    const item = element("li");
    item.append(element("span", String(index + 1).padStart(2, "0"), "rank"),
      element("span", hypothesis.confidence + " confidence", "confidence " + hypothesis.confidence),
      element("h4", hypothesis.title), element("p", hypothesis.rationale));
    if (hypothesis.evidence_ids.length) {
      const references = element("p", "Evidence ");
      for (const id of hypothesis.evidence_ids) {
        const anchor = element("a", id, "evidence-link");
        anchor.href = "#pattern-" + id;
        anchor.addEventListener("click", () => { $("patterns-panel").open = true; });
        references.append(anchor);
      }
      item.append(references);
    }
    return item;
  }));
  if (!analysis.hypotheses.length) $("hypotheses").append(element("li", "No root-cause hypothesis returned."));

  $("steps").replaceChildren(...analysis.next_steps.map((step) => {
    const item = element("li");
    const content = element("div");
    content.append(element("strong", step.action), element("p", step.reason));
    item.append(content);
    return item;
  }));
  if (!analysis.next_steps.length) $("steps").append(element("li", "No debugging steps returned."));

  $("patterns").replaceChildren(...summary.patterns.map((pattern) => {
    const row = element("tr");
    row.id = "pattern-" + pattern.id;
    const description = element("td");
    description.append(element("span", pattern.id, "pattern-id"), element("span", pattern.pattern));
    if (pattern.stack) {
      const exceptions = pattern.stack.exceptions.map((item) => `${item.type}${item.message ? ": " + item.message : ""}`);
      description.append(element("pre", [...pattern.stack.frames, ...exceptions].join("\n")));
    }
    const severity = element("td");
    severity.append(evidenceBadge(pattern.severity));
    row.append(description, severity, element("td", format.format(pattern.count)), element("td", timestamp(pattern.first)), element("td", timestamp(pattern.last)));
    return row;
  }));
  $("results").hidden = false;
}

async function loadSample(id, auto = false) {
  if (!id) return;
  invalidate();
  const version = inputVersion;
  announce("Loading sample…");
  try {
    const response = await fetch(`/samples/${id}.log`);
    if (!response.ok) throw new Error("The sample could not be opened.");
    const logs = await response.text();
    if (version !== inputVersion) return;
    setLogs(logs, `${id}.log`);
    announce("");
    if (auto) $("incident-form").requestSubmit();
  } catch (error) {
    if (version === inputVersion) announce(error.message, true);
  }
}

$("samples").addEventListener("change", () => loadSample($("samples").value));
$("logs").addEventListener("input", () => {
  invalidate();
  $("source-name").textContent = "Pasted logs";
  $("samples").value = "";
  refreshLines();
  announce("");
});
for (const id of ["top-n", "mode"]) $(id).addEventListener("change", () => { if (result || analyzing) invalidate(); });

$("upload").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  event.target.value = "";
  if (!file) return;
  if (file.size > maxBytes) {
    announce("Choose a log file no larger than 2 MiB.", true);
    return;
  }
  invalidate();
  const version = inputVersion;
  try {
    const contents = await file.text();
    if (version !== inputVersion) return;
    $("samples").value = "";
    setLogs(contents, file.name);
    announce("");
  } catch {
    if (version === inputVersion) announce("The file could not be read.", true);
  }
});

$("incident-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (analyzing) return;
  invalidate();
  const version = inputVersion;
  const button = $("analyze");
  analyzing = true;
  button.disabled = true;
  button.textContent = "Analyzing…";
  announce("Grouping log events and analyzing retained evidence…");
  try {
    const response = await fetch("/api/analyze", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ logs: $("logs").value, mode: $("mode").value, topN: Number($("top-n").value) }),
    });
    const data = await response.json();
    if (version !== inputVersion) return;
    if (!response.ok) throw new Error(data.error || "Analysis failed.");
    result = data;
    render(data);
    announce("");
  } catch (error) {
    if (version === inputVersion) announce(error.message, true);
  } finally {
    analyzing = false;
    button.disabled = false;
    button.textContent = "Analyze incident";
  }
});

$("download").addEventListener("click", () => {
  if (!result) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(result, null, 2)], {type:"application/json"}));
  const anchor = element("a");
  anchor.href = url;
  anchor.download = "incident-analysis.json";
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

fetch("/api/health").then((response) => response.json()).then(({ liveAI, provider }) => {
  $("engine-status").textContent = liveAI ? "Live AI available" : "Local rules ready";
  if (liveAI) {
    $("live-option").disabled = false;
    $("live-option").textContent = "Live AI · " + (provider || "OpenAI");
  }
}).catch(() => { $("engine-status").textContent = "Backend unavailable"; });

$("samples").value = "nginx-upstream";
loadSample("nginx-upstream", true);
