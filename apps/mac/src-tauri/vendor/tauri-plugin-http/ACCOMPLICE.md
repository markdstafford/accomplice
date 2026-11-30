# Accomplice patch to tauri-plugin-http 2.9.0

The baseline is the crates.io release of `tauri-plugin-http` 2.9.0:

- Archive SHA-256: `c278945f30912c8c32728265c66d16ca1b139509c4874d00579f5c8c5276605a`
- Upstream commit: `8c588be430d803019702f401e80b7cd5f1949aea`
- Upstream path: `plugins/http`

The parent Cargo manifest pins this directory as a path dependency (and
workspace member, so the tests use the same lock). Do not substitute the
registry crate. The bundled JavaScript comes from the separately pinned npm
package, not from a fork.

The patch keeps the IPC commands, permission definitions, URLPattern matching,
and framing protocol. It limits the native client to scoped network URLs;
removes cookie state, proxy/redirect/danger options and data URLs; sanitizes
Origin and Host in the actual request builder; and makes cancellation release
unsent requests and pending reads. The upstream README describes the general
plugin, not the patched Accomplice policy.
