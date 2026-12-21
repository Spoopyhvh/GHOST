# Eclipse Compact efficiency

A matched workflow used the same owned chunk and requested a single analysis of f1 through the Compact profile. The installed baseline used 70,703 input tokens, including 61,952 cached, and returned 2,292 model-visible tool-output bytes. The Eclipse run used 69,894 input tokens, including 61,312 cached, and returned 2,733 model-visible bytes. Both completed in one turn with one ghost_analyze call. Wall times were 13.52 s and 14.96 s. These are single live Codex sessions. System context and cache state varied, so the difference in total input tokens cannot be attributed to the engine.

A separate direct stdio check returned 1,322 text bytes for f2 analysis and 569 bytes for its requested source evidence. Compact still exposes eight tools. Lua analysis offers short results with evidence references. Clients can retrieve a prototype's source, relationships and effects separately using ghost_evidence. Source detail is subject to authorization, revision checks and response budgets.

[Sanitized Codex usage](../verification/eclipse/model-usage.json) and [packaged stdio results](../verification/eclipse/compact.json).
