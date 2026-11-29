import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
test("数据源扩展幂等，官方 64 位合集 ID 在 JSON 解析前保留字符串", () => {
  const dir = mkdtempSync(join(tmpdir(), "hongumi-relations-"));
  try {
    mkdirSync(join(dir, "server/src/util"), { recursive: true });
    mkdirSync(join(dir, "server/src/service"), { recursive: true });
    writeFileSync(
      join(dir, "server/src/util/json.js"),
      "exports.parse=function(text){return JSON.parse(text);};",
    );
    writeFileSync(
      join(dir, "server/src/service/client.js"),
      "module.exports = {};",
    );
    writeFileSync(
      join(dir, "server/src/server.js"),
      "    if (method === 'GET' && pathname === '/seasons') {}",
    );
    const apply = () => {
      const result = spawnSync(
        process.execPath,
        [resolve("upstream/enable-relations.cjs"), dir],
        { encoding: "utf8" },
      );
      assert.equal(result.status, 0, result.stderr);
    };
    apply();
    const first = readFileSync(
      join(dir, "server/src/service/client.js"),
      "utf8",
    );
    apply();
    assert.equal(
      readFileSync(join(dir, "server/src/service/client.js"), "utf8"),
      first,
    );
    const parser = createRequire(import.meta.url)(
      join(dir, "server/src/util/json.js"),
    );
    const data = parser.parse(
      '{"related_album_id":7677557056676580376,"season_index":2,"nested":{"related_album_id":7657044058396691480}}',
    );
    assert.equal(data.related_album_id, "7677557056676580376");
    assert.equal(data.nested.related_album_id, "7657044058396691480");
    assert.equal(data.season_index, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
