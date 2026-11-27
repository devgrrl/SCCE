// SCCE. Copyright (c) 2026 Sarah M Walsh. All rights reserved.
// Proprietary: made available for inspection only. No license granted except by separate written agreement. See LICENSE.
//
// A picture in a Nahua manuscript can be doing one of two quite different jobs. It can name what it shows -- a
// rabbit for "rabbit" -- or it can lend only its sound, so a rabbit appears in a place name because the word
// for rabbit begins the way that place does, and the passage is not about rabbits at all. That is the rebus
// principle, and Egyptian, Maya and Sumerian all use it too.
//
// The role is never read off the picture. Nothing here knows what a rabbit looks like or that rabbits are
// animals. A sign's role at a given place is inferred from WHAT EXPLANATION IT PERMITS THERE: whether taking it
// for its meaning, or taking it for its sound and letting its neighbours supply the rest, yields a word the
// language actually has, in a place that word can stand.
//
// So the two hypotheses are compared where they compete:
//
//   H_logogram:  this sign is the whole word it depicts
//   H_phonogram: this sign supplies a sound, and the word is spelled out across several signs
//
// Both are scored by the same thing -- the description length of the reading they produce, under the language's
// own word statistics -- and a run of signs is segmented by dynamic programming, so the roles are not chosen
// one at a time but as whatever assignment explains the line most briefly. A sign can therefore be a logogram
// in one place and a phonogram three words later, which is exactly what these scripts do.

/** What a sign can be worth: the word it depicts, and the sound that word lends to a rebus. */
export interface SignValues {
  readonly sign: string;
  /** The word it names when it is used for its meaning. */
  readonly word: string;
  /** The sound it supplies when it is used for its sound, which is that word's own spelling. */
  readonly sound: readonly string[];
}

/** A word of the known language and how it is spelled in sounds. */
export interface LexicalEntry {
  readonly word: string;
  readonly spelling: readonly string[];
}

/**
 * What a sign is doing where it stands. An INDICATOR contributes no sound and no word of its own but
 * systematically accompanies one -- an Egyptian determinative, a Nahua semantic classifier. An ICONOGRAPHIC
 * element is a picture that is not part of the text at all. Neither is decided from the picture: an indicator
 * is a sign that recurs with a particular word more than chance would put it there, and a picture that recurs
 * with nothing in particular is not doing linguistic work.
 */
export type SignRole = "logogram" | "phonogram" | "indicator" | "iconographic";

export interface ReadWord {
  readonly word: string;
  /** Indices of the signs that spelled it, in order. */
  readonly signs: readonly number[];
  readonly role: SignRole;
}

export interface SignAnnotation {
  readonly index: number;
  readonly role: SignRole;
  /** The word an indicator accompanies. */
  readonly word?: string;
}

export interface RoleReading {
  readonly words: readonly ReadWord[];
  /** Signs that carry no sound of their own: indicators of a word, and pictures outside the text. */
  readonly annotations: readonly SignAnnotation[];
  /** Description length in nats of the whole line under this assignment of roles. */
  readonly cost: number;
  /** Signs no reading could account for at all. */
  readonly unreadable: number;
}

/** Signs that do no linguistic work of their own, learned from where they recur. */
export interface LearnedSignRoles {
  /** A sign, the word it accompanies, and the share of its occurrences that word accounts for. */
  readonly indicators: ReadonlyMap<string, { readonly word: string; readonly share: number }>;
  readonly iconographic: ReadonlySet<string>;
}

export interface WordModel {
  /** Counts of one word following another in the known language. */
  readonly joint: ReadonlyMap<string, number>;
  readonly history: ReadonlyMap<string, number>;
  readonly unigram: ReadonlyMap<string, number>;
  readonly tokens: number;
  readonly vocabulary: number;
}

/** Word statistics of the known language, from text the language was ingested as. */
export function wordModelOf(sentences: readonly (readonly string[])[]): WordModel {
  const joint = new Map<string, number>();
  const history = new Map<string, number>();
  const unigram = new Map<string, number>();
  let tokens = 0;
  for (const sentence of sentences) {
    for (let i = 0; i < sentence.length; i++) {
      unigram.set(sentence[i]!, (unigram.get(sentence[i]!) ?? 0) + 1);
      tokens += 1;
      if (i === 0) continue;
      const key = `${sentence[i - 1]!}\u0000${sentence[i]!}`;
      joint.set(key, (joint.get(key) ?? 0) + 1);
      history.set(sentence[i - 1]!, (history.get(sentence[i - 1]!) ?? 0) + 1);
    }
  }
  return { joint, history, unigram, tokens, vocabulary: Math.max(1, unigram.size) };
}

function wordCost(model: WordModel, word: string, previous: string | undefined): number {
  if (previous === undefined) {
    return -Math.log(((model.unigram.get(word) ?? 0) + 1) / (model.tokens + model.vocabulary));
  }
  const seen = model.joint.get(`${previous}\u0000${word}`) ?? 0;
  return -Math.log((seen + 1) / ((model.history.get(previous) ?? 0) + model.vocabulary));
}

