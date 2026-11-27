---
description: "T-to-T (聊聊) instant messaging as a bundle: a chat server started by the plugin, a Web-GUI entry button through a same-origin proxy, and one model tool for the server and its users."
kind: "package-bundle"
---

# @deepseek-ai/dsh-ttot-chat

English | [中文](README.zh.md)

## Summary

Ship T-to-T (聊聊) as a Web-GUI feature: one floating entry button opens private and group chat, friends, the moment feed, and WebRTC call signalling, served by a chat server the plugin manages. Two rows: `ttot` registers the model tool that starts and operates that server (accounts, friends, messages, raw HTTP and WebSocket calls); `ttot-ui` publishes the button and proxies the chat onto the GUI's own origin. The tool reads the dsh-login user base (the built-in local store, or a shared MySQL table when `$DSH_HOME/dsh-login.json` configures one) and mirrors approved dsh users into same-name chat accounts. The chat server keeps its own database outside the harness process. Experimental.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Dev Note](#dev-note)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

```sh
pnpm dsh plugin --profile web add @deepseek-ai/dsh-ttot-chat
pnpm dsh web --no-open
```

The first start copies the chat server into `$DSH_HOME/ttot-chat`, installs `express`, `multer`, and `ws` into it, and starts it. The 💬 button in the Web GUI opens the chat. Anyone using the chat signs up with a phone number (the server prints or returns the SMS code in development mode) or asks the agent to create a dsh-login account for them. When the operator is signed into the dsh-login gate in the GUI, opening the chat single-signs-on: `ttot-ui` mints a short-lived ticket from the gate session and the chat server redeems it, so the dsh-login user enters the chat with no separate registration or password.

<a id="the-ttot-tool"></a>
### The `ttot` tool

Actions: `status`, `start`, `stop`; `users`, `dsh-add`, `dsh-sync`; `register`, `login`; `add-friend`, `approve-friend`, `send-message`, `read-messages`; `ws-send`, `api`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

[`cordis.patch.yml`](cordis.patch.yml) inserts `ttot` (over `tools`) and `ttot-ui` (over `webServer`). [`src/index.js`](src/index.js) registers the tool, copies the packaged server from [`app/`](app) into the deployment directory when the package copy changed, and manages the process ([`src/server-manager.js`](src/server-manager.js)) with a pidfile and a port probe. [`src/ui.js`](src/ui.js) contributes the entry script through `webserver/index-inject` and proxies the chat under `/ttot`; [`src/dsh-users.js`](src/dsh-users.js) reads and writes the dsh-login account store — the built-in SQLite file by default, or a shared MySQL table when `$DSH_HOME/dsh-login.json` configures one. Single sign-on: [`src/sso.js`](src/sso.js) shares one HMAC secret, `ttot-ui` resolves the gate session at `/ttot/sso` into a short-lived ticket, and `app/server.js`'s `/api/sso` redeems it to provision the chat account, so the gate cookie is never sent to the chat's own origin.

The chat server writes its own SQLite database under the deployment directory and its stored chat sessions to `.ttot-sessions.json` there.

-----


<a id="dev-note"></a>
### Dev Note

Both rows load this package's authored JavaScript under `src/`: the `ttot` row is `src/index.js` and the UI row is `src/ui.js`, the same bytes the repository tests copy. `src/index.ts` holds only the row types and configs, so the package builds an empty `lib/index.js` and publishes its declarations. The chat server under `app/` is copied into the deployment directory on first use rather than imported from the package tree.

<a id="model-experience"></a>
## Model Experience

### The `ttot` chat tool

#### What the model sees

One tool, `ttot`, declared to the agent by the `tools` registry: `action` selects `status`, `start`, `stop`, `users`, `dsh-add`, `dsh-sync`, `register`, `login`, `add-friend`, `approve-friend`, `send-message`, `read-messages`, `ws-send`, or `api`, and the other properties carry that action's data. The chat UI, its entry button, and the proxied chats are browser-only and never enter a request.

##### Description

```markdown
T-to-T (聊聊) instant-messaging app: manage the bundled chat server and operate it.
```

#### Token effect

The schema and description are part of every request while the row is mounted, and the profile patch mounts it unconditionally. Each call returns one short text result: an action summary, plus the data as JSON for the read actions. A message body is bounded by the tool's own input limit; the chat server trims nothing.

#### KV Cache effect

None per call: the tool contributes no messages and no prompt section, so a cached prefix survives every call. The schema text is what changes, once: the first request after the row mounts renders it, and every later request reuses that prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The chat server runs on its own port outside the harness; its first start installs packages over the network.
- Camera and microphone need the server's HTTPS port with its self-signed certificate.
- Chat accounts created by mirroring start with a generated password the tool reports; the owner changes it in the chat UI.
- Without a dsh-login account store (no `$DSH_HOME/dsh-login.json` *and* no `/root/.dsh/dsh-login.json`), `users`, `dsh-add`, and `dsh-sync` report that no account base exists.
