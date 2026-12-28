# 红果元数据源

- Repository: https://github.com/sunnysky123/hongguo-web
- Pinned commit: `c8b6c61e709fec5145490fbcb77fbca30eaa199d`
- Upstream version: 1.3.5
- License: MIT，随附 `LICENSE.hongguo-web`，构建镜像中保留上游 LICENSE。
- 本站搜索优先调用红果官网 `GET https://hongguoduanju.com/api/search/result?query=`，官网分页使用 `page`。App 数据服务作为搜索兜底，并提供 `GET /api-key`、`GET /search`、`GET /episodes`、`GET /seasons`、`GET /share/resolve`。
- 数据服务仅在 Docker 内部网络开放，不发布 8000 端口；本站不调用播放、解密或下载接口。
- `/seasons` 的候选来自名称推断，并且会吞掉搜索异常。因此本站另做独立、有限的定向搜索（基础名、前后季度、主副标题和最多两页续页），保留成功结果、报告搜索失败，并以自己的严格规则判定关联。具体见下方“搜索与分享季度修正”。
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

## 搜索与分享季度修正

`metadata-search.cjs` 配合构建扩展读取红果综合搜索中的 `lynx_data.cell_data` 系列卡片以及同卡片内的多个 `video_data`。只采用明确的字符串剧集 ID，不把卡片 ID、小说 ID 或单集 vid 当作短剧；普通结果与嵌套结果沿用同一分页游标并按 ID 去重。搜索缓存切换命名空间，避免继续使用修复前遗漏系列卡片的缓存。

2026-11-30 线上复核发现：App 搜索在不同环境可能只返回推荐；固定 SDK 的官网 HTML 回退也已失效，当前官网页面是客户端外壳，结果来自独立 JSON 接口。仅补齐嵌套卡片不能解决这类漏搜。

生产容器在部分官网节点上以简写 `Mozilla/5.0` 请求头会收到 `403 search_rejected`，本机同样请求可能成功。采用完整常规浏览器 UA、Accept 和中文 Accept-Language；必须在部署服务器验证。可直接向现有容器传入只读诊断脚本：`docker compose exec -T web node --input-type=module < scripts/probe-search.mjs`，无需为诊断重建镜像。

本站首页搜索先查官网 JSON。完整剧名命中后直接返回。显式季号可补查基础名，没有匹配时最多补查两个基础名／主副标题关键词，同时查询 App。官网每次请求最多 2.5 秒，全部搜索共用 6.5 秒预算。成功官网响应缓存 30 秒（最多 128 项），相同请求复用。搜索页不调用季度发现或逐条身份查询，后台发现仍使用原有季度策略。

恢复结果按原查询相关性过滤、去重和排序，无匹配时明确标注推荐结果。续页记录 `source=web|drama|app`，使用原查询在该来源的游标，不重复补查、不在翻页失败时静默切换来源。仅补查关键词成功时不开放其游标。候选召回不代表自动关联，合集身份、制作方、拒绝记录和屏蔽规则仍在入库时校验。测试可用服务端环境变量 `HONGGUO_WEB_URL` 指向隔离 fixture，生产默认访问官网。

分享解析识别 `series_id`、`video_series_id`、`book_id`、`video_id` 及官网播放页路径；优先原始 URL 中的剧集 ID，其次跳转页和 SSR 的 ID。详情确认该 ID 有完整剧集后，采用详情的规范剧名，不因落地页标题变化而搜索替换为另一季。没有 ID 时，标题兜底只允许相同基础名与季号，允许“第一季”与无季号正篇互认，不再用相似度选中第三季。分享缓存也切换命名空间。无法解析的链接会报错，不猜测另一个季度。

更新仍需同时重建 `hongguo`、`web` 和 `worker`，仅更新 Web 无法修复源服务的嵌套卡片和分享解析。无需数据库迁移；已收错的个人收藏不自动迁移。

## 剧集分类搜索

2026-12-23 本机实测官网 JSON 返回 HTTP 444。官网拒绝访问或限流后，该进程暂停向同一官网发起搜索至少 60 秒，并尊重更长的 Retry-After。App 搜索首先调用内部 `/search?tab=drama`，复用完整分集的匿名元数据客户端，读取 `/reading/bookapi/search/tab/v` 的剧集分类（tab_type 29）。单次只取一页，按字符串剧集 ID 去重，直接返回不足 10 条的首批结果。分类为空、缺失或网关临时失败时可回退原综合搜索。遇到限流或授权拒绝时停止补查。

