// Hongumi extension for the pinned hongguo-web source. Only reads public metadata.
const fs = require("node:fs");
const path = require("node:path");
const root = process.argv[2] || process.cwd();
function patch(file, marker, transform) {
  const p = path.join(root, file),
    old = fs.readFileSync(p, "utf8");
  if (old.includes(marker)) return;
  const next = transform(old);
  if (next === old) throw new Error(`Unsupported upstream source: ${file}`);
  fs.writeFileSync(p, next);
}
patch("server/src/util/json.js", "hongumi-album-precision", (s) =>
  s.replace(
    "return JSON.parse(text);",
    String.raw`// hongumi-album-precision: preserve the official 64-bit album identity.
    return JSON.parse(typeof text === 'string' ? text.replace(/("related_album_id"\s*:\s*)(\d{16,})(?=\s*[,}])/g, '$1"$2"') : text);`,
  ),
);
patch("server/src/service/client.js", "hongumi-season-identity", (s) =>
  s.replace(
    "module.exports = {",
    String.raw`
// hongumi-season-identity
async function hongumiSeasonIdentity(seriesId) {
 if (!/^[0-9]{8,24}$/.test(String(seriesId))) throw new Error('Invalid source ID');
 const raw=await api('POST','/novel/player/multi_video_detail/v1/',episodesBody(seriesId),null,3,true);
 const vd=raw && raw.data && raw.data[seriesId] && raw.data[seriesId].video_data;
 if(!vd || !vd.series_title)throw new Error('Official identity unavailable');
 const album=vd.related_album_id;
 return {series_id:String(seriesId),title:vd.series_title,
 related_album_id:typeof album==='string'?album:(Number.isSafeInteger(album)?String(album):null),
 season_index:Number(vd.season_index)||0,is_multi_season:vd.is_multi_season,
 content_type:String(vd.content_type||''),ai_usage_type:String(vd.ai_usage_type||'')};
}
module.exports = {
 hongumiSeasonIdentity,`,
  ),
);
patch("server/src/server.js", "hongumi-season-identity", (s) =>
  s.replace(
    "    if (method === 'GET' && pathname === '/seasons') {",
    String.raw`    // hongumi-season-identity (same local API-key authentication as other metadata routes)
    if (method === 'GET' && pathname === '/season-identity') {
      Res.json(req,res,200,await Client.hongumiSeasonIdentity(q.series_id)); return;
    }
    if (method === 'GET' && pathname === '/seasons') {`,
  ),
);
