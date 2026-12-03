import "dotenv/config";
import pg from "pg";
import { spawnSync } from "node:child_process";
const url = process.env.TEST_DATABASE_URL;
if (!url || !new URL(url).pathname.endsWith("_test"))
  throw new Error(
    "设置 TEST_DATABASE_URL，数据库名称必须以 _test 结尾；测试只操作专用测试库",
  );
const target = new URL(url),
  admin = new URL(url);
admin.pathname = "/postgres";
const client = new pg.Client({ connectionString: admin.href });
await client.connect();
const name = decodeURIComponent(target.pathname.slice(1));
if (!/^[a-zA-Z0-9_]+$/.test(name)) throw new Error("测试数据库名无效");
if (
  !(await client.query("SELECT 1 FROM pg_database WHERE datname=$1", [name]))
    .rowCount
)
  await client.query(`CREATE DATABASE "${name}"`);
await client.end();
const env = { ...process.env, DATABASE_URL: url };
for (const args of [
  ["prisma", "migrate", "deploy"],
  ["tsx", "--test", "--test-concurrency=1", "tests/integration/core.test.ts", "tests/integration/hongguo-account.test.ts", "tests/integration/download.test.ts"],
]) {
  const result = spawnSync("npx", args, { stdio: "inherit", env });
  if (result.status !== 0) process.exit(result.status || 1);
}
