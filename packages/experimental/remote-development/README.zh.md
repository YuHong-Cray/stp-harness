---
description: "在 SSH 主机上选择工作区，让智能体用同样的工具在其中工作：文件、shell 与进程都路由到远端机器执行。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-remote-development

[English](README.md) | 中文

## 概述

让 agent 在 SSH 主机上的远程工作区里工作，使用的仍是本地那套工具。把远程目录选为会话工作区后，插件把文件系统、子进程、bash 三个 provider 换成路由版本，把本地工具调用翻译成经 SSH 的远程执行；既不新增面向模型的工具，也不引入第三方 UI 插件。它为 Web GUI 贡献一个设置分区和一个工作区目录对话框。用 `dsh plugin --profile web add @deepseek-ai/dsh-remote-development` 安装；远程主机需要 POSIX shell，搜索还需要 `rg`。

<a id="highlights"></a>
## 核心特性

- **同构工具集。** 远程工作区不增加任何工具调用：agent 的工具集与本地工作区完全一致，由插件在底层把调用翻译为远程执行。
- **远程零依赖。** 远程机器不需要任何额外的服务端，一条 SSH 连接即可使用。
- **Web GUI 集成。** 连接管理覆盖密码 / 私钥 / SSH agent、跳板机、主机密钥 TOFU 与连接测试；支持为不同远程工作区设置自定义颜色标记。

## 目录

