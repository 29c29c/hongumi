import "dotenv/config";
import { processCatalogJobs } from "../src/lib/novels";
import { db } from "../src/lib/db";
import { repairSeriesNames } from "../src/lib/catalog";
import { tick } from "../src/lib/worker";
let running = false;
async function run() {
  if (running) return;
  running = true;
  try {
    await tick();
  } catch (e) {
    console.error("[worker]", e instanceof Error ? e.message : e);
  } finally {
    running = false;
  }
}
console.log("Hongumi worker：北京时间每 6 小时检查系列；每 30 秒处理邮件。");
let catalogRunning = false;
async function runCatalog() {
  if (catalogRunning) return;
  catalogRunning = true;
  try { await processCatalogJobs(2); } catch(e) { console.error("[catalog]", e instanceof Error ? e.message : "同步失败"); } finally { catalogRunning = false; }
}
await repairSeriesNames();
await run();
void runCatalog();
const timer = setInterval(run, 30000);
const catalogTimer = setInterval(runCatalog, 5000);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, async () => {
    clearInterval(timer);
    clearInterval(catalogTimer);
    await db.$disconnect();
    process.exit(0);
  });
