# Workspace imports

Administrators can open **Administration → Import records**, select issues, service requests or changes, upload an export, and review the first ten valid rows and all validation errors. Execution creates native FireLater records with new workspace numbers. Import history retains each file, its preview, row errors, duplicate counts, and the outcome in the workspace database.

## Accepted files

Standalone record exports accept up to 2 MiB and 5,000 records. ZIP packages can include up to 64 MiB as described below. Choose the source that produced the file. CSV files use UTF-8, a header row and comma-separated fields.

| Source | Accepted file shapes |
| --- | --- |
| CSV file | Canonical headers or a saved mapping template. |
| ServiceNow | JSON record array or an object with a `result` array. XML supports records under `<xml>` with `incident` or `sc_request` child elements. |
| Jira | Search-result CSV, a JSON search response with an `issues` array, an array of issue objects, or a single issue object with `fields`. |
| BMC Remedy | Header-based incident or service request CSV from a Remedy form. |

```csv
external_id,title,description,priority,status
INC-51,Checkout timeout,Payment requests timed out,high,new
INC-52,Inventory sync delay,Stock counts arrived late,medium,in_progress
```

| Target field | Accepted headers and behavior |
| --- | --- |
| External ID | Required. Use `external_id`, `id`, `number`, `sys_id`, or `ticket_number`. |
| Title | Required. Use `title`, `short_description`, or `summary`. |
| Description | `description` or `notes`. |
| Priority | `critical`, `high`, `medium`, or `low`. Numeric 1–5 maps to critical, high, medium, low, low. Defaults to medium. |
| Issue status | `new`, `assigned`, `in_progress`, `pending`, `resolved`, `closed`, or `cancelled`. Defaults to new. |
| Request status | `submitted`, `approved`, `rejected`, `in_progress`, `completed`, or `cancelled`. Defaults to submitted. Pending approvals require a native approval assignment and must originate through the service catalog. |
| Creation time | Optional `created_at`, `opened_at`, or `sys_created_on`. Use an ISO 8601 timestamp with a time zone. |
| People | Optional `requester_email`, `requested_for_email`, or `reporter_email` and `assigned_to_email` must match active workspace users. The executing administrator is the default reporter or requester. |

ServiceNow accepts numeric issue states 1, 2, 3, 6, 7 and 8 and request states 1, 2, 3, 4 and 7.

### Jira

