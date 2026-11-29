import "dotenv/config";
import assert from "node:assert/strict";
import {
  appDetail,
  mappedDramas,
  novelDetail,
  searchNovels,
} from "../src/lib/fanqie";
import { officialRelations } from "../src/lib/fanqie-rules";

const sourceId = "7291819742505995283";
const search = await searchNovels("好一个乖乖女");
assert.ok(search.items.some((n) => n.sourceId === sourceId));
const novel = await novelDetail(sourceId);
assert.equal(novel.author, "我煞费苦心");
assert.ok(novel.chapters.length >= 160);
const expected = [
  "7460844307990187033",
  "7463035426467482649",
  "7478625974909668377",
  "7498186175136402457",
];
for (const id of expected) {
  assert.ok(novel.related.includes(id));
  const drama = await appDetail(id);
  assert.ok(officialRelations(drama.related_bookids, ["0"]).includes(sourceId));
  console.log(
    JSON.stringify({
      sourceId: id,
      title: drama.book_name,
      original: sourceId,
    }),
  );
}
const mapped = await mappedDramas("7614709148751498302");
assert.ok(mapped.length > 0);
assert.ok(mapped.includes("7701567939715025944"));
console.log(
  JSON.stringify({
    novel: novel.title,
    chapters: novel.chapters.length,
    verifiedAdaptations: expected.length,
    mappedSeries: mapped.length,
    personalAccountUsed: false,
  }),
);
