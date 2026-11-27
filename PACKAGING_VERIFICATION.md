# Operation Ascension packaging

GHOST.app 9.0.0 includes the ARM64 SwiftUI executable, GhostCLI, Capstone 5.0.6, GhostMCP and bundled Node 26.13.1. The clean-environment test uses a relocated symlink alias, spaces, an accented parent path and a Japanese app name. It supplies a failing external Node stand-in and a forbidden inherited preload. The bundle's CLI, local runtime, Z3, MCP and permission checks operate from the copied bundle with a minimal PATH. The native app sources and diagnostic snapshots are separately covered by the desktop verification. The optional Unicorn Python lab and Apple LLDB fixture remain development workflows outside the bundle.

Recreate the bundle with scripts/build.sh on Apple Silicon, then run codesign --verify --deep --strict dist/GHOST.app. With the tagged sources and verification evidence available, scripts/package-integrity.sh ascension rebuilds in a fresh physical directory, compares the sorted payload manifest, checks the extracted ZIP and verifies the complete Git history and checksums. The build cache carries pinned dependencies. Same-host bitwise bundle reproducibility does not establish universal build reproducibility across compiler or OS versions. [Rerun commands](RELEASE_READINESS.md) · [Inspection](dist/v90/packaging-inspection.log)

Signing is ad hoc. The bundle lacks the operator's Developer ID identity and Apple notarization. This host ran macOS 27.2.1 on an Apple M4. The declared minimum is macOS 14.0. Actual runtime on macOS 14 and Gatekeeper behavior after transferring the app to a different machine remain unverified. [Clean portable run](dist/v90/packaged-headless.log) · [Bundle inventory](dist/v90/bundle-manifest.json)

# Apple Silicon packaging verification

The candidate is GHOST.app 8.1.0, bundle build 81. Its app executable, CLI, Capstone and embedded Node are ARM64. The declared deployment target is macOS 14.0. Actual launch, inspection, proof and MCP tests ran on an M4 with macOS 27.2.1. The release is ad hoc signed with no Team Identifier. Developer ID signing, Apple notarization, Gatekeeper distribution on another Mac and execution on macOS 14 are open gates.

## Independent rebuild and relocation

A fresh archive of the candidate Git source built in another physical directory with an empty Swift/CMake build tree. The pinned dependency cache was reused. A sorted manifest covering 2,071 regular files or symlinks, SHA-256 contents, executable flags and symlink destinations matched the working candidate exactly, including its code signature. This is same-host reproducibility with a fixed toolchain and cached dependencies. Dependency download reproducibility on another hardware/software combination and ZIP timestamp determinism are unverified.

The portable launcher test copied the signed app to an accented directory, opened it through a symlink with spaces and used a Japanese app name. It ran from an unrelated working directory with its own empty home and registry. Its PATH contained only a failing Node stand-in. It also supplied an unexpected Node preload and an external runtime override. The pinned internal runtime serviced native and Lua CLI requests, scalar/array solver checks and MCP discovery, proof and grant revocation. The clean native desktop process remained live until deliberate teardown. The separate accessibility audit exercised usable content in signed isolated copies. [Clean environment](dist/v81/packaged-desktop.log) · [Native UI observations](DESKTOP_AUDIT.md)

The expanded relocation test originally failed inside Z3's WASI environment writer. A Unicode macOS path had become the guest's program-name string. GhostProof now gives the guest an ASCII program label through the pinned module initializer. The adapter leaves the actual resource path and Node restrictions intact. An independent scalar and finite-array test plus an actual MCP worker proof passed in the relocated bundle. The adapter uses the pinned Z3 package's low- and high-level modules. A dependency upgrade must rerun these tests. [Red test](dist/v81/relocation-red.log) · [Repair and regression](tests/audit_proof_runtime.mjs)

## Contents and trust

- GHOST.app/Contents/MacOS/GHOST is the native SwiftUI application. Portable headless commands are in Contents/Resources, including GhostCLI, GhostMCP and ghost-project. Keep the bundle together. The development launchers in dist are generated for the current checkout.
- GHOST.app/Contents/Helpers/node is Node 26.13.1. The build checks the upstream archive, extracted executable and license digests against the lock. The nested executable is locally re-signed with its JIT entitlement. The upstream binary digest and final signed payload digest therefore have separate purposes. Its dynamic libraries resolve to Apple system paths. GhostCLI locates its bundled Capstone library through rpath.
- The CycloneDX inventory contains 26 components including optional build/lab dependencies. Node third-party notices and project dependency licenses ship in Resources/licenses and alongside their packages. The optional Python Unicorn 2.1.4 laboratory, compiler oracle runtimes and Apple LLDB development tests require a separate local environment. Those are not prerequisites for packaged static analysis, MCP or Z3.
- The build used Apple Clang 21.0.0, Swift 6.4.2, SDK 27.2, CMake 3.31.6, Capstone 5.0.6 and a development Node 26.13.0. The fresh Swift linker warned of two unused Command Line Tools search paths. Code signing, linkage inspection and the fresh-process tests passed on the measured host. [Toolchain](dist/v81/baseline/toolchain.txt) · [Mach-O inspection](dist/v81/packaging-inspection.log)

## Reproduction

Use an Apple Silicon Mac with Apple Command Line Tools, Python 3, Node/npm and a working SwiftPM toolchain. Build-time download of pinned dependencies may require network access. GHOST_NODE_ARCHIVE may point at a local copy of the pinned archive. To recreate the complete verification archive, populate dist/v81 with the audit results or unpack the separately shipped verification archive. The tagged package command compares independent build payloads and checks the extracted ZIP and Git history bundle.

```sh
scripts/build.sh
codesign --verify --deep --strict dist/GHOST.app
dist/GHOST.app/Contents/Resources/ghost-node tests/packaged-runtime.mjs --desktop
scripts/package-integrity.sh
(cd dist && shasum -a 256 -c GHOST-8.1-operation-integrity-SHA256.txt)
```

[Payload manifest](dist/v81/bundle-manifest.json) · [Source build](scripts/build.sh) · [Release build and checksum procedure](scripts/package-integrity.sh)

The release builder regenerates the per-tool coverage matrix and machine-readable audit summary from the retained run records before archiving them. Each reference digest identifies the exact log used for that summary. [Machine-readable results](dist/v81/verification.json)
