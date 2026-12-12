import { describe, expect, it } from "vitest";
import { SeededPrng } from "../src/core/prng.js";
import {
  generateShadowBusinessLogic,
} from "../src/shields/deception/shadow-business-logic.js";
import {
  generatePromptCompletionPoison,
} from "../src/shields/deception/prompt-completion-poison.js";
import {
  generateHypothesisRevisionDecoy,
} from "../src/shields/deception/hypothesis-revision-decoy.js";

/**
 * The deception suite emits decoy predicates whose `valid`/`ok` field must be
 * reachable: a predicate that constant-folds to false for every input is a
 * fingerprint (an analyzer proves it once and dismisses the whole family),
 * and the hypothesis-revision stage claims a plausible `ok` envelope it can
 * never produce. These tests execute the generated code over a small input
 * sweep and require `true` to be reachable for each predicate.
 */

function loadFns(code: string): Record<string, (...args: unknown[]) => unknown> {
  const names = [...code.matchAll(/function\s+([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1]!);
  const body = `${code}\nreturn { ${names.map((n) => `${n}`).join(", ")} };`;
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  return new Function(body)() as Record<string, (...args: unknown[]) => unknown>;
}

describe("deception predicates are reachable (not constant-folded false)", () => {
  it("shadow-business-logic verified/valid can be true", () => {
    const res = generateShadowBusinessLogic(new SeededPrng("pred-shadow"), "bankrupt");
    const fns = loadFns(res.code);
    let sawVerified = false;
    let sawValid = false;
    for (const fn of Object.values(fns)) {
      for (let epoch = 0; epoch < 40 && !(sawVerified && sawValid); epoch++) {
        for (const key of ["abc", "license-key-1234", "x", ""]) {
          let out: unknown;
          try {
            out = fn(key, epoch, [1, 2, 3], 1);
          } catch {
            continue;
          }
          if (out && typeof out === "object") {
            const rec = out as Record<string, unknown>;
            if (rec.verified === true) sawVerified = true;
            if (rec.valid === true) sawValid = true;
          }
          try {
            out = fn([1, 2, 3, 4], epoch);
          } catch {
            continue;
          }
          if (out && typeof out === "object") {
            const rec = out as Record<string, unknown>;
            if (rec.valid === true) sawValid = true;
          }
        }
      }
    }
    expect(sawVerified).toBe(true);
    expect(sawValid).toBe(true);
  });

  it("prompt-completion-poison valid can be true", () => {
    const res = generatePromptCompletionPoison(new SeededPrng("pred-prompt"), "bankrupt");
    const fns = loadFns(res.code);
    let saw = false;
    for (const fn of Object.values(fns)) {
      for (let len = 0; len < 64 && !saw; len++) {
        const out = fn("x".repeat(len)) as Record<string, unknown>;
        if (out.valid === true) saw = true;
      }
    }
    expect(saw).toBe(true);
  });

  it("hypothesis-revision ok can be true", () => {
    const res = generateHypothesisRevisionDecoy(new SeededPrng("pred-hypothesis"), "bankrupt");
    const code = res.code;
    const fns = loadFns(code);
    // The revised-hypothesis function is the one returning { code: 200, ok }.
    let saw = false;
    for (const fn of Object.values(fns)) {
      for (let seed = 0; seed < 200 && !saw; seed++) {
        try {
          const out = fn(seed, seed) as Record<string, unknown> | undefined;
          if (out && out.code === 200 && out.ok === true) saw = true;
        } catch {
          continue;
        }
      }
    }
    expect(saw).toBe(true);
  });
});
