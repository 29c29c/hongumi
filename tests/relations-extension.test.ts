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
test("数据源扩展幂等、保留 64 位合集 ID，分享链接原始 ID 优先于跳转标题", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hongumi-relations-"));
  try {
    mkdirSync(join(dir, "server/src/util"), { recursive: true });
    mkdirSync(join(dir, "server/src/service"), { recursive: true });
    writeFileSync(
      join(dir, "server/src/service/playback-device.js"),
      "module.exports = { getPlaybackDevice, resetPlaybackDevice };",
    );
    writeFileSync(
      join(dir, "server/src/util/json.js"),
      "exports.parse=function(text){return JSON.parse(text);};",
    );
    writeFileSync(
      join(dir, "server/src/service/client.js"),
      `const SeasonUtil = require('../util/season');
async function search() {
  const results = [];
  for (const cell of []) {
      const item = parseSearchCell(cell);
      if (item === null) continue;
      results.push(item);
    }
    // 游标
  return results;
}
async function fetchAppEpisodes(sid) { return {}; }
/** 取单剧元信息 */
async function getEpisodes(seriesId) {}
/** 批量取剧集元数据。 */
module.exports = {};`,
    );
    writeFileSync(
      join(dir, "server/src/service/share-link.js"),
      `
const Safeguards = { cacheKey: (...parts) => parts.join(':') };
const normalizeTitle = s => s;
const parseLanding = url => {
  if (/^\\d+$/.test(url)) return { seriesId: url, seriesIdFrom: 'video_id' };
  const q = new URL(url).searchParams;
  for (const k of ['series_id', 'book_id']) {
    if (q.get(k)) return { seriesId: q.get(k), seriesIdFrom: k };
  }
  return { seriesId: '' };
};
async function resolve(parsed, info, row, detailTitle, meta, episodes) {
  let seriesId = info.seriesId, verified = false;
  const ck = Safeguards.cacheKey('sharelink', parsed.url);
  const idFromLink = info.seriesId;
  seriesId = idFromLink;
  try {
      if (detailTitle !== '' && info.title !== '' && !sameTitle(detailTitle, info.title)) {
        seriesId = '';
      } else { verified = true; }
    } catch (e) {}
  const score = titleScore(info.title, row.title);
  return { seriesId, verified, title: info.title, score, ck };
}
module.exports = { resolve, parseLanding };
`,
    );
    writeFileSync(
      join(dir, "server/src/util/season.js"),
      `exports.parseSeason = title => {
      const match = /^(.*)第([一二三])季$/.exec(title);
      return match ? { base: match[1], season: '一二三'.indexOf(match[2]) + 1 } : { base: title, season: 1 };
    };`,
    );
    writeFileSync(
      join(dir, "server/src/server.js"),
      "    if (method === 'GET' && pathname === '/seasons') {}\n      const searchOff = intParam(q, 'offset', 0);",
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
    const share = createRequire(import.meta.url)(
      join(dir, "server/src/service/share-link.js"),
    );
    // An original first-season ID wins even if redirect/SSR titles point at season 3.
    const result = await share.resolve(
      { url: "7670452458404989976" },
      { seriesId: "7704137681386605630", title: "携娃恋爱之冤家路不窄第三季" },
      { title: "携娃恋爱之冤家路不窄第三季" },
      "携娃恋爱之冤家路不窄",
      { series_id: "7670452458404989976" },
      [{ vid: "episode" }],
    );
    assert.equal(result.seriesId, "7670452458404989976");
    assert.equal(result.verified, true);
    assert.equal(result.title, "携娃恋爱之冤家路不窄");
    assert.equal(result.score, 0);
    assert.ok(result.ck.startsWith("hongumi-sharelink-v3:"));
    assert.deepEqual(
      share.parseLanding(
        "https://novelquickapp.com/hongguo/ug/pages/video-detail-share?video_series_id=7670452458404989976",
      ),
      {
        seriesId: "7670452458404989976",
        seriesIdFrom: "video_series_id",
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
