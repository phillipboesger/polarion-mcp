/** Project-bearing segments in Polarion JSON:API resource identifiers. */
export const resourceProjects: Record<string, number[]> = {
  workitems: [0], linkedworkitems: [0, 3], testrecords: [0, 2],
  documents: [0], plans: [0], users: [], enumerations: [], projects: [0],
  collections: [0], pages: [0], testruns: [0], spaces: [0],
  document_attachments: [0], document_comments: [0], document_parts: [0],
  page_attachments: [0], page_comments: [0], testparameter_definitions: [0],
  testrun_attachments: [0], testrun_comments: [0], testparameters: [0],
  testrecord_attachments: [0, 2], teststep_results: [0, 2],
  teststepresult_attachments: [0, 2], workitem_approvals: [0],
  workitem_attachments: [0], workitem_comments: [0], teststeps: [0],
  workrecords: [0], externallylinkedworkitems: [0, 4],
};

/**
 * How a bare body value is authorized:
 * targetProject/targetDocument/part/workItem need write access (unqualified values take the URL project),
 * sourceDocument needs read access, text/flag carry no project. Plural kinds are lists.
 */
export type BodyFieldKind =
  | 'targetProject' | 'sourceDocument' | 'targetDocument' | 'part' | 'workItem'
  | 'parts' | 'workItems' | 'texts' | 'text' | 'flag' | 'entries';

const branchTarget: Record<string, BodyFieldKind> = {
  targetProjectId: 'targetProject', targetSpaceId: 'text', targetDocumentName: 'text',
};

const bulkBranchEntry: Record<string, BodyFieldKind> = {
  ...branchTarget, sourceDocument: 'sourceDocument', sourceRevision: 'text', targetDocumentTitle: 'text',
  initializedFields: 'texts', copyWorkflowStatusAndSignatures: 'flag', overwriteWorkItems: 'flag', updateTitleHeading: 'flag',
};

/** Write tools whose JSON body is not a JSON:API document, by field path. Unlisted fields are refused. */
export const bodyFields: Record<string, Record<string, BodyFieldKind>> = {
  copyDocument: { ...branchTarget, linkOriginalItemsWithRole: 'text', removeOutgoingLinks: 'flag' },
  // `query` is left out on purpose: its reach cannot be determined.
  branchDocument: { ...branchTarget, copyWorkflowStatusAndSignatures: 'flag' },
  branchDocuments: {
    documentConfigurations: 'entries',
    ...Object.fromEntries(Object.entries(bulkBranchEntry).map(([key, kind]) => [`documentConfigurations[].${key}`, kind])),
  },
  reuseCollection: { targetProjectId: 'targetProject', targetCollectionName: 'text' },
  moveToDocument: { targetDocument: 'targetDocument', nextPart: 'part', previousPart: 'part' },
  moveWorkItemsToDocument: {
    targetDocument: 'targetDocument', workItemGroups: 'entries', 'workItemGroups[].nextPart': 'part',
    'workItemGroups[].previousPart': 'part', 'workItemGroups[].workItemIds': 'workItems',
  },
  moveDocumentParts: { after: 'part', before: 'part', parent: 'part' },
  overwriteDocumentParts: { partIds: 'parts' },
};

/** Fields every list entry must carry, because there is no URL project to fall back to. */
export const requiredEntryFields: Record<string, string[]> = {
  branchDocuments: ['sourceDocument', 'targetProjectId'],
};

/** Relationships that only point at a resource; every other relationship needs write access. */
export const readOnlyRelationships = new Set([
  'linkedWorkItems', 'testCase', 'defect', 'summaryDefect', 'template', 'document', 'sourceDocument',
]);

/** Attribute names that look project-bearing but name a resource type. */
export const allowedAttributes: Record<string, string[]> = {
  postProjectEnumeration: ['targetType'],
};

/**
 * Never permitted under project rules: the affected project is not in the request.
 * Merging reads or writes the master document, which may live in any project.
 */
export const refusedTools = new Set([
  'executeJob', 'generateCompletion', 'setLicense', 'mergeDocumentFromMaster', 'mergeDocumentToMaster',
]);

/** `json` is classified like a request body, `parameters` by its own field list; `file` content is not inspected. */
export type PartKind = 'json' | 'parameters' | 'file';

const uploads = (tools: string[], parts: Record<string, PartKind>): Record<string, Record<string, PartKind>> =>
  Object.fromEntries(tools.map(tool => [tool, parts]));

/** Multipart tools and their permitted part names. Unlisted tools and parts are refused. */
export const multipartParts: Record<string, Record<string, PartKind>> = {
  ...uploads([
    'postWorkItemAttachments', 'postTestRunAttachments', 'postDocumentItemAttachments', 'postPageAttachments',
    'postTestRecordAttachments', 'postTestStepResultAttachments',
  ], { resource: 'json', files: 'file' }),
  ...uploads([
    'patchWorkItemAttachment', 'patchTestRunAttachment', 'patchDocumentAttachment',
    'patchPageAttachment', 'patchTestRecordAttachment', 'patchTestStepResultAttachment',
  ], { resource: 'json', content: 'file' }),
  importWordDocument: { parameters: 'parameters', file: 'file' },
  importExcelTestResults: { resource: 'json', file: 'file' },
};

/** Fields of the `parameters` part: names inside the URL space, none of them a path or project. */
export const parameterFields = ['documentName', 'title', 'documentType', 'type', 'configurationId'];
