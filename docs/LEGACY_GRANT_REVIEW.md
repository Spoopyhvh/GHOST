# Reviewing historical project sharing

Older GHOST registries stored a positive approval bit without its origin. Some older migrations supplied a positive default. The first 9.0 open records each positive entry in a local review inventory and pauses its effective grant in the same SQLite transaction. IDs, inputs, annotations, evidence, prior affirmative records and record-level sharing settings are preserved. A registry without an approval field migrates private and starts with an empty inventory.

In GHOST, use **Settings → Review legacy grants…**. Unreviewed and held entries are both paused. Use **Hold** or **Hold all unreviewed** to mark work you want to revisit. **Revoke** closes a review with the project private. **Keep grant…** requires confirmation before reinstating access. Projects approved explicitly after the inventory is created use the usual grant controls.

The packaged project manager and the checkout launcher support the same local commands.

```sh
GHOST.app/Contents/Resources/ghost-project grant-review 0 32
GHOST.app/Contents/Resources/ghost-project grant-review-hold-all
GHOST.app/Contents/Resources/ghost-project grant-review-decide "$project_id" unreviewed keep
GHOST.app/Contents/Resources/ghost-project grant-review-decide "$project_id" held revoke
```

Pick the expected state from the current review list. A stale decision fails. Holding all records never grants access. Older project-manager paths cannot reapprove an item still in review. Existing visibility-revision triggers cancel stale delivery when the migration withdraws a positive bit. Review works in offline mode with no MCP server. A restored grant may make previously separately shared records visible to authorized clients again. Private evidence retains its own sharing decision.

The regression uses fixture-only registries from both handcrafted legacy schemas and an actual 8.1 checkout. It checks initial denial, new grants, held imports, private evidence, review races, and explicit reinstatement. HTTP and stdio context tests independently require confirmation before reading a historical record. [Migration tests](../tests/grant_review.mjs) · [MCP verification](MCP_VERIFICATION_REPORT.md)
