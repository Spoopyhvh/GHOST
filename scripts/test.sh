#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
python3 tests/engine.py
python3 tests/semantics.py
python3 tests/corpus.py
python3 tests/native_widths.py
python3 tests/titan_arm_shifted.py
python3 tests/titan_x86_movzx.py
python3 tests/titan_padding_discovery.py
python3 tests/data_in_code.py
python3 tests/trusted_starts.py
python3 tests/best_effort_registers.py
python3 tests/best_effort.py
python3 tests/best_effort_calls.py
python3 tests/best_effort_arguments.py
python3 tests/best_effort_callee.py
python3 tests/callee_paths.py
python3 tests/best_effort_simd_stack.py
python3 tests/best_effort_arm_state.py
python3 tests/modeled_results.py
python3 tests/second_results.py
python3 tests/best_effort_x86_switch.py
python3 tests/best_effort_tail.py
python3 tests/best_effort_tail_frames.py
for check in tests/ghidra_compare/test_*.py; do
  python3 "$check"
done
python3 tests/ghidra_compare/abi_matrix.py --quick
python3 tests/type_recovery.py
python3 tests/type_signatures.py
python3 tests/type_hints.py
python3 tests/best_effort_stack.py
python3 tests/best_effort_pointer_auth.py
python3 tests/best_effort_pointer_auth_lr.py
python3 tests/best_effort_reasons.py
python3 tests/best_effort_noreturn.py
python3 tests/best_effort_memory.py
python3 tests/best_effort_neon.py
python3 tests/best_effort_xmm.py
python3 tests/best_effort_arithmetic.py
python3 tests/best_effort_integers.py
python3 tests/best_effort_flag_rules.py
python3 tests/best_effort_execution.py
python3 tests/best_effort_zlib.py
python3 tests/best_effort_cap.py
python3 tests/best_effort_request.py
python3 tests/readable.py
python3 tests/readable_execution.py
for name in execution zlib integers flag_rules arithmetic neon xmm; do
  GHOST_TEST_CLI="$PWD/tests/readable_cli.py" python3 "tests/best_effort_$name.py"
done
node tests/best_effort_proof.mjs
node tests/best_effort_readers.mjs
node tests/switch_boundaries.mjs
node tests/best_effort_mcp.mjs
node tests/engine_versions_mcp.mjs
node tests/titan_types.mjs
node tests/titan_layout.mjs
node tests/titan_signatures.mjs
node tests/titan_ssa_validation.mjs
node tests/semantic_limits.mjs
node tests/titan_navigation.mjs
node tests/titan_runtime_boundaries.mjs
node tests/titan_declarations.mjs
scripts/titan-desktop-tests.sh
scripts/best-effort-desktop-tests.sh
python3 tests/titan_failure_test.py
node tests/titan_memory_dependencies.mjs
node tests/native-navigation.mjs
node tests/native-partial-replay.mjs
python3 tests/blind/integer_leaves.py
python3 tests/blind/byte_writer.py
python3 tests/blind/check_recovery.py
python3 tests/native_metadata.py
node tests/native_widths_mcp.mjs
lua_args=()
if [ -n "${GHOST_LUA_COMPILERS:-}" ]; then
  lua_args=("5.1=$GHOST_LUA_COMPILERS/lua-5.1.5/src/lua"
            "5.2=$GHOST_LUA_COMPILERS/lua-5.2.4/src/lua"
            "5.3=$GHOST_LUA_COMPILERS/lua-5.3.6/src/lua"
            "5.4=$GHOST_LUA_COMPILERS/lua-5.4.8/src/lua"
            "LuaJIT=$GHOST_LUA_COMPILERS/LuaJIT-2.0/src/luajit"
            "LuaJIT=$GHOST_LUA_COMPILERS/LuaJIT-2.1/src/luajit")
fi
node tests/lua_source.mjs ${lua_args[@]+"${lua_args[@]}"}
node tests/lua-bytecode.mjs
node tests/lua-virtual.mjs
if [ -n "${GHOST_TEST_LUAJIT:-}" ] || [ -n "${GHOST_LUA_COMPILERS:-}" ] || [ -x .deps/eclipse/LuaJIT-2.1/src/luajit ]; then
  node tests/lua-virtual-differential.mjs
else
  echo "Skipping virtual Lua differential checks (LuaJIT unavailable)"
fi
node tests/lua-virtual-mcp.mjs
node tests/lua-lexical-mcp.mjs
node tests/eclipse-mcp.mjs
if [ -n "${GHOST_LUA_COMPILERS:-}" ]; then
  node tests/eclipse-regression.mjs
  node tests/eclipse-source.mjs
  node tests/eclipse-lab.mjs
  if [ -d "$GHOST_LUA_COMPILERS/json.lua/.git" ]; then
    node tests/eclipse-world.mjs
  fi
