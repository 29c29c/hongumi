# Hongumi · 红果追剧计划

仿 Bangumi 的短剧追踪网站。每季独立收藏、评分和评价，单集记录进度与吐槽，系列聚合季度并提供续作提醒。仅使用红果元数据，没有播放器。

## 已实现

- 邀请注册、邮箱验证、登录、找回密码、退出和持久化会话。
- BGM 风格个人主页：头像与加入时间、五类收藏概览、各类数量、进度、星级评分、短评及长评摘要；支持按最近更新、评分、名称排序和分页。
- 想看 / 在看 / 看过 / 搁置 / 抛弃，1–10 分评分、短评、独立长评，编辑和删除。
- 首页点格子、撤销看过、批量看到这里、单集吐槽。进度、评价、季评分互不推算。
- 收藏默认公开，可逐条私密；进度和评价跟随收藏可见性，私密评分不参与公开统计。
- 红果搜索会补查中文季数、阿拉伯季数和裸数字续作；按需收录时自动检查并归档明确匹配的季度，分享链接解析、完整分集校验，故障时保留已有记录。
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

数据服务使用 [sunnysky123/hongguo-web](https://github.com/sunnysky123/hongguo-web)，固定 commit `c8b6c61e709fec5145490fbcb77fbca30eaa199d`。许可证与接口说明见 [upstream/SOURCE.md](upstream/SOURCE.md)。不依赖作者提供的公共 API 地址。

红果 `series_id` 是本站的“一季”，始终使用字符串；本站的跨季系列拥有独立 ID。详情不含制作方时，服务器从搜索结果补齐。缺失字段显示“暂无”。已入库信息不会因接口故障被清空；签名封面链接可能过期，可点击条目页“重新同步元数据”更新。

- 每天北京时间 **00:00、06:00、12:00、18:00** 对有人订阅的系列生成检查任务，失败最多重试 3 次，间隔 5 分钟；重启继续处理未完成任务。
- 自动关联必须满足：去掉明确季数后剧名相同、制作方非空且相同、季数明确、不与现有编号冲突。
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
```

`test:integration` 需要 `TEST_DATABASE_URL` 和可用 SMTP；使用 `local:infra` 会自动提供。测试 fixture 仅用于测试，不会注入正式网站。若需要验证真实 App 短链文案，设置 `PROBE_SHARE_TEXT` 后运行 `npm run probe`。

## 接口

所有写操作需要同源请求。JSON API 必须提供与 `APP_URL` 一致的 `Origin`、`Content-Type: application/json` 和登录 cookie（账号操作除外），不接受客户端指定的用户归属。

| 方法 | 路径 | 内容 |
|---|---|---|
| GET | `/api/health` | 数据库健康检查 |
| GET | `/api/search?q=&offset=` | 红果搜索 |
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
