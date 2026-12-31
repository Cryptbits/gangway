// Creates .env.local from .env.example with a fresh random OPERATION_TOKEN_SECRET. Never overwrites.
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
if (existsSync(".env.local")) { console.log(".env.local already exists; leaving it untouched."); process.exit(0); }
copyFileSync(".env.example", ".env.local");
writeFileSync(".env.local", readFileSync(".env.local", "utf8").replace("OPERATION_TOKEN_SECRET=", `OPERATION_TOKEN_SECRET=${randomBytes(32).toString("hex")}`));
console.log("Created .env.local with a random OPERATION_TOKEN_SECRET. Review it, then run: npm run dev");
