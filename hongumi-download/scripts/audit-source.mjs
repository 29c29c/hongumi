import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
const root = fileURLToPath(new URL('../vendor/hongguo-web/', import.meta.url));
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'SOURCE-MANIFEST.json')));
const imports = new Set(), hosts = new Set(); let failed = false;
for (const [file, expected] of Object.entries(manifest.sha256)) {
  const content = fs.readFileSync(path.join(root, file));
  if (createHash('sha256').update(content).digest('hex') !== expected) { console.error('源码哈希不匹配：' + file); failed = true; }
  if (!file.endsWith('.js')) continue;
  const source = content.toString();
  for (const pattern of [/\beval\s*\(/, /new\s+Function\s*\(/, /require\(['"](?:node:)?child_process['"]\)/, /\bexecSync\s*\(/]) {
    if (pattern.test(source)) { console.error('需要审查的动态执行入口：' + file); failed = true; }
  }
  for (const [, name] of source.matchAll(/require\(['"]([^'"]+)['"]\)/g)) if (!name.startsWith('.')) imports.add(name);
  for (const [, host] of source.matchAll(/https?:\/\/([\w.-]+)/g)) hosts.add(host);
}
console.log(JSON.stringify({ repository: manifest.repository, commit: manifest.commit, files: Object.keys(manifest.sha256).length,
  hashesMatch: !failed, nativeImports: [...imports].sort(), literalURLHosts: [...hosts].sort(),
  limitation: '哈希与静态入口检查，不等于恶意软件认证；压缩模块仍需人工复核，动态结果见 SECURITY.md。' }, null, 2));
if (failed) process.exitCode = 1;
