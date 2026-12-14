---
name: work-item-and-document-editing
description: Edits Polarion Work Items and Documents including JSON:API bodies, composite IDs, rich text, custom fields and document parts.
---

# Work Item and Document editing

Bodies follow JSON:API. A single resource is `{"data": {"type": "workitems", "attributes": {...}, "relationships": {...}}}`; batch calls send a `data` array.

IDs are composite: a Work Item is `PROJECT/WI-1`, a Document is `PROJECT/SPACE/DocumentName`. Path tools take the parts separately (`projectId`, `workItemId`); payloads such as link targets take the combined string.

- Rich text: `description` and similar fields are `{"type": "text/html", "value": "..."}`. For new content use `{"type":"text/markdown","value":"..."}`. Do not write an edited `value_markdown` copy back: images, macros and table formatting can be lost. Preserve existing HTML when editing.
- Custom fields: keys are Polarion field IDs and values are stored IDs, not display labels. Check names and types with `getFieldsMetadataForWorkItem` or `getProjectFieldsMetadata`, and check enum options with `getAvailableEnumOptionsForWorkItemType`.
- Enum and user fields: send the option or user ID. A label sent instead of an ID is refused, with the ID to use.
- Documents: read the structure with `getDocumentParts`, then edit with `postDocumentParts`, `patchDocumentParts` or `deleteDocumentParts`. Work Items live inside Documents; `moveWorkItemsToDocument` moves them between Documents.

For `patchWorkItem` and `patchDocument`, always read `updated` and pass it as `expected_updated` in the preview and write. A change between the check and write is not detected.

Preview every write with `dry_run: true` first (see the safe-writes skill). After the write, read the item back with `getWorkItem` or `getDocument` and show the user the resulting field values.
