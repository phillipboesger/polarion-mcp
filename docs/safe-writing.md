# Control what the AI can change

Polarion permissions set the access boundary. Server profiles and tool allowlists, project policy, dry runs, confirmation and the status guard add layers of control.

## Polarion permissions and server controls

Polarion checks three things. A failure in one does not mean the others are wrong.

1. **REST service enabled.** The instance must have its REST API active. If it is off, every call fails, including the login check.
2. **REST method permission.** The account needs the method (GET, or a write method) for the endpoint, granted globally or in a project. A GET grant in one project does not allow global endpoints such as `/user` or `/projects`. Global grants can reach project roles, but they never bypass item access.
3. **Item and resource permissions.** Access to a specific work item, document or test run is checked per item.

What this means in practice:

- `getCurrentUser` calls `GET /user`, a global endpoint. A project-only account can get a 403 there and still read its projects with `getProject(projectId)`. That 403 limits the endpoint; it is not a failed login.
- Connecting does not need global GET on Polarion 2512+: the login check uses `GET /metadata`. On 2506 there is no `/metadata`, so the check reads `GET /projects` and the user needs global REST GET. A log line `GET /projects failed: permission_denied` means exactly that.
- Do not grant global write permissions to make onboarding pass.
- Upgrading from 1.4.1 to 1.4.2 changes the login check to `/metadata`. Update the image or package and recreate the container; a restart keeps the old image.

## Profiles, tool allowlists and policy

By default the server allows every read and every write your Polarion token allows, without asking per call. Two settings narrow that, and you only need them if you want less:

- `MCP_READ_ONLY=true` removes every write.
- `MCP_TOOLS` limits the server to the operations you list.

An operation is available only if **both** allow it: it is in `MCP_TOOLS` (or `MCP_TOOLS` is unset), and read-only does not remove it. There is no separate list of allowed writes: a write is allowed when it is listed and the server is not read-only.

| You want | Settings |
|---|---|
| Read and write everything (default) | none |
| Read only | `MCP_READ_ONLY=true` |
| Only certain operations | `MCP_TOOLS=getWorkItem,search_work_items,patchWorkItem` |
| Only certain operations, and no writes | the same list plus `MCP_READ_ONLY=true` |
| Read everything, write only selected operations | `MCP_TOOLS=all-reads,patchWorkItem,transition_workitem_status` |

In an MCP client configuration the settings go into `env`, next to the URL and the token:

```json
"env": {
  "API_BASE_URL": "https://polarion.example.com/polarion/rest/v1",
  "BEARER_TOKEN": "YOUR_POLARION_TOKEN",
  "MCP_TOOLS": "all-reads,patchWorkItem"
}
```

Restart the server (or the client that starts it) after a change.

### Rules for `MCP_TOOLS`

- Separate names with commas, spaces or new lines. Unset or empty means no restriction.
- Names are exact and case-sensitive: operation names such as `getWorkItem` and composite names such as `search_work_items`. There are no wildcards. To find names, ask the assistant to search for an operation on an unrestricted server (in Code Mode, `search` returns them), or list the tools with `MCP_MODE=full`.
- `all-reads` stands for every read-only operation, including the read-only composites. It never includes a write.
- `search` and `execute` are always present in Code Mode and need no entry. They only reach the operations the settings allow.
- An unknown or misspelled name **does not stop the server**. It is ignored, and the startup log lists all such names in one warning. A mistake never widens access: if no name matches, the server starts with no Polarion operations at all and logs `MCP_TOOLS enables zero operations`. A list that contains only separators (`,,`) does the same.
- With read-only on, listed writes are dropped and the startup log names them.
- A listed [composite](usage.md) may call the operations it is built from, even if you did not list them. They stay unavailable for direct calls. So listing `transition_workitem_status` allows that status change although `patchWorkItem` is not listed, and listing `upload_attachment` allows its uploads. A composite never writes on a read-only server or session.
- The settings apply to the whole server and every user of it; there are no per-user lists. Each user's Polarion permissions apply on top, so use Polarion roles when different people need different rights.
- They apply to every way in: Code Mode, `MCP_MODE=full`, stdio, Streamable HTTP, the REST wrapper and Custom GPT Actions. Composites are not part of the REST wrapper or Custom GPT Actions.
- The token check at sign-in does not depend on the list.

After a change, read the startup log: warnings start with `[WARN]`, and `Tool filter: N/M tools enabled` shows how many generated operations remain (composites are not counted there).

### Rules for `MCP_POLICY`

