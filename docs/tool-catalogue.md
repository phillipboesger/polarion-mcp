# Tool catalogue

Code Mode exposes search and execute; execute can call these operations as `polarion.<name>`. Set `MCP_MODE=full` to expose them as tools.

## actions

| Name | Description | Access |
|---|---|---|
| `getGlobalFieldsMetadata` | Returns fields for the resource type and its artifact type in the Global context. | Read |
| `getProjectFieldsMetadata` | Returns fields for the resource type and its artifact type in the Project context. | Read |
| `moveProjectAction` | Moves project to a different location. | Write |
| `unmarkProject` | Removes the Polarion project marker from a project so it no longer appears or works as a project, while its data stays in the repository and can be re-registered later with `markProject`. | Write |
| `createProject` | Creates a new Polarion project and returns the created project resource. | Write |
| `markProject` | Registers an existing repository folder as a Polarion project (the inverse of `unmarkProject`): `requestBody` names the repository `location`, the new `projectId`, its `trackerPrefix`, and optionally a `templateId`. | Write |

## collections

| Name | Description | Access |
|---|---|---|
| `getCollections` | Returns a list of Collections. | Read |
| `postCollections` | Creates Collections from the supplied JSON:API resource data and returns the created resources. | Write |
| `deleteCollections` | Deletes a list of Collections. | Write |
| `getCollection` | Returns the specified Collection. | Read |
| `deleteCollection` | Deletes the specified Collection. | Write |
| `patchCollections` | Updates one Collection’s attributes from the supplied JSON:API request body. | Write |
| `closeCollection` | Closes one Collection, changing its lifecycle state while retaining its contents. | Write |
| `getFieldsMetadataForCollection` | Returns the field definitions that apply to one specific Collection, keyed by field ID: each field's label and type kind (primitive such as `string`/`date`/`text/html`, list, structure, or enumeration with its enum name), including the custom fields configured for its type. | Read |
| `reopenCollection` | Reopens one previously closed Collection so it can be used again. | Write |
| `reuseCollection` | Starts a new use cycle for one Collection while retaining the existing collection history. | Write |
| `getCollectionsRelationship` | Returns the resource identifiers linked from one Collection through a single named relationship, as JSON:API linkage (`{type, id}` entries) without the related resources' attributes. | Read |
| `postCollectionsRelationships` | Adds relationship links to one Collection without replacing its other links. | Write |
| `deleteCollectionsRelationship` | Removes the named relationship from one Collection; the related resource itself is not deleted. | Write |
| `patchCollectionsRelationships` | Replaces relationship linkage on one Collection with the supplied relationship data. | Write |

## customfields

| Name | Description | Access |
|---|---|---|
| `postGlobalCustomFields` | Creates a list of Custom Fields in the Global context. | Write |
| `getGlobalCustomFields` | Returns the defined Custom Fields for the resource type and artifact type in the Global context. | Read |
| `deleteGlobalCustomFields` | Deletes the specified Custom Field configuration from the Global context. | Write |
| `patchGlobalCustomFields` | Replaces the entire list of global Custom Fields for one resource type and target type: fields missing from `requestBody` are deleted, not merged. | Write |
| `postProjectCustomFields` | Creates a list of Custom Fields in the Project context. | Write |
| `getProjectCustomFields` | Returns the defined Custom Fields for the resource type and artifact type in the Project context. | Read |
| `deleteProjectCustomFields` | Deletes the specified Custom Field configuration from the Project context. | Write |
| `patchCustomField` | Replaces the entire list of Custom Fields of one project for one resource type and target type: fields missing from `requestBody` are deleted, not merged. | Write |

## documents

