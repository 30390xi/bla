import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  handleMcpRequest,
  type McpEngineHandlers,
} from "../src/mcp/server.js";
import {
  hardenProject,
} from "../src/engine/harden.js";
import { defendTarget } from "../src/engine/defender.js";
import { auditTarget } from "../src/engine/auditor.js";
import { protectTarget } from "../src/engine/protector.js";
import { verifyTarget } from "../src/engine/verifier.js";
import { runShowcaseBenchmark } from "../src/engine/benchmark.js";
import { emitCompileTimeNativeHeader } from "../src/shields/formats/headers.js";
import { runDoctor } from "../src/setup/doctor.js";
import { inspectReleaseExposure } from "../src/core/release-exposure.js";
import { initBlaConfig } from "../src/core/config.js";

/**
 * MCP `isError` must mirror the CLI exit contract: `bla_doctor` is unhealthy
 * exactly when the CLI exits 1 (`healthy === false`), and `bla_protect` is
 * partial exactly when the CLI exits 2 (`protectionSkipped`, inline failures,
 * or any `protectionWarnings`). An agent that only reads `isError` must not
 * build on an unhealthy engine or a partially protected artifact.
 */

function handlersWith(overrides: Partial<McpEngineHandlers>): McpEngineHandlers {
  return {
    hardenProject,
    defendTarget,
    auditTarget,
    protectTarget,
    verifyTarget,
    runShowcaseBenchmark,
    emitCompileTimeNativeHeader,
    runDoctor,
    inspectReleaseExposure,
    initBlaConfig,
    ...overrides,
  };
}

describe("MCP isError mirrors CLI exit contract for doctor/protect", () => {
  it("bla_doctor isError mirrors healthy === false", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bla-mcp-doctor-"));
    try {
      const unhealthy = handlersWith({
        runDoctor: (() => ({
          ...runDoctor({ homeDir: dir, projectDirectory: dir }),
          healthy: false,
          status: "fail" as const,
          exitCode: 1,
        })) as typeof runDoctor,
      });
      const res = await handleMcpRequest(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "bla_doctor", arguments: { home_dir: dir, directory: dir } },
        },
        unhealthy,
      );
      expect(res?.error).toBeUndefined();
      const result = res!.result as { isError?: boolean };
      expect(result.isError).toBe(true);

      const healthy = handlersWith({
        runDoctor: (() => ({
          ...runDoctor({ homeDir: dir, projectDirectory: dir }),
          healthy: true,
          status: "pass" as const,
          exitCode: 0,
        })) as typeof runDoctor,
      });
      const okRes = await handleMcpRequest(
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "bla_doctor", arguments: { home_dir: dir, directory: dir } },
        },
        healthy,
      );
      const okResult = okRes!.result as { isError?: boolean };
      expect(okResult.isError).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("bla_protect isError mirrors CLI partial-protection (warnings) rule", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bla-mcp-protect-"));
    try {
      const html = join(dir, "index.html");
      writeFileSync(
        html,
        '<!doctype html><html><body><script type="module">const x = 1;</script></body></html>',
        "utf8",
      );
      const withWarnings = handlersWith({
        protectTarget: ((opts: Parameters<typeof protectTarget>[0]) => {
          const real = protectTarget(opts);
          return {
            ...real,
            protectionWarnings: [
              ...(real.protectionWarnings ?? []),
              "Node-only integrity binding dropped for a browser bundle",
            ],
          };
        }) as typeof protectTarget,
      });
      const res = await handleMcpRequest(
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "bla_protect",
            arguments: { input_path: html, intensity: "bankrupt", self_seal: true },
          },
        },
        withWarnings,
      );
      expect(res?.error).toBeUndefined();
      const result = res!.result as { isError?: boolean };
      expect(result.isError).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
