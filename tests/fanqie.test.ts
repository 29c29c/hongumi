import { test } from "node:test";
import assert from "node:assert/strict";
import {
  losslessJson,
  novelInput,
  officialRelations,
} from "../src/lib/fanqie-rules";

test("长 ID 在普通 JSON、嵌套 JSON 和带转义正文中保持原样", () => {
  const raw =
    '{"book_id":7291819742505995283,"count":12,"text":"a \\"7291819742505995283\\"","related":"{\\"1967\\":{\\"203\\":[7460844307990187033]}}"}';
  const value = losslessJson(raw);
  assert.equal(value.book_id, "7291819742505995283");
  assert.equal(value.count, 12);
  assert.deepEqual(officialRelations(value.related, ["203"]), [
    "7460844307990187033",
  ]);
});
test("只使用指定媒介与已知应用下的关联 ID，去重且拒绝坏格式", () => {
  assert.deepEqual(
    officialRelations(
      '{"1967":{"203":[7460844307990187033],"4":[7340236170825419838]},"8662":{"203":[7460844307990187033]},"unknown":{"203":[7463035426467482649]}}',
      ["203"],
    ),
    ["7460844307990187033"],
  );
  assert.deepEqual(officialRelations(null, ["0"]), []);
  assert.throws(() => officialRelations('{"1967":{"203":"123"}}', ["203"]));
  assert.throws(() =>
    officialRelations({ "1967": { "203": [7291819742505995283] } }, ["203"]),
  );
});
test("作品导入只接受官网作品路径或纯 ID，拒绝任意外站与伪域名", () => {
  assert.equal(
    novelInput("原作 https://fanqienovel.com/page/7291819742505995283"),
    "7291819742505995283",
  );
  assert.equal(novelInput("1621553079684110"), "1621553079684110");
  for (const value of [
    "https://fanqienovel.com.evil.test/page/7291819742505995283",
    "http://127.0.0.1/page/7291819742505995283",
    "https://fanqienovel.com/reader/7291819742505995283",
  ])
    assert.throws(() => novelInput(value));
});
