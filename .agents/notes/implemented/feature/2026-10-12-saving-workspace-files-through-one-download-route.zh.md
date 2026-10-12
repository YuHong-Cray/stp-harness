# Agent Note：通过一条下载路由保存工作区文件

状态：implemented

[English](2026-10-12-saving-workspace-files-through-one-download-route.md) | 中文

## 问题

右侧边栏的“文件”标签展示会话的工作区树，而它提供的一切都只是读取：分页的列表、文本预览、给编辑器用的字节区间。这个标签里没有任何东西能把一个文件从 Host 取出来，所以想要把构建产物、日志或整个文件夹放到自己机器上的人，只能重新抄一遍或者去命令行里想办法。

Remote 接口承载不了这个出口。[工作区文件服务](../../../../packages/api/workspace-files/README.zh.md)通过 JSON-RPC 应答，其上限是按展示来定的——`maxBytes`、`maxFileBytes`、`maxLines`、`maxEntries`——而且它的读取是分页或分区的，所以要拿到整个文件，要么把展示上限膨胀成传输上限，要么把一个个区间循环拼进浏览器里的缓冲区。要拿到整个目录，就意味着通过带上限的列表接口走一遍树、再在浏览器里把它重建起来，而决定“什么算在工作区内”的沙箱并不运行在那一侧。

## 决策

整个文件的出口由一条 HTTP 路由承载：`GET` 与 `HEAD` 打在 `/api/workspace.download?sessionId=&path=` 上——即 `packages/api/workspace-files/src/routes.ts` 里的 `WORKSPACE_DOWNLOAD_PATH`，以及给浏览器用的文档相对形式 `WORKSPACE_DOWNLOAD_ROUTE`。注册它的是工作区文件服务自己，位于连接的鉴权围栏之内，而且它是从 `ctx.inject(['connection', 'fs', 'sandboxPolicy'], …)` 挂载出来的，不是在构造函数里去读连接服务。这不是装饰：web bundle 把本插件排在 `@deepseek-ai/dsh-client-connection` 之前很久，所以构造期的一次 `ctx.get('connection')` 什么也找不到，路由从未被注册，每一次下载都在浏览器里失败，而 Host 端根本不报任何错。一个从不提供连接的组合会让这条路由保持缺席，而不是在挂载时失败，而 Remote 命名空间在两种情况下都照常服务。`src/download.ts` 以流的方式给出应答：文件通过 `fs.readByteRange` 以 256 KiB 的区间读出，写入一个按字节计量的 `ReadableStream`；目录用与树视图相同的 `fs.listDir` 遍历走一遍，并通过 fflate 的流式 `Zip` 打包；而 `HEAD` 只回答头部，根本不打开流。保存时用的名字是从请求路径构造出的 RFC 5987 `filename*=UTF-8''` disposition，目录的名字则加上 `.zip` 后缀。

边界是共享的，不是复制的。`src/scope.ts` 解析工作区根——先取活动会话的 header，再取持久化的 stat，最后落到沙箱的 workspace root——而这条路由会拒绝该根不包含的路径，正如树拒绝列出它一样，所以下载在两个方向上都无法越出工作区。既不是文件也不是目录的条目回答 415，并在归档里被跳过；符号链接永远不会被跟到根之外。`maxDownloadBytes`（默认 512 MiB）与 `maxArchiveEntries`（默认 20000）以 413 拒绝，而不是截断；生产端通过 `AbortSignal.any([request.signal, producer.signal])` 被中止，所以取消一次下载会停下遍历，而不是把整个文件夹读完。

触发方式是行上的次级按压。`packages/client/ui-sidebar-files` 在文件或目录行的 `onContextMenu` 上打开共享的 `Menu`——文件是“下载”，目录是“下载为 ZIP”——并通过一个合成的 `<a download>` 锚点（`src/client/download.ts`）指向文档相对的路由来保存，于是由浏览器自己把字节流写到磁盘：没有 `fetch`、没有 blob、没有 base64，标签页从不持有这些字节。只有行带这个菜单；工作区根本身没有。

## 已考虑的备选

**把绝对路径或文件的文本复制到剪贴板。** 路径指向的是 Host 上的文件，而浏览器会话的读者打不开它；复制文本会丢掉所有二进制文件，还要通过展示上限把整个文件重读一遍。要的是字节本身，而给出的选择最终回答是下载。

**把树里的行拖出页面。** 浏览器的拖拽只携带页面放进 `DataTransfer` 的东西，而工作区文件不是本地文件：页面得先把字节取回来，那正是下面那条的内存代价，而且放置目标如何处理它们并不由我们控制。

**用 `fetch` 取回字节，再交给浏览器一个 blob URL。** 标签页持有整个文件，最后一个字节到达之前什么都不会保存，浏览器也不报告进度。锚点这种形式让 Host 负责流式输出，浏览器负责下载。

**新增一个返回字节的 `@Remote` 方法。** Remote 接口是带上限的、分页形状的 JSON；整个文件或整个归档走它，就是两端都在内存里做 base64 且没有流式传输，而且会在连接已有的 HTTP 出口旁边再开一条传输路径。没有新增任何 Remote 方法，所以生成的 API 目录未变。

**在浏览器里打包 ZIP。** fflate 会进入每一个客户端 bundle，树的遍历要通过带上限的 Remote 列表，而工作区边界规则会被重新实现在沙箱唯一无法强制执行的地方。

**用一个独立插件来拥有这条下载路由。** 这条路由需要的是文件服务已经解析过的同一套 `fs`、`sandboxPolicy`、会话作用域与工作区根；再来一个插件会重新解析它们，并可能与树就“什么在工作区内”产生分歧。

**每行一个悬停按钮。** 行上已经带着展开/折叠、图标和路径标签，而保存并不是这个标签的主操作；每行一个常驻控件会与它们相互竞争。最终选择了右键菜单。

## 后果

“文件”标签现在能交出它能显示的任何东西，一次一个文件或一个目录，而下载的边界就是树自己的边界：一个作用域函数同时决定两者，所以路由不会与列表脱节。代价也是实在的。`packages/api/workspace-files` 多了一个运行时依赖（fflate），并在 Remote 接口旁边多了第二个出口面，所以它的路径必须在鉴权围栏之内保持唯一，而它的两个上限如今是部署配置，已记录在配置目录里。归档是一份快照，不是一次事务：遍历中途发生变化的文件会以遍历到达的那个状态被打包，中途消失的文件会被跳过而不是让整次下载失败。超过上限的文件是被拒绝而非被截断，所以要交付更大产物的部署需要调高 `maxDownloadBytes`。而工作区根自己没有保存的入口——只有树里的行有。

验证分布在两侧：`packages/api/workspace-files/tests/download.spec.ts` 钉住各个状态码、disposition、上限、取消，以及 `download.ts`、`routes.ts`、`scope.ts` 的完整覆盖；`tests/download-bridge.host.spec.ts` 通过真实的 `/api` HTTP 桥、在 socket 上服务这条路由，并把文件服务挂在连接插件**之前**，于是那个把路由藏起来的 bundle 顺序被钉死，而不是靠假设；`packages/client/ui-sidebar-files/tests/download.client.spec.ts` 与 `files-body.client.spec.tsx` 里的行菜单用例钉住菜单与锚点。
