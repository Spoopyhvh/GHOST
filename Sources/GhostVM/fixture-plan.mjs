import { inspectImage } from "./image.mjs";

const sourceSize = Number(process.argv[2]);
const buffers = [];
let bytes = 0;
for await (const block of process.stdin) {
  bytes += block.length;
  if (bytes > 1 << 20) throw Error("Fixture report exceeds its byte budget");
  buffers.push(block);
}

const report = JSON.parse(Buffer.concat(buffers));
const plan = inspectImage(report, sourceSize, {
  pageSize: 4096,
  maxMappedBytes: 256 * 1024,
});
if ((report.libraries?.length ?? 0) !== 0)
  throw Error("The fixture image requires a dynamic library");

console.log(JSON.stringify(plan));
