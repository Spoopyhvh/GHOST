# GHOST extension SDK 1

API version 1 supports declarative report extensions. Select them on the local command line and apply them to a saved project.

```sh
dist/ghost-project report-extension PROJECT_ID sdk/examples/functions.json
```

A descriptor has an id, apiVersion set to 1, kind set to report, and a report object with select, fields and limit. The allowed groups are functions, sections, symbols and luaConstants. A manifest can request up to 256 rows. Scalar field values are bounded, and unavailable fields return null. The result carries the extension ID, API version, group, total, rows and snapshot provenance.

Copy the example to develop a new profile. The exported reportExtension function accepts a parsed Ghost snapshot and descriptor for direct use in Node tests. Unknown versions, groups, duplicate fields, invalid fields and invalid limits raise errors. A manifest cannot add code, change a project, load files on behalf of a remote client or add a tool. Tools can discover the supported groups and fields via ghost_get_extension_info. Loader, decoder, IR transform and visualization interfaces are future SDK work.

## GhostScript analysis programs

API version 2 adds a bounded pipeline over one selected snapshot. Invoke a JSON program explicitly on the local command line.

```sh
project=$(dist/ghost-project approve fixtures/branches-arm64)
dist/ghost-project script-run "$project" sdk/examples/instruction-counts.json
```

Use kind analysis and a stable id. Select a source group and at least one step. Each step receives only the rows and fields produced by the previous step. The runner also exports runAnalysisProgram(report, descriptor) for local tooling that already has a parsed snapshot.

| Group        | Available fields                                                                          |
| ------------ | ----------------------------------------------------------------------------------------- |
| functions    | id, address, end, name, demangledName, kind, parent, line, provenance, confidence, sha256 |
| instructions | address, offset, size, mnemonic, operands, flow, target                                   |
| symbols      | address, name, kind                                                                       |
| xrefs        | from, to, kind                                                                            |
| ssa          | id, address, op, register, width, operationBits, constant, live                           |
| cfg          | from, to, kind                                                                            |

The function option takes a hexadecimal function start. It is required for SSA and CFG. It optionally restricts instructions or cross-reference source addresses to the selected native function interval. The functions group uses the saved language-specific function list when present. CFG rows represent edges. SSA rows represent modeled values and give the instruction address where available.

| Step     | Required fields    | Effect                                                                                        |
| -------- | ------------------ | --------------------------------------------------------------------------------------------- |
| filter   | field, test, value | Select rows by equality, literal prefix or literal substring. Use equals, prefix or includes. |
| project  | fields             | Select one to twelve distinct fields in the supplied order.                                   |
| sort     | field, direction   | Sort deterministically by one field in ascending or descending order.                         |
| take     | count              | Retain the first one to 256 rows.                                                             |
| count-by | field              | Replace rows with value and count groups. Subsequent steps can use those two fields.          |

Text filters are case-sensitive. Hexadecimal addresses use canonical spelling and numeric sort order. Groups preserve the first occurrence of each value until an explicit sort. Unavailable scalar values are null. After projection, further steps can reference only the projected fields.

Programs operate on snapshot fields through a fixed set of transformations. They use no host execution, file queries, network queries, plug-in loading or project writes. The local command requires an approved selected project and reads a JSON descriptor of up to 16 KiB. Output includes provenance, per-step counts, selected interval, clipping of source rows and fields, and the total before the output row cap. Instruction and SSA rows retain addresses for verification. Clipping flags show where results cover a sample.

The scan can inspect up to 65,536 source rows and retain up to 8,192. Programs may contain up to 12 steps. Output is limited to 256 rows, 256 UTF-16 units per text field and 128 KiB in UTF-8. Results exceeding the byte cap need a narrower projection or an explicit take step.

To inspect live SSA values from the first function in the arm64 join fixture:

```sh
project=$(dist/ghost-project approve fixtures/joins-arm64.o)
dist/ghost-project script-run "$project" sdk/examples/ssa-values.json
```

Run the program tests with node tests/program.mjs. The local CLI authorization test is node tests/program-cli.mjs.

## Local annotation interchange

Export a snapshot with `dist/ghost-project bridge-export ID` and explicitly redirect its output to a file. Inspect a transfer with `dist/ghost-project bridge-import ID annotations.json`. To insert compatible annotations transactionally run the same command with `--apply`. The ghost-annotations/v1 envelope contains the snapshot ID, source SHA-256, architecture and address/kind/text rows. The same project ID can exist in another local registry if imported from the same bytes, mode, slice and budget. Existing conflicting values prevent any insertion. Original binaries remain immutable, and annotations retain undo and redo history.
