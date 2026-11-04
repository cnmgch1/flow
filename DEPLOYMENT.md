# Flow 纯静态部署指南

本分支的阅读器和宣传网站都输出 HTML、CSS、JavaScript 和静态资源。线上只需要对象存储的静态网站托管或 CDN，不需要 Node.js、Next.js 服务或数据库服务。Node.js 仅用于构建和本地预览。

## 1. 构建

使用 Node.js 22 LTS 和项目指定的 pnpm 10.6.4：

```sh
corepack enable
corepack prepare pnpm@10.6.4 --activate
pnpm install --frozen-lockfile
pnpm build
```

不需要配置阅读器环境变量。AI 和 WebDAV 在阅读器设置中由用户自行配置。

若需要宣传网站，在构建前将 `apps/website/.env.local.example` 复制为 `.env.local`，把 `NEXT_PUBLIC_APP_URL` 改成实际阅读器域名。这个值在构建时写入公开的 JavaScript，不要在 `NEXT_PUBLIC_*` 变量中放密钥。

| 产物                | 用途                                  |
| ------------------- | ------------------------------------- |
| `apps/reader/out/`  | 阅读器，可独立部署                    |
| `apps/website/out/` | 可选的宣传网站，使用独立站点/域名部署 |

只构建阅读器：

```sh
pnpm --filter @flow/reader build
```

本项目使用 Next.js 12，通过 `next build && next export` 导出；不能改用新版 Next.js 的 `output: 'export'` 配置。

## 2. 上传到对象存储

1. 为阅读器创建静态站点，将 `apps/reader/out/` **内部的全部文件和目录**上传到站点根目录，保留 `_next/` 等目录结构。
2. 设置默认首页为 `index.html`，错误页为 `404.html`。
3. 开启目录首页解析：`/_/` 应解析到 `/_/index.html`；宣传网站的 `/privacy/`、`/terms/` 和 `/refund/` 也应解析到对应目录的 `index.html`。若对象存储/CDN 不支持目录首页，需要在 CDN 配置将目录请求映射到其 `index.html` 对象。
4. 通过支持 HTTPS 的静态网站域名或 CDN 域名提供访问。不要使用强制下载 HTML 的对象下载域名。
5. 设定正确的 Content-Type，尤其是 HTML、JS、CSS、JSON、PNG 和 WebP。`sw.js` 必须以 JavaScript 类型返回。

可部署到支持静态网站托管的 S3、OSS、COS 等对象存储。S3 静态网站源站可由 HTTPS CDN 对外提供服务。只需要阅读器时，上传阅读器产物即可。

默认部署在独立域名根目录，例如 `https://read.example.com/`。阅读器也支持子路径：构建前设置 `NEXT_PUBLIC_BASE_PATH=/sites/flow-reader`（不带末尾斜线），再将阅读器 `out/` 内全部文件上传到该前缀。PowerShell 可使用 `$env:NEXT_PUBLIC_BASE_PATH='/sites/flow-reader'`，然后运行 `pnpm --filter @flow/reader build`。子路径写入构建产物，更换部署路径需要重新构建。

R2 等不提供目录首页解析的对象存储，请直接访问 `/sites/flow-reader/index.html`。PWA 的启动入口、文件处理入口和预缓存也使用明确的 `index.html`，无需根目录重写。阅读器的图标、manifest 和脚本均随部署前缀加载，Service Worker 的作用域限制在该目录。宣传网站仍按独立域名根目录部署；不要将两个 `out` 目录合并覆盖。

不需要把所有请求回退到 `index.html`，也没有需要代理的 `/api/*` 接口。

## 3. CDN 和缓存

| 路径                                              | 建议 Cache-Control                    |
| ------------------------------------------------- | ------------------------------------- |
| `index.html`、其他 HTML、`sw.js`、`manifest.json` | `no-cache`                            |
| `_next/static/*`（文件名包含内容哈希）            | `public, max-age=31536000, immutable` |

发布时先上传静态资源，再替换 HTML 和 Service Worker。CDN 发布后刷新 HTML、`sw.js`、manifest 的缓存。旧资源可保留一段时间，避免已打开的页面引用不到旧构建资源。

阅读器的 Service Worker 预缓存应用资源，访问一次并完成安装后可以离线使用本地书库。AI、WebDAV 以及远程书籍下载仍需网络；Service Worker 不缓存这些请求或响应。

## 4. 数据存放在哪里

