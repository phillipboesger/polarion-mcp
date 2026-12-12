---
name: safe-writes
description: Writes to Polarion safely with dry_run previews, read-back verification, confirm prompts and read-only awareness.
---

# Safe writes

Follow this order for `postWorkItems`, `patchWorkItems`, `patchWorkItem`, `patchTestRun` and every other write or delete call:

1. Preview first: set `dry_run: true`. The response shows the exact request that would be sent, with secrets redacted. Resolve validation errors before anything is sent.
2. Show the preview to the user and wait for approval. Never drop `dry_run` on your own initiative.
3. Verify after writing: create and patch calls read the resource back and report `verified`, `mismatch` or `uncertain`. Treat anything but `verified` as unfinished work and say so.
4. Bulk writes need an explicit preview of the full item list. If a bulk call reports mixed results, verify every item before continuing; sending the same write twice can duplicate or overwrite data.
5. Destructive calls (delete tools and other calls classified as destructive) prompt for confirmation before they run. Relay that prompt to the user verbatim; never answer it yourself.

`MCP_READ_ONLY=true` blocks every write and returns an error instead. If a write is refused there, offer the change as a diff rather than looking for a workaround. Never rephrase or repeat a call to get around a guard: report what failed and let the user decide.
