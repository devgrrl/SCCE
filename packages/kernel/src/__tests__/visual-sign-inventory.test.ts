// SCCE. Copyright (c) 2026 Sarah M Walsh. All rights reserved.
// Proprietary: made available for inspection only. No license granted except by separate written agreement. See LICENSE.
import { describe, expect, it } from "vitest";
import type { CooccurrenceBigram } from "../cross-lingual-alignment.js";
import { analyzePage } from "../visual-page-analysis.js";
import {
  decipherPage,
  foldMirrorSigns,
  readPageSigns,
  trustedRankDepth,
  type SymbolFrequency
} from "../visual-sign-inventory.js";
import {
  bigramsOf,
  FONT,
  frequenciesOf,
  MIRROR_FONT,
  renderMixedPage,
  renderTextPage,
  sampleWords,
  syntheticLanguage,
  wrapWords
} from "./page-fixtures.js";

// The claim: a picture of writing becomes text without a font, a label, a key or a model. The page's marks are
// clustered into a sign inventory by shape; the inventory's own adjacency is aligned against the adjacency of a
// language already ingested; and the reading is the alignment applied back to the page. Nothing in the pipeline
// is ever told which glyph is which letter -- that is the whole point, and it is what makes the same code a
// decipherment tool rather than an OCR engine with a lookup table.

const WEIGHTS = syntheticLanguage(20260918);
// The corpus SCCE is taken to already know, and a separate passage to photograph. Disjoint samples, one language.
const CORPUS = sampleWords(WEIGHTS, 4242, 4000);
const CORPUS_BIGRAMS = bigramsOf(CORPUS);
const CORPUS_FREQUENCIES = frequenciesOf(CORPUS);
const PAGE_WORDS = sampleWords(WEIGHTS, 777, 60);
const PAGE_LINES = wrapWords(PAGE_WORDS, 8);
/** Ground truth in reading order, used only to grade the result. */
const TRUE_LETTERS = [...PAGE_LINES.join(" ").replace(/ /g, "")];

describe("discovering a page's sign inventory with no font and no labels", () => {
  it("finds exactly one sign per distinct mark on the page, and every cluster is pure", () => {
    const signs = readPageSigns(analyzePage(renderTextPage(PAGE_LINES)));
    const distinct = new Set(TRUE_LETTERS);
    expect(signs.inventory.signOf).toHaveLength(TRUE_LETTERS.length);
    expect(signs.inventory.clusters).toHaveLength(distinct.size);
    // Purity: no cluster mixes two letters. This is what makes the sign sequence a faithful transcription of
    // the page in an unknown alphabet -- the prerequisite for reading it at all.
    for (const cluster of signs.inventory.clusters) {
      const letters = new Set(cluster.members.map(index => TRUE_LETTERS[index]!));
      expect(letters.size).toBe(1);
    }
  });

  it("keeps a sign sequence per line, so a script with no word dividers still yields structure", () => {
    const noDividers = PAGE_LINES.map(line => line.replace(/ /g, ""));
    const signs = readPageSigns(analyzePage(renderTextPage(noDividers)));
    expect(signs.lines).toHaveLength(noDividers.length);
    signs.lines.forEach((line, i) => expect(line).toHaveLength(noDividers[i]!.length));
    // With nothing to segment on, each line is one run -- and the run is what the aligner consumes.
    expect(signs.words).toHaveLength(noDividers.length);
  });

  it("anchors only on frequency ranks that are statistically distinguishable", () => {
    const clear: SymbolFrequency[] = [
      { symbol: "a", count: 500 }, { symbol: "b", count: 250 }, { symbol: "c", count: 120 }
    ];
    expect(trustedRankDepth(clear)).toBeGreaterThan(0);
    // Ranks this close are a coin toss at this sample size, so none of them may anchor an alignment.
    const tied: SymbolFrequency[] = [
      { symbol: "a", count: 101 }, { symbol: "b", count: 100 }, { symbol: "c", count: 99 }
    ];
    expect(trustedRankDepth(tied)).toBe(0);
  });
});

