// SCCE. Copyright (c) 2026 Sarah M Walsh. All rights reserved.
// Proprietary: made available for inspection only. No license granted except by separate written agreement. See LICENSE.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { blobContentHash } from "../postgres.js";

// Ingest derives a page's whole record set before it writes anything, and a source version needs its content
// hash while still in that pure phase. That only holds while this helper and the blob store agree exactly.

describe("a blob's hash is derivable without storing it", () => {
  it("is the hash the blob store writes: sha256_ plus the sha256 of the bytes", () => {
    for (const sample of ["", "Tirana", "日本語", "\u0000binaryÿ"]) {
      const bytes = Buffer.from(sample, "utf8");
      expect(blobContentHash(bytes)).toBe(`sha256_${createHash("sha256").update(bytes).digest("hex")}`);
    }
  });

  it("is stable and content-addressed, so equal bytes give one hash and different bytes differ", () => {
    expect(blobContentHash(Buffer.from("page"))).toBe(blobContentHash(Buffer.from("page")));
    expect(blobContentHash(Buffer.from("page"))).not.toBe(blobContentHash(Buffer.from("page ")));
  });

  it("accepts a Uint8Array as well as a Buffer, since ingest holds page bytes as either", () => {
    const bytes = Buffer.from("Ada Lovelace");
    expect(blobContentHash(new Uint8Array(bytes))).toBe(blobContentHash(bytes));
  });
});
