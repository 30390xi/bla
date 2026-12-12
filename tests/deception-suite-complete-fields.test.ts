import { describe, expect, it } from "vitest";
import { SeededPrng } from "../src/core/prng.js";
import { generateCounterReaDeceptionSuite } from "../src/shields/deception/index.js";

/**
 * Every generator the suite runs and concatenates must be reachable from its
 * result. Three results (prompt-completion poison, diff noise, crash decoy)
 * were computed and shipped in `combinedJsCode` but dropped from the return
 * object, so a caller could not read their metadata without re-running them
 * (which would also consume PRNG state differently).
 */

describe("CounterReaDeceptionSuiteResult exposes every injected generator", () => {
  it("returns promptCompletionPoison, diffNoise, and crashDecoy", () => {
    const suite = generateCounterReaDeceptionSuite(new SeededPrng("complete-fields"), "bankrupt");
    expect(suite.promptCompletionPoison.prioritySortedSymbols.length).toBeGreaterThan(0);
    expect(suite.diffNoise.permutedBlocksCount).toBeGreaterThan(0);
    expect(suite.crashDecoy.decoyCrashSignalsEmbedded.length).toBeGreaterThan(0);
    expect(suite.combinedJsCode).toContain(suite.promptCompletionPoison.code);
    expect(suite.combinedJsCode).toContain(suite.diffNoise.code);
    expect(suite.combinedJsCode).toContain(suite.crashDecoy.code);
  });
});
