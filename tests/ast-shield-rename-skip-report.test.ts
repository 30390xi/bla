import { describe, expect, it } from "vitest";
import { transformJavaScriptWithBlaShield } from "../src/shields/javascript/ast-shield.js";

/**
 * Bindings the renamer must leave alone — because direct `eval` can name
 * them, because a `with` scope can capture them, or because Babel's scope
 * model disagrees with the spec — keep their original names in the output.
 * The transform must say so: a silent skip understates how much of the
 * customer's identifier surface survived, which is exactly the kind of
 * "what was not done" the reports contract requires naming.
 *
 * The clean fixture renames everything, so the field must be absent
 * (backward compatible). The pinned/eval-visible fixtures keep their names
 * by design, and the field must name them.
 */

describe("ast-shield reports bindings it did not rename", () => {
  it("omits renameSkippedBindings when every binding renames cleanly", () => {
    const res = transformJavaScriptWithBlaShield(
      "export function greet(name) { return 'hi ' + name; }\n",
      { intensity: "balanced", seed: "rename-skip-seed" },
    );
    expect(res.renameSkippedBindings).toBeUndefined();
    expect(res.exportedSymbols).toContain("greet");
  });

  it("names a direct-eval-visible local that keeps its name", () => {
    const res = transformJavaScriptWithBlaShield(
      [
        "export function greet(name) {",
        "  const secretWord = 'hi ' + name;",
        "  return eval('secretWord');",
        "}",
        "",
      ].join("\n"),
      { intensity: "balanced", seed: "rename-skip-seed" },
    );
    expect(res.exportedSymbols).toContain("greet");
    expect(res.code).toContain("secretWord");
    expect(res.renameSkippedBindings).toContain("secretWord");
  });

  it("names a with-captured local that keeps its name", () => {
    // Sloppy script carrier: `with` is legal there (modules are strict).
    const res = transformJavaScriptWithBlaShield(
      [
        "function greet(obj) {",
        "  let innerValue = 1;",
        "  with (obj) { innerValue = secretThing; }",
        "  return innerValue;",
        "}",
        "greet({ secretThing: 2 });",
        "",
      ].join("\n"),
      { intensity: "balanced", seed: "rename-skip-seed", sourceType: "script" },
    );
    expect(res.code).toContain("innerValue");
    expect(res.renameSkippedBindings).toContain("innerValue");
  });
});
