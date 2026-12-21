# GHOST 9.0 grants and saved evidence

The first 9.0 open records preexisting affirmative grants of unknown origin and pauses effective access, keeping project identity and the original stored research. Use Settings → Review legacy grants… to review and explicitly reinstate individual projects. New explicit grants follow the usual controls. Evidence and investigation share flags remain independent. A registry with no approval field stays private.

Save the same original bytes using their previous mode, slice and instruction budget before requesting a new native proof. The existing project ID and saved evidence remain associated with that capture. Back up a workspace with its owner-only SQLite backup command. Verify recovery using a separate GHOST_STORE directory. [Grant review](LEGACY_GRANT_REVIEW.md) · [Proof integrity](FORMAL_PROOF_SOUNDNESS.md) · [Backup instructions](STORAGE_AUDIT.md)

# Upgrade a GHOST workspace to 5.0 Preview

For the 8.1 upgrade, review previously migrated approvals while offline and refresh native proof inputs from the original binary. Detailed SQLite backup, verified restoration and recovery steps are in [Storage audit](STORAGE_AUDIT.md).

GHOST 5.0 reads earlier native snapshots and preserves the existing content ID, approval state, debug attachments and annotation history. The project registry adds audit, privacy, content digest and cache-revision fields in a SQLite transaction. New research records and Atlas indexes use additive tables. As with earlier releases, the traversal budget, format mode and selected slice affect the ID.

1. Keep a closed-workspace backup of the registry before replacing the app. An alternate GHOST_STORE also lets you try the new build on a copy.
2. Build or open GHOST 5.0 and reopen a project from Settings. Old snapshots continue to display their original analysis.
3. Save the same binary with identical settings to recompute the 5.0 report and populate its content digest. The project ID remains stable. Integrity verification reports legacy for records saved before the digest migration until the original bytes are reimported.
4. For Lua, open .lua, .luac or .ljbc in the app or choose Lua explicitly for an unrecognized suffix. Headless users can run dist/GhostCLI FILE lua or dist/ghost-project save FILE lua. Lua mode has its own content IDs.
5. Existing stdio configurations keep the same launcher path when the checkout stays in place. Discover tools again to see the new Lua, privacy, metadata and extension tools.

The verified GHOST 2.0 source is available at the local Git tag ghost-2.0-baseline. Restore a pre-upgrade registry from your backup when rolling back the application. [Connection setup](MCP_SETUP.md)

Evidence, investigations and Atlas indexing are opt-in. A saved observation records its original report revision and byte digest. Reanalysis does not rewrite historical observations. Atlas excludes stale indexes until locally refreshed with the atlas-index command. [Guide to research records](EVIDENCE.md)

## From 5.0 Preview to 7.0 Preview

Existing snapshots, approvals, annotation history, evidence and investigations remain readable. Importing the original bytes with the original mode, slice and budget refreshes the report and preserves its ID when source identity matches. Keep the original workspace and a database backup before upgrading. New optional Knowledge tables bind indexed data to the snapshot revision. Run ghost-project knowledge-index after refreshing a report to index that revision.

The local GhostBridge exporter emits ghost-annotations/v1 JSON for a content-addressed snapshot. Import previews by default. An explicit --apply imports only after exact project, SHA-256, architecture, location and conflict checks. Existing disagreements abort the transaction. Keep shared evidence separate from exported project annotations.

The packaged CLI and MCP launcher are in GHOST.app/Contents/Resources. Install a compatible Node 26 runtime on the destination Mac. The launchers check GHOST_NODE, the build-time installation path, and the standard Homebrew and /usr/local paths. Repoint local MCP configurations if the install path changed.


## From 7.0 Preview

The refreshed engine revision keeps snapshot IDs and compatible SQLite tables. An audit created real 7.0 approved and private snapshots, refreshed them in place, and verified the original grants and annotation. Archive the registry before moving the bundle. Bundle-relative launchers now resolve the signed, pinned Node runtime. If Codex references a different app install path, update that client's registration.
