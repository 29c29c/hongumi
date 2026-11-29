# 番茄元数据适配来源

- 请求签名：fysh1010/mcp-server-fanqie，固定 commit `fd242a46d68f00dfb6d013aad0cbaaee98d148c1` 的 `server/sign.mjs`，MIT；保留为 `src/lib/fanqie-sign.mjs`。
- 项目许可见 `LICENSE.fanqie`；签名算法最初移植自 tr4cex/TikTok-Encryption，Copyright (c) 2024 TikTok Encryption Project，MIT；许可见 `LICENSE.TikTok-Encryption`。
- 请求参数与关联字段通过官方端点的小样本只读实测验证；本站独立编写搜索、资料、目录、关系解析和后台收录代码。
- 阅读页改编映射的接口参数参考 ch6vip/novel-sound 的 `rust/src/endpoints/reader_video.rs`。该项目为 GPL-3.0；本站没有复制其实现代码。
- 仅访问 `fanqienovel.com`、`novel.snssdk.com`、`reading.snssdk.com`、`api5-normal-sinfonlineb.fqnovel.com` 的固定入口；不调用第三方公共 API，不读取个人 Cookie，不提供正文、视频或音频。
- 接口与匿名设备可能失效。运行 `npm run probe:fanqie` 检查真实搜索、完整目录、双向原作关系及章节改编映射。
- 上游源码：https://github.com/fysh1010/mcp-server-fanqie/tree/fd242a46d68f00dfb6d013aad0cbaaee98d148c1
- 原始签名源码：https://github.com/tr4cex/TikTok-Encryption
