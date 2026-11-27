// SCCE. Copyright (c) 2026 Sarah M Walsh. All rights reserved.
// Proprietary: made available for inspection only. No license granted except by separate written agreement. See LICENSE.
import { describe, expect, it } from "vitest";
import {
  decodeExemplar,
  encodeExemplar,
  knownLanguageFrom,
  readImage,
  recallSigns,
  scriptMemoryOf,
  type GlyphProfile,
  type LearnedSign,
  type TranslationSeed
} from "@scce/kernel";
import { recallScript, rememberScript, type VisualScriptMemoryStorage } from "../visual-script-memory.js";
import {
  FONT,
  bigramsOf,
  editSimilarity,
  frequenciesOf,
  renderTextPage,
  sampleWords,
  syntheticLanguage,
  wrapWords
} from "@scce/kernel/dist/__tests__/page-fixtures.js";

// The real PostgreSQL store keys on (targetLanguage, sourceSymbol) and raises a held score without ever
// lowering it. This fake holds to both, because those are the two properties the memory relies on.
function fakeStore(): VisualScriptMemoryStorage & { rows: Map<string, TranslationSeed> } {
  const rows = new Map<string, TranslationSeed>();
  return {
    rows,
    translationSeeds: {
      async putSeeds(input) {
        for (const seed of input.seeds) {
          const key = `${input.targetLanguage}\u0000${seed.sourceSymbol}`;
          const held = rows.get(key);
          if (held && held.score >= seed.score) continue;
          rows.set(key, { ...seed });
        }
      },
      async listSeeds(targetLanguage, limit = 500) {
        return [...rows.entries()]
          .filter(([key]) => key.startsWith(`${targetLanguage}\u0000`))
          .map(([, seed]) => seed)
          .sort((left, right) => right.score - left.score)
          .slice(0, limit);
      }
    }
  };
}

const WEIGHTS = syntheticLanguage(20260918);
const CORPUS = sampleWords(WEIGHTS, 4242, 4000);
const LANGUAGE = knownLanguageFrom(bigramsOf(CORPUS), frequenciesOf(CORPUS));
const OPTIONS = { outerIterations: 150, epsilon: 0.05 };

describe("an exemplar survives being kept as a symbol", () => {
  it("round-trips a profile through the store's text form", () => {
    const profile: GlyphProfile = { cols: 3, rows: 2, density: [0, 0.5, 1, 0.125, 0.875, 0.25] };
    const decoded = decodeExemplar(encodeExemplar(profile));
    expect(decoded).toBeDefined();
    expect(decoded!.cols).toBe(3);
    expect(decoded!.rows).toBe(2);
    // Quantised to a thousandth, so these are exact.
    expect(decoded!.density).toEqual(profile.density);
  });

  it("refuses text that is not an exemplar, rather than guessing one", () => {
    expect(decodeExemplar("")).toBeUndefined();
    expect(decodeExemplar("3x2:0.5")).toBeUndefined();        // wrong number of cells
    expect(decodeExemplar("not-a-profile")).toBeUndefined();
    expect(decodeExemplar("0x0:")).toBeDefined();             // degenerate but self-consistent
  });

  it("ignores seeds of every other basis, so an unrelated store is not misread as signs", async () => {
    const store = fakeStore();
    await store.translationSeeds.putSeeds({
      sourceLanguage: "en",
      targetLanguage: "target",
      observedAt: 1,
      seeds: [
        { sourceSymbol: "cat", targetSymbol: "gato", score: 0.9, basis: "shared_context", evidenceIds: [] },
        { sourceSymbol: "visual-sign:garbage@s", targetSymbol: "X", score: 0.9, basis: "shape", evidenceIds: [] }
      ]
    });
    expect(await recallScript(store, "target")).toEqual([]);
  });
});

