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
