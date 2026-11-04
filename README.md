<h1 align="center"><a href="https://flowoss.com">Flow - 开源软件 (OSS)</a></h1>

<h2 align="center">重新定义 ePub 阅读器</h2>

<p align="center">免费。开源。基于浏览器。</p>

<p align="center"><img src="apps/website/public/screenshots/01.webp"/>

</p>

## 功能特性

- **AI 大模型助手**：选中文本一键 AI 解读、侧边栏历史对话持久化与自定义 Prompt
- **WebDAV 网盘同步**：支持通过 WebDAV 跨设备同步书籍数据
- 网格布局
- 书内搜索
- 图片预览
- 自定义排版
- 高亮和标注
- 主题切换
- 通过链接分享/下载书籍
- 数据导出

计划中的功能，请查看我们的 [路线图](https://pacexy.notion.site/283696d0071c43bfb03652e8e5f47936?v=b43f4dd7a3cb4ce785d6c32b698a8ff5)。

## 开发

### 前置要求

- [Node.js](https://nodejs.org)
- [pnpm](https://pnpm.io/installation)
- [Git](https://git-scm.com/downloads)

### 克隆仓库

```bash
git clone https://github.com/cnmgch1/flow.git
```

### 安装依赖

```bash
pnpm i
```

### 设置环境变量

阅读器不需要环境变量。若运行宣传网站，可将 `apps/website/.env.local.example` 复制为 `.env.local`，设置阅读器地址。

### 运行应用

```bash
pnpm dev
```

## 自托管

本分支支持纯静态部署，可直接托管到对象存储或 CDN。阅读器的书库保存在浏览器中，AI 和 WebDAV 使用浏览器直连，目标服务需要支持跨域访问。

```sh
pnpm install --frozen-lockfile
pnpm build
```

将 `apps/reader/out/` 中的全部内容上传到静态网站根目录即可。可选宣传网站的产物是 `apps/website/out/`，请独立部署。

默认首页为 `index.html`，线上使用 HTTPS。完整的对象存储、缓存和 CORS 配置参见 [部署指南](DEPLOYMENT.md)。

### Docker

你可以使用 docker-compose：

```sh
docker compose up -d
```

或者手动构建镜像并运行：

```sh
docker build -t flow .
docker run -p 3000:80 flow
```

## 贡献

有多种方式可以参与本项目，例如：

- [提交 Bug 和功能请求](https://github.com/pacexy/flow/issues/new)，并帮助我们验证
- [提交 Pull Request](https://github.com/pacexy/flow/pulls)

## 致谢

- [Epub.js](https://github.com/futurepress/epub.js/)
- [React](https://github.com/facebook/react)
- [Next.js](https://nextjs.org/)
- [TypeScript](https://www.typescriptlang.org)
- [Vercel](https://vercel.com)
- [Turborepo](https://turbo.build/repo)
