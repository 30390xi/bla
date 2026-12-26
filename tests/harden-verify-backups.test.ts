import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.js";
import {
  auditApplyState,
  HARDEN_APPLY_STATE_SCHEMA,
  resolveApplyStateDirectory,
} from "../src/engine/harden-apply.js";

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const sha256 = (text: string): string =>
  createHash("sha256").update(text, "utf8").digest("hex");

function fixture() {
  const project = join(tempDir("bla-audit-project-"), "app");
  mkdirSync(join(project, "dist"), { recursive: true });
  const stateRoot = tempDir("bla-audit-state-");
  const stateDir = resolveApplyStateDirectory(project, stateRoot);
  mkdirSync(join(stateDir, "originals", "dist"), { recursive: true });
  const original = "module.exports = 1;\n";
  const hardened = "HARDENED\r\n";
  writeFileSync(join(stateDir, "originals", "dist", "main.cjs"), original, "utf8");
  writeFileSync(
    join(stateDir, "apply-state.json"),
    JSON.stringify({
      schema: HARDEN_APPLY_STATE_SCHEMA,
      projectDirectory: project,
      runId: "run-1",
      appliedAtIso: new Date().toISOString(),
      files: [
        {
          relativePath: "dist/main.cjs",
          originalSha256: sha256(original),
          hardenedSha256: sha256(hardened),
        },
      ],
    }),
    "utf8",
  );
  return { project, stateDir };
}

describe("auditApplyState backup audit", () => {
  it("reports clean when every stored original matches its recorded digest", () => {
    const { project, stateDir } = fixture();
    const audit = auditApplyState(project, stateDir);
    expect(audit.status).toBe("clean");
    expect(audit.issues).toEqual([]);
    expect(audit.checked).toHaveLength(1);
    expect(audit.checked[0]?.ok).toBe(true);
  });

  it("reports damage when a backup digest no longer matches", () => {
    const { project, stateDir } = fixture();
    writeFileSync(join(stateDir, "originals", "dist", "main.cjs"), "CORRUPTED\n", "utf8");
    const audit = auditApplyState(project, stateDir);
    expect(audit.status).toBe("damaged");
    expect(audit.checked[0]?.ok).toBe(false);
    expect(audit.issues.join("\n")).toMatch(/mismatch/i);
  });

  it("reports missing state without creating anything", () => {
    const project = tempDir("bla-audit-missing-project-");
    const stateRoot = tempDir("bla-audit-missing-state-");
    const audit = auditApplyState(project, resolveApplyStateDirectory(project, stateRoot));
    expect(audit.status).toBe("missing");
    expect(audit.checked).toEqual([]);
  });
});

