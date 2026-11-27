# GHOST extension SDK 1

API version 1 supports declarative report extensions. Select them on the local command line and apply them to a saved project.

~~~sh
dist/ghost-project report-extension PROJECT_ID sdk/examples/functions.json
~~~

A descriptor has an id, apiVersion set to 1, kind set to report, and a report object with select, fields and limit. The allowed groups are functions, sections, symbols and luaConstants. A manifest can request up to 256 rows. Scalar field values are bounded, and unavailable fields return null. The result carries the extension ID, API version, group, total, rows and snapshot provenance.

Copy the example to develop a new profile. The exported reportExtension function accepts a parsed Ghost snapshot and descriptor for direct use in Node tests. Unknown versions, groups, duplicate fields, invalid fields and invalid limits raise errors. A manifest cannot add code, change a project, load files on behalf of a remote client or add a tool. Tools can discover the supported groups and fields via ghost_get_extension_info. Loader, decoder, IR transform and visualization interfaces are future SDK work.
