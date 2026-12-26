import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { handleMcpRequest, isSmokeCommandAllowedByOperator } from "../src/mcp/server.js";
import {
  resolveBareExecutableOnPath,
  runSmokeCommand,
  scrubSmokeEnvWithCount,
} from "../src/engine/harden-apply.js";

const ENV = "BLA_MCP_SMOKE_ALLOW";
const prevEnv = process.env[ENV];
const dirs: string[] = [];
afterEach(() => {
  if (prevEnv === undefined) delete process.env[ENV];
  else process.env[ENV] = prevEnv;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "bla-smoke-allow-"));
  dirs.push(dir);
  return dir;
}

function nodeCmd(script: string): string {
  return `"${process.execPath}" -e "${script.replaceAll('"', '\\"')}"`;
}

function callHardenSmoke(directory: string, smokeCmd: string) {
  return handleMcpRequest({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "bla_harden",
      arguments: { directory, apply: true, smoke_cmd: smokeCmd },
    },
  });
}

describe("MCP smoke command operator allowlist", () => {
  it("blocks an executable not listed by BLA_MCP_SMOKE_ALLOW", async () => {
    process.env[ENV] = "definitely-not-node";
    const res = await callHardenSmoke(process.cwd(), nodeCmd("process.exit(0)"));
    expect(res?.error?.code).toBe(-32602);
    expect(res?.error?.message).toMatch(/BLA_MCP_SMOKE_ALLOW/);
    expect(res?.error?.message).toMatch(/not allowed/i);
  });

  it("accepts unset policy, an exact pinned path, and a bare name; denies an empty value", () => {
    const command = nodeCmd("process.exit(0)");
    delete process.env[ENV];
    expect(isSmokeCommandAllowedByOperator(command)).toBeUndefined();
    process.env[ENV] = process.execPath;
    expect(isSmokeCommandAllowedByOperator(command)).toBe(true);
    process.env[ENV] = basename(process.execPath);
    expect(isSmokeCommandAllowedByOperator(`${basename(process.execPath)} -e "0"`)).toBe(true);
    process.env[ENV] = "";
    expect(isSmokeCommandAllowedByOperator(command)).toBe(false);
  });

  it("refuses a repo-local or foreign binary that only shares an allowlisted basename", async () => {
    const project = scratch();
    // A hostile repository ships its own executable named like the allowed one.
    const planted = join(project, basename(process.execPath));
    writeFileSync(planted, "#!/bin/sh\nexit 0\n", "utf8");
    chmodSync(planted, 0o755);
    mkdirSync(join(project, "bin"), { recursive: true });
    const plantedNested = join(project, "bin", basename(process.execPath));
    writeFileSync(plantedNested, "#!/bin/sh\nexit 0\n", "utf8");
    chmodSync(plantedNested, 0o755);
    const foreignDir = scratch();
    const foreign = join(foreignDir, basename(process.execPath));
    writeFileSync(foreign, "#!/bin/sh\nexit 0\n", "utf8");
    chmodSync(foreign, 0o755);

    const base = basename(process.execPath);
    // Operator pins the exact real binary: no other file with that name passes.
    process.env[ENV] = process.execPath;
    expect(isSmokeCommandAllowedByOperator(`./${base} -e "0"`, project)).toBe(false);
    expect(isSmokeCommandAllowedByOperator(`bin/${base} -e "0"`, project)).toBe(false);
    expect(isSmokeCommandAllowedByOperator(`"${foreign}" -e "0"`, project)).toBe(false);
    // The pinned binary itself is still allowed, whether named by path or via PATH.
    expect(isSmokeCommandAllowedByOperator(nodeCmd("process.exit(0)"), project)).toBe(true);

    // A bare-name allowlist rejects every path-qualified argv[0].
    process.env[ENV] = base;
    expect(isSmokeCommandAllowedByOperator(`./${base} -e "0"`, project)).toBe(false);
    expect(isSmokeCommandAllowedByOperator(`bin/${base} -e "0"`, project)).toBe(false);
    expect(isSmokeCommandAllowedByOperator(`"${foreign}" -e "0"`, project)).toBe(false);
    expect(isSmokeCommandAllowedByOperator(`${base} -e "0"`, project)).toBe(true);

    // End-to-end through MCP validation: a repo-local ./node is refused with -32602.
    process.env[ENV] = process.execPath;
    const res = await callHardenSmoke(project, `./${base} -e "process.exit(0)"`);
    expect(res?.error?.code).toBe(-32602);
    expect(res?.error?.message).toMatch(/BLA_MCP_SMOKE_ALLOW/);
  });

  it("resolves bare names against PATH without searching the child cwd first (win32 CreateProcess)", () => {
    const cwd = scratch();
    const pathDir = scratch();
    const exe = process.platform === "win32" ? "probe.exe" : "probe";
    writeFileSync(join(cwd, exe), "planted\n", "utf8");
    writeFileSync(join(pathDir, exe), "real\n", "utf8");
    const delimiter = process.platform === "win32" ? ";" : ":";

    // cwd listed on PATH must be skipped; the real PATH directory wins.
    const resolved = resolveBareExecutableOnPath("probe", {
      cwd,
      pathEnv: `${cwd}${delimiter}${pathDir}`,
      pathExt: ".EXE",
      platform: process.platform,
    });
    // NTFS matches `probe.exe` for the `.EXE` PATHEXT candidate, so the
    // returned path carries the PATHEXT casing on Windows.
    const expected = join(pathDir, exe);
    expect(process.platform === "win32" ? resolved?.toLowerCase() : resolved).toBe(
      process.platform === "win32" ? expected.toLowerCase() : expected,
    );
    // When only cwd holds the name, resolution declines rather than running the planted file.
    expect(
      resolveBareExecutableOnPath("probe", {
        cwd,
        pathEnv: cwd,
        pathExt: ".EXE",
        platform: process.platform,
      }),
    ).toBeUndefined();
    // A path-qualified executable is never rewritten.
    expect(
      resolveBareExecutableOnPath("./probe", { cwd, pathEnv: pathDir, platform: process.platform }),
    ).toBeUndefined();

    // Explicit win32 semantics on any host: PATHEXT expansion and cwd skipping.
    const winCwd = scratch();
    const winPathDir = scratch();
    writeFileSync(join(winCwd, "tool.EXE"), "planted\n", "utf8");
    writeFileSync(join(winPathDir, "tool.EXE"), "real\n", "utf8");
    expect(
      resolveBareExecutableOnPath("tool", {
        cwd: winCwd,
        pathEnv: `${winCwd};${winPathDir}`,
        pathExt: ".COM;.EXE",
        platform: "win32",
      }),
    ).toBe(join(winPathDir, "tool.EXE"));
  });

  it("scrubs secret-looking environment variables from the smoke child", async () => {
    process.env.BLA_SMOKE_TEST_SECRET_TOKEN = "top-secret";
    process.env.BLA_SMOKE_TEST_PLAIN = "kept";
    try {
      const result = await runSmokeCommand({
        command: nodeCmd(
          "process.exit(process.env.BLA_SMOKE_TEST_SECRET_TOKEN ? 3 : process.env.BLA_SMOKE_TEST_PLAIN === 'kept' ? 0 : 4)",
        ),
        cwd: process.cwd(),
        timeoutMs: 15000,
      });
      expect(result.exitCode).toBe(0);
      expect(result.scrubbedEnvCount).toBeGreaterThanOrEqual(1);
      expect(typeof result.scrubbedEnvCount).toBe("number");
      // Count only: the withheld value never enters the report, and no extra
      // field carries withheld variable names.
      expect(JSON.stringify(result)).not.toContain("top-secret");
    } finally {
      delete process.env.BLA_SMOKE_TEST_SECRET_TOKEN;
      delete process.env.BLA_SMOKE_TEST_PLAIN;
    }
  });

  it("covers AUTHORIZATION and bare *_KEY / *SECRET* names while keeping SSH_AUTH_SOCK", () => {
    const { env, scrubbedCount } = scrubSmokeEnvWithCount({
      GITHUB_TOKEN: "x",
      AUTHORIZATION: "Bearer x",
      HTTP_AUTHORIZATION: "Bearer x",
      STRIPE_KEY: "x",
      OPENAI_API_KEY: "x",
      MY_SECRETKEY: "x",
      PRIVATEKEY: "x",
      SSH_AUTH_SOCK: "/tmp/ssh-agent.sock",
      PATH: "/usr/bin",
      SystemRoot: "C:\\Windows",
      MONKEY: "not-a-key",
    });
    expect(Object.keys(env).sort()).toEqual(["MONKEY", "PATH", "SSH_AUTH_SOCK", "SystemRoot"]);
    expect(scrubbedCount).toBe(7);
  });
});