describe("CLI harden --verify-backups contract", () => {
  const SCHEMA_VERSION = "bla-agents-report/v1";
  const prevStateDir = process.env.BLA_STATE_DIR;
  afterEach(() => {
    vi.restoreAllMocks();
    if (prevStateDir === undefined) delete process.env.BLA_STATE_DIR;
    else process.env.BLA_STATE_DIR = prevStateDir;
  });

  function cliFixture(): { project: string; backupFile: string } {
    const stateRoot = tempDir("bla-verify-cli-state-");
    process.env.BLA_STATE_DIR = stateRoot;
    const project = join(tempDir("bla-verify-cli-project-"), "app");
    mkdirSync(join(project, "dist"), { recursive: true });
    const stateDir = resolveApplyStateDirectory(project, stateRoot);
    mkdirSync(join(stateDir, "originals", "dist"), { recursive: true });
    const original = "module.exports = 1;\n";
    const hardened = "HARDENED\n";
    const backupFile = join(stateDir, "originals", "dist", "main.cjs");
    writeFileSync(backupFile, original, "utf8");
    writeFileSync(
      join(stateDir, "apply-state.json"),
      JSON.stringify({
        schema: HARDEN_APPLY_STATE_SCHEMA,
        projectDirectory: project,
        runId: "run-cli-1",
        appliedAtIso: new Date().toISOString(),
        files: [
          {
            relativePath: "dist/main.cjs",
            originalSha256: sha256(original),
            hardenedSha256: sha256(hardened),
          },
        ],
      }),
      "utf8",
    );
    return { project, backupFile };
  }

  it("prints text without schemaVersion and --json with schemaVersion, exiting 0 when clean", async () => {
    const { project } = cliFixture();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    await expect(runCli(["harden", project, "--verify-backups"])).resolves.toBe(0);
    const text = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(text).toMatch(/Backups OK: 1 original file\(s\) verified/);
    expect(text).not.toContain(SCHEMA_VERSION);

    logSpy.mockClear();
    await expect(runCli(["harden", project, "--verify-backups", "--json"])).resolves.toBe(0);
    const report = JSON.parse(logSpy.mock.calls.map((c) => String(c[0])).join("\n")) as {
      status: string;
      schemaVersion: string;
      issues: unknown[];
    };
    expect(report.status).toBe("clean");
    expect(report.schemaVersion).toBe(SCHEMA_VERSION);
    expect(report.issues).toEqual([]);
  });

  it("exits 2 on a damaged backup and names the mismatch in text and --json", async () => {
    const { project, backupFile } = cliFixture();
    writeFileSync(backupFile, "CORRUPTED\n", "utf8");
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    await expect(runCli(["harden", project, "--verify-backups"])).resolves.toBe(2);
    expect(logSpy.mock.calls.map((c) => String(c[0])).join("\n")).toMatch(
      /Backup audit failed \(1 issue\(s\)\)[\s\S]*dist\/main\.cjs.*mismatch/i,
    );

    logSpy.mockClear();
    await expect(runCli(["harden", project, "--verify-backups", "--json"])).resolves.toBe(2);
    const report = JSON.parse(logSpy.mock.calls.map((c) => String(c[0])).join("\n")) as {
      status: string;
      schemaVersion: string;
      issues: string[];
    };
    expect(report.status).toBe("damaged");
    expect(report.schemaVersion).toBe(SCHEMA_VERSION);
    expect(report.issues.join("\n")).toMatch(/dist\/main\.cjs.*mismatch/i);
  });

  it("exits 0 with missing status and creates no state directory", async () => {
    const stateRoot = join(tempDir("bla-verify-cli-empty-"), "state");
    process.env.BLA_STATE_DIR = stateRoot;
    const project = tempDir("bla-verify-cli-missing-");
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    await expect(runCli(["harden", project, "--verify-backups"])).resolves.toBe(0);
    expect(logSpy.mock.calls.map((c) => String(c[0])).join("\n")).toMatch(
      /No applied hardened outputs recorded/,
    );

    logSpy.mockClear();
    await expect(runCli(["harden", project, "--verify-backups", "--json"])).resolves.toBe(0);
    const report = JSON.parse(logSpy.mock.calls.map((c) => String(c[0])).join("\n")) as {
      status: string;
      schemaVersion: string;
    };
    expect(report.status).toBe("missing");
    expect(report.schemaVersion).toBe(SCHEMA_VERSION);
    expect(existsSync(stateRoot)).toBe(false);
  });

  it("refuses --apply, --restore and --smoke-cmd without touching the project", async () => {
    const { project, backupFile } = cliFixture();
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    for (const extra of [["--apply"], ["--restore"]]) {
      errSpy.mockClear();
      await expect(runCli(["harden", project, "--verify-backups", ...extra])).resolves.toBe(1);
      expect(errSpy.mock.calls.map((c) => String(c[0])).join("\n")).toMatch(
        /--verify-backups is read-only/,
      );
    }
    // --smoke-cmd without --apply is already refused by the parser (exit 2).
    errSpy.mockClear();
    await expect(
      runCli(["harden", project, "--verify-backups", "--smoke-cmd", "node -e 0"]),
    ).resolves.toBe(2);
    expect(errSpy.mock.calls.map((c) => String(c[0])).join("\n")).toMatch(
      /--smoke-cmd requires --apply/,
    );
    expect(existsSync(backupFile)).toBe(true);
  });
});
