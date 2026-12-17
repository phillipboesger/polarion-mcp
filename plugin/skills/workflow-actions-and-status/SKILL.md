---
name: workflow-actions-and-status
description: Changes Polarion status with workflow-aware safeguards.
---

# Workflow actions and status

Status changes must respect the project workflow. Direct Work Item status writes require an explicit administrator exception via `MCP_ALLOW_DIRECT_STATUS_WRITE`; Test Runs and Documents are not guarded.

For a Work Item:

1. Call `getWorkflowActionsForWorkItem` with the item's `projectId` and `workItemId`. It lists each action's ID, name, target status, availability (with `unavailableReason`) and the fields, roles or signatures it requires.
2. Pick the action the user means, by name or target status. If the user says "done", prefer the action whose target status matches instead of a literal status ID.
3. Call `patchWorkItem` with `workflowAction` set to that action ID and the required fields filled in. Ask the user for any required field you cannot derive.
4. Read the item back with `getWorkItem` and confirm the new status to the user.

The status guard applies only to Work Items. Test Run PATCH has no `workflowAction`: direct status writes skip conditions and functions and accept invalid IDs. Use `getWorkflowActionsForTestRun` to inspect reachable targets. Document PATCH accepts `workflowAction`, but REST cannot list document actions. Use an action ID from the project workflow configuration to run the workflow; direct status writes skip conditions and functions and accept any status ID.

If the action is unavailable, report `unavailableReason` (for example a missing signature, role or required field) instead of retrying the same call. Setting `status` directly bypasses workflow conditions and functions, so it can leave required approvals and signatures undone.
