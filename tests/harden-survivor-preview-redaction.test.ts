import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hardenProject } from "../src/engine/harden.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("plaintext survivor preview redaction", () => {
  it("reports a digest prefix and length instead of the surviving secret", () => {
    const dir = mkdtempSync(join(tmpdir(), "bla-survivor-redact-"));
    dirs.push(dir);
    mkdirSync(join(dir, "dist"), { recursive: true });
    const digest = "5e884898da28047151d0e56f8dc6292773603d0d6aabbdd62a11ef721d1542d8";
    writeFileSync(
      join(dir, "dist", "license.cjs"),
      [
        "const crypto = require('node:crypto');",
        `const EXPECTED = '${digest}';`,
        "function check(key) {",
        "  const h = crypto.createHash('sha256').update(String(key)).digest('hex');",
        "  return h === EXPECTED;",
        "}",
        "module.exports = { check };",
        "",
      ].join("\n"),
      "utf8",
    );

    const stateRoot = mkdtempSync(join(tmpdir(), "bla-survivor-state-"));
    dirs.push(stateRoot);
    const report = hardenProject({
      directory: dir,
      intensity: "balanced",
      seed: "survivor-redact-seed",
      applyStateRoot: stateRoot,
    });
    expect(report.overallSuccess).toBe(true);
    const survivor = report.artifacts[0]!.plaintextSurvivors!;
    expect(survivor.count).toBe(1);
    const sample = survivor.samples[0]!;
    const expectedSha = createHash("sha256").update(digest, "utf8").digest("hex");
    expect(sample.chars).toBe(digest.length);
    expect(sample.sha256).toBe(expectedSha);
    expect(sample.digestTruncated).toBeUndefined();
    expect(sample.preview).toBe(`${expectedSha.slice(0, 12)}…`);
    expect(sample.preview).not.toContain(digest.slice(0, 12));
    expect(JSON.stringify(report)).not.toContain(digest.slice(0, 16));
  }, 240000);

  it("reports the full length and flags when the digest covers only the scanned prefix", () => {
    const dir = mkdtempSync(join(tmpdir(), "bla-survivor-clipped-"));
    dirs.push(dir);
    const stateRoot = mkdtempSync(join(tmpdir(), "bla-survivor-state-"));
    dirs.push(stateRoot);
    mkdirSync(join(dir, "dist"), { recursive: true });
    // Longer than both the 4,096-character shield ceiling and the 200-character
    // survivor-scan needle clip, so `chars` and the hashed prefix differ.
    const oversized =
      "5e884898da28047151d0e56f8dc6292773603d0d6aabbdd62a11ef721d1542d8".repeat(70);
    writeFileSync(
      join(dir, "dist", "tiers.cjs"),
      `const BLOB = '${oversized}';\nmodule.exports = { size: BLOB.length };\n`,
      "utf8",
    );

    const report = hardenProject({
      directory: dir,
      intensity: "maximum",
      seed: "survivor-clipped-seed",
      applyStateRoot: stateRoot,
    });
    expect(report.overallSuccess).toBe(true);
    const sample = report.artifacts[0]!.plaintextSurvivors!.samples[0]!;
    const prefixSha = createHash("sha256").update(oversized.slice(0, 200), "utf8").digest("hex");
    expect(sample.chars).toBe(oversized.length);
    expect(sample.digestTruncated).toBe(true);
    expect(sample.sha256).toBe(prefixSha);
    expect(sample.preview).toBe(`${prefixSha.slice(0, 12)}…`);
    expect(JSON.stringify(report)).not.toContain(oversized.slice(0, 32));
  }, 240000);
});
