# Upgrade a GHOST workspace to 5.0 Preview

GHOST 5.0 reads earlier native snapshots and preserves the existing content ID, approval state, debug attachments and annotation history. The project registry adds audit, privacy, content digest and cache-revision fields in a SQLite transaction. New research records and Atlas indexes use additive tables. As with earlier releases, the traversal budget, format mode and selected slice affect the ID.

1. Keep a closed-workspace backup of the registry before replacing the app. An alternate GHOST_STORE also lets you try the new build on a copy.
2. Build or open GHOST 5.0 and reopen a project from Settings. Old snapshots continue to display their original analysis.
3. Save the same binary with identical settings to recompute the 5.0 report and populate its content digest. The project ID remains stable. Integrity verification reports legacy for records saved before the digest migration until the original bytes are reimported.
4. For Lua, open .lua, .luac or .ljbc in the app or choose Lua explicitly for an unrecognized suffix. Headless users can run dist/GhostCLI FILE lua or dist/ghost-project save FILE lua. Lua mode has its own content IDs.
5. Existing stdio configurations keep the same launcher path when the checkout stays in place. Discover tools again to see the new Lua, privacy, metadata and extension tools.

The verified GHOST 2.0 source is available at the local Git tag ghost-2.0-baseline. Restore a pre-upgrade registry from your backup when rolling back the application. [Connection setup](MCP_SETUP.md)

Evidence, investigations and Atlas indexing are opt-in. A saved observation records its original report revision and byte digest. Reanalysis does not rewrite historical observations. Atlas excludes stale indexes until locally refreshed with the atlas-index command. [Guide to research records](EVIDENCE.md)
