# WeChat Published Articles

<div align="center">

**登录公众号后台，把「发表记录」增量同步到你自己的 GitHub 仓库（BYOK）**

[![Chrome MV3](https://img.shields.io/badge/Chrome-MV3-4285F4?logo=googlechrome&logoColor=white)](https://developer.chrome.com/docs/extensions/mv3/)
[![WXT](https://img.shields.io/badge/WXT-0.21-blue)](https://wxt.dev/)
[![Release](https://img.shields.io/github/v/release/shalom-lab/wechat-published-article)](https://github.com/shalom-lab/wechat-published-article/releases/latest)
[![License](https://img.shields.io/badge/license-ISC-green.svg)](package.json)

</div>

## ✨ 功能特性

- **增量同步**：从新到旧抓取，遇到整页已知文章时停止，仍检查该页的标题、删除和私密状态等变化
- **全量刷新**：重新扫描全部页面并合并到已有目录。较早文章被修改时请用此模式
- **账号防串台**：同步前先请求设置页，读取 **公众号ID** + **名称**；目录只用 ID（如 `epi-stats`），中文名称不入路径
- **BYOK**：侧栏填写自己的 `owner/repo` 与 GitHub PAT，密钥留在本机插件存储
- **每账号独立目录**：`accounts/<公众号ID>/catalog.json|csv` + `meta.json`，根目录 `index.json` 索引
- **内容形态**：同步写入 `item_show_type`（图文 / 贴图 / 视频 / 音频 / 短文本等）及封面、摘要

## 🚀 快速开始

### 从 Release 安装（推荐）

1. 打开 [Releases](https://github.com/shalom-lab/wechat-published-article/releases/latest)，下载 `wechat-published-article-*-chrome.zip`
2. 解压到任意目录
3. `chrome://extensions` → 开发者模式 → **加载已解压的扩展** → 选解压后的文件夹
4. 侧栏「设置」填写 GitHub 仓库与 Token → 登录 [公众号后台](https://mp.weixin.qq.com) → 「增量同步」

快捷键默认 **Alt+Shift+U**。已配置仓库时，侧栏会在打开或切换公众号后台时读取账号名称与 ID，开始同步前再次核对。显示的同步时间为本机任务完成时间。文章在列表中的位置变化不计入更新数量。

日志默认折叠，失败时自动展开。同步中可以关闭侧栏，重新打开后可查看任务进度和结果。“清空记录”清除本机的日志、统计和文件链接。“清除本机配置”移除仓库地址和访问令牌。这两项操作都不会删除仓库文件。

### 本地构建

```bash
npm install
npm run build        # 产出 .output/chrome-mv3
npm run zip          # 产出 .output/wechat-published-article-<ver>-chrome.zip
```

开发热重载：**npm run dev**。

## 侧栏回归测试

先运行 **npm test** 和 **npm run zip**。本地安装 Playwright 和 Chromium 后运行 **node tests/sidepanel.mjs**，也可以通过 PLAYWRIGHT_PATH 和 CHROMIUM_PATH 指定模块及浏览器可执行文件位置。测试会在隔离环境解压 ZIP，使用模拟微信和 GitHub 接口，截图写入 .output/preview/。

## 📖 账号标识

同步**开始前**会用当前后台 `token` 请求：

`https://mp.weixin.qq.com/cgi-bin/settingpage?t=setting/index&action=index&…`

从页面解析：

| 字段 | 来源 | 用途 |
|------|------|------|
| 公众号ID | `.js_setting_alias`（如 `epi-stats`） | **仓库子目录名** / 防串台主键 |
| 名称 | 设置项「名称」（如 `R语言与可视化`） | 仅写入 meta / 展示，**不做目录名** |
| 原始 ID | 气泡文案 `gh_…` | 可选元数据 |

若设置页解析失败或 ID 非法，同步直接中止，避免写错账号目录。

## 同步与冲突

在已登录的公众号后台直接同步，保留当前页面。每次先核对账号和 GitHub 默认分支。最近一次读取的目录只在浏览器会话内缓存，文件版本变化时重新下载。

目录无变化时不写入，时间戳和抓取摘要保留上次内容变更的记录。CSV、元信息或索引有缺漏时单独修复。通过 GitHub GraphQL 一次提交变动文件，空仓库首次使用时额外初始化索引。同步过程中分支被更新会停止提交，重新同步即可。需要令牌可以读取仓库和写入内容。

## 🗂 仓库目录

```text
index.json
accounts/epi-stats/
  meta.json       # 账号元信息 + 上次抓取摘要
  catalog.json    # 合并后的文章目录
  catalog.csv     # 同内容 CSV，便于表格查看
```

切换公众号后重新同步，会落到对应 `accounts/<公众号ID>/`，不会互相覆盖。

## 🔑 BYOK

| Key | 含义 |
|-----|------|
| `gh-wpa-repo` | `owner/name` |
| `gh-wpa-token` | 具备该仓库写权限的 GitHub PAT |

在侧栏「设置」填写；写入**本插件**源下的 `localStorage`（`chrome-extension://…`，不是微信网页）。保存时测连，通过才落盘；因后台 Service Worker 无 `localStorage`，会镜像到 `browser.storage.local` 供同步读取。

## 🏗 架构

| Entrypoint | 作用 |
|------------|------|
| `entrypoints/sidepanel` | 侧栏：同步 + 设置（同页切换） |
| `entrypoints/background` | 快捷键、同步编排 |
| `utils/scrape.ts` | 设置页识别账号 + 发表记录抓取 |
| `utils/merge.ts` | 目录合并与防串台校验 |
| `utils/github.ts` | 默认分支快照、目录缓存与批量提交 |
| `utils/byok.ts` | 密钥读写 |

## 🧾 内容形态（`item_show_type`）

| 值 | `content_type_label` |
|----|----------------------|
| `0` | 图文 |
| `5` | 视频 |
| `7` | 音频 |
| `8` | 贴图 |
| `10` | 短文本 |
| `11` | 转载 |
| 其他 | `类型N` |

另同步 `cover` / `digest` / `author`。旧目录需对该账号做一次**全量刷新**才会补齐历史条目。

## ⚠️ 注意

- 需在**已登录**的公众号后台标签页环境下使用；未登录或 token 失效会失败
- 抓取依赖后台「发表记录」页面数据，不走公众平台开放 API 的 `access_token`
- 请勿把 PAT 提交进仓库；`.output/` / `node_modules/` 已在 `.gitignore`

## 🛠 脚本

| 命令 | 说明 |
|------|------|
| `npm test` | 离线同步与分页测试（Node.js 22.13+） |
| `npm run dev` | WXT 开发模式 |
| `npm run build` | 生产构建 → `.output/chrome-mv3` |
| `npm run zip` | 打包 zip |

## 📦 发版（CI/CD）

推送符合 `v*` 的 tag 即触发 [Release workflow](.github/workflows/release.yml)：安装依赖 → 按 tag 同步版本 → `npm run zip` → 创建 GitHub Release 并挂上 zip。

```bash
# 例：发 v1.0.0
git tag v1.0.0
git push origin v1.0.0
```

也可在 Actions 里用 `workflow_dispatch` 指定已有 tag 补发。

---

<div align="center">

**如果这个项目对您有帮助，请给个 ⭐ Star！**

Made with ❤️ for 公众号运营者

</div>