/**
 * Read a run of signs, letting each sign be a logogram or a phonogram, whichever assignment explains the run
 * most briefly. Dynamic programming over the run: C[j] is the cheapest reading of the first j signs, and a
 * step either takes one sign for the word it depicts or takes several and matches their concatenated sounds
 * against the lexicon. A sign no step can use is stated literally and counted as unreadable.
 */
export function readWithRoles(
  signs: readonly string[],
  values: readonly SignValues[],
  lexicon: readonly LexicalEntry[],
  model: WordModel,
  learned?: LearnedSignRoles
): RoleReading {
  const valueOf = new Map(values.map(value => [value.sign, value]));
  const bySpelling = new Map<string, string>();
  let longestSpelling = 1;
  for (const entry of lexicon) {
    bySpelling.set(entry.spelling.join("\u0000"), entry.word);
    longestSpelling = Math.max(longestSpelling, entry.spelling.length);
  }
  const known = new Set(lexicon.map(entry => entry.word));
  const literal = Math.log(Math.max(2, model.vocabulary + values.length));

  const n = signs.length;
  interface Step {
    readonly from: number;
    readonly word?: string;
    readonly role?: SignRole;
    /** True for a sign that carries no sound: an indicator or a picture, not a word of the reading. */
    readonly annotation?: boolean;
    readonly cost: number;
  }
  const best = new Float64Array(n + 1).fill(Number.POSITIVE_INFINITY);
  const previousWord: (string | undefined)[] = new Array(n + 1).fill(undefined);
  const step: (Step | undefined)[] = new Array(n + 1).fill(undefined);
  best[0] = 0;

  for (let end = 1; end <= n; end++) {
    // A sign taken for its meaning: one sign, one word.
    const single = valueOf.get(signs[end - 1]!);
    if (single && known.has(single.word) && Number.isFinite(best[end - 1]!)) {
      const cost = best[end - 1]! + wordCost(model, single.word, previousWord[end - 1]);
      if (cost < best[end]!) {
        best[end] = cost;
        step[end] = { from: end - 1, word: single.word, role: "logogram", cost };
        previousWord[end] = single.word;
      }
    }

    // Signs taken for their sounds: several signs spelling one word between them. A single sign counts here
    // too, for a word whose whole spelling is that one sound.
    for (let span = 1; span <= Math.min(end, longestSpelling); span++) {
      const start = end - span;
      if (!Number.isFinite(best[start]!)) continue;
      const sounds: string[] = [];
      let usable = true;
      for (let at = start; at < end; at++) {
        const value = valueOf.get(signs[at]!);
        if (!value) {
          usable = false;
          break;
        }
        sounds.push(...value.sound);
      }
      if (!usable) continue;
      const word = bySpelling.get(sounds.join("\u0000"));
      if (!word) continue;
      // One sign whose sound spells its own word is the logogram reading, already considered above.
      if (span === 1 && valueOf.get(signs[start]!)?.word === word) continue;
      const cost = best[start]! + wordCost(model, word, previousWord[start]);
      if (cost < best[end]!) {
        best[end] = cost;
        step[end] = { from: start, word, role: "phonogram", cost };
        previousWord[end] = word;
      }
    }

    // A sign that carries no sound of its own. An indicator of the word just read costs what its own
    // recurrence with that word says it costs; a picture outside the text costs what stating it costs. Both are
    // cheaper than leaving the line unread, and both are reported for what they are rather than as a failure.
    const standing = signs[end - 1]!;
    const indicator = learned?.indicators.get(standing);
    if (indicator && Number.isFinite(best[end - 1]!) && previousWord[end - 1] === indicator.word) {
      const cost = best[end - 1]! - Math.log(Math.min(1, Math.max(1e-6, indicator.share)));
      if (cost < best[end]!) {
        best[end] = cost;
        step[end] = { from: end - 1, role: "indicator", word: indicator.word, annotation: true, cost };
        previousWord[end] = previousWord[end - 1];
      }
    }
    if (learned?.iconographic.has(standing)
      && Number.isFinite(best[end - 1]!)
      && best[end - 1]! + literal < best[end]!) {
      best[end] = best[end - 1]! + literal;
      step[end] = { from: end - 1, role: "iconographic", annotation: true, cost: best[end]! };
      previousWord[end] = previousWord[end - 1];
    }

    // Nothing accounted for this sign: state it literally and carry on, so one gap does not lose the line.
    if (Number.isFinite(best[end - 1]!) && best[end - 1]! + literal < best[end]!) {
      best[end] = best[end - 1]! + literal;
      step[end] = { from: end - 1, cost: best[end]! };
      previousWord[end] = previousWord[end - 1];
    }
  }

  const words: ReadWord[] = [];
  const annotations: SignAnnotation[] = [];
  let unreadable = 0;
  let at = n;
  while (at > 0) {
    const taken = step[at];
    if (!taken) {
      unreadable += 1;
      at -= 1;
      continue;
    }
    if (taken.annotation && taken.role) {
      annotations.push({ index: taken.from, role: taken.role, ...(taken.word ? { word: taken.word } : {}) });
    } else if (taken.word && taken.role) {
      const indices: number[] = [];
      for (let i = taken.from; i < at; i++) indices.push(i);
      words.push({ word: taken.word, signs: indices, role: taken.role });
    } else {
      unreadable += 1;
    }
    at = taken.from;
  }
  words.reverse();
  annotations.reverse();
  return {
    words,
    annotations,
    cost: Number.isFinite(best[n]!) ? best[n]! : Number.POSITIVE_INFINITY,
    unreadable
  };
}

