---
description: "把 Web GUI 绑定到本机的具体局域网地址，并让浏览器在局域网明文 HTTP 下正常工作。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-lan-access

[English](README.md) | 中文

## 概述

让 Web GUI 监听本机的局域网地址而不是回环地址。绑定地址由安装步骤写进 profile 自己的补丁，因为写在 bundle 层里的地址会比写它的那台机器活得更久；插件层再注入局域网明文 HTTP 源所需的两行内容：`crypto.randomUUID` 兜底实现，以及 820px 以下的紧凑排版。用 `dsh plugin --profile web add @deepseek-ai/dsh-lan-access` 安装，或在「设置 → 插件」中打开局域网访问。它是实验功能，会把 GUI 开放到局域网：只在可信网络中使用，网络不完全可信时配合 `@deepseek-ai/dsh-login`。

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

安装步骤随 `dsh plugin add` 一起执行，在「插件」页打开该 bundle 时执行，也可以在手工安装后调用 `@deepseek-ai/dsh-lan-access/install` 的 `install`。它读取 profile 的 `cordis.patch.yml`，在没有 `webserver` 行时追加一行，写入本机的地址：

- `pickLanAddress` 选出的地址——优先非虚拟网卡的私有 IPv4，其次公网 IPv4，再次 IPv6；只有没有任何可用网卡时才写 `127.0.0.1`；
- `--host` 对单次运行仍然优先：该行把地址写成 `ctx.webStartup.host` 的兜底值；
- `fallbackToLoopback: true`，这样之后本机不再持有该地址时，服务端会带警告改绑 `127.0.0.1`，而不是启动失败；
- Web bundle 的端口、TLS 和压缩设置——补丁行在声明 host 的同时会替换整段 config。

安装步骤已写过的行保持不动，因此重复打开不会改动文件。你自己写的 `webserver` 行保留其地址与其他键；安装步骤会把该地址写成同样的、尊重 `--host` 的形式，并在你尚未选择时补上回环兜底。该行的 host 仍是普通配置：改成固定地址即可长期使用；关闭该 bundle 会删除安装步骤写的行，让 profile 回到 Web bundle 自己的绑定。

启用或停用该 bundle 会改动监听地址，从而断开「插件」页正在使用的连接。因此管理器只保存改动并报告需要重启；重启 `dsh web` 后就会监听新地址。

随后从网络中的另一台机器打开打印出的 URL：

```sh
pnpm dsh web --no-open
```

<a id="what-you-get"></a>
### 得到什么

- Web 服务绑定本机的一张网卡地址，`dsh web` 打印出该地址的 URL。
- 在该局域网源下，借助兜底实现，GUI 自身的 RPC 正常工作。
- 手机与窄窗口获得紧凑排版。

-----

<a id="understand-the-implementation"></a>
## 理解实现

[`cordis.patch.yml`](cordis.patch.yml) 只插入一行 `lan-access`，它向 `webserver/index-inject` 贡献两行：基于 `crypto.getRandomValues`（非安全上下文同样可用）的 `crypto.randomUUID` 内联兜底脚本，以及紧凑样式表。插件层完全不声明绑定地址；[`src/install.ts`](src/install.ts) 在写 profile 的 `webserver` 行之前确定本机地址，其 `uninstall` 只删除安装步骤自己写的行。即使 profile 里写着一个本机不存在的地址，该行启用的 `fallbackToLoopback` 也能让 Web 服务正常启动。

紧凑样式表移植自 hchao3335-maker/dsh-lan-gate（MIT 许可），去掉了它的设备标记代理：宽度媒体查询是它唯一的条件。

-----


<a id="dev-note"></a>
### 开发备注

安装与删除步骤在 `src/install.ts`，以 `./install` 导出；插件管理器在 `dsh plugin add` 与打开开关时调用 `install`，在关闭开关时调用 `uninstall`。运行时部分（`src/index.ts`）只贡献页面注入行。地址规则放在这里而不是插件管理器里，因此管理器不需要依赖本包。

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

- 不自带 TLS。聊天应用的入口按钮会打开它自己的 HTTPS 端口以使用摄像头与麦克风；其他需要安全上下文的浏览器能力在明文 HTTP 下仍不可用，除非 profile 配置了 `webserver.tls`。
- 每个 profile 一个地址。多网卡机器只在安装选中的那张网卡上提供服务；可在 profile 补丁中修改，或传 `--host`。
- 不会自动重新探测。DHCP 地址变化后由 `fallbackToLoopback` 在回环上继续服务；要监听新的局域网地址，需再执行一次安装步骤（或编辑 `host`）。
- 若 `webserver` 行的 `host` 是你自己写的 `!!js` 表达式，安装步骤无法读取其地址，因此会保持原样；关闭该 bundle 也不会删除该行，需要你自行移除或改指向。
- 未先关闭该 bundle 就删除包，会留下安装步骤写的行；请先关闭，或自行删除该行。
