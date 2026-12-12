import { Tiktoken } from "js-tiktoken/lite";
import o200k from "js-tiktoken/ranks/o200k_base";

const encoder = new Tiktoken(o200k);
export const tokenCount = (text) => encoder.encode(text, [], []).length;
export const MAX_LOG_BYTES = 2 * 1024 * 1024;
export const BUDGET = 1800;
export const DEFAULT_TOP = 10;

const severityRank = { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3, CRITICAL: 4 };
const severityAliases = { WARNING: "WARN", ERR: "ERROR", CRIT: "CRITICAL", ALERT: "CRITICAL", EMERG: "CRITICAL", FATAL: "CRITICAL", NOTICE: "INFO" };
const iso = /^(\d{4}[-/]\d{2}[-/]\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d{1,9})?(?:Z| ?[+-]\d{2}:?\d{2})?)\s*/;
const access = /\[(\d{2})\/([A-Za-z]{3})\/(\d{4}):(\d\d:\d\d:\d\d) ([+-]\d{4})\]\s+"(\S+)\s+(\S+)\s+HTTP\/[^"]+"\s+(\d{3})\b/;
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const levels = /^\[?(DEBUG|INFO|WARN(?:ING)?|ERR(?:OR)?|CRIT(?:ICAL)?|FATAL|ALERT|EMERG|NOTICE)\]?(?:\s*:\s*|\s+)/i;
const exception = /^((?:[\w.]*\.)?[A-Z][\w]*(?:Error|Exception|Timeout|Interrupt)|Exception|SystemExit|KeyboardInterrupt)(?::\s*(.*))?$/;
const contexts = /\b(?:config(?:uration)?|deploy(?:ed|ment)?|rollout|restart(?:ed|ing)?|reloaded|recovery|recovered|resumed|restored|ready|rollback|lock wait|blocker|exhausted)\b/i;
const downstream = /\b(?:upstream|checkout|request)\s+HTTP\s+5\d\d\b|\b(?:request failed|request timeout|statement timeout|retry)\b/i;
const limit = (value, size) => value.length > size ? value.slice(0, size - 1) + "…" : value;