describe("reading the page by aligning its structure to a language already known", () => {
  const grade = (reading: ReturnType<typeof decipherPage>, signs: ReturnType<typeof readPageSigns>) => {
    let correctSigns = 0;
    for (const cluster of signs.inventory.clusters) {
      const truth = TRUE_LETTERS[cluster.members[0]!]!;
      if (reading.signToSymbol.get(cluster.id) === truth) correctSigns += 1;
    }
    const decoded = reading.readings.flat();
    const order = reading.reversed ? [...TRUE_LETTERS] : TRUE_LETTERS;
    let correctCharacters = 0;
    for (let i = 0; i < Math.min(decoded.length, order.length); i++) {
      if (decoded[i] === order[i]) correctCharacters += 1;
    }
    return { correctSigns, signTotal: signs.inventory.clusters.length, accuracy: correctCharacters / order.length };
  };

  it("breaks the page's script with no key, recovering most of the alphabet from structure alone", () => {
    const signs = readPageSigns(analyzePage(renderTextPage(PAGE_LINES)));
    const reading = decipherPage({
      signs,
      languageBigrams: CORPUS_BIGRAMS,
      languageFrequencies: CORPUS_FREQUENCIES,
      options: { outerIterations: 150, epsilon: 0.05 }
    });
    const score = grade(reading, signs);
    // The same bar the structural aligner is held to elsewhere: most of the inventory recovered, from adjacency
    // and frequency rank alone, with no dictionary, no parallel text, no labels and no model.
    expect(score.correctSigns).toBeGreaterThanOrEqual(6);
    expect(score.accuracy).toBeGreaterThan(0.5);
    // A left-to-right page is read left to right, and the direction it rejected fits measurably worse.
    expect(reading.reversed).toBe(false);
    expect(reading.fit).toBeGreaterThan(reading.rejectedFit);
    expect(reading.anchorDepth).toBeGreaterThan(0);
  });

  it("recovers a right-to-left reading from the known language's directional statistics alone", () => {
    // The same passage as a right-to-left script would lay it out, and with no word dividers.
    const laidOut = PAGE_LINES.map(line => [...line.replace(/ /g, "")].reverse().join(""));
    const signs = readPageSigns(analyzePage(renderTextPage(laidOut)));
    const reading = decipherPage({
      signs,
      languageBigrams: CORPUS_BIGRAMS,
      languageFrequencies: CORPUS_FREQUENCIES,
      options: { outerIterations: 150, epsilon: 0.05 }
    });
    // Symmetrized co-occurrence gives both directions the same key, so the only evidence for direction is the
    // language's own asymmetry -- and it is enough.
    expect(reading.reversed).toBe(true);
    expect(reading.fit).toBeGreaterThan(reading.rejectedFit);
  });

  it("treats a mark and its reflection as one sign only when reading it that way fits better", () => {
    const upright = readPageSigns(analyzePage(renderTextPage(PAGE_LINES)));
    // Nothing on an ordinary page is a reflection of anything else, so there is no folding hypothesis at all.
    expect(upright.mirrorPairs).toHaveLength(0);
    expect(foldMirrorSigns(upright)).toBe(upright);

    // A wall carved in both directions: alternate lines reflected, exactly what a script that flips with its
    // reading direction produces. The reflected forms of the asymmetric signs arrive as extra shapes.
    const mixed = readPageSigns(analyzePage(renderMixedPage(
      PAGE_LINES.map((text, i) => ({ text, font: i % 2 === 0 ? FONT : MIRROR_FONT }))
    )));
    const distinct = new Set(TRUE_LETTERS).size;
    expect(mixed.inventory.clusters.length).toBeGreaterThan(distinct);
    expect(mixed.mirrorPairs.length).toBeGreaterThan(0);

    // Folding collapses exactly those pairs and invents nothing: same glyphs, fewer signs.
    const folded = foldMirrorSigns(mixed);
    expect(folded.inventory.clusters).toHaveLength(distinct);
    expect(folded.lines.flat()).toHaveLength(mixed.lines.flat().length);
    for (const cluster of folded.inventory.clusters) {
      const letters = new Set(cluster.members.map(index => TRUE_LETTERS[index]!));
      // Folding a sign with its mirror keeps the cluster pure: both forms are the same letter.
      expect(letters.size).toBe(1);
    }

    // And the reading picks the folded hypothesis, because one consistent alphabet fits the language better.
    const reading = decipherPage({
      signs: mixed,
      languageBigrams: CORPUS_BIGRAMS,
      languageFrequencies: CORPUS_FREQUENCIES,
      options: { outerIterations: 150, epsilon: 0.05 }
    });
    expect(reading.mirrorFolded).toBe(true);
    expect(reading.signCount).toBe(distinct);
  });
});