`MCP_POLICY` adds call-level rules on top of the operation list. The value is a path to a JSON file or inline JSON: an array of rules, or an object with a `rules` array. Rules can match tool names or outgoing project requests:

| Action | Effect |
|---|---|
| `allow` | The call proceeds. This never re-enables a removed operation. |
| `requireConfirmation` | The call goes through the destructive confirmation flow (a prompt for elicitation-capable clients, `confirm: true` otherwise). |
| `readOnly` | Only read-only operations and `dry_run: true` previews may run; any other matching call is denied. |
| `block` | The call is denied; `reason` replaces the default denial text. |

- Tool names are case-insensitive globs: `*` matches any characters and `?` matches exactly one. Omitted `tool` matches every tool; an empty value is invalid.
- Tool-only rules apply in order, and the first match wins; an unmatched call is allowed. End with `{"tool": "*", "action": "block"}` to deny unmatched calls.
- A project rule such as `{"project":"PROJ-*","action":"readOnly"}` matches a case-sensitive project ID glob (`*` and `?`); it may also specify a `tool` glob. With any project rule, outgoing requests for projects without a matching project rule are refused. `allow`, `readOnly` and `block` are supported; `requireConfirmation` with `project` fails startup. Project `readOnly` permits GET requests and supported `dry_run` previews.
- Project rules refuse cross-project search, global `/projects` and `/jobs` routes, cross-project `/all` operations, global writes (except the project-checked bulk document branch operation), `executeJob`, `generateCompletion`, `setLicense`, string and XUnit imports, document merges from or to master, unknown resource types such as `customfields`, `categories`, `revisions` (linked revisions) and `icons` (project icons), attributes whose name contains `project`, `query`, `path`, `source` or `target` (also custom fields such as `targetRelease`), and SQL queries. Some global metadata reads are permitted.
- GET responses are not filtered: `include` and linked items may expose other projects. Work item links (`linkedWorkItems`) from an allowed project to a `readOnly` project are allowed and may create backlinks; every other relationship that Polarion may write through (for example `plannedIn`, `module`, a backlink source) needs write access. Enum `templateWorkItem`, external link URIs and rich-text macros are not checked. Use a restricted Polarion token as the hard access boundary.
- Code Mode applies rules naming `search` or `execute` exactly to those wrappers; other rules apply to inner operations. Composite dependencies are evaluated individually. An approved composite also approves read-only dependencies matched by the same confirmation rule; other dependencies requiring confirmation are refused. A `dry_run` flag counts only when the tool supports it.
- An invalid policy stops startup with an error naming `MCP_POLICY`.
- The policy can only narrow. Operations removed by `MCP_TOOLS`, `MCP_READ_ONLY` or `X-MCP-Readonly` are not callable at all, so no rule can bring them back, and a policy `allow` never lifts a confirmation required by `MCP_CONFIRM_DESTRUCTIVE`.

Block every delete everywhere, whatever a later rule says:

```
{"rules": [
  {"tool": "delete*", "action": "block", "reason": "Deletes are done in Polarion, not through the assistant"},
  {"tool": "*", "action": "allow"}
]}
```

## Restriction limits

