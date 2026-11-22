---
description: "把 Web GUI 绑定到本机的具体局域网地址，并让浏览器在局域网明文 HTTP 下正常工作。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-lan-access

[English](README.md) | 中文

## 概述

让 Web GUI 监听本机的局域网地址而不是回环地址。安装步骤一次性确定 profile 的绑定地址；插件层再注入局域网明文 HTTP 源所需的两行内容：`crypto.randomUUID` 兜底实现，以及 820px 以下的紧凑排版。用 `dsh plugin --profile web add @deepseek-ai/dsh-lan-access` 安装。它是实验功能，会把 GUI 开放到局域网：只在可信网络中使用，网络不完全可信时配合 `@deepseek-ai/dsh-login`。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [开发备注](#dev-note)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

把插件装进 profile：

```sh
pnpm dsh plugin --profile web add @deepseek-ai/dsh-lan-access
```

安装步骤随 `dsh plugin add` 一起执行（手工安装后也可以调用 `@deepseek-ai/dsh-lan-access/install` 的 `install`）：读取 profile 的 `cordis.patch.yml`，把 `webserver` 行的 `host` 换成你指定的地址；没有指定时写 `127.0.0.1`——profile 会在机器之间复制，因此该步骤不会记录写它的那台机器恰好持有的网卡地址。profile 里已经写了具体地址时保留该地址；指定的地址若在本机不存在则会被拒绝。文件其余内容（包括 `!!js` 表达式）保持不变。需要局域网地址时，直接修改 profile 补丁里的 `host` 值，安装步骤会保留它。

profile 被复制到网卡地址不同的另一台机器时绑定会失败，此时服务端会报告该地址、错误码，以及本机没有任何网卡持有该地址。

随后启动应用，并从网络中的另一台机器打开打印出的 URL：

```sh
pnpm dsh web --no-open
```

启动参数优先：`--host` 只对该次运行生效。要长期改用别的地址，直接编辑 profile 补丁里的 `host`。

<a id="what-you-get"></a>
### 得到什么

- Web 服务绑定本机的一张网卡地址，`dsh web` 打印出该地址的 URL。
- 在该局域网源下，借助兜底实现，GUI 自身的 RPC 正常工作。
- 手机与窄窗口获得紧凑排版。

-----

<a id="understand-the-implementation"></a>
## 理解实现

[`cordis.patch.yml`](cordis.patch.yml) 插入一行 `lan-access`，它向 `webserver/index-inject` 贡献两行：基于 `crypto.getRandomValues`（非安全上下文同样可用）的 `crypto.randomUUID` 内联兜底脚本，以及紧凑样式表。该行在运行时从不改动绑定地址；[`src/install.ts`](src/install.ts) 在启动前确定地址（`pickLanAddress` 依次偏好非虚拟网卡的私有 IPv4、公网 IPv4、IPv6），并写入 profile 自己的补丁，此后它就是普通配置。

紧凑样式表移植自 hchao3335-maker/dsh-lan-gate（MIT 许可），去掉了它的设备标记代理：宽度媒体查询是它唯一的条件。

-----


<a id="dev-note"></a>
### 开发备注

安装步骤在 `src/install.ts`，以 `./install` 导出；`dsh plugin add` 以 profile 补丁路径调用它，并在 profile 已声明地址时一并传入。运行时部分（`src/index.ts`）只贡献页面注入行。安装地址的规则放在这里而不是插件管理器里，因此管理器不需要依赖本包。

<a id="model-experience"></a>
## 模型体验

### 局域网页面注入

#### 模型看到什么

两行固定的浏览器侧内容进入每个被服务的页面，从不进入模型请求：一行 `crypto.randomUUID` 兜底脚本和一段 `@media (max-width: 820px)` 样式，另有可选的 `titleSuffix` 标题脚本。插件不注册工具、提示词段落或会话事件，模型之后读到的页面文本保持不变。

#### Token 影响

不占用模型输入 token。绑定地址属于服务端配置，不进入请求。

#### KV Cache 影响

无影响：没有任何消息携带这些行，缓存的提示词前缀不受影响。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 不做 TLS。聊天应用的入口按钮会打开它自己的 HTTPS 端口以使用摄像头与麦克风；其他需要安全上下文的浏览器能力在明文 HTTP 下仍不可用。
- 每个 profile 一个地址。多网卡机器只在安装选中的那张网卡上提供服务；可在 profile 补丁中修改，或传 `--host`。
- 地址不会自动重新解析：DHCP 地址变化后需要再执行一次安装步骤（或编辑补丁）。
- 把本 bundle 加入一个自身 `cordis.patch.yml` 里没有 `webserver` 行的 profile（即全新 profile）时没有可绑定的目标：安装步骤会报告这一点并保持文件不变，因为 bundle 自己的层已经给出了要绑定的地址。