/**
 * How strongly a sign's occurrences say it is doing one job rather than the other, as the log ratio of what the
 * two readings cost. Positive means the evidence is for the sound; negative, for the meaning. This is the
 * statement that a picture is being used for its sound and the passage is not about what it shows.
 */
export function roleEvidence(
  signs: readonly string[],
  sign: string,
  values: readonly SignValues[],
  lexicon: readonly LexicalEntry[],
  model: WordModel
): { readonly logogramCost: number; readonly phonogramCost: number; readonly logRatio: number } {
  const asLogogram = values.map(value => (value.sign === sign ? { ...value, sound: [] } : value));
  const asPhonogram = values.map(value => (value.sign === sign ? { ...value, word: "\u0000none" } : value));
  const logogramCost = readWithRoles(signs, asLogogram, lexicon, model).cost;
  const phonogramCost = readWithRoles(signs, asPhonogram, lexicon, model).cost;
  return { logogramCost, phonogramCost, logRatio: logogramCost - phonogramCost };
}

/** The roles a reading assigned, sign by sign, for reporting alongside the text. */
export function rolesOf(reading: RoleReading, length: number): (SignRole | undefined)[] {
  const roles = new Array<SignRole | undefined>(length).fill(undefined);
  for (const word of reading.words) for (const index of word.signs) roles[index] = word.role;
  for (const annotation of reading.annotations) roles[annotation.index] = annotation.role;
  return roles;
}

/**
 * Learn which signs do no linguistic work of their own, from where they recur. A first reading leaves such a
 * sign unread; what it stands next to then says what it is. A sign that stands after one word more often than
 * chance AND by more than the sampling noise in its own handful of occurrences is an INDICATOR of that word --
 * it is there because that word is. One that recurs with nothing in particular is ICONOGRAPHIC: a picture
 * outside the text.
 *
 * Beating chance alone is not enough, and the margin is why. A picture appearing three times, twice after the
 * commonest word in the language, beats chance comfortably and means nothing: with three occurrences that is
 * what chance looks like. The comparison is therefore against chance plus the standard error at the count
 * observed, which is the same test the aligner uses before it trusts a frequency rank.
 */
export function learnSignRoles(
  lines: readonly (readonly string[])[],
  values: readonly SignValues[],
  lexicon: readonly LexicalEntry[],
  model: WordModel
): LearnedSignRoles {
  const afterWord = new Map<string, Map<string, number>>();
  const totals = new Map<string, number>();

  for (const signs of lines) {
    const reading = readWithRoles(signs, values, lexicon, model);
    const spokenAt = new Map<number, string>();
    for (const word of reading.words) for (const index of word.signs) spokenAt.set(index, word.word);
    let previous: string | undefined;
    for (let index = 0; index < signs.length; index++) {
      const spoken = spokenAt.get(index);
      if (spoken) {
        previous = spoken;
        continue;
      }
      // A sign the reading could not place. What it follows is the evidence about what it is.
      const standing = signs[index]!;
      totals.set(standing, (totals.get(standing) ?? 0) + 1);
      if (previous === undefined) continue;
      let row = afterWord.get(standing);
      if (!row) {
        row = new Map<string, number>();
        afterWord.set(standing, row);
      }
      row.set(previous, (row.get(previous) ?? 0) + 1);
    }
  }

  const indicators = new Map<string, { word: string; share: number }>();
  const iconographic = new Set<string>();
  for (const [standing, occurrences] of totals) {
    const row = afterWord.get(standing);
    let bestWord: string | undefined;
    let bestCount = 0;
    if (row) {
      for (const [word, count] of row) {
        if (count > bestCount) {
          bestCount = count;
          bestWord = word;
        }
      }
    }
    if (!bestWord) {
      iconographic.add(standing);
      continue;
    }
    const share = bestCount / occurrences;
    // What chance would give: that word's own share of the language's words, plus the standard error at this
    // many occurrences. A sign seen three times cannot demonstrate a habit.
    const byChance = (model.unigram.get(bestWord) ?? 0) / Math.max(1, model.tokens);
    const noise = Math.sqrt((byChance * (1 - byChance)) / Math.max(1, occurrences));
    if (share - byChance > noise) indicators.set(standing, { word: bestWord, share });
    else iconographic.add(standing);
  }
  return { indicators, iconographic };
}
