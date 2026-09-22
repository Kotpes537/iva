const fs = require('node:fs');
const zlib = require('node:zlib');
const path = require('node:path');
const dir = process.argv[2];
for (const name of fs.readdirSync(dir).filter(n => n.startsWith('wrun_01M20SCDT2'))) {
  const step = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
  if (!step.error) continue;
  const bytes = Buffer.from(step.error.data, 'base64');
  console.log(zlib.zstdDecompressSync(bytes.subarray(4)).toString('utf8'));
}
