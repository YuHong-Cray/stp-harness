# STP Harness

> **在企业内网部署 AI Agent，最难过的一关是安全评审。**
> 这个项目把登录准入、审批流、权限隔离、IP 白名单做成了可插拔的插件。

[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178c6)](https://www.typescriptlang.org)
[![based on](https://img.shields.io/badge/based%20on-DeepSeek%20Harness-4B8BBE)](https://github.com/deepseek-ai/deepseek-harness)

English | 中文

---

## 这个问题你大概率遇到过

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（dsh）是一个很好的 Agent 框架：
插件化架构、可组合、模型和工具都能替换。

但你把它部署到公司内网那天，IT 安全部门会问你四个问题：

1. **谁能访问？** —— 默认没有登录，内网任何一个 IP 打开浏览器就能用，能读文件、能执行命令
2. **每个人能做什么？** —— 默认没有角色，实习生和架构师权限完全一样
3. **能不能从外网连进来？** —— 默认没有边界控制
4. **出事了怎么查？** —— 默认没有账号维度的审计

**这四个问题答不上来，项目就过不了评审。** 很多团队试过开源 Agent 框架，最后都卡在这一步。

STP Harness 就是为这一步做的。

---

## 做了什么

基于 dsh，用**插件方式**补齐企业部署所需的能力，不修改上游核心代码。

### 登录准入：`dsh-login`

| 能力 | 说明 |
|---|---|
| **账号存储** | 生产用 MySQL，轻量场景用内置 SQLite，首次启动自动建库 |
| **冷启动** | 第一个注册的账号自动成为管理员，不需要预置账号 |
| **注册审批** | 新账号需管理员放行才能使用（`requireApproval`） |
| **三重准入** | 本机回环 → IP 白名单（CIDR）→ 有效会话，任一级通过才放行 |
| **WebSocket 也拦** | 不只在 HTTP 层校验，长连接建立瞬间就过准入 |
| **管理员控制台** | 可视化审批注册、管理用户、调整权限 |
| **故障自熔断** | 管理员登录不可用时自动关闭网关，避免把自己锁在门外 |

### 隔离与策略

- **每用户独立实例** —— 登录用户拿到独立的 Harness 实例，会话和配置互相不可见
- **模型策略审批** —— 用户修改模型设置需要管理员批准后才生效
- **模型提供方预设** —— 统一管控企业允许使用哪些模型提供方
- **品牌定制** —— 登录页和界面可按企业 VI 定制

---

## 15 秒看懂

```
未登录访问  →  被拦截到登录页
    ↓
注册账号    →  等待管理员审批
    ↓
管理员批准  →  用户获得独立实例
    ↓
正常使用    →  会话隔离，模型受策略约束
```

> 📹 **GIF 演示位** —— 建议录制上述流程的 15 秒终端/浏览器录屏放在这里

---

## 安装

要求 Node.js 20+、pnpm 9+

```bash
git clone https://github.com/YuHong-Cray/stp-harness.git
cd stp-harness
pnpm install
pnpm run build
pnpm dsh web
```

启动后默认监听 `http://127.0.0.1:3080`。启用登录准入：

```bash
pnpm dsh plugin --profile web add @deepseek-ai/dsh-login
pnpm dsh web --no-open
```

首次启动会自动创建账号存储，**第一个注册的账号即为管理员**。

插件独立文档：[packages/experimental/login/README.md](packages/experimental/login/README.md)

---

## 与上游的关系

**这是 dsh 的完整克隆加企业侧增强，不是重新实现。**

- 保留上游完整的 git 历史，便于追踪和合并上游更新
- 企业侧能力集中在 `packages/experimental/` 的插件里
- 新增代码的作者和提交在 git 历史中可查

| 插件 | 作用 |
|---|---|
| `login` | 登录准入与分级用户管理 |
| `lan-access` | LAN 接入与访问边界 |
| `ttot-chat` | 企业沟通集成 |
| `remote-development` | 远程工作区开发 |

> 上游 dsh 是 DeepSeek AI 的开源项目，采用 MIT 协议。

---

## 为什么不做成 dsh 官方插件

**因为企业部署不只需要一个登录框。**

单独一个登录页解决不了"谁能做什么"的问题。真正的企业场景需要：
账号体系、审批流、实例隔离、模型策略、网络边界，这些要配合起来才成立。

如果你只想要一个登录页，直接用 `dsh-login` 就行；
如果你在做一个完整的企业部署，这个仓库是能跑的参考实现。

---

## 现状与限制

**这是一个演进中的项目，请诚实看待以下限制：**

- 部分能力标记为 experimental，API 可能变化
- 目前主要验证了 Web GUI 场景，其他形态未充分测试
- 审计日志尚未实现，需要自行对接
- 单人维护，Issue 响应可能不及时

如果这些限制对你是硬伤，欢迎提 Issue 讨论，或者直接 fork 自己改。

---

## License

MIT。上游 DeepSeek Harness 同为 MIT 协议，版权归 DeepSeek AI 所有。
