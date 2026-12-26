import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { classifyBrowserBundlesWithStatus } from "../src/engine/browser-bundle.js";
import { hardenProject } from "../src/engine/harden.js";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "bla-browser-unread-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * The HTML walk only reported truncation for the 64-page cap. A page that was
 * present but could not be read (over the 8 MiB scan ceiling, or unreadable)
 * was silently skipped, was still counted in `htmlFilesScanned`, and the scan
 * looked complete while a bundle it loads stayed classified as Node.
 */
describe("browser bundle HTML read coverage", () => {
  it("marks the scan truncated when a page is too large to read and does not count it as scanned", () => {
    const dir = tempDir();
    const assets = join(dir, "assets");
    mkdirSync(assets);
    writeFileSync(join(assets, "app.js"), "module.exports = { value: 1 };\n");
    const oversized = Buffer.concat([
      Buffer.from('<script src="./app.js"></script>\n'),
      Buffer.alloc(8 * 1024 * 1024, 0x20),
    ]);
    writeFileSync(join(assets, "index.html"), oversized);

    const report = classifyBrowserBundlesWithStatus(
      [{ path: join(assets, "app.js"), relativePath: "assets/app.js" }],
      dir,
    );

    expect(report.htmlScanTruncated).toBe(true);
    expect(report.htmlFilesScanned).toBe(0);
    expect(report.verdicts.get(join(assets, "app.js"))).toBeUndefined();
  });

  it("still reports a fully read page as complete", () => {
    const dir = tempDir();
    const assets = join(dir, "assets");
    mkdirSync(assets);
    writeFileSync(join(assets, "app.js"), "module.exports = { value: 1 };\n");
    writeFileSync(join(assets, "index.html"), '<script src="./app.js"></script>');

    const report = classifyBrowserBundlesWithStatus(
      [{ path: join(assets, "app.js"), relativePath: "assets/app.js" }],
      dir,
    );

    expect(report.htmlScanTruncated).toBe(false);
    expect(report.htmlFilesScanned).toBe(1);
    expect(report.verdicts.get(join(assets, "app.js"))).toBeDefined();
  });

  it("names both the page cap and unreadable/oversized pages in nextSteps when a page exceeds the read ceiling", () => {
    const dir = tempDir();
    const dist = join(dir, "dist");
    mkdirSync(dist);
    writeFileSync(join(dist, "app.js"), "module.exports = { value: 1 };\n");
    // Sparse file over the 8 MiB read ceiling: `readText` refuses it, so the
    // scan is truncated with zero pages skipped by the 64-page cap. Excluded
    // from hardening only to keep the test fast; the classifier walks the
    // directory itself and still sees it.
    const oversized = join(dist, "oversized.html");
    writeFileSync(oversized, '<script src="./app.js"></script>\n');
    truncateSync(oversized, 8 * 1024 * 1024 + 1);

    const report = hardenProject({
      directory: dist,
      outputDirectory: join(dir, "out"),
      intensity: "stealth",
      seed: "unread-html-next-steps",
      exclude: ["oversized.html"],
      applyStateRoot: tempDir(),
    });

    expect(report.overallSuccess).toBe(true);
    expect(report.browserBundleHtmlScanTruncated).toBe(true);
    const step = (report.nextSteps ?? []).find((s) => /browser\/Node classification/.test(s));
    expect(step).toBeDefined();
    expect(step).toMatch(/64-page cap/);
    expect(step).toMatch(/unreadable or above the 8 MiB scan ceiling/);
    expect(step).not.toMatch(/stopped at its HTML page cap and more pages exist/);
  });
});
