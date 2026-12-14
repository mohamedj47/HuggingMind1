import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";

function applyNonEmptyEnvFile(filename: string): void {
  const fullPath = path.join(process.cwd(), filename);
  if (!fs.existsSync(fullPath)) return;

  try {
    const parsed = dotenv.parse(fs.readFileSync(fullPath, "utf8"));
    for (const [key, value] of Object.entries(parsed)) {
      const existing = process.env[key];
      const hasManagedValue = typeof existing === "string" && existing.trim().length > 0;
      if (!hasManagedValue && typeof value === "string" && value.trim().length > 0) {
        process.env[key] = value.trim();
      }
    }
  } catch {
    // Ignore unreadable local env files
  }
}

applyNonEmptyEnvFile(".env");
applyNonEmptyEnvFile(".env.local");
