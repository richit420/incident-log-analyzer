import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const date = "2026-12-02";
const clock = (offset) => new Date(`${date}T10:14:00Z`).getTime() + offset * 1000;
const stamp = (offset) => new Date(clock(offset)).toISOString().replace(".000Z", "Z");
const short = (offset) => stamp(offset).slice(11, 19);
const log = (offset, severity, message) => `${stamp(offset)} ${severity} ${message}`;
const access = (offset, index, path, status) =>
  `192.0.2.${10 + index % 170} - - [02/Dec/2026:${short(offset)} +0000] "GET ${path} HTTP/1.1" ${status} ${status === 200 ? 235 : 157} "-" "lab-check/1.0"`;
const collection = new Map();

{
  const lines = [
    log(-17, "INFO", "backend[orders-api] listening on 127.0.0.1:8080; health probes passing"),
    log(-4, "WARN", "deploy gateway config changed upstream orders-api target to 127.0.0.1:8081"),
    log(-2, "INFO", "nginx config reloaded generation=42"),
    log(-1, "WARN", "TLS certificate renewal due in 21 days"),
  ];
  for (let i = 0; i < 170; i++) {
    const at = i * 2;
    const error = `${date.replaceAll("-", "/")} ${short(at)} [error] 782#782: *${11000 + i} connect() failed (111: Connection refused) while connecting to upstream, client: 192.0.2.${10 + i}, server: lab.example, request: "GET /orders/${80000 + i} HTTP/1.1", upstream: "http://127.0.0.1:8081/orders/${80000 + i}", host: "lab.example"`;
    lines.push(error, access(at, i, `/orders/${80000 + i}?page=1`, 502), access(at, i, "/health", 200));
    if (i % 17 === 0) lines.push(error);
  }
  lines.push(log(341, "INFO", "rollback restored gateway upstream to 127.0.0.1:8080; orders HTTP 200"), access(342, 1, "/orders/80001", 200));
  collection.set("nginx-upstream", lines);
}

{
  const lines = [
    log(-12, "INFO", "deploy checkout-api revision=v49 moved payment secrets into a new deployment manifest"),
    log(-3, "WARN", "config validation: required environment variable PAYMENT_API_KEY is missing"),
    log(-1, "WARN", "metrics collector retry: exporter HTTP 429"),
  ];
  for (let i = 0; i < 115; i++) {
    const at = i * 3;
    const trace = [
      log(at, "ERROR", `checkout handler could not initialize request_id=py-${i}`),
      "Traceback (most recent call last):",
      '  File "/srv/checkout/app.py", line 83, in charge',
      "    client = build_payment_client()",
      '  File "/srv/checkout/payments.py", line 28, in build_payment_client',
      '    return Client(os.environ["PAYMENT_API_KEY"])',
      '  File "<frozen os>", line 685, in __getitem__',
      "KeyError: 'PAYMENT_API_KEY'",
    ].join("\n");
    lines.push(trace, log(at + 1, "ERROR", `checkout HTTP 500 route=/charge request_id=py-${i} elapsed=${21 + i % 51}ms`));
    if (i % 11 === 0) lines.push(log(at + 1, "WARN", "metrics collector retry: exporter HTTP 429"));
    if (i % 19 === 0) lines.push(trace);
  }
  lines.push(log(350, "INFO", "rollback restored deployment secret mapping; checkout HTTP 200"), log(351, "INFO", "payment client initialized"));
  collection.set("python-config", lines);
}

{
  const lines = [
    log(-24, "INFO", "maintenance deploy started inventory reconciliation"),
    log(-7, "WARN", "postgres lock wait on relation inventory; sessions blocked by backend=7319 application=inventory-reconcile state=idle in transaction"),
    log(-3, "WARN", "replica replay delay detected duration=2000ms"),
  ];
  for (let i = 0; i < 145; i++) {
    const at = i * 2;
    const timeout = log(at, "ERROR", `postgres canceling statement due to statement timeout sqlstate=57014 operation=inventory_update request_id=db-${i} elapsed=${3000 + i % 50}ms`);
    lines.push(timeout, log(at, "ERROR", `checkout HTTP 504 operation=inventory_update request_id=db-${i}`),
      log(at, "INFO", `GET /catalog/health HTTP 200 elapsed=${8 + i % 20}ms`));
    if (i % 12 === 0) lines.push(log(at + 1, "WARN", `postgres lock wait on relation inventory; sessions blocked by backend=7319 application=inventory-reconcile state=idle in transaction wait_ms=${3000 + at}`));
    if (i % 15 === 0) lines.push(timeout);
  }
  lines.push(log(293, "INFO", "maintenance transaction rolled back; inventory lock released"), log(294, "INFO", "inventory updates resumed; checkout HTTP 200"));
  collection.set("db-lock", lines);
}

export const TRUTH = {
  "nginx-upstream": { name: "Nginx upstream mismatch", planted: "Nginx targeted port 8081 after a reload while the backend listened on 8080.", terms: [["nginx", "upstream"], ["port", "8081"], ["mismatch", "wrong", "incorrect", "instead of", "misconfigur"]], evidence: ["8080", "8081", "Connection refused"] },
  "python-config": { name: "Python configuration failure", planted: "Revision v49 omitted the required PAYMENT_API_KEY environment variable.", terms: [["missing", "omitted", "absent"], ["environment", "payment_api_key"]], evidence: ["PAYMENT_API_KEY", "KeyError"] },
  "db-lock": { name: "Database lock and timeout", planted: "The reconciliation job left backend 7319 idle in a transaction, blocking inventory updates until they timed out.", terms: [["lock", "blocking"], ["transaction", "7319"]], evidence: ["7319", "idle in transaction", "sqlstate=57014"] },
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await mkdir("public/samples", { recursive: true });
  for (const [name, lines] of collection) {
    await writeFile(`public/samples/${name}.log`, lines.join("\n") + "\n");
  }
  await writeFile("test/ground-truth.json", JSON.stringify(TRUTH, null, 2) + "\n");
  console.log("Generated three synthetic logs and a separate answer key.");
}