The importer prefers the issue key (`Issue key`, `Work item key`, or JSON `key`) and falls back to the issue ID. Include the key consistently across exports to identify repeat records. It reads Summary, Description, Priority, Status and Created. JSON `fields.description` accepts text or an Atlassian document with text nodes, paragraphs and line breaks. Reporter and assignee email fields identify workspace users. Display names and account IDs alone leave the person field empty. [Jira CSV exports](https://support.atlassian.com/jira/kb/how-to-export-issues-from-jira-cloud-in-csv-format/) · [Jira issue fields](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/)

| Export value | FireLater issue | FireLater request |
| --- | --- | --- |
| Open, To Do, Backlog | new | submitted |
| In Progress, In Review | in_progress | in_progress |
| Waiting for Customer | pending | in_progress |
| Done | resolved | completed |
| Closed | closed | completed |

Highest and Blocker map to critical, Major to high, Normal to medium, and Lowest, Minor and Trivial to low. Standard high, medium and low labels retain their meaning.

### BMC Remedy

Issue imports prefer Incident Number. Request imports prefer Request Number or Service Request ID. Both support Request ID and Entry ID as fallbacks. Summary or Description supplies the title. Detailed Description, its legacy field spelling Detailed Decription, and Notes supply the details. Submit Date or Create Date supplies the creation time. Named email columns, including Customer Email and Assigned To Email, match active workspace users. [BMC Remedy incident fields](https://help.hcl-software.com/bigfix/add-ons/Add-Ons/Runbook_AI/Integration_Guide/integration_with_bmc_remedy.html)

Incident state labels include Assigned, In Progress, Pending, Resolved, Closed and Cancelled. Request records map Assigned, Pending and In Fulfillment to in_progress, Closed and Fulfilled to completed, and Declined to rejected. Text priorities support both High and numbered labels such as 2-High.

Jira and Remedy timestamps with an offset convert to the equivalent UTC instant. A timestamp without a zone uses UTC. Supported display formats include `05/Dec/26 2:30 PM` and US-style `12/05/2026 2:30:00 PM`. Convert other regional formats to ISO 8601 before upload. Preview reports unknown statuses and priorities by row so an administrator can correct the export. A request awaiting approval must enter through the catalog to assign its approver.

## Execution

Records with an external ID already imported for the same workspace, source and record type count as skipped. A repeated execution returns the stored result. Upload a corrected file for rows that previously failed. The default execution rolls back on row errors. Selecting **Import valid rows if other rows fail** commits valid rows and records errors by row number. Database failures roll back the transaction.

## API

Use an authenticated account with `admin:write`. The session selects the workspace.

- `POST /v1/migration/upload` accepts multipart fields `file`, `sourceSystem` (`generic_csv`, `servicenow`, `jira`, or `bmc_remedy`), and `entityType` (`incident`, `request` or `change`). Optional `mappingTemplateId` selects a saved mapping for this workspace, source and record type.
- `GET /v1/migration` lists recent jobs. `GET /v1/migration/{jobId}` returns its preview and persisted result.
- `POST /v1/migration/{jobId}/execute` accepts JSON `{"continueOnError":false}`.
- `POST /v1/migration/templates` accepts `name`, `sourceSystem`, `entityType`, and `fieldMappings`. Each mapping uses `sourceField`, `targetField`, optional `required`, and optional `transformation` (`trim`, `uppercase`, or `lowercase`). Target names are the canonical snake-case fields listed in the table, including `status` and `assigned_to_email`.

## Move a complete record with its history and files

The import also accepts **change requests**. Choose the same record type for preview and execution. Change records support title, description, status, requester, implementer, change type, risk level, implementation and rollback plans, and the planned start and end. Canonical mapping fields include `change_type`, `risk_level`, `implementation_plan`, `rollback_plan`, `planned_start` and `planned_end`. Use a textual risk of low, medium, high or critical. Numeric risk labels vary by source configuration and require an explicit conversion. New change numbers follow the workspace sequence.

Upload **one ZIP file** to move source history and the actual attachment bytes with an incident, service request or change. The existing preview shows history and attachment counts for valid parents. After execution, open the record's imported history and attachment list. Historical events retain their source IDs, original authors and timestamps, field values or comment text. Matching a historical author does not create a local account. Attachment metadata records the historical author and the user who performed the import. Private source restrictions remain enforceable through the native record and file APIs.

### Build an offline package

Place one `records.csv`, `records.json` or `records.xml` in a directory with the files described below. Run the supplied packaging tool against that directory. It reads local export data and saved attachments. Use an account authorized in the source system to collect all records, history pages and file bytes.

```sh
python3 scripts/package-import.py servicenow change ./source-export ./changes.zip
```

| Source | Additional local input |
| --- | --- |
| ServiceNow | With `records.json`, place optional Table API results in `sys_journal_field.json` and `sys_audit.json`. The tool joins `element_id` and `documentkey` to the record's `sys_id`. Put the Attachment API metadata result in `sys_attachment.json` and each original file in `files/<attachment sys_id>`. Use the binary response from the attachment file endpoint. Choose unexpanded string field values. [Journal records](https://www.servicenow.com/docs/r/xanadu/api-reference/web-services/retrieving-journal-entries.html) · [Attachment API](https://www.servicenow.com/docs/r/api-reference/rest-apis/c_AttachmentAPI.html) |
| Jira | With `records.json`, include all `changelog.histories`, `fields.comment.comments` and `fields.attachment` entries. Consolidate paginated comments and changelogs with startAt 0 and the complete total before packaging. Save each attachment's content bytes as `files/<attachment id>`. The importer retains individual field changes and the original Jira JSON, including structured comment bodies. [Changelog and attachment fields](https://developer.atlassian.com/cloud/jira/platform/jira-expressions-type-reference/) · [Comment API](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-comments/) · [Attachment content API](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-attachments/) |
| BMC Remedy / Helix | Put the record export in `records.csv`. Put the work-log form's `entries[].values` in `worklog.json` with the parent number, Work Log ID, Submitter, Submit Date, View Access and detailed description. List additional audit history and binary attachment field exports in `supplements.json`. Each attachment needs the binary response from its entry and field endpoint. [Work information related to an incident](https://docs.helixops.ai/bin/Service-Management/Innovation-Suite/BMC-Helix-Innovation-Suite/is252/Developing-an-API-program/Integrating-AR-System-forms-with-a-third-party-application-by-using-the-REST-API/Learning-about-the-REST-API/Use-cases-for-integrating-AR-REST-API-with-an-external-form/Retrieving-work-information-related-to-an-incident/) · [AR System attachment retrieval](https://docs.helixops.ai/bin/Service-Management/IT-Service-Management/BMC-Helix-ITSM/itsm261/Developing/Integrating-third-party-applications-with-BMC-Helix-ITSM-by-using-the-platform-REST-API/Overview-of-the-platform-REST-API/) |
| Canonical CSV, vendor CSV/XML or additional fields | Put normalized history and local attachment references in `supplements.json`. Use each record's external ID from the preview. All four source systems support portable supplements. |

The tool defaults ServiceNow attachment files and Jira attachment files to administrator-only access because the attachment metadata alone cannot reconstruct source ACLs. It preserves Jira role/group restrictions and comments with unspecified visibility as administrator-only. Jira Service Management comments with an explicit internal flag remain internal. For tenant-specific ACLs or data classifications, provide a normalized supplement with the appropriate access flags. Classify private source fields before packaging. A source export can only recover events and files actually supplied.

### Portable supplement

Save the binary file in `files/proof.gz`. Original event IDs and file IDs must stay stable across exports. Field values may contain strings, numbers, booleans or JSON null. Use an explicit timezone for each timestamp. Work notes require `internal: true`. Restricted content uses `restricted: true` and is visible only to workspace administrators. Internal content is visible to users with update permission for the record module. Other items follow the record's native read permission.

```json
{
  "history": [{
    "recordId": "CHG0042", "id": "audit-91", "kind": "field",
    "field": "state", "fromValue": "Review", "toValue": "Closed",
    "author": "legacy.reviewer", "occurredAt": "2025-05-18T07:04:12Z", "internal": true
  }],
  "attachments": [{
    "recordId": "CHG0042", "id": "file-18", "file": "proof.gz",
    "filename": "change-evidence.gz", "mimeType": "application/gzip",
    "author": "legacy.operator", "occurredAt": "2025-05-18T07:04:12Z", "internal": true
  }]
}
```

The builder creates a version 1 `manifest.json` containing `sourceSystem`, `entityType`, `records`, `history` and `attachments`. Each packed attachment replaces `file` with its ZIP `path`, byte `size` and lowercase SHA-256. The API recomputes size and digest before execution and requires the source record to occur in the same package. ZIPs can contain up to 64 MiB compressed and expanded, a 2 MiB record file, an 8 MiB manifest, 25,000 history entries, 1,000 attachments, and at most 50 MiB per attachment. Larger exports can be split across packages using the same stable IDs. The preview never returns file bytes or source event bodies.

### Replay and recovery

A second package can append new events and attachments to a record imported previously from the same source. Concurrent runs serialize within the workspace, source and record type. Unchanged item IDs are skipped. Reusing an ID with changed provenance or content reports a row error, leaving the previous item intact. Each parent and its items commit together. With partial execution enabled, invalid parents and their children appear in the row error log while valid parents commit. The job summary reports newly written history and attachment counts separately from parent records. A repeated execution of a completed job returns its stored result.

Read the imported chronology with `GET /v1/issues/{id}/import-history`, `GET /v1/requests/{id}/import-history` or `GET /v1/changes/{id}/import-history`. Each returns an `events` array sorted by original timestamp. Administrators also receive original event metadata where supplied. Original files use the existing authenticated attachment API. Archived binary formats retain their valid source MIME type and download as files, including source-specific binary formats. All reads use the signed-in user's workspace.

The fixture directories under `backend/tests/fixtures/import` contain examples for all four sources. Run the database-backed migration, authorization, replay and byte-integrity tests locally with `python3 scripts/test-local.py database`.
