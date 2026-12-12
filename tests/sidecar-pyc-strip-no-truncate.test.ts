import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { python3, PY3 } from "./helpers/python-interpreter.js";
import {
  generateSidecarPycLoaderSnippet,
  PYC_SIDECAR_MARSHAL_MARKER,
  stripPycSidecarMarshalNote,
} from "../src/shields/runtime/sidecar-entangle.js";

/**
 * Re-binding a `.pyc` first removes the note a previous binding planted, so the
 * pass is idempotent. That removal took `lastIndexOf(marker)` and, when the five
 * bytes before the marker were not a framed `TYPE_ASCII` record, fell through to
 * `buf.subarray(0, at - 5)` — deleting the tail of the marshaled code object.
 *
 * The read side already treats an unframed marker as "not mine" and returns
 * `null`. The stripper must behave the same way: delete only a record it
 * positively identified, and leave anything else untouched.
 */

const MARKER = Buffer.from(PYC_SIDECAR_MARSHAL_MARKER, "utf8");

function bodyWithUnframedMarker(): Buffer {
  return Buffer.concat([
    Buffer.from([0x63, 0x00, 0x00, 0x00, 0x00]), // a marshal code-object prefix
    Buffer.from("customer-constant-mentioning-", "latin1"),
    MARKER,
    Buffer.from("not-a-trailer", "latin1"),
  ]);
}

function bodyWithFramedRecord(): Buffer {
  const payload = Buffer.concat([MARKER, Buffer.from("v1;digest=deadbeef", "latin1")]);
  const record = Buffer.alloc(5 + payload.length);
  record[0] = 0x61; // TYPE_ASCII
  record.writeUInt32LE(payload.length, 1);
  payload.copy(record, 5);
  return Buffer.concat([
    Buffer.from([0x63, 0x00, 0x00, 0x00, 0x00]),
    Buffer.from("code-bytes", "latin1"),
    record,
    Buffer.from("AFTER", "latin1"),
  ]);
}

describe("generated Python strip matches the TS strip on unframed markers", () => {
  it.skipIf(!PY3)("generated _sc_strip leaves an unframed marker byte-identical", () => {
    const body = bodyWithUnframedMarker();
    const { preamble } = generateSidecarPycLoaderSnippet({
      codeIdentityHex: "a".repeat(64),
      pycRelPaths: ["sample.pyc"],
    });
    // Extract the generated `_sc_strip_<tag>` function source and run it
    // against the unframed-marker body. The TS strip leaves such a body
    // byte-identical (see below); the Python strip must do the same, or the
    // loader's code identity diverges from the host identity and legitimate
    // .pyc files brick at import.
    const stripMatch = preamble.match(/def (_sc_strip_[0-9a-f]+)\(/);
    expect(stripMatch).not.toBeNull();
    const tag = stripMatch![1]!.replace("_sc_strip_", "");
    const markerLiteral = JSON.stringify(PYC_SIDECAR_MARSHAL_MARKER);
    const dir = mkdtempSync(join(tmpdir(), "bla-pyc-strip-py-"));
    try {
      const script = join(dir, "probe.py");
      const payload = join(dir, "body.bin");
      writeFileSync(payload, body);
      const lines = preamble.split("\n");
      const start = lines.findIndex((l) => l.includes(`def _sc_strip_${tag}(`));
      const end = lines.findIndex(
        (l, i) => i > start && l.startsWith("    def _sc_extract_"),
      );
      expect(start).toBeGreaterThanOrEqual(0);
      expect(end).toBeGreaterThan(start);
      const stripSource = lines.slice(start, end).join("\n").replace(/^    /gm, "");
      writeFileSync(
        script,
        [
          `import pathlib`,
          `_sc_marker_b_${tag} = ${markerLiteral}.encode("utf-8")`,
          stripSource,
          `_buf = pathlib.Path(${JSON.stringify(payload)}).read_bytes()`,
          `_out = _sc_strip_${tag}(_buf)`,
          `print("identical" if _out == _buf else f"truncated out={len(_out)} in={len(_buf)}")`,
        ].join("\n") + "\n",
        "utf8",
      );
      const run = spawnSync(python3(), [script], { cwd: dir, encoding: "utf8", timeout: 15_000 });
      expect(run.stderr).toBe("");
      expect(run.stdout.trim()).toBe("identical");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("stripPycSidecarMarshalNote removes only its own framed record", () => {
  it("leaves the artifact byte-identical when the marker is not framed", () => {
    const body = bodyWithUnframedMarker();

    const out = stripPycSidecarMarshalNote(body);

    expect(out.equals(body)).toBe(true);
  });

  it("still drops a framed record and keeps the bytes around it", () => {
    const body = bodyWithFramedRecord();

    const out = stripPycSidecarMarshalNote(body);

    expect(out.toString("latin1")).toBe(
      Buffer.concat([
        Buffer.from([0x63, 0x00, 0x00, 0x00, 0x00]),
        Buffer.from("code-bytes", "latin1"),
        Buffer.from("AFTER", "latin1"),
      ]).toString("latin1"),
    );
  });
});
