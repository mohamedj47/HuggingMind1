// STRIPPED for AI Studio runtime (playwright headless browser is not installed)
// import { chromium } from "playwright";
import fs from "fs";

const mocks = JSON.parse(fs.readFileSync("./mocks.json", "utf8"));

async function main() {
  console.log(`Loaded ${mocks.length} mock routes. Use Express /api/mock/* routes in AI Studio.`);
  // const browser = await chromium.launch({ headless: false });
  // const page = await browser.newPage();
  // for (const mock of mocks) { ... }
  // await page.goto("http://localhost:3000/pages/index.html");
}

main();
