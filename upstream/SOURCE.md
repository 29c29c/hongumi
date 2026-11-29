# 红果元数据源

- Repository: https://github.com/sunnysky123/hongguo-web
- Pinned commit: `c8b6c61e709fec5145490fbcb77fbca30eaa199d`
- Upstream version: 1.3.5
- License: MIT，随附 `LICENSE.hongguo-web`，构建镜像中保留上游 LICENSE。
- 本站调用：`GET /api-key`、`GET /search`、`GET /episodes`、`GET /seasons`、`GET /share/resolve`。
- 数据服务仅在 Docker 内部网络开放，不发布 8000 端口；本站不调用播放、解密或下载接口。
- `/seasons` 的候选来自名称推断，并且会吞掉搜索异常。因此本站另做独立、有限的定向搜索（剧名首页、下一季／部的中文与阿拉伯季数、裸数字形式和最多两页续页），传播错误，并以自己的严格规则判定关联。
- 详情通常缺制作方；导入时使用服务器重新查询的搜索结果补齐，客户端不能指定制作方。
- 上游使用 `series_id` 表示一部短剧（本站的一季），不能把它当作本站的跨季系列 ID。

备选参考：https://github.com/beilunyang/openhongguo，第一版未接入。

实测搜索会混入大量相关推荐，`has_more` 不能代表还有匹配结果。本站不遍历推荐尾部，只扫描有限候选并严格校验；完全改名的续作或搜索未返回的结果可能漏检，管理员可按需收录后纠正系列关系。

## 官方系列身份优先

研究参考：[dddmiku/hongguo-tv](https://github.com/dddmiku/hongguo-tv)，源码核对版本 `805c59a4161454a41a558a55999672606c9295c6`。该项目使用官方详情 `/novel/player/multi_video_detail/v1/` 的 `related_album_id` 和 `season_index` 判断同系列，并非单次返回全部季度的列表服务。

本站自行实现 `enable-relations.cjs` 扩展，给固定版本 hongguo-web 增加只读、同等 API-key 鉴权的 `GET /season-identity?series_id=`。Docker 构建和 `npm run source:dev` 自动启用。官方 64 位 album ID 在 JSON 解析前保留为字符串，避免精度丢失。

优先级：搜索仅枚举候选 → 官方相同 album、合法 index 和兼容内容类型优先判定 → 官方身份不可用才使用原有严格算法。官方 album 明确不同的候选不能被名称算法合并；显式关闭多季的身份不采用。管理员已拒绝的候选不自动复活。

发现补充：长标题先去掉用于发现的裸数字后缀，并同时搜索冒号前主名与冒号后副标题；裸数字本身不会成为算法自动关联的证据。

真实验证：“情起屋檐下：八年后的女儿来催婚”1–8 季均返回 album `7677557056676580376`，季号 1–8；另一部同名“情起屋檐下”返回 album `7657044058396691480`，不会误并。并未验证一个能直接枚举全部成员 ID 的公开接口，完全改名且搜索不能发现的作品仍可能漏检。

线上更新必须同时重建红果服务和 Web/worker，例如 `docker compose up -d --build hongguo web worker`。旧数据源没有 `/season-identity` 时会走算法兜底，不会伪称采用官方关系；部署后在旧条目点击“重新同步元数据”。没有数据库迁移，身份信息保存在现有 metadata JSON 中。
