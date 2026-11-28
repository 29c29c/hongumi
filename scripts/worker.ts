import "dotenv/config";
import { db } from "../src/lib/db";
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
await run();
const timer = setInterval(run, 30000);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, async () => {
    clearInterval(timer);
    await db.$disconnect();
    process.exit(0);
  });