describe("what the eye learns about a script is kept and comes back", () => {
  const firstPage = wrapWords(sampleWords(WEIGHTS, 777, 60), 8);
  const secondPage = wrapWords(sampleWords(WEIGHTS, 999, 60), 8);

  it("keeps a reading's signs and recalls them for a later page of the same hand", async () => {
    const store = fakeStore();

    const first = readImage(renderTextPage(firstPage), LANGUAGE, OPTIONS);
    expect(first.abstained).toBe(false);
    // Nothing was known going in.
    expect(first.recalledSigns).toBe(0);

    const memory = scriptMemoryOf({
      scriptId: "fixture-font",
      targetLanguage: "target",
      signs: first.signs,
      signToSymbol: first.signToSymbol,
      score: Math.exp(first.fit)
    });
    // Every sign the reading placed was learned, and no sign it could not place.
    expect(memory.signs.length).toBe(first.signToSymbol.size);
    expect(memory.signs.length).toBeGreaterThan(0);

    const kept = await rememberScript(store, memory, { observedAt: 1 });
    expect(kept).toBe(memory.signs.length);

    // A second page, in the same hand, with what was learned offered to it.
    const remembered = await recallScript(store, "target");
    expect(remembered.length).toBe(memory.signs.length);

    const second = readImage(renderTextPage(secondPage), LANGUAGE, { ...OPTIONS, remembered });
    // Every sign learned from the first page found its sign on the second: the memory transferred whole.
    expect(second.recalledSigns).toBe(remembered.length);
    // The second page splits into MORE clusters than the script has signs, and the extra ones match nothing.
    // That is the honest outcome -- they read as unplaced rather than being labelled by a shape they are not.
    expect(second.signCount).toBeGreaterThan(remembered.length);

    // The whole point. Measured: 0.993 read with what the first page taught, 0.668 read cold.
    const truth = [...secondPage.join(" ").replace(/ /g, "")];
    const withMemory = editSimilarity(second.lines.flat(), truth);
    const cold = editSimilarity(readImage(renderTextPage(secondPage), LANGUAGE, OPTIONS).lines.flat(), truth);
    expect(withMemory).toBeGreaterThan(0.95);
    expect(withMemory).toBeGreaterThan(cold);
  });

  it("recalls nothing from a script whose shapes are not this page's", async () => {
    const store = fakeStore();
    // Exemplars that are real profiles on the right grid but nothing like the fixture's marks.
    const alien: LearnedSign[] = [...Object.keys(FONT)].slice(0, 8).map((symbol, index) => ({
      exemplar: { cols: 5, rows: 7, density: Array.from({ length: 35 }, (_, cell) => ((cell + index) % 2)) },
      symbol,
      score: 0.5
    }));
    await rememberScript(store, { scriptId: "alien", targetLanguage: "target", signs: alien }, { observedAt: 1 });

    const page = readImage(renderTextPage(firstPage), LANGUAGE, OPTIONS);
    const recalled = recallSigns(page.signs, await recallScript(store, "target"));
    // A hand different enough not to match simply does not: no reading is carried forward wrongly.
    expect(recalled.length).toBe(0);
  });

  it("narrows to one script when the caller names it, and offers all of them when not", async () => {
    const store = fakeStore();
    const oneSign = (symbol: string, fill: number): LearnedSign => ({
      exemplar: { cols: 2, rows: 2, density: [fill, fill, fill, fill] },
      symbol,
      score: 0.5
    });
    await rememberScript(store, { scriptId: "a", targetLanguage: "target", signs: [oneSign("H", 0.25)] }, { observedAt: 1 });
    await rememberScript(store, { scriptId: "b", targetLanguage: "target", signs: [oneSign("E", 0.75)] }, { observedAt: 1 });

    expect((await recallScript(store, "target")).length).toBe(2);
    expect((await recallScript(store, "target", { scriptId: "a" })).map(sign => sign.symbol)).toEqual(["H"]);
    expect((await recallScript(store, "target", { scriptId: "b" })).map(sign => sign.symbol)).toEqual(["E"]);
    // A different target language is a different memory entirely.
    expect(await recallScript(store, "other")).toEqual([]);
  });

  it("never lowers a held score with a weaker later reading", async () => {
    const store = fakeStore();
    const sign = (score: number): LearnedSign => ({
      exemplar: { cols: 2, rows: 2, density: [0.1, 0.2, 0.3, 0.4] },
      symbol: "H",
      score
    });
    const of = (score: number) => ({ scriptId: "a", targetLanguage: "target", signs: [sign(score)] });
    await rememberScript(store, of(0.8), { observedAt: 1 });
    await rememberScript(store, of(0.2), { observedAt: 2 });
    expect((await recallScript(store, "target")).map(learned => learned.score)).toEqual([0.8]);
    await rememberScript(store, of(0.9), { observedAt: 3 });
    expect((await recallScript(store, "target")).map(learned => learned.score)).toEqual([0.9]);
  });
});

describe("one remembered shape cannot label a page", () => {
  it("gives each sign at most one symbol and each symbol at most one sign", async () => {
    const page = readImage(renderTextPage(wrapWords(sampleWords(WEIGHTS, 777, 60), 8)), LANGUAGE, OPTIONS);
    // The page's own exemplars, all labelled "H": a memory that would happily claim everything.
    const greedy: LearnedSign[] = page.signs.inventory.clusters.map(cluster => ({
      exemplar: cluster.exemplar,
      symbol: "H",
      score: 0.5
    }));
    const recalled = recallSigns(page.signs, greedy);
    expect(recalled.length).toBe(1);
    expect(new Set(recalled.map(match => match.sign)).size).toBe(recalled.length);
  });
});
