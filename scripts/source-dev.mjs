import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { spawnSync, spawn } from "node:child_process";
const directory = ".local/hongguo";
const commit = "c8b6c61e709fec5145490fbcb77fbca30eaa199d";
const git = (args, options = {}) => {
  const p = spawnSync("git", args, { stdio: "inherit", ...options });
  if (p.status !== 0)
    throw new Error("无法准备红果数据服务源码，请检查 GitHub 网络连接");
};
mkdirSync(".local", { recursive: true });
if (!existsSync(`${directory}/.git`)) {
  git(["init", directory]);
  git([
    "-C",
    directory,
    "remote",
    "add",
    "origin",
    "https://github.com/sunnysky123/hongguo-web.git",
  ]);
  git(["-C", directory, "fetch", "--depth=1", "origin", commit]);
  git(["-C", directory, "checkout", "--detach", "FETCH_HEAD"]);
}
const head = spawnSync("git", ["-C", directory, "rev-parse", "HEAD"], {
  encoding: "utf8",
});
if (head.stdout.trim() !== commit)
  throw new Error(
    "本地红果源码版本与固定版本不一致，请保留自己的修改后手动处理 .local/hongguo",
  );
const extension = spawnSync(
  process.execPath,
  ["upstream/enable-relations.cjs", directory],
  { stdio: "inherit" },
);
if (extension.status !== 0) throw new Error("无法启用官方系列身份接口");
const path = `${directory}/server/config/config.json`;
const config = JSON.parse(readFileSync(path, "utf8"));
config.api.host = "127.0.0.1";
config.launcher.open_browser = false;
writeFileSync(path, JSON.stringify(config, null, 2));
const child = spawn(process.execPath, ["server/src/main.js"], {
  cwd: directory,
  stdio: "inherit",
  env: { ...process.env, BIND_HOST: "127.0.0.1" },
});
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
child.on("exit", (code) => process.exit(code || 0));
