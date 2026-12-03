"use strict";
// Stateless, read-only signing. Personal cookies/tokens never enter this service.
const Sign = require("../core/pure-sign");
const routes = {
  profile: [
    "/reading/user/info/v1/",
    "https://api5-normal-sinfonlinea.fqnovel.com",
  ],
  profileMobile: [
    "/reading/user/info/v",
    "https://api5-normal-sinfonlinea.fqnovel.com",
  ],
  favorite: [
    "/reading/bookapi/bookshelf/video/info/v1/",
    "https://api5-normal-sinfonlinea.fqnovel.com",
  ],
  reservation: [
    "/reading/user/subscribe/list/v0/",
    "https://api5-normal-sinfonlinea.fqnovel.com",
  ],
  like: ["/reading/ugc/action/mget/v", "https://reading.snssdk.com"],
};
module.exports = function accountSign(payload) {
  if (payload.action === "registerDevice") {
    return require("./playback-device").hongumiAccountRegistration();
  }
  if (!Object.hasOwn(routes, payload.action))
    throw new Error("Invalid account action");
  const route = routes[payload.action],
    d = payload.device;
  if (
    !route ||
    !d ||
    !/^\d{10,24}$/.test(d.device_id) ||
    !/^\d{10,24}$/.test(d.iid) ||
    !/^[a-f\d-]{36}$/i.test(d.cdid)
  )
    throw new Error("Invalid account signing request");
  const offset = String(payload.cursor || "0");
  if (!/^\d{1,30}$/.test(offset)) throw new Error("Invalid account cursor");
  const params = {
    aid: "8662",
    app_name: "novelread",
    version_code: "73932",
    version_name: "7.3.9.32",
    manifest_version_code: "73932",
    update_version_code: "73932",
    pv_player: "73932",
    device_platform: "android",
    os: "android",
    os_version: "12",
    os_api: "32",
    device_type: "PGT-AN10",
    device_brand: "HONOR",
    channel: "vivo_8662_64",
    resolution: "1080*1920",
    dpi: "480",
    language: "zh",
    ac: "wifi",
    device_id: d.device_id,
    iid: d.iid,
    cdid: d.cdid,
    ts: String(Math.floor(Date.now() / 1000)),
  };
  if (payload.action === "favorite")
    Object.assign(params, { offset, limit: "50" });
  if (payload.action === "reservation")
    Object.assign(params, {
      offset,
      subscribe_offset: offset,
      limit: "20",
      is_online: payload.online === false ? "false" : "true",
      tab_type: "13",
      subscribe_order_type: "0",
      swipe_type: "0",
      need_calendar_schema: "false",
    });
  if (payload.action === "like")
    Object.assign(params, {
      offset,
      count: "20",
      object_type_list: "6,15,10",
      action_type: "3",
    });
  const signed = Sign.signPlaybackV5(
    route[1] + route[0],
    params,
    null,
    Date.now(),
  );
  return {
    ...signed,
    headers: {
      ...signed.headers,
      "User-Agent":
        "com.phoenix.read/73932 (Linux; U; Android 12; zh_CN_#Hans; PGT-AN10; Build/V417IR;tt-ok/3.12.13.20)",
      Accept: "application/json",
      lc: "101",
      "passport-sdk-version": "50561",
    },
  };
};
