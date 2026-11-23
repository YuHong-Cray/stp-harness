---
kind: upgrade-guide
description: "The LAN access bundle states its bind address in the profile instead of shipping one, and switching it on takes effect at the next start."
---

# LAN access states the bind address in the profile

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-lan-access` no longer ships a `webserver.host` in its patch layer. The layer used to set `172.19.1.100`, the address of the machine this checkout was deployed on; any other machine, and any machine whose network moved after that address was written, failed startup with `EADDRNOTAVAIL` before the GUI could load. The bundle's install step now writes a complete `webserver` row into the profile's own `cordis.patch.yml` — this machine's LAN address, `--host` precedence, the Web bundle's port, TLS, and compression values, and `fallbackToLoopback: true` — and its removal step deletes that row again. Switching LAN access on or off in Settings → Plugins therefore reports `restart-required` instead of applying live: the listener moves, which would drop the connection carrying the response. `dsh-host-webserver` gains `fallbackToLoopback` (default `false`); when it is set and the configured address is absent, the server binds `127.0.0.1` and warns instead of failing.

## Migration

1. If your profile's `cordis.patch.yml` has no `webserver` row and the old layer supplied `172.19.1.100`, add the row now: switch LAN access off and on in Settings → Plugins, or add your own `webserver` row with `host: '<an address this machine holds>'`.
2. If you relied on `172.19.1.100`, state it as `host` in that row. Keep `fallbackToLoopback: true` so a later address change still starts on the loopback; omit it to keep an absent address fatal.
3. Restart `dsh web` and confirm it prints and serves a LAN URL. `dsh web --host <address>` still overrides for one run.
