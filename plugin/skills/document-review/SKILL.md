---
name: document-review
description: Review a Polarion LiveDoc and propose findings as document or Work Item comments.
---

# Document review

1. Read the LiveDoc with `read_document_markdown` and `get_document_outline`, passing projectId, spaceId and document (the document name). Use the outline to identify sections and Work Items. Use `getDocumentParts` and `getWorkItem` if needed to identify their IDs, and `getLinkedWorkItems` to check traceability.
2. Before proposing findings, read all pages of `getDocumentComments` for projectId, spaceId and documentName, and `getComments` for each relevant projectId and workItemId. Avoid duplicating existing comments; if comments cannot be read, report the limitation and do not post findings for that target.
3. Review ambiguity, untestable wording, contradictions, missing traceability and inconsistent terminology. For each finding give its location, evidence, impact and a specific question or suggested improvement. Separate uncertain findings from confirmed gaps.
4. Prefix every proposed comment with `[AI review YYYY-MM-DD]`, substituting the current date. Preview each intended write with `dry_run: true` and show the findings and targets to the user. Wait for explicit approval before posting; only post approved findings.
5. For a finding about one Work Item, use `postComments` with projectId, workItemId and requestBody. For a document-level finding, use `postDocumentComments` with projectId, spaceId, documentName and requestBody. Each requestBody is `{ "data": [{ "type": "workitem_comments", "attributes": { "text": { "type": "text/plain", "value": "[AI review YYYY-MM-DD] Finding" } } }] }`; for document comments use `document_comments` as the resource type. Submit the approved preview without `dry_run: true`, then read comments back to verify.

Never edit document or Work Item content or use inline anchors. If a write tool is unavailable, for example because of read-only mode or an allowlist, report the findings in chat instead. Do not retry an uncertain write without checking for an existing comment first.
