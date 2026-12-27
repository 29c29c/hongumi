import { test } from "node:test";
import assert from "node:assert/strict";
import { importFailure } from "../src/lib/hongguo-import-errors";
import { SourceReadError } from "../src/lib/upstream";
test("批量导入分别报告读取、完整性和入库错误，不暴露任意原始错误", () => {
  const upstream = importFailure(
    new SourceReadError("HTTP", "private-cookie private-url", 502),
    "detail",
  );
  assert.match(upstream.message, /HTTP 502/);
  assert.equal(upstream.diagnostic.code, "SOURCE_HTTP");
  assert.ok(!JSON.stringify(upstream).includes("private-"));
  const db = importFailure(
    { code: "P2021", message: "private database credentials" },
    "save",
  );
  assert.match(db.message, /数据库迁移/);
  assert.equal(db.diagnostic.phase, "save");
  assert.ok(!JSON.stringify(db).includes("private"));
  assert.match(
    importFailure(new SourceReadError("INCOMPLETE", "untrusted"), "detail")
      .message,
    /分集不完整/,
  );
  assert.match(
    importFailure(new Error("private-token"), "save").message,
    /入库失败/,
  );
  assert.ok(
    !JSON.stringify(importFailure(new Error("private-token"), "save")).includes(
      "private",
    ),
  );
});

test("数据服务的分集完整性与限流诊断跨 HTTP 边界保留，原始正文不进入错误", async () => {
  const { detailSource } = await import("../src/lib/upstream");
  const original = globalThis.fetch,
    key = process.env.HONGGUO_API_KEY;
  process.env.HONGGUO_API_KEY = "fixture";
  try {
    for (const [safe, code] of [
      [{ metadata_error: "EMPTY" }, "EMPTY"],
      [{ metadata_error: "INCOMPLETE" }, "INCOMPLETE"],
      [{ metadata_error: "MISMATCH" }, "MISMATCH"],
      [{ metadata_error: "UNAVAILABLE" }, "UNAVAILABLE"],
      [{ known_risk_code: true, metadata_error: "UNAVAILABLE" }, "RATE"],
      [{}, "HTTP"],
    ] as const) {
      globalThis.fetch = async () =>
        new Response(
          JSON.stringify({
            detail: "private raw upstream response",
            safe_response: safe,
          }),
          { status: 502 },
        );
      await assert.rejects(
        () => detailSource("7694138516845890585", { skipIdentity: true }),
        (error: unknown) =>
          error instanceof SourceReadError &&
          error.code === code &&
          error.status === 502 &&
          !error.message.includes("private"),
      );
    }
    for (const [series_id, code] of [
      ["7694138516845890586", "MISMATCH"],
      ["7694138516845890585", "UNAVAILABLE"],
    ]) {
      globalThis.fetch = async () =>
        Response.json({ meta: { series_id, title: "该剧集已下架" }, episodes: [] });
      await assert.rejects(
        detailSource("7694138516845890585", { skipIdentity: true }),
        (error: unknown) => error instanceof SourceReadError && error.code === code,
      );
    }
  } finally {
    globalThis.fetch = original;
    if (key === undefined) delete process.env.HONGGUO_API_KEY;
    else process.env.HONGGUO_API_KEY = key;
  }
});

test("跨服务显示分集核验原因与各来源集数，只接受固定原因和有效计数", async () => {
  const { detailSource } = await import("../src/lib/upstream");
  const original = globalThis.fetch, key = process.env.HONGGUO_API_KEY;
  process.env.HONGGUO_API_KEY = "fixture";
  try {
    for (const [check, expected] of [
      [{ reason: "COUNT_CONFLICT", declared: 187, listed: 181, drama: 181, general: 182 },
        /分享页标称 187 集，分集列表 181 集，剧集分类 181 集，综合搜索 182 集/],
      [{ reason: "DUPLICATE_ID", listed: 181, unique: 180 }, /分集 ID 重复，分集列表 181 集，去重后 180 集/],
      [{ reason: "DRAMA_MISS", declared: 187, listed: 181 }, /剧集分类暂未找到这部作品/],
      [{ reason: "private text" }, /来源分集不完整/],
      [{ reason: "DRAMA_MISS", listed: "private" }, /来源分集不完整/],
      [{ reason: "DRAMA_MISS", declared: 10001 }, /来源分集不完整/],
    ] as const) {
      globalThis.fetch = async () => Response.json({
        detail: "private raw response",
        safe_response: {
          metadata_error: "INCOMPLETE",
          metadata_check: { ...check, title: "private title" },
        },
      }, { status: 502 });
      await assert.rejects(detailSource("7694138516845890585"), (err) => {
        const failure = importFailure(err, "detail");
        assert.match(failure.message, expected);
        assert.match(failure.message, /HG_IMPORT_SOURCE_INCOMPLETE/);
        assert.doesNotMatch(JSON.stringify(failure), /private/);
        return true;
      });
    }
  } finally {
    globalThis.fetch = original;
    if (key === undefined) delete process.env.HONGGUO_API_KEY;
    else process.env.HONGGUO_API_KEY = key;
  }
});