- [核心特性](#highlights)
- [安装](#install)
- [兼容性](#compatibility)
- [使用](#usage)
- [理解设计](#understand-the-design)
- [配置](#configuration)
- [开发说明](#dev-note)
  - [开发备注](#dev-note-1)
  - [第三方代码](#third-party-code)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

-----

<a id="install"></a>
## 安装

在本仓库把插件装进 Web profile：

```sh
pnpm dsh plugin --profile web add ./packages/experimental/remote-development
```

dsh 安装包随附此层但默认关闭；也可以在 Web 侧栏的插件页开启同一层。该层会停用基础层的本地文件系统、子进程与 shell 提供方（`fs-sandbox`、`subprocess`、`bash-sandbox`、`pwsh-sandbox`），让本插件的路由提供方成为这些服务的唯一提供方；`tool-bash` 被强制启用，按会话的工具可见性负责隐藏该会话工作区不应使用的 shell。删除该层：`dsh plugin --profile web remove @deepseek-ai/dsh-remote-development`。

宿主半边内联了 `ssh2` 及其纯 JS 依赖；它们的许可声明见 `THIRD-PARTY-NOTICES.md`。

<a id="compatibility"></a>
## 兼容性

本包对它所扩展的 harness 包声明 `peerDependencies: >=0.2.1-alpha.1 <0.3.0`：它移植自独立插件的 `v0.3.0` 代，对应 dsh 0.2.1-alpha.1 及更高版本的 `resolve()`/`execute()` shell seam 与活配置访问器。更旧的宿主会在执行器构造处失败（`pwsh-local: timeoutMs must be a positive finite number`）；宿主发布新一代 alpha 时需要同步更新 peer 范围，因为 semver 的 prerelease 规则不会自动放行新的 alpha。

<a id="usage"></a>
## 使用

只需三步：

1. **添加机器。** 在 Web GUI 的 **dsh-remote-development** 设置分区填入 host、port、用户名，选择密码 / 私钥 / SSH agent 认证（可选跳板机），点击测试连接。
2. **选择远程目录。** 在工作区目录流（hero 的「选择目录」对话框或侧边栏工作区选择器）打开**远程**页签，浏览机器目录，把某个远程目录设为会话工作区。
3. **照常工作。** 到此为止。文件工具、shell、bash、搜索仍以同样的调用方式执行，只是落在远程机器上；模型的工作目录就是远程路径，不需要任何额外说明，也不会多出任何新工具。所选目录之外的路径保持本地行为，既有会话不受影响。

其底层机制：设置远程工作区会在 `$DSH_HOME/remote-workspaces/<host>-<user>-<port>/<basename>` 下创建一个**锚点**——一个真实本地目录，元数据记录远程坐标。不存在「当前机器」或默认目标，锚点独自决定其会话工具的执行位置。若该机器随后被删除，工作区上的操作会以明确的「机器已失配（no longer configured）」错误失败，而不是悄悄换到别的机器执行——重新添加机器即可恢复，或删除该工作区目录。

-----

<a id="understand-the-design"></a>
## 理解设计

三个路由 provider 替换同一服务的基座行，所有本地工具继续可用，只有传输层改变：

- `RoutingFileSystem`（替换沙箱文件系统）——路径解析到远程根的读写、编辑、列目录经 SFTP 完成；其余调用经 `super()` 委托本地基座。
- `RoutingSubprocessRuntime`（替换本地子进程运行时）——以锚点为 cwd 的 spawn 在远程主机上经 SSH exec 通道执行；搜索工具使用的打包 ripgrep 会被改写为远程 `rg` 二进制。路由只看工作目录，所有宿主平台行为一致。
- `RoutingBashExecutor` / `RoutingPwshExecutor`（替换沙箱 bash/pwsh 执行器）——工作目录在锚点下的命令经远程 `bash -c` 执行；后台进程通过进程组 kill 协议拿到真实远程 PID。宿主平台决定挂载哪个执行器——只有**本地回退**与平台相关（POSIX 用本地 bash，Windows 用本地 pwsh）；远程方言始终由远程主机的 POSIX shell 决定。
- **按 agent 的工具可见性。** patch 同时挂载两套 shell 工具栈，并按会话安装作用域限制，隐藏该会话工作区不应使用的方言：远程会话只见 `bash` 工具（不见 `pwsh`），Windows 本机会话只见 `pwsh`（不见插件补入的 `bash`）。POSIX 本机会话两个世界都用 `bash`，与基础组合一致。远程会话还会自行声明展示模式（`native`）：`run_code` 需要在会话目录所属机器上启动 Node 进程并与它建立控制管道，锚点会话两者都没有，因此在 PTC 模式部署下模型否则只会拿到一个必然失败的工具。
- **每机器一条共享 SFTP 会话。** SFTP 协议在单一子系统通道上多路复用所有请求，全部文件操作共享一条会话，而不是每次调用开一条（并泄漏）通道——服务器对单连接的会话数有上限，耗尽后所有打开请求都以通道失败告终。
- **远程工作区在文件树中有标记。** client 会为远程工作区重新着色文件夹图标：host 将每个锚点与其机器的标记颜色（`Machine` 字段，可在设置中编辑）联接，client 把这份清单转成文件树 `data-files-*` 钩子上的属性选择器并以样式表注入。每台机器一个颜色；留空则回退到主题强调色。侧边栏的工作区行没有数据钩子，其规则经行内 `aria-label`（`:has()`）命中，匹配锚点工作区采用目录基名得到的标题。两台机器挂载同一个远程目录时会得到同样的标题，同一条行规则就会把两行都涂成最后一台机器的颜色；因此 host 会为这类锚点定出一个唯一标题（追加机器名，如 `myapp (build-box)`；两台机器同名时退回到远程路径哈希），client 再把工作区改名为该标题。操作者自己改过的标题不会被覆盖；若标题仍然歧义，则该行规则完全不生成，这些行保持主题默认色而不是错色。
- **远程工作区显示远程路径。** shell 展示工作区目录的位置——文件树的根头部与工作区列表的 hover 卡片——显示的是会话工作目录，而远程工作区的会话工作目录是插件的本地锚点目录。client 维护一张别名表（锚点目录 → 远程路径，与标记颜色共用同一份 `/status` 联接），经 mutation observer 把这些展示文本改写为远程路径，只修改既有文本节点的值，React 的协调器因此保留它拥有的每个元素。底层的 `data-files-*` 坐标保持本地：文件树仍按它们导航。

**模型看不到锚点句柄。** harness 的系统提示会报告会话工作目录；远程会话下插件按 agent 覆盖该变量为远程路径，模型可见的 `cwd` 即命令真正运行的目录。作为兜底，命令文本中的锚点目录写法（绝对路径、`~`、`$HOME`、`${HOME}`）会在执行前改写为远程路径——仅限同机锚点，stdin 保持原样。本地会话不受影响。

远程变更策略与本地沙箱一致：read-only 模式拒绝远程写入；workspace-write 仅允许写远程工作区根与远程 `/tmp`。远程写入按文件串行化、原子发布（临时文件 + rename），并对过期版本与歧义编辑返回与本地文件系统相同的错误码。

主机密钥采用 TOFU（默认 `accept-new`）：首次见到的密钥被记录，变更的密钥以中间人原因拒绝；每台机器可选 `verify`/`off` 模式。

-----

<a id="configuration"></a>
## 配置

机器在设置分区中管理；插件自身通过 cordis.yml 接受配置默认值（均可选）：

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| `commandTimeoutMs` | 20000 | 单命令超时；SIGTERM 宽限后关闭通道。 |
| `connectTimeoutMs` | 15000 | SSH 连接建立超时。 |
| `maxOutputChars` | 200000 | 超出后命令输出保留头尾。 |
| `maxFileBytes` | 52428800 | SFTP 单次读写的最大文件体积。 |
| `hostKeyMode` | `accept-new` | `accept-new`、`verify` 或 `off`。 |
| `remoteRipgrep` | `rg` | 打包 ripgrep 改写到的远程二进制。 |
| `anchorRoot` | `$DSH_HOME/remote-workspaces` | 锚点目录的根目录。 |
| `auditLog` | 关闭 | 远程执行的追加式 JSONL 审计。 |

-----

<a id="dev-note"></a>
## 开发说明

本包属于本仓库的 pnpm workspace。宿主半边是自包含的 ESM Node 库：`@deepseek-ai/*` 导入保持外部（由 profile 解析），`ssh2` 及其纯 JS 依赖内联，因此安装本包的 profile 不需要构建步骤，也不需要为安装脚本授权。客户端半边是 loader 产物：通过 `window.__ModuleLoader__.load` 注册的 classic-script CommonJS 工厂，模块表条目（React、UI primitives）保持外部。宿主半边为 Host face 下的 TypeScript，客户端半边为 Client face 下的 TypeScript，因此本包保留一棵 `src/` 与两个编译程序，符合仓库的包布局要求。

`ssh2` 是开发依赖（构建输入），构建后的宿主半边自带它。请在仓库内升级，而不是在消费方 profile 中。

<a id="dev-note-1"></a>
### 开发备注

本包属于本仓库的 pnpm workspace。`ssh2` 是开发依赖（构建输入），构建后的宿主部分自带它，请在仓库内升级而不是在消费方 profile 中。宿主部分是自包含的 ESM Node 库：`@deepseek-ai/*` 导入保持外部（由 profile 解析），`ssh2` 及其纯 JS 依赖打包在内，因此安装本包的 profile 无需构建步骤，也无需为安装脚本授权。客户端部分是加载器产物：通过 `window.__ModuleLoader__.load` 注册的经典脚本 CommonJS 工厂，模块表条目（React、UI primitives）保持外部。

<a id="third-party-code"></a>
### 第三方代码

`lib/index.js` 内含 `ssh2`（MIT）、`asn1`（MIT）、`safer-buffer`（MIT）、`tweetnacl`（Unlicense）、`bcrypt-pbkdf`（BSD-3-Clause）的打包副本，许可证全文见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

打包把安全更新的责任移到了本仓库：`ssh2` 的安全公告不再经用户自己的 `pnpm update` 到达他们。修补方式是 `pnpm update ssh2 && pnpm run build`，然后把结果提交到这里。

-----


<a id="model-experience"></a>
## 模型体验

### 路由的工作区工具

#### 模型看到什么

不新增工具，也不新增提示词段落：插件替换 `ctx.fs`、`ctx.subprocess` 与 `ctx.shell` 背后的 provider，已有的 `fs` 与 `bash` 调用、它们的 schema 与结果格式保持不变，只是每个路径都落在远程主机上。远程工作区表现为 `anchorRoot` 下的锚点目录；不支持的远程主机会以该工具的 executor 错误报出。

#### Token 影响

每次调用不增加 token。远程输出遵循与本地 executor 相同的工具结果上限（由 `maxOutputChars` 约束），超过 `maxFileBytes` 的读取直接以 provider 的拒绝文本返回，而不是截断。

#### KV Cache 影响

无影响：插件不贡献提示词内容，也不改变任何消息。先在本地开始的会话，在工作区切换到远程主机后，其缓存前缀保持不变。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **Windows 远程机延期支持。** 远程机器必须运行 POSIX shell；`uname` 探测会以明确错误拒绝 Windows 目标。适配预留到后续阶段。
- **Windows 本机支持远程 shell 路由。** Windows 宿主挂载基于 pwsh 的路由执行器：本地工作目录保持沙箱 pwsh 执行器，锚点工作目录跨到远程主机的 bash。模型在远程会话看到 `bash` 工具，本地会话看到 `pwsh` 工具。
- **不支持持久终端会话。** 终端工具会返回明确的"not supported by dsh-remote-development"错误，而不是让 agent 自行尝试；远程命令请使用 bash 工具。持久 shell 工具仍仅限本地：指向远程工作区的持久工具会以同样错误拒绝。
- **PTC 模式下远程会话按 native 呈现。** `run_code` 在会话目录所属机器上执行程序，并需要与它之间的控制管道；锚点会话两者都没有（路由 subprocess provider 不提供 control 管道），因此 `mode: ptc` 部署否则只会给出一个必然失败的工具。插件因此让远程会话按 native 呈现，文件与 shell 工具保持可直接调用。若某个 agent preset 已为该作用域声明了展示模式则无法覆盖——此时改为以明确的模型可见理由拒绝 `run_code`。真正的远程程序执行器（远端 Node 加跨 SSH 的控制通道）留待后续，代价是放弃本插件「零远端依赖」的特性。
- **远程会话不支持 `@` 文件引用。** 远程会话中输入 `@` 会给出单条明确的"暂不支持"候选，而不是静默失败；引用源接口已预留到后续阶段。
- **没有镜像或同步层。** 锚点目录只保存元数据，不保存文件副本；每次读写都经 SSH，受 `maxFileBytes` 限制。
- **文件树标记依赖 in-box 的 `data-files-*` 钩子。** 着色目标是文件树的数据属性，它们不是声明过的公开契约；dsh 若重命名这些属性，着色会静默消失（纯展示层，不影响其他功能）。工作区行的标记还依赖工作区标题匹配：重命名工作区、或 dsh 更改侧边栏 `aria-label` 文案，会让行标记失效（文件树标记不受影响）。
- **路径别名依赖展示结构。** 远程路径改写针对树根头部的 span 形状与 hover 卡片的 portal 形状，两者都未声明；dsh 若更改任一形状，本地锚点路径会静默恢复显示（纯展示层——导航、寻址与复制操作不受影响，仍使用真实的本地目录）。
- **SSH 走纯 JS 而非原生加密。** 打包的 `ssh2` 不会加载可选原生加速件，大文件 SFTP 传输的吞吐低于原生构建版本。
- **搜索依赖远程 ripgrep。** 远程机器上必须存在 `rg` 二进制（可用 `remoteRipgrep` 配置）；否则搜索工具在远程路径上失败。
- **不发布 npm。** 从 GitHub 或本地检出安装，见[安装](#install)。
- **本源码树不含单元测试。** 插件的路由 provider 通过启动 profile 来验证；包内测试套件延后。
- **内建目录选择流是被覆盖而非替换。** 两个目录流注册以不同优先级共存（本插件使用 -1，最低者优先渲染）；卸载本插件后槽位交还给内建选择器。
- **「本机」页签跟随宿主组合的 picker 能力。** 宿主在启动时解析一次目录选择器后端：WSL 缺少 zenity/kdialog、经 SSH 启动、绑定非回环地址或无显示会话的 Linux 都会组合出 `browse` 后端（只有 `list`/`createDirectory` 原语，没有 OS 选择器）。插件的「本机」页签据此分流——`native` 打开 OS 选择器，`browse` 改用宿主的网页目录浏览器；在此之前的版本「本机」页签硬编码 `pick`，在这类启动下会以 `directory-picker/unavailable` 失败。
- **删除机器后其工作区被有意搁置。** 锚点在机器删除后仍然存在，所有工具面对它都会以同样的「机器已失配」错误拒绝（fs、bash、subprocess，提示词的 `cwd` 变量回退为本地句柄），而不是换一台机器或在本机执行。

-----

<a id="开发说明"></a>
