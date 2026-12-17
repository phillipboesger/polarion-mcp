# Control what the AI can change

Your Polarion token is the hard limit: the AI can never do more than the token's account may do. Inside that limit the server adds four fences of its own. Start with a profile; reach for the finer settings only when the profile is not enough.

```mermaid
flowchart LR
  A["AI request"] --> T["Tool list<br/>MCP_TOOLS, read-only"]
  T --> P["Policy<br/>MCP_POLICY"]
  P --> C["Confirmation<br/>and dry run"]
  C --> G["Status guard"]
  G --> R["Polarion permissions<br/>of your token"]
  R --> D[("Polarion")]
```

Figure 4: Every call passes the server's fences, then Polarion's own permission check.

## Pick a profile

`MCP_PROFILE` sets sensible defaults in one line. Explicit settings override it.

| Profile | Reads | Writes | Extra |
|---|---|---|---|
| `standard` (default) | yes | yes, no server prompt | none |
| `safe` | yes | yes, deletes and other destructive calls ask first | text written by users in Polarion is marked as data, not instructions |
| `readonly` | yes | none | same as `safe` |

Common setups:

| You want | Settings |
|---|---|
| Read and write everything | none |
| Read only | `MCP_PROFILE=readonly` or `MCP_READ_ONLY=true` |
| A prompt before deletes | `MCP_PROFILE=safe` |
| Only certain operations | `MCP_TOOLS=getWorkItem,search_work_items,patchWorkItem` |
| Read everything, write only selected operations | `MCP_TOOLS=all-reads,patchWorkItem,transition_workitem_status` |
| Some projects read-only, others writable | `MCP_POLICY` with project rules, see [Rules for `MCP_POLICY`](#rules-for-mcp_policy) |

Locally the settings go into `env` next to the URL and the token. On a server they go into `.env` and apply to every user of that server.

```json
"env": {
  "API_BASE_URL": "https://polarion.example.com/polarion/rest/v1",
  "BEARER_TOKEN": "YOUR_POLARION_TOKEN",
  "MCP_PROFILE": "safe"
}
```

Restart the server (or the client that starts it) after a change.

Per client:

- **Local clients** (Claude Desktop, Claude Code, Codex, VS Code, Cursor, Windsurf, Antigravity): nothing to set. A client that cannot approve `execute`, for example `codex exec`, needs `MCP_MODE=full` or `MCP_READ_ONLY=true`.
- **Cloud clients** (claude.ai, ChatGPT, Copilot Studio): the server administrator sets the profile for every connection.
- **REST wrapper clients:** `/api/tools` lists the wrapper's operations. The wrapper does not use Code Mode.

## Polarion permissions and server controls

Polarion checks three things, and a failure in one does not mean the others are wrong:

1. **REST service enabled.** If it is off, every call fails, including the login check.
2. **REST method permission.** The account needs GET or the write method for the endpoint, globally or in a project. A project grant does not reach global endpoints such as `/user` or `/projects`.
3. **Item permissions.** Access to each work item, document or test run is checked per item.

In practice:

- A project-only account can get a 403 on `getCurrentUser` (`GET /user`) and still read its projects. That 403 limits the endpoint; it is not a failed login.
- Connecting needs no global GET on Polarion 2512 and newer. On 2506 the login check reads `GET /projects`, so the user needs global REST GET there.
- Do not grant global write permissions to make onboarding pass. Use least-privilege roles and tokens.

## Profiles, tool allowlists and policy

An operation is available only if it is in `MCP_TOOLS` (or `MCP_TOOLS` is unset) and read-only does not remove it. The server enforces this on every transport: a removed operation is not listed, not offered inside `execute`, and refused when called by name, also against a prompt-injected request. `X-MCP-Readonly` narrows one HTTP session further.

### Rules for `MCP_TOOLS`

- Separate names with commas, spaces or new lines. Unset or empty means no restriction.
- Names are exact and case-sensitive, without wildcards. To find a name, ask the assistant to search for the operation on an unrestricted server.
- `all-reads` means every read-only operation, including read-only composites. It never includes a write.
- `search` and `execute` are always present in Code Mode and reach only what the list allows.
- An unknown name is ignored with one startup warning. A mistake never widens access: if nothing matches, the server starts with no Polarion operations and logs `MCP_TOOLS enables zero operations`.
- With read-only on, listed writes are dropped and the startup log names them.
- A listed [composite](usage.md) may call the operations it is built from, even if they are not listed. Listing `transition_workitem_status` allows that status change without `patchWorkItem`; `run_job_and_wait` and `upload_attachment` work the same way. A composite never writes on a read-only server.
- A listed operation keeps its full reach: `patchWorkItem` can change any field the user may change.
- The list is one per server, not per user. Use Polarion roles when people need different rights.
- It applies to every way in: Code Mode, `MCP_MODE=full`, stdio, Streamable HTTP, the REST wrapper and Custom GPT Actions. Composites are not part of the REST wrapper or Custom GPT Actions.

After a change, read the startup log: warnings start with `[WARN]`, and `Tool filter: N/M tools enabled` shows how many generated operations remain.

### Rules for `MCP_POLICY`

`MCP_POLICY` adds call-level rules on top of the tool list. The value is a path to a JSON file or inline JSON: an array of rules, or an object with a `rules` array.

| Action | Effect |
|---|---|
| `allow` | The call proceeds. It never re-enables a removed operation. |
| `requireConfirmation` | The call goes through the confirmation flow below. |
| `readOnly` | Only reads and `dry_run: true` previews may run. |
| `block` | The call is denied; `reason` replaces the default text. |

Block every delete, whatever a later rule says:

```json
{"rules": [
  {"tool": "delete*", "action": "block", "reason": "Deletes are done in Polarion, not through the assistant"},
  {"tool": "*", "action": "allow"}
]}
```

- `tool` is a case-insensitive glob (`*`, `?`); an omitted `tool` matches every tool, an empty one is invalid. Rules apply in order and the first match wins; an unmatched call is allowed. End with `{"tool": "*", "action": "block"}` to deny the rest.
- `project` is a case-sensitive project ID glob, for example `{"project": "PROJ-*", "action": "readOnly"}`. With any project rule, projects without a matching rule are refused. `requireConfirmation` with `project` stops startup.
- Project rules refuse calls that could reach other projects: cross-project and global searches, global `/projects` and `/jobs` routes, global writes (except the project-checked bulk document branch), SQL queries, `executeJob`, `generateCompletion`, `setLicense`, string and XUnit imports, document merges from or to master, unknown resource types, and attributes whose name contains `project`, `query`, `path`, `source` or `target`.
- Limits: GET responses are not filtered, so `include` and linked items may show other projects. Links from an allowed project to a `readOnly` project may create backlinks. Enum `templateWorkItem`, external link URIs and rich-text macros are not checked. A restricted Polarion token stays the hard boundary.
- In Code Mode, rules naming `search` or `execute` apply to those wrappers; other rules apply to the operations inside a script.
- An invalid policy stops startup with an error naming `MCP_POLICY`. The policy can only narrow: it never brings back an operation removed by `MCP_TOOLS` or read-only, and `allow` never lifts a confirmation required by `MCP_CONFIRM_DESTRUCTIVE`.

## Destructive tool confirmation

`MCP_CONFIRM_DESTRUCTIVE=true` (part of `MCP_PROFILE=safe`) asks before deletes and other calls classified as destructive, including names starting with `patchAll*` or containing `bulk`, and `run_job_and_wait`. It does not cover every write: `patchWorkItem`, `patchWorkItems`, `postWorkItems`, `patchDocument`, `executeJob` and uploads do not prompt. Use `MCP_TOOLS` or `MCP_POLICY` with `requireConfirmation` for those.

How the prompt reaches you:

- Clients with form elicitation show a server prompt with the complete tool arguments (credential values redacted).
- Other clients can send `confirm: true` on the first call. The model can do that itself, so it is not human approval.
- `dry_run: true` previews a change without writing. It is recommended, not enforced.
- In Code Mode, `execute` prompts once per script, except with `dry_run: true`. Clients on MCP 2026-07-28 pause before each destructive call inside the script and resume after approval; older clients with elicitation prompt again per call. Without elicitation, `confirm: true` on `execute` only lets the script start: destructive calls inside it are not sent, and writes it sent before them stay applied. A `confirm` set by the script itself is ignored.

For administrators:

- The approval wait does not count against the script time limit (60 seconds by default). Each approval expires after 120 seconds.
- A process holds at most 8 paused scripts, 2 per caller, and 9 approvals per script. Calls over a limit are not sent.
- Paused scripts live in process memory. Behind a load balancer use sticky routing; a restart or retry on another replica fails closed.
- Each caller can use up to 200 confirmations in a period. A used confirmation is remembered in memory only, so with a shared `MCP_TOKEN_SECRET` it may be reused once on another replica or after a restart.
- A paused script resumes only with the same token and the same tool restrictions (such as `X-MCP-Readonly`).
- An approved composite also approves only its read-only dependencies; other dependencies that need confirmation are refused.
- A declined, expired or failed approval stops the script. Writes already sent stay applied: check them.

## Status transition guard

The guard checks PATCH writes that set `attributes.status` on Work Items. A changed status is refused with the matching workflow action IDs and required fields, or with the list of available actions, so the AI uses the workflow instead of overwriting the status. An unchanged status passes. Sending `workflowAction` together with a status is refused too.

- Lookups fail closed and are limited to 25 items per call; split larger batches. `dry_run` reports refusals as warnings.
- Creating items and `changeTypeTo` are outside this guard.
- Test Runs and Documents are outside the guard because of REST limits. Their direct status writes skip workflow conditions and functions and accept any status ID. Test Run PATCH has no `workflowAction` (Polarion 2612): use `getWorkflowActionsForTestRun` to see reachable states. For Documents, pass a `workflowAction` from the project workflow configuration.
- `MCP_ALLOW_DIRECT_STATUS_WRITE=true` turns the guard off for the whole server. Direct writes skip workflow conditions and functions. There is no per-call override.

<!-- book-nav:start -->
Previous: [Use and skills](use-and-skills.md) | Next: [Admin essentials](admin.md)
<!-- book-nav:end -->
