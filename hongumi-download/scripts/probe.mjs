import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Engine } from '../src/engine.mjs';
import { validMP4, atomicJSON, inside } from '../src/storage.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const sourceId = process.argv[2];
if (!/^\d{10,30}$/.test(sourceId || '')) throw new Error('用法：npm run probe -- <红果整剧来源ID> [抽查集数1-3]');
const count = Math.max(1, Math.min(3, Number(process.argv[3]) || 1));
const snapshotArg = process.argv[4];
const engine = new Engine(root), started = Date.now();
const report = { sourceId, time: new Date().toISOString(), metadata: false, download: false, samples: [], network: [], error: null };
try {
  let episodes;
  if (snapshotArg) {
    const file = inside(root, path.relative(root, path.resolve(snapshotArg)));
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data.sourceId !== sourceId || !Array.isArray(data.episodes) || data.episodes.some((ep, i) =>
      !/^\d{10,30}$/.test(ep.vid) || ep.number !== i + 1)) throw new Error('分集快照格式不兼容');
    episodes = data.episodes; report.metadataSource = 'website-database-snapshot';
  } else episodes = await engine.episodes(sourceId);
  report.metadata = true; report.episodeCount = episodes.length;
  for (const ep of episodes.slice(0, count)) {
    const file = await engine.download(sourceId, ep.vid);
    inside(root, path.relative(root, file));
    const sample = { number: ep.number, validMP4: validMP4(file), bytes: fs.statSync(file).size };
    report.samples.push(sample);
    if (!sample.validMP4) throw new Error('视频容器结构校验失败');
  }
  report.download = report.samples.length === Math.min(count, episodes.length);
} catch (error) { report.error = error.message; process.exitCode = 1; }
finally {
  report.network = engine.network; report.elapsedMs = Date.now() - started;
  const out = inside(root, '.runtime', 'probe-result.json'); atomicJSON(out, report);
  console.log(JSON.stringify(report, null, 2)); engine.close();
}
