# Reviewing historical project sharing

Older GHOST registries recorded a project's current sharing flag without recording how it became enabled. Some older migrations assigned an affirmative default. An affirmative row from one of those registries cannot establish that the operator chose to share that particular project.

The first open with the review-capable store adds an inventory of the projects with an affirmative flag at that moment. Opening the store preserves the existing flags. Projects imported after this inventory use the ordinary explicit sharing controls. A registry with no approval column migrates its projects to private and creates an empty inventory.

## Local workflow

The packaged project manager is `GHOST.app/Contents/Resources/ghost-project`. The same commands are available through `dist/ghost-project` in a built checkout. Run them on the Mac that owns the workspace. The local review works with MCP disabled and in offline mode. Set `GHOST_STORE` to a copy of a registry to practice without changing the original.

```sh
# Show at most 32 historical affirmative decisions, with totals and a next offset.
GHOST.app/Contents/Resources/ghost-project grant-review 0 32

# Suspend an unreviewed grant immediately.
GHOST.app/Contents/Resources/ghost-project grant-review-decide "$project_id" unreviewed hold

# Alternatively, suspend every remaining unreviewed grant in one transaction.
GHOST.app/Contents/Resources/ghost-project grant-review-hold-all

# Restore a held project after reviewing the binary, source hash and project contents.
GHOST.app/Contents/Resources/ghost-project grant-review-decide "$project_id" held keep

# Withdraw a held grant and close its review.
GHOST.app/Contents/Resources/ghost-project grant-review-decide "$project_id" held revoke
```

An `unreviewed` row remains available to authorized MCP clients whenever workspace MCP access is enabled. A `held` row has project sharing disabled. Passing `unreviewed keep` confirms an existing affirmative decision. Passing `held keep` explicitly permits project data to leave the workspace again. Passing `revoke` from either state closes the review with the project private. A subsequent explicit regular project grant can share a project whose review has already been closed.

The expected state is required. A stale decision fails and requires a refresh. Run the first page again after resolving rows because offsets in a mutable inventory can shift. There is no bulk restore command. A compatibility trigger prevents older grant and positive reimport paths from restoring a held project. An explicit revoke also clears its outstanding review. A review decision updates the sharing flag, records the previous state and decision in local SQLite and commits them together. On this local store, the journal identifies the operation and its UTC time. It does not authenticate the human operator.

## Evidence and investigations

Holding or revoking a project blocks all of its MCP data, including separately shared evidence and investigations. Their individual sharing flags remain stored. Restoring a project makes its previously shared records available again. Private records retain their own approval requirement. Review the record sharing settings in the workspace before restoring a previously held project.

The review inventory, including names of held projects and local decision history, has no MCP tool or resource. Project withdrawal participates in the same delivery-time permission check as other local revocations. Bytes already delivered to an authorized client cannot be withdrawn.

## Verification

```sh
node tests/grant_review.mjs
# Include interoperability with an independently built, preserved 8.1 checkout.
node tests/grant_review.mjs /absolute/path/to/ghost-8.1-checkout
node tests/audit_store.mjs
```

The migration tests use disposable registries with no historical approval column, explicit private rows, affirmative rows, two competing reviewers and authentic 8.1 project manager operations. They check that private inputs and records remain private, stale approvals fail, ordinary private saves preserve holds, and upgrading preserves project identifiers.
