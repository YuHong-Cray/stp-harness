---
kind: upgrade-guide
description: "局域网访问 bundle 改为在 profile 中声明绑定地址，开关后需要重启才生效。"
---

# 局域网访问在 profile 中声明绑定地址

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-lan-access` 的补丁层不再自带 `webserver.host`。该层以前会把 host 设为 `172.19.1.100`，即写它那台部署机的地址；换到别的机器，或者写过之后网络地址发生变化，启动都会在 GUI 加载前以 `EADDRNOTAVAIL` 失败。现在安装步骤把一行完整的 `webserver` 配置写进 profile 自己的 `cordis.patch.yml`——本机局域网地址、`--host` 优先、Web bundle 的端口、TLS、压缩设置，以及 `fallbackToLoopback: true`——删除步骤再把该行移除。因此「设置 → 插件」里开关局域网访问会返回 `restart-required` 而不是热应用：监听地址会变，热应用会断开承载该响应的连接。`dsh-host-webserver` 新增 `fallbackToLoopback`（默认 `false`）：开启后若配置地址不在本机，服务端改绑 `127.0.0.1` 并告警，而不是启动失败。

## 迁移

1. 若 profile 的 `cordis.patch.yml` 里没有 `webserver` 行、而旧插件层提供了 `172.19.1.100`，请补上该行：在「设置 → 插件」中关闭再打开局域网访问，或自行添加带 `host: '<本机持有的地址>'` 的 `webserver` 行。
2. 若你依赖 `172.19.1.100`，在该行把 `host` 写成它。保留 `fallbackToLoopback: true` 可在地址之后变化时继续在回环上启动；省略则让地址缺失保持为启动失败。
3. 重启 `dsh web`，确认它打印并服务局域网 URL。`dsh web --host <地址>` 仍只对单次运行覆盖。
