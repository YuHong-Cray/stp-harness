---
description: "Bind the Web GUI to one concrete LAN address of this machine and keep a plain-HTTP LAN origin working in the browser."
kind: "package-bundle"
---

# @deepseek-ai/dsh-lan-access

English | [中文](README.zh.md)

## Summary

Serve the Web GUI on this machine's LAN address instead of loopback. The install step fixes the profile's bind address once; the layer adds the two index rows a plain-HTTP LAN origin needs, a `crypto.randomUUID` polyfill and a compact layout up to 820px. Add it with `dsh plugin --profile web add @deepseek-ai/dsh-lan-access`. It is experimental and opens the GUI to the local network: use it on trusted networks, paired with `@deepseek-ai/dsh-login` when the network is not fully trusted.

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

The install step runs as part of `dsh plugin add` (or after a manual install, by calling `install` from `@deepseek-ai/dsh-lan-access/install`): it reads the profile's `cordis.patch.yml` and replaces the `webserver` row's `host` with the address you state, or with `127.0.0.1` when you state none — a profile is copied between machines, so this step never records an interface the machine that wrote it happened to hold. A profile that already names a concrete address keeps it; a stated address that this machine does not hold is refused. The rest of the file is preserved, including `!!js` expressions. State a LAN address when you want one:

Select this machine's LAN address by editing the `host` value in the profile patch; the install step keeps whatever address the profile names. A profile copied to another machine whose interfaces differ fails to bind, and the server then reports the address, the error, and that no interface of that machine holds it.

Then start the app and open the printed URL from another machine on the network:

```sh
pnpm dsh web --no-open
```

A launch flag still wins: `--host` names the address for that run only. To pin a different address permanently, edit the `host` value in the profile patch.

<a id="what-you-get"></a>
### What you get

- The Web server binds one concrete address of this machine; `dsh web` prints a URL from it.
- On that LAN origin the GUI's own RPC works, because the polyfill supplies `crypto.randomUUID`.
- Phones and narrow windows get a compact layout.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

[`cordis.patch.yml`](cordis.patch.yml) inserts one row, `lan-access`, which contributes two rows to `webserver/index-inject`: an inline `crypto.randomUUID` polyfill over `crypto.getRandomValues` (available in a non-secure context), and the compact stylesheet. The row never touches the bind address at runtime; [`src/install.ts`](src/install.ts) resolves the address before boot (`pickLanAddress` prefers a non-virtual interface's private IPv4 address, then a public IPv4, then IPv6) and writes it into the profile's own patch, where it is ordinary configuration.

The compact stylesheet is ported from hchao3335-maker/dsh-lan-gate (MIT License) without its device-marker proxy: the width media query is its only condition.

-----


<a id="dev-note"></a>
### Dev Note

The install step is `src/install.ts`, exported as `./install`; `dsh plugin add` runs it with the profile patch path and, when the profile states one, its bind address. The runtime half (`src/index.ts`) only contributes index rows. The install-address rule lives here rather than in the plugin manager so the manager needs no dependency on this package.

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

- No TLS. The chat app's entry button opens its own HTTPS port for camera and microphone access; other browser features that require a secure context stay unavailable over plain HTTP.
- One address per profile. A machine with several network interfaces serves on the one the install picked; change it in the profile patch, or pass `--host`.
- No automatic re-resolution: a DHCP address change needs the install step (or a patch edit) again.
- Adding the bundle to a profile that has no `webserver` row in its own `cordis.patch.yml` — an untouched new profile — has nothing to bind: the step reports that and leaves the file alone, because the bundle's layer already names the address it binds.
