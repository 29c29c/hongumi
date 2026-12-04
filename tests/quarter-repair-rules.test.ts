import { test } from "node:test";
import assert from "node:assert/strict";
import { assessRepair, repairGroups, preferredTarget, proposedNumber, type RepairSeries, type RepairEvidence } from "../src/lib/quarter-repair-rules";
const make = (id: string, title: string, producer = "甲制作", number = 1): RepairSeries => ({ id, title: "故事", producer, createdAt: "2026-01-01", seasons: [{ id: `s${id}`, sourceId: `source${id}`, seriesId: id, title, producer, number, explicitNumber: false }] });
const evidence = (...series: RepairSeries[]): RepairEvidence => ({ series, rejected: [] });
test("明确续季与第一季匹配；裸数字不能自动确认", () => {
  const a = make("a", "故事"), b = make("b", "故事第二季");
  assert.equal(assessRepair(evidence(a,b), "a").level, "HIGH");
  assert.equal(preferredTarget([b,a]), "a");
  assert.equal(proposedNumber(b.seasons[0]), 2);
  b.seasons[0].title = "故事2";
  assert.equal(assessRepair(evidence(a,b), "a").level, "REVIEW");
});
test("同名异作、制作方缺失、编号冲突和官方冲突", () => {
  const a = make("a", "故事"), b = make("b", "故事第二季", "乙制作");
  assert.match(assessRepair(evidence(a,b), "a").reason, /制作方不同/);
  b.producer = b.seasons[0].producer = "";
  assert.equal(assessRepair(evidence(a,b), "a").level, "REVIEW");
  b.producer = b.seasons[0].producer = "甲制作";
  b.seasons[0].title = "故事第一季";
  assert.match(assessRepair(evidence(a,b), "a").reason, /编号冲突/);
  b.seasons[0].title = "故事第二季";
  a.seasons[0].identity = { albumId: "one", index: 1, contentType: "1", aiType: "" };
  b.seasons[0].identity = { albumId: "two", index: 2, contentType: "1", aiType: "" };
  assert.match(assessRepair(evidence(a,b), "a").reason, /合集 ID 不同/);
  b.seasons[0].identity.albumId = "one";
  assert.equal(assessRepair(evidence(a,b), "a").level, "HIGH");
  b.seasons[0].identity.aiType = "AI"; a.seasons[0].identity.aiType = "REAL";
  assert.match(assessRepair(evidence(a,b), "a").reason, /内容类型不同/);
});
test("人工编号与拒绝记录不能被自动覆盖；冲突可通过取消无关作品解决", () => {
  const a=make("a","故事"), b=make("b","故事第二季"), c=make("c","故事第二季", "乙制作");
  b.seasons[0].explicitNumber=true; b.seasons[0].number=3;
  assert.equal(assessRepair(evidence(a,b),"a").level,"REVIEW");
  b.seasons[0].number=2;
  assert.equal(assessRepair(evidence(a,b,c),"a",[{id:"sb",number:2}]).level,"HIGH");
  assert.equal(assessRepair({...evidence(a,b),rejected:[{seriesId:"a",sourceId:"sourceb"}]},"a").level,"CONFLICT");
});
test("分组同时考虑各季基础剧名和官方身份，不合并无关剧名", () => {
  const a=make("a","故事"), b=make("b","故事第二季"), c=make("c","别的剧"); c.title="别的剧";
  assert.equal(repairGroups([a,b,c]).length,1);
  assert.equal(repairGroups([a,b,c])[0].length,2);
  c.seasons[0].identity={albumId:"one",index:3,contentType:"",aiType:""}; b.seasons[0].identity={albumId:"one",index:2,contentType:"",aiType:""};
  assert.equal(repairGroups([a,b,c])[0].length,3);
});
