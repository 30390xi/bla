import { describe, expect, it } from "vitest";
import { SeededPrng } from "../src/core/prng.js";
import { buildCanaryAndDiagnosticPayloads } from "../src/shields/deception/format-payloads.js";

/**
 * `buildCanaryAndDiagnosticPayloads` is the shared payload builder for the
 * 21 non-JS format shields, but it never forwarded a target platform to the
 * diagnostic generator — every format got the default catalog even though
 * `native.ts` already selects Windows/Linux catalogs by magic. Forwarding
 * the platform makes PE/ELF (and any future caller) plant OS-relevant bait.
 */

describe("buildCanaryAndDiagnosticPayloads forwards the diagnostic platform", () => {
  it("windows selects the WinDbg catalog", () => {
    const res = buildCanaryAndDiagnosticPayloads(new SeededPrng("fp-win"), "bankrupt", {
      platform: "windows",
    });
    expect(res.diagnostics.diagnosticsInjected.length).toBeGreaterThan(0);
    expect(
      res.diagnostics.diagnosticsInjected.some((d) => d.subsystem === "windbg.dbgeng-symsrv"),
    ).toBe(true);
    expect(res.textRecords.join("\n")).toContain("windbg.dbgeng-symsrv");
  });

  it("linux selects the ELF catalog", () => {
    const res = buildCanaryAndDiagnosticPayloads(new SeededPrng("fp-lin"), "bankrupt", {
      platform: "linux",
    });
    expect(
      res.diagnostics.diagnosticsInjected.some((d) => d.subsystem === "elf.gnu-hash-resolver"),
    ).toBe(true);
  });

  it("omitting the platform keeps the default catalog (backward compatible)", () => {
    const res = buildCanaryAndDiagnosticPayloads(new SeededPrng("fp-def"), "bankrupt");
    expect(res.diagnostics.diagnosticsInjected.length).toBeGreaterThan(0);
    expect(res.textRecords.length).toBeGreaterThan(0);
  });
});
