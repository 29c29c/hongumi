import { test } from "node:test";
import assert from "node:assert/strict";
import { preserveMetadata } from "../src/lib/preserve";
import {
  imageMime,
  normalizeCoverImage,
  publicImageAddress,
} from "../src/lib/cover-archive";
import { readFile } from "node:fs/promises";

test("空字段不能抹除已有来源元数据，嵌套字段保留且有效新值可补入", () => {
  const old = {
    identity: { albumId: "source", index: 2 },
    tags: ["都市"],
    original: "旧来源",
    enabled: true,
  };
  assert.deepEqual(
    preserveMetadata(old, {
      identity: { albumId: "", index: null },
      tags: [],
      original: undefined,
      enabled: false,
      added: "新来源",
    }),
    { ...old, enabled: false, added: "新来源" },
  );
  assert.deepEqual(old.identity, { albumId: "source", index: 2 });
});
test("只归档已识别的图片，不把下架网页或 SVG 作为封面保存", () => {
  assert.equal(
    imageMime(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    "image/png",
  );
  assert.equal(imageMime(Buffer.from([255, 216, 255, 0])), "image/jpeg");
  assert.throws(
    () => imageMime(Buffer.from("<html>作品已下架</html>")),
    /图片格式/,
  );
  assert.throws(() => imageMime(Buffer.from("<svg></svg>")), /图片格式/);
});

test("图片下载允许公网地址，拒绝内网及其 IPv4 映射形式", () => {
  assert.equal(publicImageAddress("8.8.8.8"), true);
  assert.equal(publicImageAddress("::ffff:8.8.8.8"), true);
  for (const ip of [
    "127.0.0.1",
    "10.0.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "::1",
    "::ffff:127.0.0.1",
    "fd00::1",
  ])
    assert.equal(publicImageAddress(ip), false, ip);
});

test("HEIC 封面解码为通用 JPEG，损坏或过大的输入不能归档", async () => {
  // Generated 4x6 solid-colour image, no upstream artwork.
  const heic = await readFile(
    new URL("./fixtures/cover.heic", import.meta.url),
  );
  assert.equal(imageMime(heic), "image/heic");
  const result = await normalizeCoverImage(heic);
  assert.equal(result.mime, "image/jpeg");
  assert.equal(imageMime(result.bytes), "image/jpeg");
  await assert.rejects(() => normalizeCoverImage(heic.subarray(0, 28)));
  await assert.rejects(
    () => normalizeCoverImage(Buffer.alloc(5 * 1024 * 1024 + 1)),
    /5MB/,
  );
  const jpeg = Buffer.from([255, 216, 255, 0]);
  assert.deepEqual((await normalizeCoverImage(jpeg)).bytes, jpeg);
});

test("BMFF 图片只识别完整 ftyp 中的品牌，拒绝伪装与截断文件头", () => {
  const header = Buffer.alloc(24);
  header.writeUInt32BE(24);
  header.write("ftyp", 4);
  header.write("mif1", 8);
  header.write("avif", 16);
  assert.equal(imageMime(header), "image/avif");
  header.write("heic", 16);
  assert.equal(imageMime(header), "image/heic");
  assert.throws(() => imageMime(header.subarray(0, 20)), /图片格式/);
  header.write("mp42", 8);
  header.write("isom", 16);
  assert.throws(() => imageMime(header), /图片格式/);
});
