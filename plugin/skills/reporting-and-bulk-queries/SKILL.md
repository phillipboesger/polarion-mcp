---
name: reporting-and-bulk-queries
description: Queries and pages Polarion data for reports with Lucene filters, sparse fields, related includes and paging.
---

# Reporting and bulk queries

## Choosing the call

- One project: `getWorkItems` (Work Items) or `getDocuments` (Documents) with `projectId`.
- Every project: `getAllWorkItems`, `getAllDocuments` or `getAllSpaces`. These are heavier; use them only when a cross-project report is the goal.

## Filters

`query` takes Lucene syntax, e.g. `type:defect AND status:(open OR inprogress)`. Field names, escaping and enum IDs are covered by the polarion-query-syntax skill.

## Keeping responses small

- `fields`: sparse fieldset, e.g. `{"workitems": "id,title,status"}`.
- `include`: embed related resources in the same call, e.g. `author,attachments`, instead of one follow-up call per relation.
- `response_format: "concise"` trims redundant metadata on list results.

## Paging

`page[size]` caps each page and `page[number]` selects the page; `meta.totalCount` says how many items exist in total. Sort with `sort`, e.g. `-updated,title`. For a bounded report set `max_items` and stop there; do not loop over every page without a limit.

In the report, state the exact query and the row count. When numbers will be quoted, either fetch the complete set or state the page bounds so the reader knows what was measured.
