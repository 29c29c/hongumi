'use strict';
const https = require('node:https');
const dns = require('node:dns');
const net = require('node:net');
const zlib = require('node:zlib');
const ALLOWED = ['fqnovel.com', 'snssdk.com', 'hongguoduanju.com', 'novelquickapp.com', 'qznovelvod.com', 'fqnovelvod.com', 'douyinvod.com'];
const events = [];
let blocked = false;
function allowed(value) {
  const u = new URL(value);
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443') ||
    !ALLOWED.some(d => u.hostname === d || u.hostname.endsWith('.' + d))) throw new Error('下载源地址不在许可范围');
  return u;
}
function publicAddress(address) {
  if (net.isIP(address) === 6) return /^(2|3)[0-9a-f]{0,3}:/i.test(address) && !/^2001:db8:/i.test(address);
  const a = address.split('.').map(Number);
  return a.length === 4 && ![0, 10, 127].includes(a[0]) && a[0] < 224 &&
    !(a[0] === 169 && a[1] === 254) && !(a[0] === 172 && a[1] >= 16 && a[1] <= 31) &&
    !(a[0] === 192 && (a[1] === 168 || a[1] === 0 || a[1] === 2)) &&
    !(a[0] === 198 && [18, 19, 51].includes(a[1])) && !(a[0] === 203 && a[1] === 0 && a[2] === 113) &&
    !(a[0] === 100 && a[1] >= 64 && a[1] <= 127);
}
function lookup(host, options, callback) {
  dns.lookup(host, { all: true }, (err, records) => {
    if (err) return callback(err);
    if (!records.length || records.some(r => !publicAddress(r.address))) return callback(new Error('下载源解析到了非公网地址'));
    callback(null, options.all ? records : records[0].address, records[0].family);
  });
}
async function send(input, redirects = 0) {
  if (blocked) throw Object.assign(new Error('上游要求暂停，请稍后手动继续'), { code: 'UPSTREAM_BLOCKED' });
  const u = allowed(input.url);
  const event = { host: u.hostname, method: input.method || 'GET' };
  if (events.length < 300) events.push(event);
  const result = await new Promise((resolve, reject) => {
    const request = https.request(u, { method: input.method || 'GET', headers: input.headers,
      lookup, timeout: Math.min(input.timeoutMs || 30000, 120000) }, res => {
      const chunks = []; let size = 0;
      const media = /(?:qznovelvod|fqnovelvod|douyinvod)\.com$/.test(u.hostname);
      const max = media ? 512 * 1024 * 1024 : 16 * 1024 * 1024;
      res.on('error', reject);
      res.on('data', chunk => { size += chunk.length; if (size > max) res.destroy(new Error('上游响应超过体积限制')); else chunks.push(chunk); });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    const timer = setTimeout(() => request.destroy(new Error('上游请求超时')), Math.min(input.timeoutMs || 30000, 120000));
    request.on('close', () => clearTimeout(timer));
    request.on('timeout', () => request.destroy(new Error('上游请求超时')));
    request.on('error', reject);
    if (input.body) request.write(input.body);
    request.end();
  });
  event.status = result.status;
  // Stop pending SDK fallbacks too, even when backoff came with an empty HTTP 200.
  if ([401, 403, 429, 444].includes(result.status) || result.headers['retry-after']?.trim()) {
    blocked = true;
    throw Object.assign(new Error('上游要求暂停下载'), { code: 'UPSTREAM_BLOCKED' });
  }
  const encoding = result.headers['content-encoding'];
  const decode = { gzip: zlib.gunzipSync, deflate: zlib.inflateSync, br: zlib.brotliDecompressSync }[encoding];
  if (decode) { result.body = decode(result.body, { maxOutputLength: 16 * 1024 * 1024 }); delete result.headers['content-encoding']; delete result.headers['content-length']; }
  if ([301, 302, 303, 307, 308].includes(result.status) && result.headers.location && input.followRedirect !== false) {
    if (redirects >= 3 || (input.method && input.method !== 'GET')) throw new Error('不允许上游请求重定向');
    const target = allowed(new URL(result.headers.location, u));
    // Never carry signed API headers to another host.
    const headers = target.host === u.host ? input.headers : { 'user-agent': 'Mozilla/5.0' };
    return send({ ...input, url: target.href, headers }, redirects + 1);
  }
  result.text = () => result.body.toString();
  result.header = name => result.headers[String(name).toLowerCase()] || null;
  result.ok = () => result.status >= 200 && result.status < 300;
  return result;
}
function install(vendor) {
  const http = require(vendor + '/server/src/util/http.js');
  http.send = send;
  globalThis.fetch = async (url, options = {}) => {
    const res = await send({ url: String(url), method: options.method, headers: options.headers, body: options.body,
      timeoutMs: options.timeoutMs, followRedirect: options.redirect !== 'manual' });
    return new Response(res.body, { status: res.status, headers: res.headers });
  };
}
module.exports = { install, allowed, publicAddress, events, isBlocked: () => blocked };
