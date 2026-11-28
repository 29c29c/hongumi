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
