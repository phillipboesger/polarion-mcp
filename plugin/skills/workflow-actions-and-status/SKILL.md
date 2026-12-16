---
name: workflow-actions-and-status
description: Changes Polarion status with workflow-aware safeguards.
---

# Workflow actions and status

Status changes must respect the project workflow. Direct Work Item and Document status writes require an explicit administrator exception via `MCP_ALLOW_DIRECT_STATUS_WRITE`.

For a Work Item:

1. Call `getWorkflowActionsForWorkItem` with the item's `projectId` and `workItemId`. It lists each action's ID, name, target status, availability (with `unavailableReason`) and the fields, roles or signatures it requires.
2. Pick the action the user means, by name or target status. If the user says "done", prefer the action whose target status matches instead of a literal status ID.
3. Call `patchWorkItem` with `workflowAction` set to that action ID and the required fields filled in. Ask the user for any required field you cannot derive.
4. Read the item back with `getWorkItem` and confirm the new status to the user.

Test Run PATCH has no `workflowAction` parameter. Call `getWorkflowActionsForTestRun`, then set the target `status` with `patchTestRun` only if an available action reaches it. The guard checks reachability, but conditions and functions do not run. Unchanged status passes; failed lookups and batches over 25 targets are refused. `dry_run` reports refusals as warnings.

If the action is unavailable, report `unavailableReason` (for example a missing signature, role or required field) instead of retrying the same call. Setting `status` directly bypasses workflow conditions and functions, so it can leave required approvals and signatures undone.
