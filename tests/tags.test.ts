import { test } from "node:test";
import assert from "node:assert/strict";
import { normaliseTags, selectedTag } from "../src/lib/tags";
test("来源标签兼容分类数组、JSON分类名、去重和无效数值，不推断其他对象内容", () => {
  assert.deepEqual(
    normaliseTags(
      ["都市", " 甜宠 ", "都市"],
      JSON.stringify([
        { ObjectId: 748, Name: "豪门总裁" },
        { categoryName: "现代言情" },
      ]),
      [{ name: "甜宠" }, { id: "1", tag_name: "逆袭" }],
      "重生，穿越|都市",
      "123",
      { description: "不是标签" },
    ),
    ["都市", "甜宠", "豪门总裁", "现代言情", "逆袭", "重生", "穿越"],
  );
  assert.deepEqual(
    normaliseTags(
      "[invalid",
      "<script>x</script>",
      "https://example.com",
      true,
      null,
      123,
    ),
    [],
  );
  assert.deepEqual(normaliseTags(["ＡＢＣ", "ABC", "abc"]), ["ABC"]);
  assert.equal(
    normaliseTags(Array.from({ length: 80 }, (_, i) => `标签${i}`)).length,
    30,
  );
  assert.equal(selectedTag(["都市"]), "");
  assert.equal(selectedTag(" 都市 "), "都市");
});
