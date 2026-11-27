---
description: "把 T-to-T（聊聊）即时通讯作为 bundle 提供：插件启动聊天服务器、经同源代理在 Web GUI 注入入口按钮，并提供一个管理服务器与用户的模型工具。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-ttot-chat

[English](README.md) | 中文

## 概述

把 T-to-T（聊聊）作为 Web GUI 的一项功能提供：一个悬浮入口按钮打开私聊、群聊、好友、朋友圈与 WebRTC 通话信令，由插件托管的聊天服务器提供。两行：`ttot` 注册模型工具，负责启停并操作该服务器（账号、好友、消息、通用 HTTP 与 WebSocket 调用）；`ttot-ui` 注入入口按钮，并把聊天代理到 GUI 自身的源上。该工具读取 dsh-login 用户库（默认是内置的本地存储；当 `$DSH_HOME/dsh-login.json` 配置了共享 MySQL 表时则使用该表），并把已批准的 dsh 用户镜像成同名聊天账号。聊天服务器在 harness 进程之外使用自己的数据库。实验功能。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [开发备注](#dev-note)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

```sh
pnpm dsh plugin --profile web add @deepseek-ai/dsh-ttot-chat
pnpm dsh web --no-open
```

首次启动会把聊天服务器复制到 `$DSH_HOME/ttot-chat`，在其中安装 `express`、`multer` 与 `ws`，然后启动。Web GUI 中的 💬 按钮打开聊天。使用聊天的人用手机号注册（开发模式下服务器会打印或返回短信验证码），或让智能体为其创建一个 dsh-login 账号。当操作者在 GUI 中已登录 dsh-login 门禁时，打开聊天会单点登录：`ttot-ui` 从门禁会话签发一个短时效票据，聊天服务器将其兑换为聊天 token，这样 dsh-login 用户无需单独的聊天注册或密码即可进入。

<a id="the-ttot-tool"></a>
### `ttot` 工具

动作：`status`、`start`、`stop`；`users`、`dsh-add`、`dsh-sync`；`register`、`login`；`add-friend`、`approve-friend`、`send-message`、`read-messages`；`ws-send`、`api`。

-----

<a id="understand-the-implementation"></a>
## 理解实现

[`cordis.patch.yml`](cordis.patch.yml) 插入 `ttot`（依赖 `tools`）与 `ttot-ui`（依赖 `webServer`）。[`src/index.js`](src/index.js) 注册工具、在包内服务器副本变化时把 [`app/`](app) 复制到部署目录，并用 pidfile 与端口探测管理进程（[`src/server-manager.js`](src/server-manager.js)）。[`src/ui.js`](src/ui.js) 通过 `webserver/index-inject` 注入入口脚本，并在 `/ttot` 下代理聊天；[`src/dsh-users.js`](src/dsh-users.js) 读写 dsh-login 账号库——默认是内置的 SQLite 文件，当 `$DSH_HOME/dsh-login.json` 配置了共享 MySQL 表时则读写该表。单点登录：[`src/sso.js`](src/sso.js) 共享一个 HMAC 密钥，`ttot-ui` 在 `/ttot/sso` 把门禁会话解析为短时效票据，`app/server.js` 的 `/api/sso` 再将其兑换并自动创建聊天账号；这样门禁 cookie 永远不会发送到聊天服务器自身的源。

聊天服务器把 SQLite 数据库写在部署目录下，并把聊天会话保存在该目录的 `.ttot-sessions.json`。

-----


<a id="dev-note"></a>
### 开发备注

两行都加载本包 `src/` 下手工编写的 JavaScript：`ttot` 行为 `src/index.js`，UI 行为 `src/ui.js`，与仓库测试复制的字节一致。`src/index.ts` 只包含各行的类型与配置，因此本包构建出的 `lib/index.js` 为空模块，并发布其类型声明。`app/` 下的聊天服务器在首次使用时被复制到部署目录，而不是从包目录导入。

<a id="model-experience"></a>
## 模型体验

### `ttot` 聊天工具

#### 模型看到什么

`action` 选择 `status`、`start`、`stop`、`users`、`dsh-add`、`dsh-sync`、`register`、`login`、`add-friend`、`approve-friend`、`send-message`、`read-messages`、`ws-send`、`api`；其余属性携带该动作的数据，例如 `username` 与 `password`，或 `to` 与 `text`。聊天界面、入口按钮与被代理的聊天只在浏览器中，从不进入请求。

##### 描述

```markdown
T-to-T (聊聊) instant-messaging app: manage the bundled chat server and operate it.
```

#### Token 影响

该行挂载期间，schema 与描述属于每次请求；profile 补丁会无条件挂载它。每次调用返回一段简短文本：动作摘要，读取类动作附带 JSON 数据。消息体受工具自身输入上限约束，聊天服务器不做裁剪。

#### KV Cache 影响

每次调用均无影响：该工具不贡献消息，也不贡献提示词段落，缓存前缀在多次调用之间保持。改变的是 schema 文本，且只改变一次：挂载该行后的首个请求渲染它，之后的请求复用该前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 聊天服务器运行在 harness 之外的独立端口；首次启动需要联网安装依赖。
- 摄像头与麦克风需要访问服务器的 HTTPS 端口及其自签名证书。
- 镜像生成的聊天账号带有一个由工具报告的口令；用户应在聊天界面中修改。
- 没有 dsh-login 账号库时（既无 `$DSH_HOME/dsh-login.json`，也无 `/root/.dsh/dsh-login.json`），`users`、`dsh-add`、`dsh-sync` 会报告没有账号库。
