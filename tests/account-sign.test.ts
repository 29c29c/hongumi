import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

test("账号签名允许两个固定资料版本，拒绝任意动作且不转发账号凭据", () => {
  const container = { exports: undefined as unknown };
  runInNewContext(
    readFileSync(
      new URL("../upstream/account-sign.cjs", import.meta.url),
      "utf8",
    ),
    {
      module: container,
      require: (path: string) => {
        assert.equal(path, "../core/pure-sign");
        return {
          signPlaybackV5: (base: string, params: Record<string, string>) => ({
            url: `${base}?${new URLSearchParams(params)}`,
            headers: { "x-medusa": "fixture" },
          }),
        };
      },
    },
  );
  const sign = container.exports as (payload: Record<string, unknown>) => {
    url: string;
    headers: Record<string, string>;
  };
  const device = {
    device_id: "123456789012345",
    iid: "123456789012346",
    cdid: "12345678-1234-1234-1234-123456789012",
  };
  for (const [action, path] of [
    ["profile", "/reading/user/info/v1/"],
    ["profileMobile", "/reading/user/info/v"],
  ]) {
    const result = sign({
      action,
      device,
      Cookie: "private-cookie",
      token: "private-token",
      url: "https://evil.example/",
    });
    const url = new URL(result.url);
    assert.equal(url.protocol, "https:");
    assert.equal(url.host, "api5-normal-sinfonlinea.fqnovel.com");
    assert.equal(url.pathname, path);
    assert.ok(!JSON.stringify(result).includes("private-"));
  }
  for (const action of [
    "profileUnknown",
    "__proto__",
    "constructor",
    "https://evil.example/",
  ])
    assert.throws(() => sign({ action, device }), /Invalid account action/);
});