fi
node tests/lua-reconstruction.mjs
node tests/lua_correlate.mjs
node tests/scalar-exec.mjs
node tests/scalar-native-effects.mjs
node tests/offline.mjs
node tests/store_cache.mjs
node tests/proof.mjs
node tests/native_stack_proof.mjs
node tests/intelligence.mjs
node tests/evidence.mjs
node tests/javascript.mjs
node tests/wasm.mjs
if [ "${GHOST_TEST_EMULATION_LAB:-0}" = 1 ]; then
  .deps/bin/python -I tests/emulation_lab.py
  .deps/bin/python -I tests/emulation_image.py
  .deps/bin/python -I tests/audit_guest.py
  .deps/bin/python -I tests/guest_leaf_execution.py
fi
python3 tests/architectures.py
node tests/vm-image.mjs
node tests/memory-proof.mjs
node tests/python.mjs
node tests/jvm.mjs
node tests/jvm-pseudocode.mjs
node tests/jvm-objects.mjs
node tests/jar.mjs
# Seeded in-process mutation of every language reader, including the
# fixtures/fuzz regression inputs. Raise GHOST_FUZZ_ITERATIONS for depth.
node tests/fuzz_readers.mjs
node tests/knowledge.mjs
node tests/program.mjs
node tests/program-cli.mjs
node tests/bridge.mjs
node tests/static-language-integration.mjs dist/GHOST.app/Contents/Resources
node tests/compat.mjs
node tests/protocol.mjs
if [ "${GHOST_SKIP_HTTP:-0}" != 1 ]; then
  node tests/protocol.mjs --http
  node tests/permissions.mjs --http
  node tests/function_context.mjs --http
fi
node tests/permissions.mjs
node tests/mcp_budget.mjs
node tests/write_gate.mjs
python3 tests/audit_input.py
python3 tests/audit_native_elf.py
python3 tests/audit_native_flags.py
python3 tests/audit_native_flow.py
python3 tests/audit_native_cfg.py
python3 tests/ascension_native.py
python3 tests/ascension_holdout_c.py
node tests/audit_proof.mjs
node tests/audit_proof_runtime.mjs
node tests/audit_proof_mcp.mjs
node tests/ascension_byte_proof.mjs
node tests/audit_address.mjs
node tests/audit_lua.mjs
if [ -n "${GHOST_LUA_COMPILERS:-}" ]; then
  node tests/audit_lua_values.mjs
  node tests/lua-lexical-exits.mjs
else
  echo "Skipped six-runtime Lua differential checks (set GHOST_LUA_COMPILERS)"
fi
node tests/audit_language_scope.mjs
node tests/audit_store.mjs
node tests/grant_review.mjs
node tests/backup_store.mjs
node tests/function_context.mjs
python3 -I tests/trace_fixture_identity.py
node tests/audit_mcp.mjs
python3 tests/legacy.py
python3 tests/codex.py
# GHOST 9.1 independent audit regressions (tests/claude_audit).
node tests/claude_audit/proof_projection.mjs
node tests/claude_audit/proof_tamper.mjs
node tests/claude_audit/proof_resource_leak.mjs 1000
node tests/claude_audit/proof_runtime_memory.mjs 2000
node tests/claude_audit/mcp_authorization_sweep.mjs
node tests/claude_audit/mcp_authorization_sweep.mjs --writes
if [ "${GHOST_SKIP_HTTP:-0}" != 1 ]; then
  node tests/claude_audit/mcp_authorization_sweep.mjs --http --writes
fi
python3 tests/claude_audit/native_differential.py --count 60
for build in arm64-O1 x86_64-O0; do
  node tests/claude_audit/proof_differential.mjs 0x91f00d 60 - "$build"
done
if [ -n "${GHOST_LUA_COMPILERS:-}" ]; then
  node tests/claude_audit/lua_simplify_differential.mjs 0x10a5eed 30
fi
if [ -n "${GHOST_BASELINE_ROOT:-}" ]; then
  node tests/claude_audit/legacy_store_migration.mjs
fi
# Native readers under ASan and UBSan. A sanitized build older than the native
# sources would fuzz code that no longer ships, so it is skipped, not trusted.
sanitized=build/sanitized/GhostCLI
if [ -x "$sanitized" ] && [ -z "$(find Sources/GhostCore Sources/GhostCLI CMakeLists.txt -newer "$sanitized" -print -quit)" ]; then
  python3 tests/claude_audit/parser_fuzz.py --seconds "${GHOST_AUDIT_FUZZ_SECONDS:-60}" \
    --cli "$sanitized" --findings build/native-fuzz-findings
else
  echo "Skipped native ASan fuzzing: $sanitized is missing or older than the native sources (run scripts/sanitize.sh)"
fi
# GHOST 9.2 Operation Efficiency (tests/efficiency): compound tools, profiles,
# cache, references and batching. Results land in dist/v92.
node tests/efficiency/settings.mjs
node tests/efficiency/security_regression.mjs
node tests/efficiency/proof_gate.mjs "${GHOST_PROOF_GATE_REQUESTS:-600}"
GHOST_AB_STRICT=1 node tests/efficiency/ab_benchmark.mjs
node tests/efficiency/cache_benchmark.mjs
dist/GHOST.app/Contents/Resources/ghost-node tests/packaged-runtime.mjs
codesign --verify --deep --strict dist/GHOST.app
plutil -lint dist/GHOST.app/Contents/Info.plist
