---
name: workflow-actions-and-status
description: Changes Polarion Work Item and Test Run status through workflow actions instead of raw status writes.
---

# Workflow actions and status

Status changes must respect the project workflow. Write `status` directly only when the user explicitly asks to bypass the workflow.

For a Work Item:

1. Call `getWorkflowActionsForWorkItem` with the item's `projectId` and `workItemId`. It lists each action's ID, name, target status, availability (with `unavailableReason`) and the fields, roles or signatures it requires.
2. Pick the action the user means, by name or target status. If the user says "done", prefer the action whose target status matches instead of a literal status ID.
3. Call `patchWorkItem` with `workflowAction` set to that action ID and the required fields filled in. Ask the user for any required field you cannot derive.
4. Read the item back with `getWorkItem` and confirm the new status to the user.

Test Runs work the same way: `getWorkflowActionsForTestRun`, then `patchTestRun` with `workflowAction`.

If the action is unavailable, report `unavailableReason` (for example a missing signature, role or required field) instead of retrying the same call. Setting `status` directly bypasses workflow conditions and functions, so it can leave required approvals and signatures undone.
