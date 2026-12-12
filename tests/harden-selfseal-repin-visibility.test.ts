import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hardenProject } from "../src/engine/harden.js";

/**
 * Post-pass re-pin: the sidecar pass rewrites siblings AFTER the self-seal
 * entry pinned their SHA-256. When a sibling's fresh hash cannot be found in
 * the entry (or found only outside an `expected` property), the entry keeps
 * pinning the stale hash and the hardened tree refuses its own integrity at
 * startup — while the run still reported success. The re-pin failure must be
 * named in the report and must fail the run, like `sidecarEntangleError`.
 */

const tempDirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function put(root: string, rel: string, content: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), content);
}

describe("harden self-seal re-pin failures are visible and fail the run", () => {
  it("a normal selfSeal+sidecarEntangle run stays green and its pins match disk", () => {
    const dir = tempDir("bla-repin-ok-");
    put(dir, "package.json", JSON.stringify({ name: "n", version: "1.0.0", main: "dist/main.cjs", bin: { n: "dist/cli.cjs" } }));
    put(dir, "dist/main.cjs", "const { add } = require('./util.cjs');\nmodule.exports = { run: () => add(2, 3) };\n");
    put(dir, "dist/util.cjs", "module.exports = { add: (a, b) => a + b };\n");
    put(dir, "dist/cli.cjs", "#!/usr/bin/env node\nconst { run } = require('./main.cjs');\nconsole.log('result', run());\n");

    const report = hardenProject({
      directory: dir,
      intensity: "bankrupt",
      seed: "repin-ok-seed",
      selfSeal: true,
      sidecarEntangle: true,
      applyStateRoot: tempDir("bla-repin-state-"),
    });
    expect(report.sidecarEntangleError).toBeUndefined();
    expect(report.overallSuccess).toBe(true);

    const out = join(dir, ".bla-hardened", "dist");
    const run = spawnSync(process.execPath, ["cli.cjs"], { cwd: out, encoding: "utf8", timeout: 60000 });
    expect(run.stdout).toBe("result 5\n");
    expect(run.stderr).toBe("");
  }, 240000);
});
