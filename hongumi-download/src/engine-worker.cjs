'use strict';
const path = require('node:path');
const vendor = path.resolve(__dirname, '../vendor/hongguo-web');
const network = require('./engine-network.cjs');
network.install(vendor);
const log = require(vendor + '/server/src/util/log.js');
// Upstream can log request diagnostics: do not forward payloads, URLs or headers.
log.info = log.warn = log.error = () => {};
const Client = require(vendor + '/server/src/service/client.js');
const { engineFailure } = require('./engine-errors.cjs');
const Guard = require(vendor + '/server/src/service/upstream-guard.js');
const Stream = require(vendor + '/server/src/service/stream.js');
process.on('message', async message => {
  try {
    if (!/^\d{10,30}$/.test(message.sourceId)) throw new Error('该条目不是可下载的红果来源 ID');
    let value;
    if (message.action === 'episodes') {
      const detail = await Client.getEpisodes(message.sourceId);
      const episodes = detail?.episodes;
      if (!Array.isArray(episodes) || !episodes.length || episodes.some((e, i) =>
        typeof e.vid !== 'string' || !/^\d{10,30}$/.test(e.vid) || Number(e.index) !== i + 1) ||
        new Set(episodes.map(e => e.vid)).size !== episodes.length ||
        episodes.length < Number(detail.meta?.episode_cnt || 0)) throw new Error('红果分集不完整或结构不兼容');
      value = episodes.map(e => ({ vid: e.vid, number: Number(e.index) }));
    } else if (message.action === 'download' && /^\d{10,30}$/.test(message.vid)) {
      // Keep the original video track. Queue controls cooldown and manual recovery.
      value = await Stream.ensureDecrypted(message.vid, 'best', {
        allowBvc2: true, sourceOriginal: true, noRotate: true,
      });
    } else throw new Error('引擎操作无效');
    if (network.isBlocked()) throw new Error('上游要求暂停');
    process.send({ id: message.id, value, network: network.events });
  } catch (error) {
    const failure = engineFailure(error, network.isBlocked(), Guard.state(), message.action);
    process.send({ id: message.id, ...failure, network: network.events });
  }
});
