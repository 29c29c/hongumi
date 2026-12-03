import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { request } from "node:https";
import { db, type Tx } from "./db";

const blocked = new BlockList();
for (const [ip, bits] of [["0.0.0.0",8],["10.0.0.0",8],["127.0.0.0",8],["169.254.0.0",16],["172.16.0.0",12],["192.168.0.0",16],["100.64.0.0",10],["224.0.0.0",3]] as const) blocked.addSubnet(ip,bits,"ipv4");
for (const [ip,bits] of [["::",96],["::1",128],["fc00::",7],["fe80::",10],["ff00::",8]] as const) blocked.addSubnet(ip,bits,"ipv6");
export function publicImageAddress(address: string) {
  const family = isIP(address);
  return Boolean(family && !blocked.check(address, family === 6 ? "ipv6" : "ipv4"));
}
export const coverKey = (url: string) => createHash("sha256").update(url).digest("hex");
export function coverUrl(url: string) {
  return /^https:\/\//i.test(url) ? `/api/covers/${coverKey(url)}` : url;
}
export function imageMime(bytes: Uint8Array) {
  const b = Buffer.from(bytes);
  if (b.length >= 8 && b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return "image/png";
  if (b.length >= 3 && b[0] === 255 && b[1] === 216 && b[2] === 255) return "image/jpeg";
  if (/^GIF8[79]a/.test(b.subarray(0,6).toString())) return "image/gif";
  if (b.subarray(0,4).toString() === "RIFF" && b.subarray(8,12).toString() === "WEBP") return "image/webp";
  throw new Error("封面不是支持的图片格式");
}
async function download(url: string, redirects = 0): Promise<Buffer> {
  const u = new URL(url);
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) throw new Error("不支持的封面地址");
  const hostname = u.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(hostname) ? [{address:hostname,family:isIP(hostname)}] : await lookup(hostname,{all:true});
  if (!addresses.length || addresses.some(a => !publicImageAddress(a.address))) throw new Error("封面地址不可访问");
  const address = addresses[0];
  return new Promise((resolve,reject) => {
    const req = request(u, {
      // Pin the validated address, including for every redirect.
      family: address.family,
      lookup: (_host, _options, callback) => callback(null,address.address,address.family),
      headers: { "User-Agent": "Hongumi/1.0", Accept: "image/*" },
    }, res => {
      if ([301,302,303,307,308].includes(res.statusCode || 0)) {
        res.resume();
        if (!res.headers.location || redirects >= 3) return reject(new Error("封面重定向失败"));
        download(new URL(res.headers.location,u).href,redirects+1).then(resolve,reject);
        return;
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`封面下载失败 HTTP ${res.statusCode}`)); }
      const chunks: Buffer[] = []; let size = 0;
      res.on("data", chunk => {
        size += chunk.length;
        if (size > 5 * 1024 * 1024) req.destroy(new Error("封面超过 5MB"));
        else chunks.push(Buffer.from(chunk));
      });
      res.on("error", reject);
      res.on("end", () => resolve(Buffer.concat(chunks)));
    });
    const timer = setTimeout(() => req.destroy(new Error("封面下载超时")),8000);
    req.on("close", () => clearTimeout(timer));
    req.on("error", reject);
    req.end();
  });
}
export async function queueCover(tx: Tx, url: string) {
  if (!/^https:\/\//i.test(url)) return;
  const id = coverKey(url);
  await tx.coverAsset.createMany({ data: [{id,sourceUrl:url}], skipDuplicates: true });
  await tx.catalogJob.createMany({ data: [{key:`cover:${id}`,kind:"cover",sourceId:id}], skipDuplicates: true });
}
export async function archivedCover(tx: Tx, previous: string, incoming: string) {
  await queueCover(tx,previous);
  await queueCover(tx,incoming);
  if (previous && (await tx.coverAsset.findUnique({ where:{id:coverKey(previous)},select:{mime:true} }))?.mime) return previous;
  return incoming || previous;
}
export async function archiveCover(id: string, load = download) {
  const asset = await db.coverAsset.findUniqueOrThrow({ where:{id} });
  if (asset.bytes) return asset;
  const bytes = await load(asset.sourceUrl);
  const mime = imageMime(bytes);
  if (bytes.length > 5*1024*1024) throw new Error("封面超过 5MB");
  await db.coverAsset.updateMany({ where:{id,bytes:null},data:{bytes:new Uint8Array(bytes),mime} });
  return db.coverAsset.findUniqueOrThrow({ where:{id} });
}
export async function scheduleCoverArchives() {
  const rows = await db.$queryRaw<{cover:string}[]>`
    SELECT c.cover FROM (SELECT cover FROM "Season" UNION SELECT cover FROM "Novel") c
    LEFT JOIN "CoverAsset" a ON a."sourceUrl"=c.cover
    WHERE c.cover LIKE 'https://%' AND a.id IS NULL LIMIT 100`;
  for (const row of rows) await db.$transaction(tx => queueCover(tx,row.cover));
}

export async function displayCoverUrl(url: string) {
  if (!/^https:\/\//i.test(url)) return url;
  return (await db.coverAsset.findUnique({where:{id:coverKey(url)},select:{id:true}})) ? coverUrl(url) : url;
}
