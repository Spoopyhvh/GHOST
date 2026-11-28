// GHOST 9.2 MCP profiles. A profile decides which tools are registered with
// the MCP server, and therefore which tools a client can discover or call.
// Every registered tool still performs the full authorization checks; a
// profile is never a substitute for them.
export const profileNames = ["compact", "standard", "full"];
export const profileCodes = { compact: 0, standard: 1, full: 2 };

const compound = ["overview", "analyze", "search", "trace", "compare", "evidence", "resume", "batch"];

// Granular tools commonly needed alongside compound tools in interactive work.
const standardExtras = [
  "get_status", "list_projects", "get_function", "disassemble", "decompile", "get_cfg", "get_xrefs",
  "search_functions", "search_strings", "read_bytes", "get_ir", "get_ssa", "get_decompilation_diagnostics",
  "trace_dataflow_forward", "trace_dataflow_backward", "get_function_diff", "proof_compare_functions",
  "get_evidence", "get_investigation_report", "lua_get_function", "lua_decompile", "lua_get_simplified_source",
  "verify_project_integrity", "get_privacy_status",
];
const writes = ["rename_function", "add_comment", "create_bookmark", "assign_type", "set_function_signature"];

export function allows(profile, name) {
  if (profile === "full") return true;
  if (compound.includes(name)) return true;
  // Opt-in write tools stay available in every profile when GHOST_WRITES=1;
  // they are only registered at all under that setting.
  if (writes.includes(name)) return true;
  return profile === "standard" && standardExtras.includes(name);
}

export function resolveProfile(argv, env, stored) {
  const flag = argv.find((a) => a.startsWith("--profile="))?.slice(10) ??
    (argv.includes("--profile") ? argv[argv.indexOf("--profile") + 1] : undefined);
  const chosen = flag ?? env.GHOST_MCP_PROFILE ?? (stored != null ? profileNames[stored] : undefined) ?? "full";
  if (!profileNames.includes(chosen)) throw Error("Unknown MCP profile " + chosen + "; choose compact, standard or full");
  return { profile: chosen, source: flag ? "argument" : env.GHOST_MCP_PROFILE ? "environment" : stored != null ? "setting" : "default" };
}

export const compoundTools = compound.map((n) => "ghost_" + n);
export const standardTools = [...compound, ...standardExtras].map((n) => "ghost_" + n);