- EPUB、封面、批注和进度：当前浏览器的 IndexedDB。
- 界面设置、语言、AI 配置/对话和 WebDAV 配置：当前浏览器的 localStorage。
- 开启 WebDAV 后：书籍和元数据同步到用户指定的 WebDAV 目录。
- 托管网页的对象存储不会自动成为书库，也不会自动接收用户书籍。

浏览器数据按站点来源隔离。更换域名或协议不会自动迁移旧书库，迁移前请在旧站点导出备份，再在新站点导入。清除浏览器网站数据也会清除本地书库。

## 5. AI 直连

在 AI 设置中填写用户自己的 API Base URL、Key 和模型。Base URL 示例为 `https://api.example.com/v1`，应用请求其 `/chat/completions`。

接口必须兼容 OpenAI Chat Completions，支持 SSE 流式输出（也兼容返回普通 JSON 的服务），并允许网页来源的 CORS：

```http
Access-Control-Allow-Origin: https://read.example.com
Access-Control-Allow-Methods: POST, OPTIONS
Access-Control-Allow-Headers: Authorization, Content-Type
```

预检 OPTIONS 需要成功返回，实际响应和错误响应也需要 CORS 响应头。Key 由用户在浏览器中输入和保存，不存在能够在公开静态文件中隐藏的站点共享 Key。

## 6. WebDAV 直连

在阅读器设置里填写 HTTPS WebDAV 地址、目录、用户名和密码。应用使用 Basic Authorization 直接请求 WebDAV，不依赖服务端 Cookie。旧站点的 WebDAV 配置 Cookie 会在同源情况下迁移到 localStorage 并删除。

WebDAV 服务需要支持以下跨域配置：

```http
Access-Control-Allow-Origin: https://read.example.com
Access-Control-Allow-Methods: OPTIONS, HEAD, GET, PUT, DELETE, PROPFIND, MKCOL
Access-Control-Allow-Headers: Authorization, Content-Type, Depth, Cache-Control, Pragma, Range, If-Range
Access-Control-Expose-Headers: Content-Length, Content-Range, Accept-Ranges, ETag, Last-Modified
```

OPTIONS 预检应在要求 Basic 认证前放行；实际响应（包括 207 和错误响应）同样需要返回 CORS 头。连接时检查并按需创建目标目录和 `files/` 子目录。

大文件按 2 MiB 分段下载，最多两个并发请求，已完成分段保存到独立的 IndexedDB `flow-downloads`。服务器应支持 HEAD、Range/206、Content-Range，并提供稳定的 ETag（或 Last-Modified）以安全续传；不支持分段的服务器会退回整文件下载。下载使用 30 秒无数据超时，持续传输没有总时长限制，失败分段自动重试三次。失败后可手动重试，恢复网络或切回页面也会重新尝试；刷新页面会复用已保存分段。成功导入本地书库后清理临时分段。

浏览器被系统冻结或关闭期间不能保证继续联网，恢复后可续传。不要清理浏览器站点数据，否则本地书库和临时分段也会删除。

浏览器不允许网页自行绕过 CORS。如果网盘不允许配置 CORS，需要更换支持跨域的 WebDAV 服务，或由用户另行提供允许跨域的代理。HTTPS 网页连接 HTTP 服务也可能被浏览器阻止。远程 EPUB 的下载地址同样需要允许跨域读取。

## 7. 本地验证

```sh
pnpm test:static
pnpm lint
pnpm build
pnpm preview:reader
# 另一个终端，可选
pnpm preview:website
```

- 阅读器：`http://127.0.0.1:7127/`
- 宣传网站：`http://127.0.0.1:7117/`

预览脚本只读取导出的文件，不能执行任何 API。建议检查导入 EPUB、打开书籍、搜索、批注、主题、备份导出、刷新后的语言保存、AI 交互和 WebDAV 同步。localhost/127.0.0.1 可用于 Service Worker 本地测试；线上使用 HTTPS。

`pnpm test:static` 覆盖 AI 流式分片/UTF-8/错误处理、Next.js 12 生产编译后的流式读取，以及 WebDAV 路径编码、Cookie 迁移、目录创建、认证、XML 列表和文件操作。

## 8. 可选 Docker 预览

```sh
docker compose up --build -d
```

访问 `http://localhost:3000/`。Docker 构建阶段生成阅读器静态文件，运行阶段使用 Nginx 提供文件，不运行 Next.js。对象存储部署无需 Docker。`ecosystem.config.js` 仅用于可选的本地 PM2 静态预览。
