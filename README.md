# Hongumi · 红果追剧计划

仿 Bangumi 的短剧追踪网站。每季独立收藏、评分和评价，单集记录进度与吐槽，系列聚合季度并提供续作提醒。仅使用红果元数据，没有播放器。

## 已实现

- 邀请注册、邮箱验证、登录、找回密码、退出和持久化会话。
- BGM 风格个人主页：头像与加入时间、五类收藏概览、各类数量、进度、星级评分、短评及长评摘要；支持按最近更新、评分、名称排序和分页。
- 想看 / 在看 / 看过 / 搁置 / 抛弃，1–10 分评分、短评、独立长评，编辑和删除。
- 首页点格子、撤销看过、批量看到这里、单集吐槽。进度、评价、季评分互不推算。
- 收藏默认公开，可逐条私密；进度和评价跟随收藏可见性，私密评分不参与公开统计。个人设置另有全局评价隐私开关，关闭后恢复各条原有设置。
- 红果搜索优先使用官网 JSON，缺失时有限拆词并使用 App 搜索兜底；按需收录时另行发现季度，自动归档明确匹配项，支持分享解析和完整分集校验，故障时保留已有记录。
- 系列订阅、首次基线、新季度站内通知和邮件、邮件开关、未读管理。
- 管理员邀请码、候选审核、季度编号与系列纠正、同步状态、失败邮件恢复。
- 响应式桌面和手机页面。未实现社区、好友、动态流、排行榜、播放器。

## 本机开发

需要 Node.js **22+**、npm、Git。`npm ci` 安装依赖；不要把 `.env`、`.local` 或 `node_modules` 上传 GitHub。

如果使用内置本地数据库，**不必先复制 `.env.example`**：首次 `local:infra` 会生成随机数据库密码和 `.env`。已有自建 PostgreSQL 则自己配置 `.env`，跳过 `local:infra`。

```sh
npm ci
npm run db:generate
```

分别在几个终端运行：

```sh
# 1. 下载固定版本的开源数据服务到忽略目录 .local/hongguo，监听 127.0.0.1:8000
npm run source:dev

# 2. 本地 PostgreSQL :55432 与开发 SMTP :11025
npm run local:infra

# 3. 等数据库就绪后初始化
npm run db:migrate
```

在 `.env` 填入 `ADMIN_EMAIL`、至少 12 位的 `ADMIN_PASSWORD`，可选填 `ADMIN_USERNAME`，然后执行：

```sh
npm run bootstrap
npm run dev

# 另一个终端：网站关闭后仍需此进程执行检查和邮件发送
npm run worker
```

打开 http://localhost:3000 。`bootstrap` 创建已验证管理员并在终端显示一个 7 天 / 5 次的邀请码。重复执行不会重设已有账号密码。

开发 SMTP **只收信到 `.local/mail/*.eml`，不向互联网发送**；开发注册验证链接可从这些邮件中打开。生产环境配置真实 SMTP。本地基础设施退出时会停止数据库，但 `.local/postgres` 数据仍保留。

本次开发环境的随机管理员信息在 `.local/access.json`（仅本机，已忽略）；生产不会自动创建该账号。

## Docker 部署

在服务器的新 checkout 中：

```sh
cp .env.example .env
# 编辑 .env：随机 POSTGRES_PASSWORD、正式 APP_URL、SMTP 与管理员信息
# APP_URL 必须与用户访问的完整站点 origin 一致，例如 https://hongumi.example.com

docker compose up -d --build
docker compose exec web npm run bootstrap
```

- Web 仅发布 `127.0.0.1:3000`，通过自己的 Nginx / Caddy 反向代理提供 HTTPS；正确传递 Host 与 X-Forwarded-Proto。HTTPS APP_URL 会启用 Secure 会话 cookie。
- Compose 自动为容器设置内部数据库和数据源地址，`.env` 的 `DATABASE_URL` 是本机命令的连接串。
- 容器内 `SMTP_HOST=localhost` 指向容器自身，使用真实 SMTP 主机名。
- Web 启动先执行版本化数据库迁移；worker 等待 Web 健康检查通过后启动。
- `postgres-data` 保存追剧记录；`hongguo-identity` 保存上游服务身份。数据服务的 8000 端口不对外发布。
- 升级：备份数据库后拉取源码，重新 `docker compose up -d --build`。修改 Prisma schema 必须增加 migration，不能只更新类型。