`MCP_TOOLS` and `MCP_READ_ONLY` are enforced by the server: an operation they remove is not listed, not offered inside `execute`, and refused when called by name, on every transport. This also holds against a prompt-injected request. `X-MCP-Readonly` can only narrow one HTTP session further. Settings and exact rules: [Restrict what the AI can do](#profiles-tool-allowlists-and-policy).

`MCP_POLICY` adds tool and project rules. Project IDs use case-sensitive globs, and projects without a matching project rule are refused when any project rule is configured. Project `readOnly` permits GET and supported `dry_run` previews; `requireConfirmation` with `project` fails startup. The policy only narrows existing restrictions.

Project rules refuse global and cross-project searches, global `/projects` and `/jobs` routes, cross-project `/all` operations, global writes (except the project-checked bulk document branch operation), SQL queries, `executeJob`, `generateCompletion`, `setLicense`, string and XUnit imports, document merges from or to master, and unknown resource types such as `customfields`, `categories`, `revisions` (linked revisions) and `icons` (project icons), attributes whose name contains `project`, `query`, `path`, `source` or `target` (also custom fields such as `targetRelease`). Some global metadata reads remain available. GET responses are not filtered, so `include` and linked items may expose other projects. Work item links (`linkedWorkItems`) from an allowed project to a `readOnly` project are allowed and may create backlinks; every other relationship that Polarion may write through (for example `plannedIn`, `module`, a backlink source) needs write access. Enum `templateWorkItem`, external link URIs and rich-text macros are not checked. A restricted Polarion token is the hard access boundary. See [Rules for `MCP_POLICY`](#rules-for-mcp_policy).

Know the limits:

- A listed composite may use the operations it is built from. Review which writes your list allows through composites (`transition_workitem_status`, `run_job_and_wait`, `upload_attachment`).
- A listed operation keeps its full reach. `patchWorkItem` can change any field the user may change; `executeJob` can start any job the user may start.
- The list is one per server, not per user. It is a second fence, not a replacement for least-privilege Polarion roles and tokens.
- Check the startup log after changing the list: misspelled names are ignored with a warning, so an operation you expected may be missing.

## Destructive tool confirmation

By default, reads and writes are allowed without server confirmation. Set `MCP_PROFILE=readonly` or `MCP_READ_ONLY=true` to block writes without prompts. Your MCP client may still ask before a tool call.

`MCP_CONFIRM_DESTRUCTIVE=true` (also enabled by `MCP_PROFILE=safe`) asks for confirmation for deletes and other calls classified as destructive, including names starting with `patchAll*` or containing `bulk`. It does not cover every bulk change: `patchWorkItems` and `postWorkItems` do not prompt. Neither do `patchWorkItem` (including workflow actions), `patchDocument`, `executeJob`, or uploads. `run_job_and_wait` does prompt.

Clients with form elicitation receive a server prompt. Other clients can send `confirm: true` on the first call, which lets the model confirm its own call and does not establish human approval. A `dry_run: true` preview is recommended but not enforced.

With confirmation enabled and writes allowed, Code Mode prompts once for `execute`, even for read-only scripts, except with `dry_run: true`. For 2025 clients with form elicitation, destructive calls inside the script prompt again. For 2026-07-28 clients with form elicitation, the script pauses before each destructive call and resumes after approval without rerunning. The approval wait does not count against the script time limit (60 seconds by default); each approval expires after 120 seconds. A process allows at most 8 paused runs, including 2 per caller (by default one token), and 9 inner approvals per execute. Calls over a limit are not sent. Paused runs live in process memory: retries must reach the same process, so use sticky routing behind a load balancer. A restart or retry elsewhere fails closed. Writes already sent may have succeeded and remain applied after decline, expiry or restart; verify them. For direct calls and the outer `execute` confirmation, used states are remembered in memory only: with `MCP_TOKEN_SECRET` set (HTTP or stdio), a state can be used once more within that period on each other replica sharing the secret, and again after a restart. Each caller (user, token and Polarion instance) can use up to 200 confirmations within that period; at that limit new prompts are refused, and older unused ones can be refused too. A paused script resumes only with the same token and the same tool restrictions (such as `X-MCP-Readonly`). If a retry with a current approval fails, for example because of changed restrictions, authentication, policy or the rate limit, the script stops; calls already sent are not undone. Script-provided `confirm` is ignored. Without form elicitation, `confirm: true` on `execute` only lets the script start: destructive calls inside it are not sent, and writes the script sent before them may remain applied. The confirmation prompt contains the complete tool arguments, with the values of credential-named keys redacted; a client may shorten long text when displaying it.

## Status transition guard

The status guard checks PATCH writes to Work Items when `attributes.status` is set. Sending `workflowAction` together with a body status is refused too. Unchanged status passes. Changed status is refused with matching action IDs and required fields, unavailable reasons, or the available action list. Lookups fail closed and are limited to 25 targets per call; split larger batches. `dry_run` reports refusals as warnings. POST creates and `changeTypeTo` (the enum guard checks the destination type) are outside this guard.

Test Runs and Documents are outside the guard due to REST limitations. In Polarion 2612 Test Run PATCH has no `workflowAction`: direct status writes are the only REST route, skip conditions and functions, and accept invalid status IDs. Call `getWorkflowActionsForTestRun` to inspect reachable targets. Document PATCH accepts `workflowAction`, but REST has no endpoint listing available document actions. Pass an action ID from the project workflow configuration to run the workflow. Direct Document status writes skip conditions and functions and accept any status ID.

An administrator can set `MCP_ALLOW_DIRECT_STATUS_WRITE=true` to bypass the guard; it defaults off and accepts `1`, `true`, `yes` or `on`. Direct writes skip workflow transitions, conditions, functions and cleared fields. There is no per-call override.

<!-- book-nav:start -->
Previous: [Resources and Prompts](resources-and-prompts.md) | Next: [Configuration](configuration.md)
<!-- book-nav:end -->
