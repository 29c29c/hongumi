import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AccountError,
  encryptAccount,
  decryptAccount,
  parseAccountJson,
  parseAccountPage,
  trustedQrUrl,
  qrImage,
  safeAccountError,
} from "../src/lib/hongguo-account-rules";
import { checkAccountResponse } from "../src/lib/hongguo-account-source";
const sid = "7704293880799185982";
test("账号凭据使用随机 AEAD 加密，用户隔离且防篡改；日志错误脱敏", () => {
  process.env.HONGGUO_ACCOUNT_KEY = "ab".repeat(32);
  const secret = { cookie: "private-cookie", token: "private-token" },
    a = encryptAccount(secret, "alice"),
    b = encryptAccount(secret, "alice");
  assert.notEqual(a, b);
  assert.ok(!a.includes("private"));
  assert.deepEqual(decryptAccount(a, "alice"), secret);
  assert.throws(() => decryptAccount(a, "bob"), AccountError);
  assert.throws(
    () => decryptAccount(a.slice(0, -3) + "abc", "alice"),
    AccountError,
  );
  assert.ok(
    !safeAccountError(new Error("sessionid=SECRET")).includes("SECRET"),
  );
});
test("账号 JSON 在对象与数组保留长整数 ID，不修改转义正文或小整数", () => {
  const j = parseAccountJson(
    '{"data":{"series_id":7704293880799185982,"list":[7704293880799185982],"count":2,"text":"id 7704293880799185982 \\"x\\""}}',
  );
  assert.equal(j.data.series_id, sid);
  assert.equal(j.data.list[0], sid);
  assert.equal(j.data.count, 2);
  assert.equal(j.data.text, 'id 7704293880799185982 "x"');
});
test("来源分类合并前按整剧 ID 去重，爱心对象 ID 不能猜作剧集", () => {
  const page = parseAccountPage(
    {
      data: {
        items: [
          { object_id: sid },
          { video_data: { series_id: sid, title: "短剧" } },
          { video_data: { series_id: sid, title: "短剧" } },
          {
            video_data: {
              series_id: "7704293880799185983",
              title: "小说",
              content_type: 1,
            },
          },
        ],
        has_more: false,
      },
    },
    "like",
  );
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].sourceId, sid);
  assert.equal(page.unresolved, 2);
  assert.equal(page.complete, false);
});
test("待上线预约有独立 ID 命名空间，分集未知仍可保存片单", () => {
  const p = parseAccountPage(
    {
      data: {
        subscribe_items: [{ item_id: sid, name: "待上线" }],
        has_more: false,
      },
    },
    "reservation",
    "0",
    false,
  );
  assert.equal(p.items[0].sourceId, `reservation:${sid}`);
  assert.equal(p.items[0].online, false);
});
test("缺失数组和游标异常不作空列表；无分页契约标记为不完整", () => {
  assert.throws(() => parseAccountPage({ data: {} }, "favorite"), /格式/);
  const base = { video_shelf_info: [{ book_id: sid, book_name: "短剧" }] };
  assert.equal(parseAccountPage({ data: base }, "favorite").complete, false);
  assert.equal(
    parseAccountPage({ data: { ...base, total: 1 } }, "favorite").complete,
    true,
  );
  assert.throws(
    () =>
      parseAccountPage(
        { data: { ...base, has_more: true, next_offset: 0 } },
        "favorite",
      ),
    /游标/,
  );
  assert.throws(
    () =>
      parseAccountPage({ data: { ...base, has_more: "maybe" } }, "favorite"),
    /标志/,
  );
});
test("认证、风控和限流不会当作正常成功；不返回上游原始错误正文", () => {
  assert.throws(
    () =>
      checkAccountResponse({
        code: 110001,
        message: "private token=secret risk",
      }),
    (e: unknown) =>
      e instanceof AccountError &&
      e.kind === "RISK" &&
      !e.message.includes("secret"),
  );
  assert.throws(
    () => checkAccountResponse({ code: 401 }),
    (e: unknown) => e instanceof AccountError && e.kind === "AUTH",
  );
  assert.throws(
    () => checkAccountResponse({ code: 0, data: { error_code: 2035 } }),
    (e: unknown) => e instanceof AccountError && e.kind === "EXPIRED",
  );
});
test("扫码跳转限制官方 HTTPS 与授权路径，二维码拒绝 SVG 和任意 URL", () => {
  assert.equal(trustedQrUrl("/passport/redirect/").host, "hongguoduanju.com");
  for (const url of [
    "http://hongguoduanju.com/",
    "https://evil.example/",
    "https://hongguoduanju.com.evil.example/",
    "https://hongguoduanju.com@evil.example/",
    "https://hongguoduanju.com/api/search/",
  ])
    assert.throws(() => trustedQrUrl(url));
  assert.throws(() => qrImage("https://evil.example/qr"));
  assert.throws(() => qrImage(Buffer.from("<svg/>").toString("base64")));
});

test("HTTP 429 保留冷却时长，业务错误不能被内层 error_code=0 掩盖", async () => {
  const { responseText } = await import("../src/lib/hongguo-account-source");
  await assert.rejects(
    () =>
      responseText(
        new Response("", { status: 429, headers: { "Retry-After": "120" } }),
      ),
    (e: unknown) =>
      e instanceof AccountError && e.kind === "RATE" && e.retryAfter === 120000,
  );
  assert.throws(
    () => checkAccountResponse({ code: 401, data: { error_code: 0 } }),
    (e: unknown) => e instanceof AccountError && e.kind === "AUTH",
  );
});

test("设备注册兼容字符串字段与无 *_str 的精确 ID，拒绝零值和已失真数值", async () => {
  const { registrationDevice } = await import(
    "../src/lib/hongguo-account-rules"
  );
  const uuid = "12345678-1234-1234-1234-123456789012";
  const direct = registrationDevice(
    {
      device_id_str: "7704293880799185982",
      install_id_str: "7704293880799185983",
    },
    uuid,
  );
  assert.equal(direct.device_id, "7704293880799185982");
  const raw = registrationDevice(
    parseAccountJson(
      '{"device_id":7704293880799185982,"install_id":7704293880799185983}',
    ),
    uuid,
  );
  assert.deepEqual(raw, direct);
  assert.equal(
    registrationDevice(
      { device_id: 1234567890123, install_id: 1234567890124 },
      uuid,
    ).iid,
    "1234567890124",
  );
  assert.throws(
    () =>
      registrationDevice(
        { device_id: 7704293880799185982, install_id: 1234567890124 },
        uuid,
      ),
    /有效身份/,
  );
  assert.throws(
    () => registrationDevice({ device_id_str: "0", install_id_str: "0" }, uuid),
    /有效身份/,
  );
  assert.throws(
    () =>
      registrationDevice(
        {
          Code: 1,
          device_id_str: direct.device_id,
          install_id_str: direct.iid,
        },
        uuid,
      ),
    /拒绝/,
  );
});