| Name | Description | Access |
|---|---|---|
| `getAllDocuments` | Returns a list of Documents from all Projects. | Read |
| `branchDocuments` | Creates branches for multiple source LiveDocs and returns an asynchronous `jobs` resource. | Write |
| `getDocuments` | Returns a list of Documents from the Project context. | Read |
| `getAvailableEnumOptionsForDocumentType` | Returns the enumeration options that may be set on one field for a Document type (e.g. | Read |

## enumerations

| Name | Description | Access |
|---|---|---|
| `getGlobalEnumerations` | Returns a list of Enumerations from the Global context. | Read |
| `postGlobalEnumeration` | Creates a list of Enumerations in the Global context. | Write |
| `getGlobalEnumeration` | Returns the specified Enumeration from the Global context. | Read |
| `deleteGlobalEnumeration` | Deletes the specified Enumeration from the Global context. | Write |
| `patchGlobalEnumeration` | Replaces the entire option list of one global Enumeration: options missing from `requestBody` are deleted, not merged. | Write |
| `getDefaultIcons` | Returns a list of Icons from the default context. | Read |
| `getDefaultIcon` | Returns the specified Icon from the default context. | Read |
| `getGlobalIcons` | Returns a list of Icons from the Global context. | Read |
| `postGlobalIcons` | Icons are identified by order. | Write |
| `getGlobalIcon` | Returns the specified Icon from the Global context. | Read |
| `getProjectEnumerations` | Returns a list of Enumerations from the Project context. | Read |
| `postProjectEnumeration` | Creates a list of Enumerations in the Project context. | Write |
| `getProjectEnumeration` | Returns the specified Enumeration from the Project context. | Read |
| `deleteProjectEnumeration` | Deletes the specified Enumeration from the Project context. | Write |
| `patchProjectEnumeration` | Replaces the entire option list of one Enumeration in a project: options missing from `requestBody` are deleted, not merged. | Write |
| `getProjectIcons` | Returns a list of Icons from the Project context. | Read |
| `postProjectIcons` | Icons are identified by order. | Write |
| `getProjectIcon` | Returns the specified Icon from the Project context. | Read |

## jobs

| Name | Description | Access |
|---|---|---|
| `getJobs` | Returns the list of Jobs. | Read |
| `getJob` | Returns the specified Job. | Read |
| `getJobResultFileContent` | Downloads one result file produced by a finished asynchronous job (e.g. | Read |
| `getJobLogContent` | Downloads the plain-text execution log for one asynchronous Polarion job. | Read |
| `executeJob` | Starts a Polarion asynchronous job and returns its `jobs` resource; this response means the job was accepted, not that it finished. | Write |

## license

| Name | Description | Access |
|---|---|---|
| `getLicense` | Returns the server-wide license limits as current count vs. | Read |
| `patchLicense` | Updates the server license configuration from the supplied request body. | Write |
| `getLicenseAssignments` | Returns a list of License Assignments. | Read |
| `patchLicenseAssignments` | Updates the License Assignments of multiple users. | Write |
| `getLicenseAssignmentsForUser` | Returns the specified License Assignment. | Read |
| `patchLicenseAssignment` | Updates a user's License Assignment. | Write |
| `getLicenseTypes` | Returns a list of available License Types. | Read |
| `getLicenseSlots` | Returns information on the available License Slots. | Read |
| `postLicenseSlots` | Creates a list of group License Slots. | Write |
| `deleteLicenseSlots` | Deletes specified license slots from the Polarion server. | Write |
| `getLicenseSlot` | Returns the specified License Slot. | Read |
| `getLicenseSlotsRelationship` | Returns the identifiers linked to one license slot through a single named relationship, as JSON:API linkage without attributes. | Read |
| `postLicenseSlotsRelationship` | Creates a list of License Slot Relationships. | Write |
| `deleteLicenseSlotsRelationship` | Deletes a list of License Slot Relationships. | Write |
| `patchLicenseSlotsRelationship` | Updates a list of License Slot Relationships. | Write |

## llms

| Name | Description | Access |
|---|---|---|
| `getLlms` | Returns the Large Language Models configured on this Polarion server for its built-in AI features (ID and name), paginated. | Read |
| `generateCompletion` | Generates a chat completion using a Large Language Model (LLM). | Write |

## metadata

| Name | Description | Access |
|---|---|---|
| `getMetadata` | Returns server-wide Polarion REST metadata available to REST API users. | Read |

## other

| Name | Description | Access |
|---|---|---|
| `getProjects` | Returns a list of Projects. | Read |
| `getProject` | Returns the specified Project. | Read |
| `deleteProject` | Permanently deletes a Polarion project and its project data, including contained resources; this cannot be recovered through the API. | Write |
| `patchProject` | Updates one Polarion project’s attributes from the supplied JSON:API request body. | Write |

## pages

| Name | Description | Access |
|---|---|---|
| `getAllPages` | Returns a list of Pages from all Projects and Pages on the Repository level. | Read |
| `getGlobalPages` | Lists Rich Pages across repository spaces, subject to the signed-in user’s global repository read permissions; returns an empty page when no matching pages are visible. | Read |
| `getPages` | Returns a list of Pages from the Project context. | Read |

## plans

| Name | Description | Access |
|---|---|---|
| `getPlans` | Returns a list of Plans. | Read |
| `postPlans` | Creates a list of Plans. | Write |
| `deletePlans` | Deletes a list of Plans. | Write |
| `getPlan` | Returns the specified Plan. | Read |
| `deletePlan` | Deletes the specified Plan. | Write |
| `patchPlan` | Updates one Plan’s attributes from the supplied JSON:API request body. | Write |
| `getFieldsMetadataForPlan` | Returns the field definitions that apply to one specific Plan, keyed by field ID: each field's label and type kind (primitive such as `string`/`date`/`text/html`, list, structure, or enumeration with its enum name), including the custom fields configured for its type. | Read |
| `getPlanRelationship` | Returns the resource identifiers linked from one Plan through a single named relationship, as JSON:API linkage (`{type, id}` entries) without the related resources' attributes. | Read |
| `postPlanRelationships` | Adds relationship links to one Plan while retaining existing links. | Write |
| `deletePlanRelationship` | Removes the named relationship from one Plan without deleting the related resource. | Write |
| `patchPlanRelationships` | Updates a list of Plan Relationships. | Write |

## projecttemplates

| Name | Description | Access |
|---|---|---|
| `getProjectTemplates` | Returns the project templates available on the server (ID, name, description, whether it is the default, and its parameters), paginated. | Read |

## revisions

| Name | Description | Access |
|---|---|---|
| `getRevisions` | Returns repository revisions (commits) with author, timestamp, and commit message, paginated and filterable with `query`. | Read |
| `getRevision` | Returns one repository revision (commit) by its number: author, timestamp, and commit message. | Read |

## roles

| Name | Description | Access |
|---|---|---|
| `getRole` | Returns one global role (e.g. | Read |

## spaces

| Name | Description | Access |
|---|---|---|
| `getAllSpaces` | Returns a list of Spaces from all Projects and the Repository level. | Read |
| `getProjectSpaces` | Returns a list of Spaces for the specified Project. | Read |
| `postProjectSpaces` | Creates a list of Spaces for the specified Project. | Write |
| `deleteProjectSpaces` | Deletes a list of Spaces for the specified Project. | Write |
| `getProjectSpace` | Returns the specified Space. | Read |
| `deleteProjectSpace` | Deletes the specified Space from the specified Project. | Write |
| `patchProjectSpace` | Updates the specified Space. | Write |
| `getSpaceDocuments` | Returns a list of Documents from a given Project Space. | Read |
| `postDocuments` | Creates a list of Documents. | Write |
| `getDocument` | Returns the specified Document. | Read |
| `patchDocument` | Updates attributes of one LiveDoc using its JSON:API request body; only supplied attributes change. | Write |
| `branchDocument` | Creates a branched LiveDoc and returns an asynchronous `jobs` resource. | Write |
| `copyDocument` | Copies one LiveDoc into a target project and space, creating a new document while leaving the source unchanged. | Write |
| `getFieldsMetadataForDocument` | Returns the field definitions that apply to one specific Document, keyed by field ID: each field's label and type kind (primitive such as `string`/`date`/`text/html`, list, structure, or enumeration with its enum name), including the custom fields configured for its type. | Read |
| `mergeDocumentFromMaster` | Merges Master Work Item changes to the specified Branched Document. | Write |
| `mergeDocumentToMaster` | Merges the selected branched LiveDoc content into its master document and returns the merge job/result. | Write |
| `getDocumentAttachments` | Returns a list of Document Attachments. | Read |
| `postDocumentItemAttachments` | Uploads one or more new files as attachments of a Document in a single multipart request: `requestBody.resource.data` holds one metadata entry (`fileName`, optional `title`) per file, and `requestBody.files` holds the base64-encoded file bytes at the same array index as each metadata entry. | Write |
| `getDocumentAttachment` | Returns the specified Document Attachment. | Read |
| `patchDocumentAttachment` | Updates one existing Document attachment: its metadata (e.g. | Write |
| `getDocumentAttachmentContent` | Downloads the raw file content of one Document attachment. | Read |
| `getDocumentComments` | Returns a list of Document Comments. | Read |
| `postDocumentComments` | Creates comments on one LiveDoc and returns the created comment resources. | Write |
| `getDocumentComment` | Returns the specified Document Comment. | Read |
| `patchDocumentComment` | Updates the text or supported attributes of one comment on a LiveDoc. | Write |
| `getAvailableEnumOptionsForDocument` | Returns the enumeration options that may be set on one field of one existing Document (ID, name, color/icon), narrowed by that Document's type. | Read |
| `getCurrentEnumerationOptionsForDocument` | Returns the enumeration option(s) currently selected in one field of one Document, resolved to full option objects (ID, name, color/icon) rather than the bare stored ID. | Read |
| `getDocumentParts` | Returns a list of Document Parts. | Read |
| `postDocumentParts` | Adds structured parts to a LiveDoc and returns the created parts. | Write |
| `deleteDocumentParts` | Deletes a list of Document Parts. | Write |
| `patchDocumentParts` | Updates a list of Document Parts. | Write |
| `getDocumentPart` | Returns the specified Document Part. | Read |
| `moveDocumentParts` | Reorders or relocates parts within a LiveDoc using the requested part IDs and target position. | Write |
| `overwriteDocumentParts` | Replaces the parts of a LiveDoc with the supplied part list. | Write |
| `importWordDocument` | Imports a Word document as a Polarion LiveDoc, creating or updating document content according to the request options. | Write |
| `getSpacePages` | Lists Rich Pages in the specified project space and returns the paginated JSON:API page collection. | Read |
| `postPages` | Creates Rich Pages in the specified project space from JSON:API resource data and returns the new page resources. | Write |
| `getPage` | Returns the specified Page. | Read |
| `deletePage` | Permanently deletes one Rich Page and its content; this cannot be undone through this API. | Write |
| `patchRichPage` | Updates one Rich Page (wiki-style page): its `title` and/or its HTML `homePageContent`, sent as `requestBody.data.attributes`. | Write |
| `getPageAttachments` | Returns a list of Page Attachments. | Read |
| `postPageAttachments` | Uploads one or more new files as attachments of a Rich Page in a single multipart request: `requestBody.resource.data` holds one metadata entry (`fileName`, optional `title`) per file, and `requestBody.files` holds the base64-encoded file bytes at the same array index as each metadata entry. | Write |
| `getPageAttachment` | Returns the specified Page Attachment. | Read |
| `deletePageAttachment` | Deletes the specified Page Attachment. | Write |
| `patchPageAttachment` | Updates one existing Rich Page attachment: its metadata (e.g. | Write |
| `getPageAttachmentContent` | Downloads the raw file content of one Rich Page attachment. | Read |
| `getPageComments` | Returns a list of Page Comments. | Read |
| `postPageComments` | Creates comments on one Rich Page and returns the created comment resources. | Write |
| `getPageComment` | Returns the specified Page Comment. | Read |
| `patchPageComment` | Updates the text or supported attributes of one comment on a Rich Page. | Write |
| `getPageRelationships` | Returns the resource identifiers linked from one Rich Page through a single named relationship, as JSON:API linkage (`{type, id}` entries) without the related resources' attributes. | Read |
| `postPageRelationships` | Adds relationship links to one Rich Page while preserving existing linkage. | Write |
| `deletePageRelationships` | Deletes a list of Page Relationships. | Write |
| `patchPageRelationships` | Replaces relationship linkage on one Rich Page. | Write |
| `getRepositorySpaces` | Returns a list of all Spaces at the Repository level. | Read |
| `postRepositorySpaces` | Creates a list of Spaces on the Repository level. | Write |
| `deleteRepositorySpaces` | Deletes a list of Spaces at the Repository level. | Write |
| `getRepositorySpace` | Returns the specified Space at the Repository level. | Read |
| `deleteRepositorySpace` | Deletes the specified Space from the Repository. | Write |
| `patchRepositorySpace` | Updates the specified Space at the Repository level. | Write |
| `getRepositorySpacePages` | Returns the Rich Pages in one space at the repository (server) level, outside any project, paginated and filterable with `query`. | Read |

## testparameterdefinitions

| Name | Description | Access |
|---|---|---|
| `getProjectTestParameterDefinitions` | Returns a list of Test Parameter Definitions for the specified Project. | Read |
| `postProjectTestParameterDefinitions` | Creates Test Parameter Definitions for a project. | Write |
| `deleteProjectTestParameterDefinitions` | Deletes a list of Test Parameter Definitions for the specified Project. | Write |
| `getProjectTestParameterDefinition` | Returns the specified Test Parameter Definition for the specified Project. | Read |
| `deleteProjectTestParameterDefinition` | Deletes the specified Test Parameter Definition for the specified Project. | Write |

## testruns

| Name | Description | Access |
|---|---|---|
| `getTestRuns` | Returns a list of Test Runs. | Read |
| `postTestRuns` | Creates a list of Test Runs. | Write |
| `deleteTestRuns` | Deletes a list of Test Runs. | Write |
| `patchTestRuns` | Updates Test Runs. | Write |
| `getTestRun` | Returns the specified Test Run. | Read |
| `deleteTestRun` | Deletes the specified Test Run. | Write |
| `patchTestRun` | Updates one Test Run. | Write |
| `getExportExcelTests` | Starts an asynchronous export of one Test Run's test cases to an Excel workbook, optionally filtered with `query`, ordered with `sortBy`, and shaped by an export `template`. | Read |
| `getFieldsMetadataForTestRun` | Returns the field definitions that apply to one specific Test Run, keyed by field ID: each field's label and type kind (primitive such as `string`/`date`/`text/html`, list, structure, or enumeration with its enum name), including the custom fields configured for its type. | Read |
| `getWorkflowActionsForTestRun` | Returns the workflow actions (transitions) possible from one Test Run's current status, each with its action ID, name, target status, whether it is available to the calling user (with an `unavailableReason` if not), and the fields, roles, or signatures it requires. | Read |
| `importExcelTestResults` | Imports test results from an Excel file into the specified Test Run and changes its execution data. | Write |
| `importXUnitTestResults` | Imports XUnit test results. | Write |
| `getTestRunAttachments` | Lists attachment metadata on one Test Run. | Read |
| `postTestRunAttachments` | Uploads one or more new files as attachments of a Test Run in a single multipart request: `requestBody.resource.data` holds one metadata entry (`fileName`, optional `title`) per file, and `requestBody.files` holds the base64-encoded file bytes at the same array index as each metadata entry. | Write |
| `deleteTestRunAttachments` | Deletes a list of Test Run Attachments. | Write |
| `getTestRunAttachment` | Returns metadata for one attachment on a Test Run, including its file name and content type. | Read |
| `deleteTestRunAttachment` | Deletes the specified Test Run Attachment. | Write |
| `patchTestRunAttachment` | Updates one existing Test Run attachment: its metadata (e.g. | Write |
| `getTestRunAttachmentContent` | Downloads one Test Run attachment and returns its file bytes as image, text, or embedded-resource content. | Read |
| `getTestRunComments` | Returns a list of Test Run Comments. | Read |
| `postTestRunComments` | Creates comments on one Test Run and returns the created comment resources. | Write |
| `patchTestRunComments` | Updates a list of Test Run Comments. | Write |
| `getTestRunComment` | Returns the specified Test Run Comment. | Read |
| `patchTestRunComment` | Updates the specified Test Run Comment. | Write |
| `getTestRunTestParameterDefinitions` | Returns a list of Test Parameter Definitions for the specified Test Run. | Read |
| `postTestRunParameterDefinitions` | Creates parameter definitions for one Test Run. | Write |
| `getTestRunTestParameterDefinition` | Returns the specified Test Parameter Definition for the specified Test Run. | Read |
| `deleteTestRunTestParameterDefinition` | Deletes the specified Test Parameter Definition for the specified Test Run. | Write |
| `getTestRunTestParameters` | Returns a list of Test Parameters for the specified Test Run. | Read |
| `postTestRunTestParameters` | Creates Test Parameter values for a Test Run and iteration. | Write |
| `deleteTestRunTestParameters` | Deletes a list of Test Parameters for the specified Test Run. | Write |
| `getTestRunTestParameter` | Returns the specified Test Parameter for the specified Test Run. | Read |
| `deleteTestRunTestParameter` | Deletes the specified Test Parameter for the specified Test Run. | Write |
| `getTestRecords` | Returns a list of Test Records. | Read |
| `postTestRecords` | Creates Test Record executions in a Test Run iteration from the supplied case references and result data. | Write |
| `patchTestRecords` | Updates a list of Test Records. | Write |
| `getTestRecord` | Returns the specified Test Record. | Read |
| `deleteTestRecord` | Deletes one Test Record execution in a Test Run iteration, not the Test Case definition. | Write |
| `patchTestRecord` | Updates the specified Test Record. | Write |
| `getFieldsMetadataForTestRecord` | Returns the field definitions that apply to one specific Test Record (one test case execution within a Test Run iteration), keyed by field ID: each field's label and type kind (primitive such as `string`/`date`/`text/html`, list, structure, or enumeration with its enum name), including the custom fields configured for its type. | Read |
| `getTestRecordAttachments` | Returns a list of Test Record Attachments. | Read |
| `postTestRecordAttachments` | Uploads one or more new files as attachments of a Test Record in a single multipart request: `requestBody.resource.data` holds one metadata entry (`fileName`, optional `title`) per file, and `requestBody.files` holds the base64-encoded file bytes at the same array index as each metadata entry. | Write |
| `deleteTestRecordAttachments` | Deletes a list of Test Record Attachments. | Write |
| `getTestRecordAttachment` | Returns the specified Test Record Attachment. | Read |
| `deleteTestRecordAttachment` | Deletes the specified Test Record Attachment. | Write |
| `patchTestRecordAttachment` | Updates one existing Test Record attachment: its metadata (e.g. | Write |
| `getTestRecordAttachmentContent` | Downloads the raw file content of one Test Record attachment. | Read |
| `getTestRecordTestParameters` | Returns a list of Test Parameters for the specified Test Record. | Read |
| `postTestRecordTestParameters` | Creates a list of Test Parameters for the specified Test Record. | Write |
| `getTestRecordTestParameter` | Returns the specified Test Parameter for the specified Test Record. | Read |
| `deleteTestRecordTestParameter` | Removes one parameter value from a Test Record execution without deleting the record or Test Case. | Write |
| `getTestStepResults` | Lists the execution results for steps in one Test Record, including result values and step references. | Read |
| `postTestStepResults` | Creates execution results for Test Steps in a Test Record. | Write |
| `patchTestStepResults` | Updates a list of Test Step Results. | Write |
| `getTestStepResult` | Returns the specified Test Step Result. | Read |
| `patchTestStepResult` | Updates the specified Test Step Result. | Write |
| `getTestStepResultAttachments` | Returns a list of Attachments for the specified Test Step Result. | Read |
| `postTestStepResultAttachments` | Uploads one or more new files as attachments of a Test Step Result in a single multipart request: `requestBody.resource.data` holds one metadata entry (`fileName`, optional `title`) per file, and `requestBody.files` holds the base64-encoded file bytes at the same array index as each metadata entry. | Write |
| `deleteTestStepResultAttachments` | Deletes a list of Test Step Result Attachments. | Write |
| `getTestStepResultAttachment` | Returns the specified Test Step Result Attachment for the specified Test Record. | Read |
| `deleteTestStepResultAttachment` | Deletes the specified Test Step Result Attachment. | Write |
| `patchTestStepResultAttachment` | Updates one existing Test Step Result attachment: its metadata (e.g. | Write |
| `getTestStepResultAttachmentContent` | Downloads the raw file content of one Test Step Result attachment. | Read |

## user

| Name | Description | Access |
|---|---|---|
| `getCurrentUser` | Returns the Polarion user represented by the bearer token or active session, including that user’s profile fields. | Read |

## usergroups

| Name | Description | Access |
|---|---|---|
| `getUserGroup` | Returns one user group: its ID, name, description, member users, and the global and project roles it grants. | Read |

## users

| Name | Description | Access |
|---|---|---|
| `getUsers` | Returns a list of Users. | Read |
| `postUsers` | Creates Polarion user accounts from the supplied user resource data. | Write |
| `getUser` | Returns the specified User. | Read |
| `patchUser` | Updates profile attributes for one user from the supplied JSON:API request body. | Write |
| `getAvatar` | Downloads the avatar image of one user. | Read |
| `getFieldsMetadataForUser` | Returns the field definitions that apply to one specific User, keyed by field ID: each field's label and type kind (primitive such as `string`/`date`/`text/html`, list, structure, or enumeration with its enum name), including the custom fields configured for its type. | Read |
| `setLicense` | Sets the User's license. | Write |
| `updateAvatar` | Replaces one user avatar image using the supplied image content. | Write |

## workitems

| Name | Description | Access |
|---|---|---|
| `getAllWorkItems` | Returns a list of Work Items from all Projects. | Read |
| `deleteAllWorkItems` | Deletes a list of Work Items from the Global context. | Write |
| `patchAllWorkItems` | Updates Work Items across projects. | Write |
| `getWorkItems` | Returns a list of Work Items. | Read |
| `postWorkItems` | Creates a list of Work Items. | Write |
| `deleteWorkItems` | Deletes a list of Work Items. | Write |
| `patchWorkItems` | Updates multiple Work Items. | Write |
| `getWorkItem` | Returns the specified Work Item. | Read |
| `patchWorkItem` | Updates one Work Item. | Write |
| `getFieldsMetadataForWorkItem` | Returns the field definitions that apply to one specific Work Item, keyed by field ID: each field's label and type kind (primitive such as `string`/`date`/`text/html`, list, structure, or enumeration with its enum name), including the custom fields configured for its type. | Read |
| `getWorkflowActionsForWorkItem` | Returns the workflow actions (transitions) possible from one Work Item's current status, each with its action ID, name, target status, whether it is available to the calling user (with an `unavailableReason` if not), and the fields, roles, or signatures it requires. | Read |
| `moveFromDocument` | Removes one Work Item from the Document that currently contains it and returns it to the project's plain Work Item tracker. | Write |
| `moveToDocument` | Moves one existing Work Item from the project tracker into a LiveDoc and returns the move result. | Write |
| `getWorkItemApprovals` | Returns the approval entries on one Work Item: each approver (user) and their approval status (`waiting`, `approved`, `disapproved`). | Read |
| `postWorkItemApprovals` | Adds approval entries for users on one Work Item. | Write |
| `deleteApprovals` | Deletes a list of Work Item Approvals. | Write |
| `patchWorkItemApprovals` | Updates multiple approval entries on one Work Item using the supplied approval list. | Write |
| `getWorkItemApproval` | Returns one user's approval entry on a Work Item, addressed by that user's ID: the approver and their status (`waiting`, `approved`, `disapproved`). | Read |
| `deleteApproval` | Deletes the specified Work Item Approval. | Write |
| `patchWorkItemApproval` | Updates one approver’s decision on a Work Item approval entry. | Write |
| `getWorkItemAttachments` | Returns a list of Work Item Attachments. | Read |
| `postWorkItemAttachments` | Uploads one or more new files as attachments of a Work Item in a single multipart request: `requestBody.resource.data` holds one metadata entry (`fileName`, optional `title`) per file, and `requestBody.files` holds the base64-encoded file bytes at the same array index as each metadata entry. | Write |
| `getWorkItemAttachment` | Returns the specified Work Item Attachment. | Read |
| `deleteWorkItemAttachment` | Deletes the specified Work Item Attachment. | Write |
| `patchWorkItemAttachment` | Updates one existing Work Item attachment: its metadata (e.g. | Write |
| `getWorkItemAttachmentContent` | Downloads the raw file content of one Work Item attachment. | Read |
| `getBacklinkedWorkItems` | Returns Work Items with an incoming link to the specified Work Item, paginated. | Read |
| `postBacklinkedWorkItems` | Creates incoming Work Item links to the specified target from the Work Items in the request body. | Write |
| `getComments` | Lists comments associated with one Work Item. | Read |
| `postComments` | Creates comments on the specified Work Item or resource using the request body and returns the created comment resources. | Write |
| `getComment` | Returns the specified Work Item Comment. | Read |
| `patchComment` | Updates one comment on a Work Item and returns the updated comment resource. | Write |
| `getExternallyLinkedWorkItems` | Returns the external links to other Work Items. | Read |
| `postExternallyLinkedWorkItems` | Creates links from a Work Item to items in another Polarion server using external references. | Write |
| `deleteExternallyLinkedWorkItems` | Deletes a list of Externally Linked Work Items. | Write |
| `getExternallyLinkedWorkItem` | Returns Work Items linked to the specified item in another Polarion server, using the external-link relationship. | Read |
| `deleteExternallyLinkedWorkItem` | Deletes the specified Externally Linked Work Item. | Write |
| `getFeatureSelections` | Returns a list of Feature Selections. | Read |
| `getFeatureSelection` | Returns the specified Feature Selection. | Read |
| `getAvailableEnumOptionsForWorkItem` | Returns the enumeration options that may be set on one field of one existing Work Item (ID, name, and presentation such as color/icon), already narrowed by that item's type and any dependent enumerations. | Read |
| `getCurrentEnumOptionsForWorkItem` | Returns the enumeration option(s) currently selected in one field of one Work Item, resolved to full option objects (ID, name, color/icon) rather than the bare ID stored on the item. | Read |
| `getOslcResources` | Returns the OSLC resources linked to one Work Item: links to artifacts in other OSLC-capable tools (e.g. | Read |
| `postOslcResources` | Adds one or more OSLC links from a Work Item to artifacts in other OSLC-capable tools: each `requestBody.data` entry gives the remote artifact's `uri`, an OSLC link `role` URI (e.g. | Write |
| `deleteOslcResources` | Removes one or more OSLC links from a Work Item, identified in `requestBody.data` by their link IDs as returned by `getOslcResources`. | Write |
| `getLinkedWorkItems` | Returns the direct outgoing links to other Work Items. | Read |
| `postLinkedWorkItems` | Creates the direct outgoing links to other Work Items. | Write |
| `deleteLinkedWorkItems` | Deletes the direct outgoing links to other Work Items. | Write |
| `getLinkedWorkItem` | Returns the direct outgoing links to other Work Items. | Read |
| `deleteLinkedWorkItem` | Deletes the direct outgoing links to other Work Items. | Write |
| `patchLinkedWorkItem` | Updates the direct outgoing links to other Work Items. | Write |
| `getWorkItemsRelationships` | Returns the resource identifiers linked from one Work Item through a single named relationship, as JSON:API linkage (`{type, id}` entries) without the related resources' attributes. | Read |
| `postWorkItemRelationships` | Adds relationship linkage to one Work Item while preserving existing relationships. | Write |
| `deleteWorkItemsRelationship` | Removes one named JSON:API relationship from a Work Item; this edits linkage and does not delete related Work Items. | Write |
| `patchWorkItemRelationships` | Updates a list of Work Item Relationships. | Write |
| `getWorkItemTestParameterDefinitions` | Returns a list of Test Parameter Definitions for the specified Work Item. | Read |
| `getWorkItemTestParameterDefinition` | Returns the specified Test Parameter Definition for the specified Work Item. | Read |
| `getTestSteps` | Returns a list of Test Steps. | Read |
| `postTestSteps` | Creates Test Steps on a Test Case and returns them. | Write |
| `deleteTestSteps` | Deletes a list of Test Steps. | Write |
| `patchTestSteps` | Updates a list of Test Steps. | Write |
| `getTestStep` | Returns the specified Test Step. | Read |
| `deleteTestStep` | Deletes the specified Test Step. | Write |
| `patchTestStep` | Updates the specified Test Step. | Write |
| `getWorkRecords` | Returns the work records (time-tracking entries) logged on one Work Item: each with its date, time spent, type, comment, and the user who logged it. | Read |
| `postWorkRecords` | Creates time-tracking work records for one Work Item and returns the created entries. | Write |
| `deleteWorkRecords` | Deletes a list of Work Records. | Write |
| `getWorkRecord` | Returns one work record (time-tracking entry) on a Work Item by its ID: date, time spent, type, comment, and the user who logged it. | Read |
| `deleteWorkRecord` | Deletes the specified Work Record. | Write |
| `moveWorkItemsToDocument` | Moves a batch of existing Work Items from the project tracker into a LiveDoc. | Write |
| `getAvailableEnumOptionsForWorkItemType` | Returns the enumeration options that may be set on one field for a Work Item type (e.g. | Read |

<!-- book-nav:start -->
Previous: [Publishing and discovery](publishing.md) | Next: [Connect Claude Desktop](guides/clients/claude-desktop.md)
<!-- book-nav:end -->
