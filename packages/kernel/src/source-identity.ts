// SCCE. Copyright (c) 2026 Sarah M Walsh. All rights reserved.
// Proprietary: made available for inspection only. No license granted except by separate written agreement. See LICENSE.

/**
 * What a document is about, derived from the document, for sources that arrive without a title.
 *
 * Retrieval anchors a request's named subject to a source's title. Wikipedia supplies one; a book, a PDF, a
 * note or a source file does not, so every title-anchored signal is zero for them and a request that names a
 * subject declines with "no grounded source" while the document sits in the corpus. Measured 2026-09-12: all 45
 * Gutenberg texts carry a NULL title, so "What is the opening line of Moby-Dick?" declined against a 1.2 MB
 * moby-dick.txt whose own first line reads "The Project Gutenberg eBook of Moby Dick; Or, The Whale".
 *
 * The identity is the document's distinctive vocabulary: units frequent HERE and rare in the corpus at large.
 * That is corpus-derived and language-neutral -- no title pattern, no header rule, no position. Wikipedia
 * reproduces its own title this way (an article about Japan is the document where "japan" is dense), and a
 * novel yields its subject and principal names. Shared boilerplate is not penalised by rarity alone, which is
 * why identity is a SET of units rather than a single phrase: title matching asks whether every unit the
 * request names appears in the identity, so extra units cost nothing and a missing one costs the answer.
 */

export interface SourceIdentityInput {
  /** How often each unit occurs in this document. */
  documentUnitCounts: ReadonlyMap<string, number>;
  /** How many documents in the corpus contain each unit. Absent means unseen, which is maximally distinctive. */
  corpusDocumentFrequency: ReadonlyMap<string, number>;
  /** Documents in the corpus, for the inverse-document-frequency term. */
  corpusDocumentCount: number;
  /** How many units the identity may carry. */
  limit?: number;
}

export interface SourceIdentityUnit {
  unit: string;
  termFrequency: number;
  documentFrequency: number;
  score: number;
}

/**
 * Ranks a document's units by term frequency against inverse document frequency and returns the strongest.
 * Pure: the caller supplies the counts, so the same function serves ingestion, backfill and any adapter.
 */
export function deriveSourceIdentityUnits(input: SourceIdentityInput): SourceIdentityUnit[] {
  const limit = Math.max(1, input.limit ?? 12);
  const documents = Math.max(1, input.corpusDocumentCount);
  const total = [...input.documentUnitCounts.values()].reduce((sum, count) => sum + count, 0);
  if (!total) return [];
  const scored: SourceIdentityUnit[] = [];
  for (const [unit, count] of input.documentUnitCounts) {
    const documentFrequency = input.corpusDocumentFrequency.get(unit) ?? 0;
    // Smoothed idf: a unit in every document carries nothing, a unit in one carries the most.
    const idf = Math.log((documents + 1) / (documentFrequency + 1));
    if (idf <= 0) continue;
    // Sublinear scaling, the standard remedy: raw frequency let a common word's count outweigh a rare word's
    // specificity, which returned "that whale with this from" for Moby-Dick instead of its subject.
    const termFrequency = count / total;
    scored.push({ unit, termFrequency, documentFrequency, score: (1 + Math.log(count)) * idf });
  }
  return scored.sort((left, right) => right.score - left.score || left.unit.localeCompare(right.unit)).slice(0, limit);
}

/**
 * The identity as a title-shaped string. Title matching tests that each unit the request names appears in the
 * title, so the order is by distinctiveness and the separator is a space.
 */
export function deriveSourceIdentityTitle(input: SourceIdentityInput): string {
  return deriveSourceIdentityUnits(input).map(row => row.unit).join(" ");
}

/**
 * A display title for a source that arrived without one: its own locator, humanised. Every source has a
 * locator, whatever its format, so this is the one identity signal that never needs statistics.
 * "corpus/gutenberg/pride-and-prejudice.txt" -> "pride and prejudice". Pure.
 */
export function sourceTitleFromUri(uri: string): string {
  const last = decodeURIComponentSafe(uri.replace(/[?#].*$/u, "").split(/[\\/]+/u).filter(Boolean).pop() ?? "");
  const stem = last.replace(/\.[A-Za-z0-9]{1,8}$/u, "");
  return stem.replace(/[-_.+]+/gu, " ").replace(/\s+/gu, " ").trim();
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * What a document calls itself: the units of its opening, which is where every format names itself -- a title
 * page, a paper's header, a file's first lines. No statistics are needed at ingest, so this runs for every file
 * as it arrives; deriveSourceIdentityUnits adds the body's distinctive vocabulary when corpus counts exist.
 */
export function openingIdentityUnits(text: string, closedClassWords?: ReadonlySet<string>, limit = 24): string[] {
  const opening = text.replace(/\u0000/g, " ").normalize("NFC").slice(0, 600).toLocaleLowerCase();
  const seen = new Set<string>();
  for (const raw of opening.split(/\s+/u)) {
    const unit = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if ([...unit].length < 4 || closedClassWords?.has(unit)) continue;
    seen.add(unit);
    if (seen.size >= limit) break;
  }
  return [...seen];
}
