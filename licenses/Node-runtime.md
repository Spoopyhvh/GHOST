# Bundled Node.js runtime

GHOST redistributes the official Apple Silicon Node.js runtime. The source package version, official distribution URL and pinned hashes are recorded in `scripts/node-runtime.lock.json` and embedded in the app. The upstream complete LICENSE, including third-party terms and notices, is extracted verbatim to `GHOST.app/Contents/Resources/licenses/Node.js.txt`. Build-time npm, Node headers and documentation stay outside the app. [Node.js release and published checksums](https://nodejs.org/en/blog/release/v26.13.1)

The build verifies the archive, executable and license before embedding the runtime. GHOST then applies an ad hoc macOS signature with the hardened runtime and the JIT entitlement used by V8. The executable retains its upstream machine code and the signature changes to match the packaged configuration. [Apple nested code signing guide](https://developer.apple.com/library/archive/documentation/Security/Conceptual/CodeSigningGuide/Procedures/Procedures.html)

## Build and verification

`scripts/build.sh` caches the verified archive under `.deps/runtime`. In a restricted build environment, set `GHOST_NODE_ARCHIVE` to a local copy of the pinned official archive. The same hashes apply. Node and npm on the build machine install the locked JavaScript packages. The packaged application, CLI and MCP helper resolve their runtime inside GHOST.app and need no runtime download or package installation.

~~~sh
scripts/build.sh
dist/GHOST.app/Contents/Resources/ghost-node tests/packaged-runtime.mjs
~~~

The verification relocates the signed bundle to a path with spaces behind a symlink, checks the Mach-O deployment target against Info.plist, and exercises the local server and CLI without a Node installation on PATH. With `--desktop`, the test also checks process startup in a logged-in desktop session. Distribution signing and notarization require a separate Apple developer identity. Local dSYM enrichment uses Apple's developer tools. The optional Unicorn fixture laboratory has its own Python dependencies.
