'use strict';
// Loaded only in the test worker. Keep the SDK, network policy and IPC intact.
const https = require('node:https');
const { Readable, Writable } = require('node:stream');
const fs = require('node:fs');

https.request = (url, options, respond) => {
  const chunks = [];
  return new Writable({
    write(chunk, encoding, done) { chunks.push(chunk); done(); },
    final(done) {
      const headers = {};
      let body;
      if (url.pathname === '/service/2/device_register/') {
        body = JSON.stringify({ device_id_str: '12345678901', install_id_str: '12345678902' });
      } else if (url.pathname === '/novel/player/video_model/v1/') {
        const { video_id } = JSON.parse(Buffer.concat(chunks));
        if (video_id === '10000000000001') {
          const track = { codec_type: 'bytevc2', main_url: 'https://test.qznovelvod.com/sample.mp4' };
          body = JSON.stringify({ data: { video_model: { video_list: [track] } } });
        } else {
          headers['retry-after'] = '60';
          body = '';
        }
      } else if (url.href === 'https://test.qznovelvod.com/sample.mp4') {
        body = fs.readFileSync('sample.mp4');
      } else {
        return done(new Error('Unexpected test request'));
      }
      respond(Object.assign(Readable.from([Buffer.from(body)]), { statusCode: 200, headers }));
      done();
    },
  });
};
