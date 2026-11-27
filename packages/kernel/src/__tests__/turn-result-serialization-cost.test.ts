// SCCE. Copyright (c) 2026 Sarah M Walsh. All rights reserved.
// Proprietary: made available for inspection only. No license granted except by separate written agreement. See LICENSE.
import { describe, expect, it } from "vitest";
import { canonicalStringify, toJsonValue } from "../primitives.js";

// The turn result the kernel returns after it has already traced turn.output is
// built from ~30 toJsonValue calls over the turn's graphs. Anything toJsonValue
// pays per byte is paid on the event loop after the answer is decided.

/** The pre-fix implementation, kept verbatim so the cost claim is measured, not asserted. */
const roundTripToJsonValue = (value: unknown) => JSON.parse(canonicalStringify(value)) as unknown;

function turnShapedGraph(scale: number): unknown {
  const span = (i: number) => ({
    zeta: `evidence span ${i} with enough text to be representative of a real selected span`,
    id: `span_${i}`,
    offsets: [i, i + 17, i + 42],
    score: i / (scale + 1),
    nested: { weight: i % 7, flags: [true, false, null], label: `unit_${i % 13}` }
  });
  return {
    validationGraph: Array.from({ length: scale }, (_, i) => span(i)),
    constructGraph: { nodes: Array.from({ length: scale }, (_, i) => span(i)), edges: Array.from({ length: scale }, (_, i) => [i, (i + 1) % scale]) },
    judge: { audit: Array.from({ length: scale }, (_, i) => ({ requirement: `req_${i}`, met: i % 2 === 0, trace: span(i) })) },
    workingMemory: Array.from({ length: scale }, (_, i) => span(i))
  };
}

describe("turn result serialization cost", () => {
  it("normalizes to exactly what the round trip produced", () => {
    const cases: unknown[] = [
      turnShapedGraph(3),
      { b: 1, a: 2, "": 3, "10": 4, "2": 5 },
      { nested: { deep: { deeper: [1, "two", null, true, { z: 1, a: 2 }] } } },
      { undef: undefined, nul: null, nan: Number.NaN, inf: Number.POSITIVE_INFINITY, negZero: -0 },
      [undefined, null, Number.NaN, -0, 1n],
      { date: new Date(0), bytes: new Uint8Array([1, 2, 3]), big: 10n },
      { nulByte: "a\u0000b", unicode: "äöü 😀" },
      [], {}, null, 0, "", false
    ];
    for (const value of cases) {
      expect(JSON.stringify(toJsonValue(value))).toBe(JSON.stringify(roundTripToJsonValue(value)));
      // The canonical byte string every hash depends on must still describe the returned value.
      expect(JSON.stringify(toJsonValue(value))).toBe(canonicalStringify(value));
    }
  });

  it("returns a deep copy that does not alias its input", () => {
    const input = { list: [{ v: 1 }] };
    const copied = toJsonValue(input) as { list: [{ v: number }] };
    copied.list[0].v = 99;
    expect(input.list[0]?.v).toBe(1);
  });

  it("does not pay a full stringify and reparse of the graph it already normalized", () => {
    const graph = turnShapedGraph(2000);
    const time = (run: (value: unknown) => unknown) => {
      run(graph); // warm
      const started = process.hrtime.bigint();
      for (let i = 0; i < 3; i += 1) run(graph);
      return Number(process.hrtime.bigint() - started) / 1e6;
    };
    // Interleaved so a GC pause or CPU-frequency step hits both arms alike.
    const roundTrip = Math.min(time(roundTripToJsonValue), time(roundTripToJsonValue));
    const direct = Math.min(time(toJsonValue), time(toJsonValue));
    // The round trip walks the data three times (normalize, stringify, parse);
    // the fix walks it once. Well under the 3x headroom, but far above the 1.0
    // the pre-fix implementation scores against itself.
    expect(roundTrip / direct).toBeGreaterThan(1.5);
  });
});
