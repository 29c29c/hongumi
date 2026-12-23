// Hongumi extension for the pinned hongguo-web source. Only reads public metadata.
const fs = require("node:fs");
const path = require("node:path");
const root = process.argv[2] || process.cwd();
fs.copyFileSync(path.join(__dirname, "metadata-search.cjs"), path.join(root, "server/src/service/hongumi-search.cjs"));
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
patch("server/src/service/client.js", "hongumi-search-cards", (s) => {
  // Versioned cache keys discard results cached before nested cards were read.
  const next = s.replace("const SeasonUtil = require('../util/season');",
    "const SeasonUtil = require('../util/season');\nconst HongumiSearch = require('./hongumi-search.cjs'); // hongumi-search-cards")
    .replace("Safeguards.cacheKey('searchp',", "Safeguards.cacheKey('hongumi-searchp-v2',")
    .replace("Safeguards.cacheKey('searchacc',", "Safeguards.cacheKey('hongumi-searchacc-v2',")
    .replace("const item = parseSearchCell(cell);\n      if (item === null) continue;",
      "for (const item of HongumiSearch.searchItems(cell, parseSearchCell)) {")
    .replace("results.push(item);\n    }\n    // 游标", "results.push(item);\n      }\n    }\n    // 游标");
  if (!next.includes("HongumiSearch.searchItems(cell, parseSearchCell)")) throw new Error("Unsupported upstream search loop");
  return next;
});
patch("server/src/service/share-link.js", "hongumi-share-season", (s) => {
  const start = s.indexOf("      if (detailTitle !== '' && info.title !== '' && !sameTitle(detailTitle, info.title)) {");
  const end = s.indexOf("\n    } catch (e) {", start);
  if (start < 0 || end < 0) throw new Error("Unsupported upstream share verification");
  const next = s.slice(0, start) + `      // hongumi-share-season: a valid drama ID must never be replaced by a title search.
      if (meta && String(meta.series_id) === seriesId && episodes.length > 0) {
        verified = true;
        if (detailTitle) info.title = detailTitle;
      }` + s.slice(end);
  return next
    .replace("  const idFromLink = info.seriesId;", `  const originalInfo = parseLanding(parsed.url, '', parsed.titleHint);
  if (originalInfo.seriesId) {
    info.seriesId = originalInfo.seriesId;
    info.seriesIdFrom = originalInfo.seriesIdFrom;
  }
  const idFromLink = info.seriesId;`)
    .replace("Safeguards.cacheKey('sharelink',", "Safeguards.cacheKey('hongumi-sharelink-v2',")
    .replace("const score = titleScore(info.title, row.title);",
      "const score = require('./hongumi-search.cjs').sameSeasonTitle(info.title, row.title, require('../util/season').parseSeason, normalizeTitle) ? 100 : 0;");
});
patch("server/src/service/share-link.js", "hongumi-share-video-series-id", (s) =>
  s.replace("  for (const k of ['series_id', 'book_id']) {",
    "  // hongumi-share-video-series-id: current App share pages use this explicit drama ID.\n  for (const k of ['series_id', 'video_series_id', 'book_id']) {")
    .replace("Safeguards.cacheKey('hongumi-sharelink-v2',", "Safeguards.cacheKey('hongumi-sharelink-v3',"),
);

// hongumi-account-sign: stateless signer; accepts device parameters, never credentials.
fs.copyFileSync(path.join(__dirname, "account-sign.cjs"), path.join(root, "server/src/service/hongumi-account-sign.cjs"));
patch("server/src/server.js", "hongumi-account-sign", s => s.replace(
  "    if (method === 'GET' && pathname === '/seasons') {",
  `    // hongumi-account-sign (internal API-key authentication)
    if (method === 'POST' && pathname === '/account-sign') {
      const payload = await readJson(req);
      Res.json(req,res,200,require('./service/hongumi-account-sign.cjs')(payload)); return;
    }
    if (method === 'GET' && pathname === '/seasons') {`
));

// Build an encrypted, per-authorization registration request without using the
// playback identity cache or sending personal credentials into this service.
patch("server/src/service/playback-device.js", "hongumi-account-registration", s => s.replace(
  "module.exports = { getPlaybackDevice, resetPlaybackDevice };",
  `// hongumi-account-registration
function hongumiAccountRegistration() {
  const now = Date.now(), cdid = crypto.randomUUID(), body = buildBody(now, cdid);
  return {url: REGISTER_URL, method: 'POST', cdid, body: body.toString('base64'), headers: {
    'User-Agent': REGISTER_UA, Accept: 'application/json',
    'Content-Type': 'application/octet-stream;tt-data=a', 'log-encode-type': 'gzip',
    'x-ss-dp': '8662', 'x-ss-req-ticket': String(now),
    'x-vc-bdturing-sdk-version': '4.0.3.cn', lc: '101', 'sdk-version': '2',
    'passport-sdk-version': '5051452', 'x-neptune': '-8|50:51:59:30:40:47:49:39',
    'x-ss-stub': crypto.createHash('md5').update(body).digest('hex').toUpperCase()
  }};
}
module.exports = { getPlaybackDevice, resetPlaybackDevice, hongumiAccountRegistration };`
));

// Current complete metadata endpoint with one cached registered anonymous device.
fs.copyFileSync(path.join(__dirname,"metadata-detail.cjs"),path.join(root,"server/src/service/hongumi-metadata-detail.cjs"));
patch("server/src/server.js", "hongumi-drama-search", s => s.replace(
  "      const searchOff = intParam(q, 'offset', 0);",
  `      const searchOff = intParam(q, 'offset', 0);
      // hongumi-drama-search: one native page, separate from general search.
      if (q.tab === 'drama') {
        if (query.length > 120 || searchOff < 0 || searchOff > 10000) {
          Res.fail(req, res, 400, '搜索参数无效'); return;
        }
        const page = await require('./service/hongumi-metadata-detail.cjs').search(query, searchOff);
        if (!page) { Res.fail(req, res, 410, '搜索分页已过期'); return; }
        Res.json(req, res, 200, page); return;
      }`
));
patch("server/src/service/client.js","hongumi-complete-episodes-v2",s=>{
  const start=s.indexOf("async function fetchAppEpisodes(sid) {");
  const end=s.indexOf("\n/** 取单剧元信息",start);
  if(start<0||end<0)throw new Error("Unsupported upstream episode reader");
  let next=s.slice(0,start)+`// hongumi-complete-episodes-v2: public metadata; no account/playback requests.
async function fetchAppEpisodes(sid) {
  const raw=await require('./hongumi-metadata-detail.cjs').read(sid);
  return parseEpisodeDetail(sid,raw);
}
`+s.slice(end);
  const getStart=next.indexOf("async function getEpisodes(seriesId) {");
  const getEnd=next.indexOf("\n/** 批量取剧集元数据。 */",getStart);
  if(getStart<0||getEnd<0)throw new Error("Unsupported upstream episode cache");
  next=next.slice(0,getStart)+`async function getEpisodes(seriesId) {
    const sid=String(seriesId),ck=Safeguards.cacheKey('hongumi-episodes-v2',sid);
    const cached=Safeguards.cacheGet(ck);
    if(cached!==null)return Json.optObj(cached);
    const result=await fetchAppEpisodes(sid);
    Safeguards.cacheSet(ck,result,EPISODE_CACHE_TTL_SEC);
    return result;
  }
`+next.slice(getEnd);
  // Do not fall back to a website preview and mislabel it as a complete season.
  return next.replaceAll("Safeguards.cacheKey('episodes',", "Safeguards.cacheKey('hongumi-episodes-v2',");
});
