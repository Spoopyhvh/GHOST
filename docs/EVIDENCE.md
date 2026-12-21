# Evidence and investigations

Ghost records observed instructions and parsed Lua syntax nodes alongside separately attributed analyst notes. Observations retain the selected architecture, input SHA-256, engine version, report revision and location. An instruction observation describes decoded bytes and operands. A Lua observation describes a syntax node with its byte span. Both refer to the saved snapshot. The capture fails if the bytes differ from the stored digest.

Open **Evidence** from a saved project to capture, search, review and revise evidence or to browse investigations. A local author label identifies who supplied a note. It is a claimed attribution. Changing a hypothesis to confirmed or rejected records the analyst's decision. It does not promote the claim to an engine fact.

## Local workflow

Save an independently controlled fixture, then use an instruction address from its report. Lua source works with a syntax node ID such as n0, as returned by the Lua AST tool.

~~~sh
project=$(dist/ghost-project save fixtures/joins-arm64.o)
dist/ghost-project evidence-capture "$project" 0x0 "Record the comparison" "Local reviewer"
dist/ghost-project evidence-list "$project" "comparison"
dist/ghost-project investigation-create "$project" "Arithmetic review" "Explain the fixture branches" "Local reviewer"
~~~

Use the returned record IDs in the following commands. STATUS is pending, confirmed, rejected or inconclusive. RELATION is supports or contradicts. Revisions begin at 1.

| Operation | Arguments after dist/ghost-project |
|---|---|
| Examine evidence | evidence-get PROJECT EVIDENCE |
| Revise current annotation | evidence-revise PROJECT EVIDENCE EXPECTED_REVISION NOTE AUTHOR |
| Page note history | evidence-history PROJECT EVIDENCE [OFFSET [LIMIT]] |
| Add hypothesis | investigation-hypothesis PROJECT INVESTIGATION CLAIM AUTHOR |
| Record hypothesis status | investigation-status PROJECT INVESTIGATION HYPOTHESIS EXPECTED_REVISION STATUS AUTHOR [NOTE] |
| Page hypothesis history | investigation-history PROJECT INVESTIGATION HYPOTHESIS [OFFSET [LIMIT]] |
| Associate existing observation | investigation-link PROJECT INVESTIGATION HYPOTHESIS EVIDENCE REVISION RELATION AUTHOR |
| Save hypothesis status and revision snapshot | investigation-checkpoint PROJECT INVESTIGATION LABEL AUTHOR |
| Read checkpoint | investigation-checkpoint-get PROJECT INVESTIGATION CHECKPOINT |
| Read or export local report | investigation-report PROJECT INVESTIGATION [OFFSET [LIMIT]] |

Reports print JSON. A report page has separate hypothesis, evidence-link and checkpoint lists. Advance the offset using their next values. A checkpoint records the hypothesis revisions and statuses at creation. The history endpoint resolves those revisions later. A link is pinned to the evidence revision the analyst reviewed. A hypothesis with both support and contradiction is reported as having competing evidence, which represents analyst classifications.

Edits to a hypothesis or evidence note require the last observed revision. An edit based on a stale revision fails without changing the current record. The registry keeps bounded per-project records, revisions, links and checkpoints. Pages permit at most 128 entries.

## Share via MCP

Evidence and investigations are private at creation. Use evidence-share or investigation-share with PROJECT ID on to make a record eligible for MCP. Use off to restore local-only visibility. The project itself also needs approval, MCP must be enabled, and offline mode takes precedence. In the app, the share confirmation explains which record history is made available.

A new evidence revision makes its record private. Adding a hypothesis, changing a status, adding a link or saving a checkpoint makes its investigation private. Review the new state before sharing it again. An unshared evidence record is omitted from reports returned over MCP, including relationship totals and the competing-evidence list. When an evidence record is shared, its note history is available. Sharing an investigation includes its hypotheses, checkpoint labels and links to shared evidence. Remote MCP clients may retain previously returned material.

The five research tools are read-only. Editing, sharing and unsharing are local operator commands. Authentication uses the existing trusted local registry for stdio or the configured loopback bearer token for HTTP. A claimed author label does not identify a remotely authenticated individual.

- ghost_list_evidence filters current shared records by literal substring or returns a page.
- ghost_get_evidence reads one shared record.
- ghost_get_evidence_history pages a shared record's note revisions.
- ghost_list_investigations pages shared investigations.
- ghost_get_investigation_report reads hypotheses, progress, checkpoint labels and visible links.

## Native Research Records window

Save a local project, select the relevant instruction, and click **Evidence**. GHOST opens Research Records in a separate window with the selected anchor. Enter the author and analyst note, capture the observation, then open **History** to view its persisted revision. Records are private until explicitly shared.
