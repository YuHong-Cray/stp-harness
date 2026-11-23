---
description: "Bind the Web GUI to one concrete LAN address of this machine and keep a plain-HTTP LAN origin working in the browser."
kind: "package-bundle"
---

# @deepseek-ai/dsh-lan-access

English | [中文](README.zh.md)

## Summary

Serve the Web GUI on this machine's LAN address instead of loopback. The install step states the address in the profile's own patch, because a shipped layer's address outlives the machine that wrote it; the layer adds the two index rows a plain-HTTP LAN origin needs, a `crypto.randomUUID` polyfill and a compact layout up to 820px. Add it with `dsh plugin --profile web add @deepseek-ai/dsh-lan-access`, or switch on LAN access in Settings → Plugins. It is experimental and opens the GUI to the local network: use it on trusted networks, paired with `@deepseek-ai/dsh-login` when the network is not fully trusted.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Dev Note](#dev-note)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Install the bundle into a profile:

```sh
pnpm dsh plugin --profile web add @deepseek-ai/dsh-lan-access
```

The install step runs as part of `dsh plugin add`, when the Plugins page switches the bundle on, and when `install` is called from `@deepseek-ai/dsh-lan-access/install`. It reads the profile's `cordis.patch.yml` and, when there is no `webserver` row, appends one that states this machine's address:

- the address `pickLanAddress` selects — a non-virtual interface's private IPv4 address first, then a public IPv4, then IPv6 — and `127.0.0.1` only when no interface is usable;
- `--host` still wins for one run: the row states the address as the fallback of `ctx.webStartup.host`;
- `fallbackToLoopback: true`, so an address that later disappears from this machine serves `127.0.0.1` with a warning instead of failing startup;
- the Web bundle's port, TLS, and compression settings, which a patch row replaces along with the host it states.

A row the step already wrote is left alone, so switching the bundle on twice changes nothing. A `webserver` row you wrote yourself keeps its address and other keys; the step states that address in the same `--host`-respecting form and adds the loopback fallback when you have not chosen one. The host of the row remains ordinary configuration: edit it to serve a fixed address, and switch the bundle off to remove a row the step wrote, which returns the profile to the Web bundle's own bind.

Enabling or disabling this bundle changes the listener, which would drop the connection that the Plugins page is using. The manager therefore saves the change and reports that a restart is required; restart `dsh web` to serve the new address.

Then open the printed URL from another machine on the network:

```sh
pnpm dsh web --no-open
```

<a id="what-you-get"></a>
### What you get

- The Web server binds one concrete address of this machine; `dsh web` prints a URL from it.
- On that LAN origin the GUI's own RPC works, because the polyfill supplies `crypto.randomUUID`.
- Phones and narrow windows get a compact layout.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

[`cordis.patch.yml`](cordis.patch.yml) inserts one row, `lan-access`, which contributes two rows to `webserver/index-inject`: an inline `crypto.randomUUID` polyfill over `crypto.getRandomValues` (available in a non-secure context), and the compact stylesheet. The layer states no bind address at all; [`src/install.ts`](src/install.ts) resolves this machine's address before writing the profile's `webserver` row, and its `uninstall` removes only a row the install wrote. A profile that names an unknown address still boots because the row enables `fallbackToLoopback` on the Web server.

The compact stylesheet is ported from hchao3335-maker/dsh-lan-gate (MIT License) without its device-marker proxy: the width media query is its only condition.

-----


<a id="dev-note"></a>
### Dev Note

The steps are `src/install.ts`, exported as `./install`; the plugin manager runs `install` on `dsh plugin add` and on switch-on, and `uninstall` on switch-off. The runtime half (`src/index.ts`) only contributes index rows. The address rules live here rather than in the plugin manager so the manager needs no dependency on this package.

<a id="model-experience"></a>
## Model Experience

### LAN index rows

#### What the model sees

Two fixed browser-side rows reach every served page, never a model request: a `crypto.randomUUID` fallback script and a `@media (max-width: 820px)` style block, plus the optional `titleSuffix` title script. The plugin registers no tool, prompt section, or session event, and the page text a model later reads is unchanged.

#### Token effect

No model-input tokens. The bind address belongs to the server configuration, not to the request.

#### KV Cache effect

None: no message carries these rows, so a cached prompt prefix is unaffected.

## Known Limitations and Deferred Work

- No TLS of its own. The chat app's entry button opens its own HTTPS port for camera and microphone access; other browser features that require a secure context stay unavailable over plain HTTP unless the profile's `webserver.tls` is configured.
- One address per profile. A machine with several network interfaces serves on the one the install selected; change it in the profile patch, or pass `--host`.
- No automatic re-detection. A DHCP move is served from the loopback through `fallbackToLoopback`; run the step again (or edit `host`) to serve the new LAN address.
- A `webserver` row whose `host` is your own `!!js` expression is left as written: the step cannot read the address it resolves, so switching the bundle off does not remove that row; remove or re-point it yourself.
- Removing the package without switching the bundle off leaves the row it wrote; switch it off first, or remove the row yourself.
