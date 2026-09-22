import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const source = join(dirname(fileURLToPath(import.meta.url)), "model-runtime-guard.mjs");

test("custom model changes retire the previous runtime", (t) => {
  const root = mkdtempSync(join(tmpdir(), "iva-model-guard-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  mkdirSync(join(root, "scripts"), { recursive: true });
  cpSync(source, join(root, "scripts", "model-runtime-guard.mjs"));

  const run = () =>
    spawnSync(process.execPath, [join(root, "scripts", "model-runtime-guard.mjs")], {
      cwd: root,
      encoding: "utf8",
    });

  writeFileSync(
    join(root, ".env"),
    "ASSISTANT_DATA_DIR=data\nMODEL_PROVIDER=custom\nCUSTOM_MODEL=first\nCUSTOM_BASE_URL=https://one.example/v1\n",
  );
  assert.equal(run().status, 0);
  const initial = JSON.parse(
    readFileSync(join(root, "data", "model-runtime-fingerprint.json"), "utf8"),
  );
  assert.equal(initial.model, "first");

  const runtime = join(root, ".eve", ".workflow-data");
  mkdirSync(runtime, { recursive: true });
  writeFileSync(join(runtime, "pending"), "stale");
  writeFileSync(join(root, "data", "telegram-inbox.json"), "{}\n");
  writeFileSync(
    join(root, ".env"),
    "ASSISTANT_DATA_DIR=data\nMODEL_PROVIDER=custom\nCUSTOM_MODEL=second\nCUSTOM_BASE_URL=https://two.example/v1\n",
  );

  const changed = run();
  assert.equal(changed.status, 0, changed.stderr);
  assert.match(changed.stdout, /custom\/first -> custom\/second/);
  assert.equal(existsSync(runtime), false);
  assert.equal(existsSync(join(root, "data", "telegram-inbox.json")), false);
  assert.ok(
    existsSync(dirname(runtime)) &&
      readFileSync(join(root, "data", "model-runtime-fingerprint.json"), "utf8").includes("second"),
  );
});
