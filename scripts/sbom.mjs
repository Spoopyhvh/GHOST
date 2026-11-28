import { readFileSync } from "node:fs";

const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url)));
const nodeRuntime = JSON.parse(readFileSync(new URL("./node-runtime.lock.json", import.meta.url)));
const component = (name, version, kind, license) => ({
  type: kind, name, version,
  ...(license ? { licenses: [{ license: { id: license } }] } : {}),
});
const known = [
  { ...component("Node.js", nodeRuntime.version, "application", "MIT"),
    purl: `pkg:generic/node@${nodeRuntime.version}?arch=${nodeRuntime.architecture}&os=darwin`,
    description: "Bundled official Apple Silicon runtime with third-party notices in licenses/Node.js.txt",
    externalReferences: [
      { type: "distribution", url: nodeRuntime.source,
        hashes: [{ alg: "SHA-256", content: nodeRuntime.archiveSha256 }] },
      { type: "release-notes", url: nodeRuntime.release },
    ],
    properties: [{ name: "ghost:upstream-executable-sha256", value: nodeRuntime.executableSha256 }],
  },
  { ...component("Capstone", "5.0.6", "library", "BSD-3-Clause"),
    purl: "pkg:pypi/capstone@5.0.6" },
  { ...component("CMake", "3.31.6", "application", "BSD-3-Clause"),
    purl: "pkg:pypi/cmake@3.31.6", scope: "optional" },
  { ...component("Unicorn", "2.1.4", "library", "GPL-2.0-only"),
    purl: "pkg:pypi/unicorn@2.1.4", scope: "optional",
    description: "Local fixture lab dependency installed separately from the app bundle" },
];
for (const [path, pinned] of Object.entries(lock.packages)) {
  if (!path.startsWith("node_modules/")) continue;
  const name = path.split("node_modules/").at(-1);
  const licenseFile = JSON.parse(readFileSync(new URL("../" + path + "/package.json", import.meta.url)));
  known.push({
    ...component(name, pinned.version, "library", typeof licenseFile.license === "string" ? licenseFile.license : null),
    purl: "pkg:npm/" + name.replace("@", "%40") + "@" + pinned.version,
    ...(pinned.integrity ? { properties: [{ name: "ghost:npm-integrity", value: pinned.integrity }] } : {}),
  });
}
known.sort((a, b) => a.purl < b.purl ? -1 : a.purl > b.purl ? 1 : 0);
console.log(JSON.stringify({
  bomFormat: "CycloneDX", specVersion: "1.5", version: 1,
  metadata: { component: component("GHOST", "10.0.0-dev.1", "application") },
  components: known,
}, null, 2));
