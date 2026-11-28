import { test } from "node:test";
import assert from "node:assert/strict";
import {
  matchSeason,
  parseSeason,
  scheduleSlot,
  mayRead,
} from "../src/lib/rules";
import { sourceItem } from "../src/lib/upstream";
test("明确季数解析，裸数字和年份不自动当季度", () => {
  assert.deepEqual(parseSeason("故事 第二季"), {
    base: "故事",
    number: 2,
    explicit: true,
  });
  assert.equal(parseSeason("故事第十二部").number, 12);
  assert.equal(parseSeason("故事 Season 3").number, 3);
  assert.equal(parseSeason("故事（四）").number, 4);
  assert.equal(parseSeason("家里家外2").explicit, false);
  assert.equal(parseSeason("故事(2025)").explicit, false);
  assert.equal(parseSeason("第四季").explicit, false);
});
test("自动关联必须满足名称、非空制作方、季数与不冲突", () => {
  const s = { title: "故事", producer: "制作公司" };
  assert.equal(
    matchSeason(s, { title: "故事第二季", producer: "制作公司" }, [1]).auto,
    true,
  );
  for (const candidate of [
    { title: "另一个故事第二季", producer: "制作公司" },
    { title: "故事第二季", producer: "" },
    { title: "故事第二季", producer: "别的公司" },
    { title: "故事2", producer: "制作公司" },
  ])
    assert.equal(matchSeason(s, candidate, [1]).auto, false);
  assert.equal(
    matchSeason(s, { title: "故事第二季", producer: "制作公司" }, [1, 2]).auto,
    false,
  );
});
test("北京时间六小时槽位跨日正确", () => {
  assert.equal(scheduleSlot(new Date("2026-11-28T16:00:00Z")), "2026-11-29-00");
  assert.equal(scheduleSlot(new Date("2026-11-28T15:59:59Z")), "2026-11-28-18");
  assert.equal(scheduleSlot(new Date("2026-11-28T22:01:00Z")), "2026-11-29-06");
});
test("私密记录仅所有者可见", () => {
  assert.equal(mayRead(true, "a", "b"), false);
  assert.equal(mayRead(true, "a"), false);
  assert.equal(mayRead(true, "a", "a"), true);
  assert.equal(mayRead(false, "a", "b"), true);
});
test("超过 JS 安全整数的源 ID 保持字符串，拒绝数值 ID", () => {
  assert.equal(
    sourceItem({ series_id: "7481108346636864536", title: "故事" }).sourceId,
    "7481108346636864536",
  );
  assert.throws(() =>
    sourceItem({ series_id: 7481108346636864536, title: "故事" }),
  );
});