export function redact(value) {
  return value
    .replace(/(\b(?:postgres(?:ql)?|mysql|redis|amqp|https?):\/\/)[^/\s@"']+@/gi, "$1<redacted>@")
    .replace(/(\b(?:authorization|proxy-authorization)\s*[:=]\s*["']?)(?:bearer\s+|basic\s+)?[^\s,"';]+/gi, "$1<redacted>")
    .replace(/(\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|token|session[_-]?id|cookie)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^&\s,;]+)/gi, "$1<redacted>")
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, "<redacted>")
    .replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, "<email>");
}

function normalize(value) {
  return redact(value)
    .replace(/\b([\w-]*(?:request|trace|correlation)[_-]?id)=[\w.-]+/gi, "$1=<id>")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uuid>")
    .replace(/\b(?:client|remote_addr):?\s*=?(?:\s*)\d{1,3}(?:\.\d{1,3}){3}\b/gi, "client=<ip>")
    .replace(/\b(?:request_time|latency|elapsed|duration|wait_ms|bytes|pid|txid)=[\d.]+(?:ms|s)?\b/gi, (match) => match.split("=")[0] + "=<n>")
    .replace(/\b\d+(?:\.\d+)?(?:ms|s)\b/g, "<duration>")
    .replace(/(\b(?:after|for)\s+)\d+\s*(?:seconds?|milliseconds?)\b/gi, "$1<duration>")
    .replace(/\b\d+#\d+:\s+\*\d+\s*/g, "")
    .replace(/(\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+)[^\s"]+/g, (match, method) => method + normalizePath(match.slice(method.length)))
    .replace(/(https?:\/\/[^/\s"]+)(\/[^\s"]*)/g, (_match, host, path) => host + normalizePath(path))
    .replace(/\s+/g, " ").trim();
}

function normalizePath(path) {
  return path.split("?")[0].replace(/\/(?:\d+|[a-f\d-]{20,})(?=\/|$)/gi, "/<id>");
}

function utc(raw) {
  if (!raw) return null;
  let value = raw.trim().replace(/^(\d{4})\/(\d{2})\/(\d{2})/, "$1-$2-$3")
    .replace(/^(\d{4}-\d\d-\d\d) /, "$1T").replace(",", ".").replace(/ (?=[+-]\d{4}$)/, "");
  if (!/(?:Z|[+-]\d\d:?\d\d)$/i.test(value)) value += "Z";
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString().replace(".000Z", "Z") : null;
}

function parseHeader(line) {
  const http = line.match(access);
  if (http) {
    const [, day, month, year, clock, zone, method, path, status] = http;
    const monthNo = months.indexOf(month) + 1;
    return {
      ts: monthNo ? utc(`${year}-${String(monthNo).padStart(2, "0")}-${day}T${clock}${zone}`) : null,
      severity: status >= 500 ? "ERROR" : status >= 400 ? "WARN" : "INFO",
      message: `${method} ${normalizePath(path)} HTTP ${status}`,
    };
  }
  const time = line.match(iso);
  const tail = time ? line.slice(time[0].length) : line;
  const level = tail.match(levels);
  const label = level?.[1].toUpperCase();
  return {
    ts: utc(time?.[1]),
    severity: label ? severityAliases[label] ?? label : "INFO",
    message: (level ? tail.slice(level[0].length) : tail).trim(),
  };
}

function parseEvents(raw) {
  const events = [];
  let current;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const isTrace = /^\s*Traceback \(most recent call last\):/.test(line);
    const isChaining = /^(?:During handling of the above exception|The above exception was the direct cause)/.test(line);
    if (isTrace || isChaining || (current?.trace && (/^\s/.test(line) || exception.test(line)))) {
      if (!current) {
        current = { ts: null, severity: "ERROR", message: "Unattached Python traceback", lines: [], trace: true };
        events.push(current);
      }
      current.trace = true;
      current.lines.push(line);
    } else {
      current = { ...parseHeader(line), lines: [line], trace: false };
      events.push(current);
    }
  }
  return events;
}

function stackOf(event) {
  if (!event.trace) return null;
  const frames = [];
  const exceptions = [];
  for (const line of event.lines) {
    const frame = line.match(/^\s+File "([^"]+)", line (\d+), in (.+)$/);
    if (frame) frames.push(limit(redact(`${frame[1]}:${frame[2]} ${frame[3]}`), 96));
    const terminal = line.trim().match(exception);
    if (terminal) exceptions.push({ type: terminal[1], message: limit(normalize(terminal[2] ?? ""), 165) });
  }
  return { exceptions: exceptions.slice(-3), frames: frames.length > 3 ? [frames[0], ...frames.slice(-2)] : frames };
}

function priority(group) {
  if (group.severity === "CRITICAL") return 4;
  if (group.stack || (group.severity === "ERROR" && !downstream.test(group.pattern))) return 3;
  if (group.severity === "WARN" || contexts.test(group.pattern)) return 2;
  return group.severity === "ERROR" ? 1 : 0;
}

function compareTime(left, right) {
  return Date.parse(left) - Date.parse(right);
}

function select(groups, topN) {
  const ranked = [...groups].sort((a, b) => priority(b) - priority(a) || b.count - a.count || a.index - b.index);
  if (topN < 4) return ranked.slice(0, topN);
  // Reserve at most two places for state changes and one for user impact if present.
  const stateChanges = ranked.filter((group) => severityRank[group.severity] <= 2 && contexts.test(group.pattern));
  stateChanges.sort((a, b) => Number(severityRank[b.severity]) - Number(severityRank[a.severity]) || a.index - b.index);
  const recovery = stateChanges.find((group) => /\b(?:recovered|resumed|restored|ready|rollback)\b/i.test(group.pattern));
  const impact = ranked.find((group) => group.severity === "ERROR" && /\bHTTP 5\d\d\b/i.test(group.pattern));
  const reserved = new Set([...stateChanges.slice(0, 1), recovery, impact].filter(Boolean));
  for (const group of ranked) {
    if (reserved.size >= topN) break;
    reserved.add(group);
  }
  return ranked.filter((group) => reserved.has(group));
}

export function compress(raw, { topN = DEFAULT_TOP } = {}) {
  if (typeof raw !== "string" || !raw.trim()) throw new Error("Paste or upload a non-empty log.");
  if (new TextEncoder().encode(raw).length > MAX_LOG_BYTES) throw new Error("Logs must be 2 MiB or smaller.");
  if (!Number.isInteger(topN) || topN < 1 || topN > 20) throw new Error("Top patterns must be an integer from 1 to 20.");

  const events = parseEvents(raw);
  const signatures = new Set();
  const byPattern = new Map();
  let duplicates = 0;
  let untimed = 0;
  for (const event of events) {
    const signature = event.lines.join("\n");
    if (signatures.has(signature)) {
      duplicates++;
      continue;
    }
    signatures.add(signature);
    if (!event.ts) untimed++;
    const stack = stackOf(event);
    const pattern = limit(normalize(event.message), 240) || "(empty message)";
    const key = JSON.stringify([event.severity, pattern, stack?.exceptions.map(({ type, message }) => [type, message]), stack?.frames.at(-1)]);
    if (!byPattern.has(key)) {
      const index = byPattern.size;
      byPattern.set(key, { id: `P${index + 1}`, index, severity: event.severity, pattern, count: 0, first: null, last: null, ...(stack && { stack }) });
    }
    const group = byPattern.get(key);
    group.count++;
    if (!event.ts) continue;
    if (!group.first || compareTime(event.ts, group.first) < 0) group.first = event.ts;
    if (!group.last || compareTime(event.ts, group.last) > 0) group.last = event.ts;
  }

  const ranked = select([...byPattern.values()], topN).map(({ index, ...group }) => group);
  const summary = { timezone: "UTC", event_count: events.length - duplicates, exact_duplicates_removed: duplicates, untimed_events: untimed, unique_patterns: byPattern.size, omitted_patterns: byPattern.size, patterns: [] };
  for (const group of ranked) {
    const candidate = { ...summary, omitted_patterns: summary.omitted_patterns - 1, patterns: [...summary.patterns, group] };
    if (tokenCount(JSON.stringify(candidate)) <= BUDGET) Object.assign(summary, candidate);
  }
  const rawTokens = tokenCount(raw);
  const summaryTokens = tokenCount(JSON.stringify(summary));
  return {
    summary,
    metrics: { lines: raw.split(/\r?\n/).filter((line) => line.trim()).length, rawTokens, summaryTokens, reduction: 100 * (1 - summaryTokens / rawTokens), tokenBudget: BUDGET, encoding: "o200k_base" },
  };
}
