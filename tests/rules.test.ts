import { test } from "node:test";
import assert from "node:assert/strict";
import {
  matchSeason,
  matchRelation,
  relationBase,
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

test("官方关系优先于标题和制作方；合集冲突禁止算法覆盖", () => {
  const current = {
    albumId: "7677557056676580376",
    index: 2,
    contentType: "1004",
    aiType: "1",
  };
  const same = { ...current, index: 3 },
    other = { ...same, albumId: "7657044058396691480" };
  assert.equal(
    matchRelation(
      current,
      same,
      { title: "旧标题", producer: "甲" },
      { title: "新标题3", producer: "乙" },
      [2],
    ).auto,
    true,
  );
  assert.equal(
    matchRelation(
      current,
      other,
      { title: "故事", producer: "甲" },
      { title: "故事第三季", producer: "甲" },
      [2],
    ).auto,
    false,
  );
  assert.equal(
    matchRelation(
      current,
      same,
      { title: "故事", producer: "甲" },
      { title: "故事3", producer: "甲" },
      [3],
    ).auto,
    false,
  );
  assert.equal(
    matchRelation(
      undefined,
      undefined,
      { title: "故事", producer: "甲" },
      { title: "故事第二季", producer: "甲" },
      [1],
    ).auto,
    true,
  );
  assert.equal(
    relationBase("情起屋檐下：八年后的女儿来催婚2"),
    "情起屋檐下:八年后的女儿来催婚",
  );
  assert.equal(relationBase("故事2025"), "故事2025");
});

test("系列名去掉续季标记，正篇优先且不误删年份及标题内部数字", async () => {
  const { canonicalSeriesTitle, seasonTitleOrder } = await import("../src/lib/rules");
  for (const title of ["反派拿捏2", "反派拿捏３", "反派拿捏第二季", "反派拿捏（第三季）", "反派拿捏【第2部】", "反派拿捏 S03", "反派拿捏 Season 3", "反派拿捏第二季：归来"])
    assert.equal(relationBase(title), "反派拿捏", title);
  for (const title of ["重返2025", "倒计时100", "八年后的女儿来催婚", "第3次心动", "三十而已", "第四季"])
    assert.equal(relationBase(title), title);
  assert.equal(seasonTitleOrder("故事2").number, 2);
  assert.equal(parseSeason("故事2").explicit, false);
  assert.equal(canonicalSeriesTitle("反派拿捏3", [{ title: "反派拿捏3", number: 3 }, { title: "反派拿捏2", number: 2 }, { title: "反派拿捏", number: 1 }]), "反派拿捏");
  assert.equal(canonicalSeriesTitle("反派拿捏第三季", [{ title: "反派拿捏第三季", number: 3 }]), "反派拿捏");
  assert.equal(canonicalSeriesTitle("管理员自定义系列", [{ title: "别名第三季", number: 3 }]), "管理员自定义系列");
});
