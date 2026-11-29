# STP Harness

**企业级 AI Agent Harness** —— 基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的企业化发行版，增加企业内部署所需的身份准入、分级用户管理与网络边界控制。

[English](README.en.md) | 中文

---

## 项目定位

DeepSeek Harness（dsh）是一个优秀的 Agent Harness：everything-is-a-plugin 架构、Cordis 组合模型、可插拔的模型与工具链。但它默认面向**单机开发者** —— 启动一个 Web GUI，绑在 `127.0.0.1:3080`，谁打开谁用。

一旦放进企业内网，这个假设立刻不成立：

- **谁可以访问？** 没有登录，一个内网 IP 就能拿到完整 Agent 能力
- **谁可以执行什么？** 没有角色概念，所有使用者权限相同
- **能否从外网连入？** 没有网络边界控制
- **审计留痕**：无法回答"哪个账号在什么时候跑了什么"

本项目在保留上游全部能力的前提下，用**插件化方式**补齐这四项能力，不侵入上游核心代码。

---

## 本仓库与上游的关系

本仓库是 [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 的完整克隆加上企业侧增强，**保留上游完整提交历史**以便追踪和合并上游更新。

企业侧增强集中在 `packages/experimental/` 下的插件，新增代码的作者与提交在 git 历史中可查。具体包括：

| 插件 | 说明 |
|---|---|
| `login` | 登录准入与分级用户管理（本项目开发） |
| `lan-access` | LAN 接入与访问边界 |
| `ttot-chat` | 企业内沟通集成（SSO） |
| `remote-development` | 远程工作区开发 |

---

## 核心增强：登录准入与分级用户管理

`packages/experimental/login`（包名 `@deepseek-ai/dsh-login`）是项目的核心贡献，把 Web GUI 挡在登录页之后。

### 身份与账号

- **数据库持久化账号** —— 生产环境用 MySQL（`store-mysql.ts`），轻量场景用内置 SQLite（`store.ts`）
- **零配置冷启动** —— 首次启动自动建库，第一个注册者即管理员，无需预置账号
- **注册审批** —— 新账号需管理员放行（`requireApproval`）
- **管理员控制台** —— 可视化管理用户、审批注册、调整权限

### 准入控制

- **三重准入顺序** —— 本机回环 → IP 白名单（CIDR） → 有效会话，任一级通过才放行
- **WebSocket 升级同样受控** —— 不只在 HTTP 请求层校验，长连接建立即过准入
- **管理员登录失效时自熔断** —— 避免把自己锁在门外（`disableFallback: true` 可关闭该行为）

### 企业策略

- **每用户独立实例** —— 登录用户获得独立 Harness 实例，会话与配置互相隔离（`instances.ts`）
- **模型策略审批** —— 用户对模型的个性化设置需管理员审批后才生效（`model-policy.ts`）
- **模型提供方预设** —— 统一配置企业可用的模型提供方（`provider-presets.ts`）
- **品牌定制** —— 登录页与界面可按企业品牌定制（`brand.ts`）

配置文件位于 `$DSH_HOME/dsh-login.json`（权限 0600）。

---

## 技术底座

- **语言**：TypeScript（pnpm workspace monorepo）
- **架构**：everything-is-a-plugin，基于 [Cordis](https://github.com/cordiverse/cordis) 的时空可组合模型
- **模型接入**：Anthropic / OpenAI / DeepSeek / Ollama / OpenRouter 及任意 OpenAI 兼容接口
- **扩展能力**：MCP 协议、Skills 体系、Sub-agent 编排、插件市场
- **会话持久化**：完整会话日志、上下文压缩、断点续跑

---

## 快速开始

前置：Node.js 20+、pnpm 9+

```bash
git clone https://github.com/YuHong-Cray/stp-harness.git
cd stp-harness
pnpm install
pnpm run build
pnpm dsh web
```

默认在 `http://127.0.0.1:3080` 启动。启用登录准入：

```bash
pnpm dsh plugin --profile web add @deepseek-ai/dsh-login
pnpm dsh web --no-open
```

首次启动自动创建账号存储，第一个注册的账号即为管理员。

插件的独立说明见 [packages/experimental/login/README.md](packages/experimental/login/README.md)。

---

## 项目状态

活跃开发中。最近一次提交：2026-11。

企业部署场景的需求与讨论欢迎通过 Issue 提出。

---

## 许可

MIT。上游 DeepSeek Harness 同样采用 MIT 协议，版权归 DeepSeek AI 所有。

第三方依赖及其许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