剧集页缓存 30 秒，数据服务在内存中按关键词和 offset 保存 passback 与 search_id 10 分钟。缓存过期或服务重启后需从第一页重新搜索。旧版数据服务忽略 tab 参数，仍使用原综合搜索分页。启用新来源需要运行 `docker compose up -d --build hongguo web worker`，无需数据库迁移。

## 红果账号只读同步

新增 `account-sign.cjs`，通过固定版本数据源的 `pure-sign.signPlaybackV5` 为固定的账号资料、视频收藏、预约和爱心列表路径签名。`POST /account-sign` 使用原有内部 API-key 鉴权，只接收设备参数、动作和分页游标，禁止任意 URL 和账号写入；个人 Cookie / token 不进入数据源。更新时须同时重建 `hongguo`、`web`、`worker`。

扫码协议字段参考 [dddmiku/hongguo-tv 的扫码报告](https://github.com/dddmiku/hongguo-tv/blob/main/docs/2026-11-09_%E5%8D%8F%E8%AE%AE-TV%E6%89%AB%E7%A0%81%E7%99%BB%E5%BD%95-report.md)，列表字段参考 [tsukiyo-zero/hongguoTV 的账号说明](https://github.com/tsukiyo-zero/hongguoTV/blob/main/docs/ACCOUNT_SYNC.md)与 `CloudAccount.kt`；这些是协议观察参考，未复制其客户端实现。爱心路径及参数参考固定版本内 `thl-sign.js` 的 `buildAccountRequest('likedVideos')`。

实现会拒绝无法确认结构的响应；无明确 `has_more` 或完整总数证据时只合并读取到的作品并标记 PARTIAL，不移除旧成员关系。爱心必须包含明确的整剧 `series_id`，裸 object_id / vid 不作作品 ID，无法映射时计入未识别数量。待上线 `item_id` 使用 `reservation:` 命名空间，仅用于私密片单，不提交正式收录。账号列表接口和签名组合仍需在实际部署环境、真实账号下确认；自动化 fixture 通过不能视为三类真实片单验收。

账号设备初始化复用固定上游 `playback-device.js` 的 ttEncrypt 注册请求构造（`log5-applog-lf.fqnovel.com`），经内部 `/account-sign` 的 `registerDevice` 动作仅生成匿名注册请求描述，web/worker 在原有全站限流下发送。此动作不使用或重置播放设备缓存，也不接收个人 Cookie；注册成功的身份随该次账号授权加密保存。兼容 `device_id_str/install_id_str` 与无损解析的 `device_id/install_id`，拒绝零值和已失真数值。不再使用简化的 `log.snssdk.com` 明文 JSON 初始化。更新本修复须同时重建 `hongguo web worker`，无新增数据库迁移。

扫码资料验证兼容两类已观察接口：一般账号资料 `/reading/user/info/v1/` 与 [QrMobileVerifier 的扫码资料路径](https://github.com/dddmiku/hongguo-tv/blob/main/app/src/main/java/cn/hongguo/tv/account/QrMobileVerifier.java) `/reading/user/info/v`。首个接口 HTTP／业务成功但无可用身份时，最多补读一次后一固定路径，不更换设备或凭据；网络、HTTP 授权拒绝、业务风控不会触发兼容读取。账号身份保留服务端返回的安全整数、长 ID 或允许字符集内的不透明字符串；跳过零值占位，拒绝游客与失真整数，仍须至少一类片单实际可读后才提交绑定。该兼容修复未访问真实个人账号，也不能单凭错误文字确认生产接口的实际返回。

## 完整分集元数据读取修复

固定上游的旧 `/novel/player/multi_video_detail/v1/` 详情链路可能返回空 data；官网页中的 `vid_list` 也可能仅含预览标识。新增 `metadata-detail.cjs`，用现有 `playback-device.js` 的缓存匿名注册身份与 `pure-sign.signPlaybackV5`，只请求 `POST https://reading.snssdk.com/novel/player/video_detail/v1/` 的 `{series_id}` 元数据，不调用模型、取流或账号接口。保留 64 位 ID，核对返回作品身份、标称集数、全部分集 ID 与连续唯一编号；只有完整数据才进入原有分集解析及缓存。

构建扩展替换 `/episodes` 的旧详情读取及不完整官网回退，缓存命名空间更新为 `hongumi-episodes-v2`；同剧在途请求复用，429／业务风控冷却至少 30 分钟并尊重更长的 Retry-After，不主动更换设备或尝试其他路径。数据源透传固定分类的完整性／格式诊断，站点不向用户暴露任意上游正文。

实际验证《搂在怀里的校花是大佬第二季》源 ID `7694138516845890585`：旧链路 502；新链路返回完整 120 集，通过本站实际批量收录 worker 写入隔离测试数据库，编号 1–120，个人收藏数量仍为 0。该实测未使用个人红果账号凭据，生产出口仍需部署后验证。本修复需要同时重建 `hongguo web worker`。

## 详情空正文时的公开分享页补查

2026-12-24 用固定版本服务复现了 `video_detail/v1/` 返回 HTTP 200、正文为零字节的情况。上游 [v1.4.3 发布记录](https://github.com/sunnysky123/hongguo-web/releases/tag/v1.4.3) 也记录过详情空响应。本站仍使用原固定版本。仅在详情 HTTP 200 且正文为空或全空白时，按原始剧集 ID 读取一次 `https://novelquickapp.com/hongguo/ug/pages/video-animation-share?video_id=<series_id>`，不跟随重定向。只解析 HTML 中的 JSON，不执行页面脚本，不访问播放地址。

分享页的 `series_data` 可能省略作品 ID。先验证 `chapter_ids` 是非空、无重复的数字 ID 列表，再按标题查剧集分类首页（`tab_type=29`）。核对视频卡片的作品 ID、首集 ID 和分集列表长度，忽略分组 ID、书籍 ID 和预览视频 ID。已命中但首集或集数冲突时停止，限流、授权异常和业务拒绝也不会触发额外搜索。

- `serial_count` 与列表等长时，只有剧集分类正常返回且没有目标作品 ID，才补查一次综合搜索首页（`tab_type=11`）。若两者均未命中，按原始作品 ID 请求一次 `https://hongguoduanju.com/player/<series_id>`，不跟随重定向，不执行页面脚本。只读取 `_ROUTER_DATA` 的 JSON 对象，核对页面及作品 ID、`seriesDetail.episode_cnt` 和首集的公开 ID。官网预览列表仅用于核实首集，不参与分集编号。缺少核验依据时保留有界重试，明确冲突时停止。
- `serial_count` 与列表长度不一致时，两者均须在 1 至 10000 的有效范围内。先通过剧集分类核验，再通过综合搜索核验。两处的作品 ID、首集 ID、集数均与实际列表一致时，才按列表长度和顺序编号。不会补造缺失的分集。

服务保留原有 `metadata_error`，通过 `safe_response.metadata_check` 附带固定原因和可用的计数。网站只解析白名单字段。只有 `SEARCH_MISS`（两个首页均未命中且官网缺少核验依据）、`DRAMA_MISS` 和 `GENERAL_MISS`（必须双重核验时缺少一个结果）允许批量收录稍后再查。收录任务用 `phase` 记录补查轮次，用 `seen` 保存本轮暂缓的作品 ID。每轮先完成其他作品，再通过 `availableAt` 延迟 1 分钟和 5 分钟，最多补查两轮。明确的身份、集数和分集冲突不进入补查队列。

实测《甜桃烈酒，死对头竟是我闪婚老公》（`7711555515339263000`）分享页标称 187 集，列表、剧集分类及综合搜索主卡均为 181 集，首集为 `7711555522868038718`。《哑巴总裁的专属小话痨第一季》（`7692324854283914264`）复测时正常返回 499 集。两部剧在同一隔离测试批次中按实际分集数入库，编号连续，无重复 ID。

实测《一心低调深耕，成果惊艳学界》（`7709764109843057688`）分享页标称 164 集，实际列出 163 个不同的分集 ID。剧集分类和综合搜索主卡均返回 163 集，首集均为 `7709764115484396568`。官网作品页也标注全 163 集。隔离测试库中批量收录结果为 163 集。

实测《回到那年7：前尘错爱今朝清》（`7721637262248643646`）详情正文为空，剧集分类首页缺少该作品。综合搜索返回的首集 ID `7721637270033271832` 和总集数 128 与分享页一致。将实测数据交给隔离测试库的批量收录任务后，128 集全部入库，编号连续且无重复。
