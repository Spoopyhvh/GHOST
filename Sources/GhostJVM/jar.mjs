import { crc32 } from "node:zlib";
import { buffer } from "node:stream/consumers";
import yauzl from "yauzl";
import { analyzeJVM } from "./analyze.mjs";

const MiB = 1024 * 1024;
const maxJarBytes = 32 * MiB;

// Every file offset in a method or constant remains relative to its uncompressed
// class. classId ties those offsets and constant-pool indices to the exact entry.
export async function analyzeJar(bytes) {
  if (bytes.length > maxJarBytes) throw Error("JAR exceeds the 32 MiB input budget");
  const zip = await yauzl.fromBufferPromise(bytes, { strictFileNames: true });
  const classes = [], functions = [], constants = [], fields = [], recordComponents = [];
  let expanded = 0, detailBytes = 0, decoded = 0;
  try {
    if (zip.entryCount > 4096) throw Error("JAR exceeds the 4096-entry budget");
    for await (const entry of zip.eachEntry()) {
      if (!entry.fileName.endsWith(".class")) continue;
      if (entry.fileName.length > 1024) throw Error("JAR class path exceeds 1024 characters");
      const member = {
        id: "c" + classes.length, path: entry.fileName, size: entry.uncompressedSize,
        status: "unavailable",
      };
      classes.push(member);
      if (entry.uncompressedSize > 2 * MiB || expanded + entry.uncompressedSize > 32 * MiB) {
        member.reason = "Class exceeds the member or total decompression budget";
        continue;
      }
      if (detailBytes >= 20 * MiB) {
        member.reason = "Class details exceed the archive report budget";
        continue;
      }
      expanded += entry.uncompressedSize;
      try {
        // yauzl validates the declared uncompressed size while streaming.
        const data = await buffer(await zip.openReadStreamPromise(entry));
        if (crc32(data) !== entry.crc32) throw Error("Class CRC-32 mismatch");
        const cls = analyzeJVM(data);
        for (const fn of cls.functions) {
          for (const op of fn.instructions) {
            if (op.targets) {
              op.operandText = op.targets.map(t => op.targets.length === 1 ? String(t.target)
                : (t.match ?? "default") + " → " + t.target).join(", ");
            } else if (op.operands.length) op.operandText = op.operands.join(", ");
          }
        }
        const methods = cls.functions.map((fn, i) => ({
          ...fn, id: "f" + (functions.length + i), classId: member.id,
          owner: cls.info.name, memberPath: member.path,
        }));
        const pool = cls.constants.map(c => ({ ...c, classId: member.id }));
        const declarations = cls.fields.map(f => ({ ...f, classId: member.id }));
        const components = (cls.recordComponents ?? []).map(c => ({ ...c, classId: member.id }));
        const size = Buffer.byteLength(JSON.stringify([methods, pool, declarations, components]));
        member.name = cls.info.name;
        member.version = cls.info.version;
        if (detailBytes + size > 20 * MiB) {
          member.reason = "Class details exceed the archive report budget";
          continue;
        }
        detailBytes += size;
        functions.push(...methods);
        constants.push(...pool);
        fields.push(...declarations);
        member.methodCount = methods.length;
        recordComponents.push(...components);
        member.status = "decoded";
        decoded++;
      } catch (error) {
        member.reason = error.message.slice(0, 300);
      }
    }
  } finally {
    zip.close();
  }
  return {
    info: {
      kind: "jar", status: decoded === classes.length ? "inspected" : "partial",
      entryCount: zip.entryCount, classCount: classes.length, decodedClasses: decoded,
      methodCount: functions.length, offsetBasis: "uncompressed class member",
    },
    classes, functions, constants, fields, recordComponents,
    diagnostics: classes.filter(c => c.reason).map(c => ({ classId: c.id, message: c.reason })),
  };
}
