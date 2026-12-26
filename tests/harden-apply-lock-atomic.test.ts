import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withApplyTransaction } from "../src/engine/harden-apply.js";

const failOwnerWrite = { armed: false };
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    default: actual,
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      if (failOwnerWrite.armed && String(args[0]).endsWith("owner.json")) {
        failOwnerWrite.armed = false;
        const error = new Error(
          `ENOSPC: no space left on device, open '${String(args[0])}'`,
        ) as NodeJS.ErrnoException;
        error.code = "ENOSPC";
        throw error;
      }
      return actual.writeFileSync(...args);
    },
  };
});

const LOCK = "transaction.lock";
const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "bla-apply-lock-atomic-"));
  tempDirs.push(dir);
  return dir;
}

describe("apply transaction lock atomic acquisition", () => {
  it("publishes the lock with its owner record already present", () => {
    const stateDir = scratch();
    withApplyTransaction(stateDir, () => {
      const owner = JSON.parse(
        readFileSync(join(stateDir, LOCK, "owner.json"), "utf8"),
      ) as { pid?: number };
      expect(owner.pid).toBe(process.pid);
      return true;
    });
    expect(existsSync(join(stateDir, LOCK))).toBe(false);
    expect(readdirSync(stateDir).filter((name) => name.includes(".tmp-"))).toEqual([]);
  });

  it("leaves no staging directory after contention with an existing lock", () => {
    const stateDir = scratch();
    const lock = join(stateDir, LOCK);
    mkdirSync(lock);
    expect(() => withApplyTransaction(stateDir, () => "never", { clearStaleLock: true })).toThrow(
      /no owner record/i,
    );
    expect(existsSync(lock)).toBe(true);
    expect(readdirSync(stateDir).filter((name) => name.includes(".tmp-"))).toEqual([]);
  });

  it("leaves no unowned lock when writing the owner record fails", () => {
    const stateDir = scratch();
    failOwnerWrite.armed = true;
    expect(() => withApplyTransaction(stateDir, () => "never")).toThrow(/ENOSPC/);
    expect(failOwnerWrite.armed).toBe(false);
    expect(existsSync(join(stateDir, LOCK))).toBe(false);
    expect(readdirSync(stateDir).filter((name) => name.includes(".tmp-"))).toEqual([]);
    expect(withApplyTransaction(stateDir, () => "recovered", { clearStaleLock: true })).toBe(
      "recovered",
    );
  });
});
