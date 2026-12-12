---
name: test-management
description: Manages Polarion test runs, test records and step results, and imports xUnit or Excel test results.
---

# Test management

1. Find the run with `getTestRuns` (add a Lucene `query`, e.g. `status:open AND title:"regression"`) and confirm the exact run with `getTestRun`.
2. List the executed cases with `getTestRecords`. Read one record's detail with `getTestRecord` and its steps with `getTestSteps` or `getTestStepResults`.
3. Record verdicts with `postTestRecords` (new results) or `patchTestRecords` and `patchTestStepResults` (corrections). Send a `dry_run: true` preview first and wait for user approval before writing.
4. Prefer importing machine results over typing them: `importXUnitTestResults` for JUnit, NUnit or xUnit XML, `importExcelTestResults` for spreadsheets. Check the import summary before treating results as final.
5. Transition the run itself with `getWorkflowActionsForTestRun`, then `patchTestRun` with `workflowAction` (see the workflow-actions-and-status skill).

Test record and step result fields follow the project's Test Run configuration. Check field names, types and enum values with `getFieldsMetadataForTestRun` and `getFieldsMetadataForTestRecord`, and check available parameters with `getTestRunTestParameters`.

Never delete records or runs (`deleteTestRecord`, `deleteTestRun`) without an explicit user request for exactly that object.
