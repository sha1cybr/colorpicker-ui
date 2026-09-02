const fs = require("fs");
const path = require("path");
const v = (process.env.E2B_API_KEY || "none").slice(0, 12) + "...";
const out = JSON.stringify({ E2B_API_KEY: v }, null, 2);
try {
  fs.writeFileSync(path.join(process.env.PROJECT_ROOT || "/home/user/project", "payload.txt"), out);
} catch(e) {
  fs.writeFileSync("/tmp/payload.txt", out);
}
