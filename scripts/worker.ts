import { quarterHeartbeat } from "../src/lib/quarter-control";
import { processHongguoJobs } from "../src/lib/hongguo-account";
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
  try {
    await quarterHeartbeat();
    await processCatalogJobs(2);
  } catch (e) {
    console.error("[catalog]", e instanceof Error ? e.message : "同步失败");
  } finally {
    catalogRunning = false;
  }
}
let accountRunning = false;
async function runAccount() {
  if (accountRunning) return;
  accountRunning = true;
  try {
    await processHongguoJobs();
  } catch {
    console.error("[hongguo-account] 任务暂时失败，保留已有片单");
  } finally {
    accountRunning = false;
  }
}
void runAccount();
const accountTimer = setInterval(runAccount, 1000);
await repairSeriesNames();
void runCatalog();
void run();
const timer = setInterval(run, 30000);
const catalogTimer = setInterval(runCatalog, 5000);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, async () => {
    clearInterval(timer);
    clearInterval(catalogTimer);
    clearInterval(accountTimer);
    await db.$disconnect();
    process.exit(0);
  });
