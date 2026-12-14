import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";

// A reviewed series, never glob or run arbitrary files from the installation.
const series = [
  [
    "iva-local-0.5.17.patch",
    "c653bb8cf2261bcb22961b65755ea1c51ba2383c03c63009d089b2e9ce099d92",
  ],
  [
    "gigachat-night-0.5.17.patch",
    "10dfc39874ffad1062545f16d7dfbbd532cf7822c2bc94bbd21578e5e395490e",
  ],
  [
    "shell-history.patch",
    "b4c6733d2b19fb8324339cd271d26ca305df7693453642045db369b5adc7c497",
  ],
  [
    "deepseek-replay.patch",
    "e7c1edceb9f1a87ebf7aa52892026291c5f82cd70e0f6f2d1b294dc102e0d2a0",
  ],
] as const;
const before =
  "e0beac5c73efdaf66fb82345f255089dbc2cc17e896f7ce659db909de5be3fe0";
const after =
  "4e7518183609c9b4a0c6c84f2c3c34a59b6f652de4cbb188d4cd812afad0d284";
const hash = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

// Reject upstream-only handoffs before staging. A new series requires review.
export function checkReleaseTarget(
  repo: string,
  sha: string,
  activeDir: string,
) {
  for (const path of [
    "scripts/lib/release-layer.ts",
    "scripts/lib/version-update.ts",
    "scripts/lib/version-store.ts",
    "scripts/update-finish.ts",
    "scripts/cli/version-update-command.ts",
    "patches/deepseek-replay.patch",
    "package.json",
    "package-lock.json",
  ]) {
    const blob = execFileSync("git", ["show", `${sha}:${path}`], {
      cwd: repo,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 16 * 1024 * 1024,
    });
    if (!blob.equals(readFileSync(join(activeDir, path))))
      throw new Error("Review release compatibility: " + path);
  }
}

export function releaseLayer(dir: string, data: string, apply = false) {
  const paths = new Set<string>();
  const inputs = series.map(([file, digest]) => {
    const bytes = readFileSync(
      join(
        file === "deepseek-replay.patch" ? dir : join(data, "custom"),
        "patches",
        file,
      ),
    );
    if (hash(bytes) !== digest)
      throw new Error("Unreviewed release patch: " + file);
    for (const line of bytes.toString().split("\n"))
      if (line.startsWith("+++ b/")) paths.add(line.slice(6));
    return bytes;
  });
  function fingerprint() {
    const sum = createHash("sha256");
    for (const path of [...paths].sort()) {
      const file = resolve(dir, path);
      if (existsSync(file) && realpathSync(file) !== file)
        throw new Error("Unexpected release symlink");
      sum.update(
        path +
          "\0" +
          (existsSync(file) ? hash(readFileSync(file)) : "-") +
          "\n",
      );
    }
    return sum.digest("hex");
  }
  if (apply) {
    if (fingerprint() !== before)
      throw new Error("Incompatible release source");
    for (const input of inputs) {
      try {
        execFileSync("git", ["apply", "--whitespace=nowarn", "-"], {
          cwd: dir,
          input,
          stdio: ["pipe", "pipe", "pipe"],
        });
      } catch {
        throw new Error("Release patch conflict");
      }
    }
  }
  if (fingerprint() !== after) throw new Error("Incomplete release layer");
}