```sh
docker compose logs -f web worker
# 备份（在服务器自行执行；备份文件含用户数据，不要加入仓库）
docker compose exec -T db pg_dump -U hongumi hongumi > hongumi-backup.sql
```

本机 Docker 引擎未启动，因此已验证 Compose 配置，但未实际构建、运行容器。详见 [测试结果](TESTING.md)。

## 红果数据与季度规则

季度关联优先核对官方 `related_album_id` 和 `season_index`；接口不可用时才回退到标题和制作方算法。更新时需同时重建数据服务、Web 和 worker：`docker compose up -d --build hongguo web worker`。旧条目点击“重新同步元数据”可补齐关系。详见 [官方身份说明](upstream/SOURCE.md#官方系列身份优先)。


数据服务使用 [sunnysky123/hongguo-web](https://github.com/sunnysky123/hongguo-web)，固定 commit `c8b6c61e709fec5145490fbcb77fbca30eaa199d`。许可证与接口说明见 [upstream/SOURCE.md](upstream/SOURCE.md)。不依赖作者提供的公共 API 地址。

红果 `series_id` 是本站的“一季”，始终使用字符串；本站的跨季系列拥有独立 ID。详情不含制作方时，服务器从搜索结果补齐。缺失字段显示“暂无”。已入库信息不会因接口故障被清空；签名封面链接可能过期，可点击条目页“重新同步元数据”更新。

- 每天北京时间 **00:00、06:00、12:00、18:00** 对有人订阅的系列生成检查任务，失败最多重试 3 次，间隔 5 分钟；重启继续处理未完成任务。
- 算法兜底的自动关联必须满足：去掉明确季数后剧名相同、制作方非空且相同、季数明确、不与现有编号冲突。
- 如“家里家外2”只有裸数字、不同制作方、同季数多个条目等，交给管理员审核，审核时选择正确季度编号。
- 首次订阅前先查询已有候选并建立基线，历史季度即使之后审核通过也不补发提醒；已经订阅的用户仍能收到之后新发现的季度。
- 新季不会自动加入个人收藏。一个新季对同一用户只生成一条站内通知与邮件任务。
- 纠正归属保留个人记录；单季独立系列被合并时，订阅和历史基线迁到目标系列，旧系列链接跳转。

**发现范围有限**：真实红果搜索会混入很长的推荐尾部。本站扫描剧名首页、下一季／部的中文与阿拉伯季数、裸数字定向搜索和最多两页续页，过滤明显不相关结果；不能保证找到完全改名、搜索未返回的续作。HTTP、分集完整性或分页游标异常会保存为失败，不会解释成“没有更新”。

邮件队列每 30 秒处理一次；失败按退避间隔最多尝试 5 次，管理员可恢复。数据库锁阻止多个 worker 同时投递同一任务，消息使用固定 Message-ID。SMTP 本身不提供端到端幂等：邮件服务已接受、但进程恰好在数据库提交前崩溃的极小窗口可能重复投递；普通重复运行和重启不会重复创建通知任务。生产 SMTP 需自行验证实际送达情况。

## 验证命令

```sh
npm run test                 # 季数、匹配、隐私、时区、ID 安全
npm run test:integration     # 专用 _test 数据库；会清空该测试库，绝不指向正式库
npm run typecheck
npm run build
npm run probe                # 真实搜索、两季完整分集、候选发现、官方链接解析
node scripts/probe-search.mjs # 只读对比官网请求头、DNS、拒绝响应；不读取账号凭据
```

`test:integration` 需要 `TEST_DATABASE_URL` 和可用 SMTP；使用 `local:infra` 会自动提供。测试 fixture 仅用于测试，不会注入正式网站。若需要验证真实 App 短链文案，设置 `PROBE_SHARE_TEXT` 后运行 `npm run probe`。

## 接口

所有写操作需要同源请求。JSON API 必须提供与 `APP_URL` 一致的 `Origin`、`Content-Type: application/json` 和登录 cookie（账号操作除外），不接受客户端指定的用户归属。

| 方法 | 路径 | 内容 |
|---|---|---|
| GET | `/api/health` | 数据库健康检查 |
| GET | `/api/search?q=&offset=&source=` | 红果搜索；续页沿用响应 provider（web/app） |
| GET | `/api/collections/{userId}/{seasonId}` | 当前访问者有权查看的收藏和进度 |
| GET | `/api/notifications` | 本人的通知 |
| POST | `/api/login`、`/api/register`、`/api/logout` | 账号操作 |
| POST | `/api/request-verify`、`/api/verify`、`/api/request-reset`、`/api/reset` | 邮箱与密码 |
| POST | `/api/import`、`/api/share` | `sourceId, query?` 或 `text` |
| POST | `/api/collection`、`/api/collection/remove` | 收藏编辑或删除 |
| POST | `/api/progress`、`/api/progress/until`、`/api/episode/comment` | 单集或批量进度、吐槽 |
| POST | `/api/review`、`/api/review/remove` | 本人长评编辑、删除 |
| POST | `/api/subscribe` | `seriesId, enabled`，订阅开关 |
| POST | `/api/notification/read`、`/api/settings` | 已读与邮件偏好 |
| POST | `/api/admin/*` | 管理员审核、邀请码、纠错、同步和邮件恢复 |

字段校验和行为的唯一实现为 `src/lib/commands.ts`；网页 Server Actions 与 JSON API 共用它。公开页面不暴露邮箱、订阅列表或私密记录。评价正文按纯文本显示，避免存储型脚本注入。

## 结构

- `src/app`：页面、Server Actions、JSON API。
- `src/lib`：数据库、账号、权限查询、红果适配、季度发现、队列与任务。
- `prisma`：数据库结构及版本化迁移。
- `scripts`：初始化、开发基础设施、worker、真实接口探针。
- `upstream`：固定数据源 Docker 构建、来源记录与 MIT 许可。

技术栈：Next.js 16、React 19、TypeScript、PostgreSQL、Prisma 7、独立 Node.js worker。界面参考 Bangumi 的条目、收藏盒和点格子布局，使用自己的标识，与 Bangumi 或红果官方无关联。


## 原作小说与改编剧

新增番茄小说独立条目：在「小说」中按书名搜索，或导入 `https://fanqienovel.com/page/{作品ID}`／纯作品 ID。App 短链请先打开后复制官网作品链接。导入先创建条目和后台任务；刷新页面可查看待处理、完成及失败数量。

- 小说支持想读／在读／读过／搁置／抛弃、1–10 分评分、短评、长评、逐章已读／撤销、批量读到这里及章节吐槽。目录按原作分卷，每页最多 100 章；分卷不单独收藏或评分。
- 小说与短剧双向展示关联。优先读取官方 `related_bookids`，再补查 `video/timepoint` 中真实的小说章节—剧集映射；不按剧名猜原作。真人短剧和漫剧进入收录，听书等其他媒介被过滤。
- 同一原作的**全部已发现官方关联短剧及分集**都会排队导入，但不加入个人收藏。不同改编不会因同源原作自动合并成续季。批量导入不执行系列发现或发送通知，既有系列续季检查仍按原规则运行。
- 已有短剧在 worker 启动后做一次幂等原作补查；每 6 小时同步已收录小说的资料、目录和改编关系。不扫描全平台。空映射不等于没有改编，官方关系可能缺失或不完整。
- 管理员可在短剧条目补充小说 ID／官网链接，或在小说页移除错误关联。手动否决会阻止后续自动恢复；重新手动确认可恢复。
- 私密收藏的进度、章节吐槽、短评和长评均只对本人可见，私密评分不参与公开均分。阅读进度、状态与评分互不推算。
- 原始 19 位 ID 无损解析，章节按源 ID 更新；同步不会因目录改序、缺章或请求失败删除个人记录。

必须保持 `npm run worker` 运行（Compose 已配置）。目录任务独立于邮件循环消费；每 5 秒最多领取 2 项，单进程串行请求、最小间隔 500ms，已有响应缓存 5 分钟；失败间隔 5 分钟、最多 3 次，管理页可重试。任务使用数据库租约，worker 重启后自动恢复过期任务。

番茄默认使用公开匿名设备参数，不需要登录个人账号。可用 `FANQIE_DEVICE_ID` 和 `FANQIE_INSTALL_ID` 配置配套匿名参数；不得填入个人 Cookie。来源、版本和许可见 [upstream/FANQIE-NOTICES.md](upstream/FANQIE-NOTICES.md)。

新增 JSON 接口（写操作沿用同源、登录及限流规则）：

| 方法 | 路径 | 内容 |
|---|---|---|
| GET | `/api/novels/search?q=&offset=` | 仅小说搜索 |
| GET | `/api/novels/{id}?page=` | 资料、每页 100 章及改编关系 |
| GET | `/api/novels/{id}/sync` | 后台任务数量与状态 |
| GET | `/api/novels/{id}/collection` | 本人的收藏与章节进度 |
| POST | `/api/novel/import`、`/api/novel/sync` | `text`（官网链接/ID）或 `novelId` |
| POST | `/api/novel/collection`、`/api/novel/collection/remove` | 整本收藏编辑或删除 |
| POST | `/api/novel/progress`、`/api/novel/progress/until`、`/api/novel/chapter/comment` | `chapterId`、`read` 或 `comment` |
| POST | `/api/novel/review`、`/api/novel/review/remove` | `novelId`、`title`、`body` |
| POST | `/api/admin/novel/link`、`/api/admin/novel/unlink`、`/api/admin/novel/retry` | 管理员补关联、拒绝关联及任务重试 |

真实接口复测：`npm run probe:fanqie`（只读、不修改数据库）；新增迁移仍使用 `npm run db:migrate`，不要使用重置数据库的命令。

## 个人说明、时间胶囊与账号安全

个人主页顶部显示个人说明，可在主页直接编辑，也可进入「账户设置」修改。支持 5000 字纯文本和换行，向所有访客公开。

主页概览显示最近的时间胶囊；「时间胶囊」页按日期展示收藏状态、评分与短评、分集／章节进度、吐槽和长评活动。可筛选动态／吐槽／收藏／进度／日志，发布公开或仅自己可见的文字吐槽，并删除自己的动态。删除动态不修改实际收藏和进度。活动从启用功能后开始记录，不补造旧活动时间。

条目活动同时遵守发生时的隐私快照和收藏当前的隐私设置：私密收藏的历史活动不会向访客公开；私密时期发生的活动在收藏改为公开后仍保持私密。取消收藏后，该条目的活动也不会出现在访客时间胶囊中。

「账户设置 → 修改密码」要求当前密码、新密码和确认密码。新密码至少 12 位；成功后注销全部设备会话、撤销未使用的密码重设链接，并跳回登录页。

## 管理收录条目

后台的 8 个功能区默认折叠，可独立展开，支持键盘操作。搜索、翻页和切换条目类型后保持当前操作区展开。

「待审核季度」支持勾选、全选本页及批量拒绝／通过，每批最多 50 项。通过前可修改各项季号；已处理项不再重复提交，部分通过失败会逐项报告，其余成功项保留。通过审核沿用原有新季通知规则。

「纠正季度关联」先选系列，再按关键词搜索已收录条目及红果作品，勾选对应作品、填写季号后批量关联。不填关键词时查看该系列已有作品。未收录作品会连同完整分集一起收录；已删除作品需先由管理员恢复。重复季号或与未勾选季度冲突时拒绝整批；本地条目的个人记录保留，空的原系列迁移订阅并保留旧链接跳转，手动关联不补发通知。翻页前先提交本页选择。原来的单季纠错操作保留在内部折叠栏中。

新增管理员接口：`POST /api/admin/candidates/bulk`（`decision: reject|approve`、`items: [{id:候选ID, number:季号}]`）；`POST /api/admin/series/attach`（`seriesId`、`items: [{id:红果源ID, number:季号}]`）。网页使用相同处理逻辑，所有写入均校验管理员身份。

「管理后台 → 收录条目管理」支持按名称搜索、分页查看、编辑名称和简介，以及删除短剧季度、整个系列或小说。上游重新同步可能覆盖手动修改的名称和简介。

- 删除单季：删除该季所有用户的收藏、评分、短长评、分集进度、活动和通知，取消所属系列所有用户的订阅。系列中的其他季度及其收藏记录保留；没有剩余季度时一并清理系列。
- 删除整个系列：删除全部季度及其用户记录、通知和订阅。
- 删除小说：删除目录和所有用户的阅读记录、评分、评价、活动与改编关联；关联短剧保留。

删除需输入完整条目名称并确认。操作在数据库事务中执行，清理相关收录任务及通知邮件队列，并阻止已删除源 ID 被自动重新收录。仅管理员可以在后台「已删除条目」或搜索结果中点击「恢复收录」，也可通过分享链接重新导入。短剧恢复时重新查询关联季度；小说恢复时重新排队获取资料和改编关系。短剧资料获取失败时保留屏蔽，允许重试；恢复不会找回已删除的用户记录，也不替任何用户重新收藏或订阅。普通用户仍不能导入被删除的条目。

新增迁移为 `20261129000300_profile_timeline_admin`。现有安装更新源码后先运行 `npm run db:migrate`，再构建并重启网站与 worker；Compose 启动时沿用原有迁移流程。迁移本身不会删除现有条目或用户记录。

新增 POST 接口：`/api/profile/bio`、`/api/password/change`、`/api/timeline/post`、`/api/timeline/remove`、`/api/admin/catalog/edit`、`/api/admin/catalog/delete`、`/api/admin/catalog/restore`。旧的 `/api/admin/catalog/unblock` 保留兼容，仍仅管理员可用。沿用登录、同源、归属和管理员权限校验。

## 排行榜与发现

导航新增 `/rank` 排行榜，短剧与小说分榜，采用 [BGM 排行榜](https://bgm.tv/anime/browser?sort=rank)的紧凑列表、排名、星级与评分人数布局。所有本站已收录条目均展示，包括零收藏及零评分条目；本榜单使用本站数据，不导入 BGM 的评分或排名。

- 默认按公开评分均分排序，同分先比较评分人数，再比较公开收藏人数，最后按本站收录时间和 ID 稳定排序。无评分条目排在有评分条目之后，显示「暂无评分」。也可切换最热或最新。
- 最热按公开收藏（补标）人数排序，包含想看／在看／看过／搁置／抛弃等所有状态；小说使用对应阅读状态。私密收藏和私密评分均不进入公开统计。
- 榜单可悬停展开快捷收藏菜单，也可点击、触屏或键盘操作。只修改本人收藏状态，不覆盖原有评分、评价、隐私或观看／阅读进度。未收藏的条目会创建个人收藏；未登录时显示登录入口。
- `/search` 和 `/search?type=novel` 默认展示本站最新收录，均支持最新／最热切换，每页 20 条。关键词搜索保留本地匹配条目及上游搜索、导入和管理员恢复入口；上游不可用时本地条目仍可展示。

新增同源登录 POST 接口 `/api/collection/status`（`seasonId, status`）、`/api/novel/collection/status`（`novelId, status`）。忽略客户端提交的用户归属、评分、评价和私密字段，只更改登录用户的状态。

基础排行榜不涉及结构变更；标签筛选的迁移和部署见下文。

### 排行榜标签筛选

短剧与小说分榜提供来源标签筛选、全部和清除筛选，显示各标签对应的已收录条目数。默认展示前 12 个标签，其余在「更多标签」中展开；条目上的标签也可点击。一次选择一个标签，切换标签重置页码，排序、翻页和快捷收藏保留当前筛选；Rank 按筛选范围计算。无标签条目仍在全部榜单中展示。

标签只取来源资料，短剧读取现有元数据的分类/标签，小说读取番茄官网 `categoryV2` 等分类名称；不按标题或用户评价猜测。来源暂缺标签时保留原有标签。首次更新会回填旧短剧的已有标签，并为现有真实源小说排入一次元数据同步任务，以补充此前没有保存的标签；不改动个人收藏或追剧记录。没有来源标签时显示空状态。

**此次需要迁移 `20261129000400_catalogue_tags`**：更新源码后执行 `npm run db:migrate`，再构建、重启网站和 worker。Compose 沿用启动迁移流程，更新时应同时重建 web/worker。后台小说标签补查使用原有有界重试队列，可在后台查看失败并重试。

## 收藏时自动订阅系列

「账户设置 → 自动订阅系列」新增「收藏短剧时自动订阅所属系列」开关，默认关闭。首次开启会补齐本人所有已有短剧收藏的系列订阅（含私密收藏及全部收藏状态），同一系列多季只订阅一次，已有手动订阅保持原基线。之后新增短剧收藏时自动添加系列订阅，支持普通收藏、排行榜快捷收藏和通过进度/评价隐式建立的收藏。

修改已有收藏不会重新添加被手动取消的订阅；关闭开关也不会取消任何已有订阅。在系列页可单独取消。关闭再开启时会重新补齐当前所有收藏。小说没有独立的跨季系列，不按原作或改编关系自动添加短剧订阅。

自动订阅不依赖前台网络请求：与收藏一起提交订阅和持久化基线任务，由 worker 在后台检查已有季度。基线完成前不发送季度提醒，历史候选之后审核通过也不补发；后续新季沿用原有站内通知与邮件偏好。失败按现有任务规则持久化重试，系列页展示待初始化状态及同步错误，管理员可立即检查恢复。关闭开关不会改变邮件通知偏好。

新增同源登录接口 `POST /api/settings/auto-subscribe`，字段 `autoSubscribeSeries` 为布尔值，只更新登录账号。此次需要迁移 `20261129000500_auto_subscribe`；执行 `npm run db:migrate` 后构建并重启网站和 worker。旧账号默认不开启，原有订阅保持有效。

## 全局评价隐私

「个人设置 → 评价隐私 → 将我的所有评价设为私密」默认关闭。开启后，短剧与小说的评分、短评、长评及分集／章节吐槽只对本人可见，覆盖已有和之后新增／编辑的评价。个人主页、条目页、时间胶囊、公开接口及长评直达链接统一执行；公开评分统计和排行榜不再计入这些评分。公开收藏的状态、进度和热度仍按逐条收藏设置展示，独立发布的时间胶囊内容仍按其自己的私密设置展示。

这是账户级读取覆盖，不批量修改收藏的 `private`、评分、正文或动态快照。关闭时按各条收藏当前保存的设置恢复，原本私密的收藏继续私密，开启期间对单条设置的主动修改也会保留。本人仍可查看和编辑自己的全部内容；其他账号（包括管理员浏览公开页面）不能绕过此开关，访客的评分排序也不会泄露隐藏评分。

内部写接口：`POST /api/settings/evaluation-privacy`，字段 `privateEvaluations`；沿用会话、同源和写请求校验，只允许更改当前用户偏好。部署时先运行 `npm run db:migrate` 应用 `20261130000100_private_evaluations`，再重建／重启网站与 worker；旧账号的开关默认为关闭，不改变原有公开行为。
