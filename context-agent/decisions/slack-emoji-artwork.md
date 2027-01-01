---
date: 2026-12-26
status: accepted
superseded_by: null
---
# Slack emoji artwork
**Decision:** Cache verified, demanded Slack emoji artwork separately from the normalized message and approve its use per reader and occurrence.

**Rationale:**
- An optional user grant keeps the connector useful without artwork. Only setup, a verified grant, a real reconnect, Recheck, due startup, or daily work can trigger a list. An interrupted list gets one recovery, not a retry loop; a finished failure never becomes interrupted just because there is no successful map. The job's persisted floor applies to list and picture requests, independent of source health.
- A stored workspace anchor needs explicit non-sharing in both the accepted pair and the current place. A place anchor earns a display-only exception for readable one-to-one DMs: source/place must agree, both current accounts must identify this home workspace, and explicit sharing in either observation denies. A self-DM uses the same account twice. Neither branch changes stored anchor ownership, access, or paired Markdown.
- Publication updates private catalog and picture rows. It cannot wake an open preview, change a model input or restart All. Byte release re-proves access using the existing preview reader and exact version; picture publication is not a preview capability. Sharing, home-workspace and grant losses use the withdrawal prefix without purging readable wording. Existing hard invalidations still win.
- Keep a verified copy through transient revalidation at the same address, even if its last message use disappears. Only a current catalog target and a newly proved, selected occurrence may use it. Cleanup on catalog changes, disconnect, binding replacement, or grant loss does not inspect bodies or keep a reverse-reference index.
- GIFs may overflow the canvas and contain up to 200 image frames. Charge each frame
  `max(canvasWidth, x + width) × max(canvasHeight, y + height)` before reading the raster blocks.
  Each pass allows 4,194,304 charged pixels, a 1–512 px logical canvas on each axis, and a
  128 KiB file. Validate the extracted first-frame still independently, so both scans together
  account for at most 8,388,608 pixels without allocating a raster. These are checker bounds,
  not WebKit playback limits.
- Emit one fixed refusal rule only after the unavailable write commits, without identifying the
  asset or recording the rule in SQLite. The retained row's existing daily due time controls
  the next attempt. Cleared validators make that attempt unconditional, including for artwork
  refused under the old limits.
- Local picture admission accepts the writer's exact underscore escapes as well as the exact
  unescaped spelling. The reader compares the decoded shortcode with stored occurrence evidence;
  no body rewrite or ownership exception is needed for these names.

**Constraints:** The byte route is bearer-authenticated, reads no remote origin, and never returns asset URLs. The worker permits only the two checked HTTPS origins, pins a checked public IPv4 result, does not use a proxy, and streams and validates strictly bounded files. The Mac owns and revokes object URLs; the same 16 px slot handles pending, decoded and animated imagery. Artwork, descriptors, and publication versions never enter AI assembly.

**Rejected:** Changing message admission, treating a missing sharing flag as explicit non-sharing, requesting CDN images from the WebView, rendering a remote or inline image URL, refreshing open previews on publication, and scanning stored bodies for demand.
