# Use and skills

## Your first request

Ask your assistant: “List the projects I can access in Polarion.” A useful answer names the projects returned and makes clear if access or a connection failed. Give a project ID in later requests to narrow the search. Check the results against Polarion when accuracy matters.

## Everyday tasks

- “Find open requirements in project P and show their IDs and titles.”
- “Show the details and links for work item P-123.”
- “Preview changing the title of P-123 to New title, then show me the result.”
- “Read the outline of the LiveDoc in project P, space S, named Specification.”
- “Review this LiveDoc for unclear requirements and suggest comments.”
- “Find requirements without linked test cases in project P.”
- “Summarize the records in test run R in project P.”

For changes, ask for a `dry_run` preview first, review it, and verify the result. Your Polarion permissions and server settings determine what is available. See [safe writing](safe-writing.md).

## Skills

Skills give your assistant task-specific instructions. In Claude Code, install the [plugin](../plugin/README.md) with `/plugin install polarion-mcp --marketplace phillipboesger/polarion-mcp`. The server also serves skills to clients that support Skills over MCP; client support varies. Ask for the task in ordinary language.

| Skill | Purpose and example request |
| --- | --- |
| `requirement-authoring` | Draft verifiable requirements. “Draft requirements for this feature.” |
| `polarion-query-syntax` | Construct search queries. “Find open requirements assigned to me.” |
| `reporting-and-bulk-queries` | Page through results for reports. “Summarize open items by status.” |
| `document-review` | Review a LiveDoc and propose comments. “Review this document for ambiguity.” |
| `traceability-audit` | Find gaps in linked items. “Find requirements without tests.” |
| `test-management` | Manage test runs and results. “Summarize this test run.” |
| `safe-writes` | Preview and verify changes. “Preview this change before applying it.” |
| `work-item-and-document-editing` | Edit items and documents. “Update this item's title.” |
| `workflow-actions-and-status` | Use workflow actions safely. “Show available actions for this item.” |

```mermaid
flowchart LR
    A["Authoring: requirement authoring"]
    B["Querying and reporting: query syntax, reporting"]
    C["Review and traceability: document review, traceability audit"]
    D["Testing: test management"]
    E["Workflow and safe writes: safe writes, editing, workflow actions"]
    A --> B --> C --> D --> E
```

Figure 5: The nine skills grouped by task.

## How the assistant finds operations

By default, Code Mode exposes `search` to find operations and `execute` to call them. For example, the assistant can search for “work items” and execute the relevant read operation. See [Code Mode](code-mode.md) and the [tool catalogue](tool-catalogue.md).

MCP resources offer guides and read-only views, while prompts provide guided workflows. Availability depends on client support; see [resources and prompts](resources-and-prompts.md).

<!-- book-nav:start -->
Previous: [Recipe C: host a server](guides/server-docker.md) | Next: [Control what the AI can change](safe-writing.md)
<!-- book-nav:end -->
