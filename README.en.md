# STP Harness

**An enterprise-grade AI Agent harness** — an enterprise edition of [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) that adds the identity admission, tiered user management, and network boundary control required for deployment inside a corporate network.

English | [中文](README.zh.md)

---

## Why this project exists

DeepSeek Harness (dsh) is an excellent agent harness: an everything-is-a-plugin architecture, the Cordis composition model, and pluggable models and toolchains. But it assumes a **single-machine developer**: start a Web GUI, bind it to `127.0.0.1:3080`, and whoever opens it gets in.

That assumption breaks the moment it moves onto a corporate network:

- **Who can reach it?** With no login, any internal IP gets full agent capability.
- **What can each user do?** With no roles, every user has the same privileges.
- **Can it be reached from outside?** There is no network boundary control.
- **Audit trail:** there is no way to answer "which account ran what, and when".

This project supplies those four capabilities **as plugins**, without modifying upstream core code.

---

## Relationship to upstream

This repository is a full clone of [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) with enterprise additions layered on top. It **retains upstream's complete commit history** so upstream updates can be tracked and merged.

The enterprise additions live in plugins under `packages/experimental/`; their authors and commits are visible in git history:

| Plugin | Purpose |
|---|---|
| `login` | Login admission and tiered user management (developed here) |
| `lan-access` | LAN access and boundary control |
| `ttot-chat` | Enterprise chat integration (SSO) |
| `remote-development` | Remote workspace development |

---

## Core addition: login admission and tiered user management

`packages/experimental/login` (package `@deepseek-ai/dsh-login`) is the project's main contribution. It puts the Web GUI behind a login page.

### Identity and accounts

- **Database-backed account store** — MySQL in production (`store-mysql.ts`), built-in SQLite for light deployments (`store.ts`).
- **Zero-config cold start** — the account store is created on first run, and the first account to register becomes the administrator.
- **Registration approval** — new accounts require administrator approval (`requireApproval`).
- **Administrator console** — manage users, approve registrations, and adjust permissions from the UI.

### Admission control

- **Three-stage admission** — loopback, then a CIDR allowlist, then a valid session; each stage must pass in order.
- **WebSocket upgrades are gated too** — admission is enforced when the long-lived connection is established, not only on HTTP requests.
- **Self-disabling fallback** — if the administrator login cannot work, the gate disables itself rather than locking the operator out (`disableFallback: true` disables that behavior).

### Enterprise policy

- **Per-user isolated instances** — each signed-in user gets an independent harness instance with isolated sessions and configuration (`instances.ts`).
- **Model policy approval** — per-user model preferences take effect only after administrator approval (`model-policy.ts`).
- **Provider presets** — centrally configure which model providers the enterprise exposes (`provider-presets.ts`).
- **Brand customization** — the login page and UI can be branded per organization (`brand.ts`).

Configuration lives in `$DSH_HOME/dsh-login.json` (mode 0600).

---

## Technical foundation

- **Language:** TypeScript (pnpm workspace monorepo)
- **Architecture:** everything-is-a-plugin, built on [Cordis](https://github.com/cordiverse/cordis)'s spatiotemporally composable model
- **Model providers:** Anthropic, OpenAI, DeepSeek, Ollama, OpenRouter, and any OpenAI-compatible endpoint
- **Extensibility:** MCP protocol, Skills system, Sub-agent orchestration, plugin market
- **Session persistence:** full session logs, context compaction, resumable runs

---

## Quick start

Requires Node.js 20+ and pnpm 9+.

```bash
git clone https://github.com/YuHong-Cray/stp-harness.git
cd stp-harness
pnpm install
pnpm run build
pnpm dsh web
```

Starts at `http://127.0.0.1:3080`. To enable the login gate:

```bash
pnpm dsh plugin --profile web add @deepseek-ai/dsh-login
pnpm dsh web --no-open
```

On first run the account store is created automatically, and the first account to register becomes the administrator.

See [packages/experimental/login/README.md](packages/experimental/login/README.md) for the plugin's own documentation.

---

## Status

Actively developed. Last commit: 2026-11.

Deployment questions and requests are welcome as issues.

---

## License

MIT. Upstream DeepSeek Harness is also MIT-licensed; copyright belongs to DeepSeek AI.

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party dependencies and their licenses.
