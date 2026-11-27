// SCCE. Copyright (c) 2026 Sarah M Walsh. All rights reserved.
// Proprietary: made available for inspection only. No license granted except by separate written agreement. See LICENSE.
import { describe, expect, it } from "vitest";
import {
  applyDetectedCorrectionsToUserModelStore,
  claimFromClaimRecord,
  claimRecordFromClaim,
  syncUserModelStoreForTurn,
  userModelClaimInputFromCorrectionRule,
  userModelStoreFromClaimRecords
} from "../user-model-turn-request.js";
import { activeClaim, EMPTY_USER_MODEL_STORE, isExplicit, recordUserModelClaim } from "../user-model-store.js";
import type { CorrectionRuleRecord, UserModelClaimRecord, UserModelClaimStore } from "../storage.js";
import type { EpisodeId } from "../types.js";

// Plan items 219-220 live wiring: real detected corrections (already a
// live, real per-turn signal) recorded as real, provenance-aware,
// durably-persisted user-model claims -- always explicit_instruction,
// since they only ever arrive via explicit owner-supplied metadata.
// Persistence is real (a real UserModelClaimStore, Postgres-backed in
// production), not a caller-side metadata round trip.

function correctionRule(overrides: Partial<CorrectionRuleRecord> = {}): CorrectionRuleRecord {
  return {
    id: "correction.1",
    episodeId: "episode.1" as EpisodeId,
    ruleKind: "terminology_preference",
    scope: "global",
    pattern: "color",
    replacement: "colour",
    weight: 0.9,
    contextJson: {},
    provenanceJson: {},
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides
  };
}

class MemoryUserModelClaimStore implements UserModelClaimStore {
  // Keyed on (conversationId, id), mirroring the real Postgres primary
  // key -- two conversations recording a claim with the identical
  // content-derived id must not collide.
  private readonly records = new Map<string, UserModelClaimRecord>();
  putCalls: UserModelClaimRecord[] = [];

  async putClaim(claim: UserModelClaimRecord): Promise<void> {
    this.putCalls.push(claim);
    const key = `${claim.conversationId}\u0000${claim.id}`;
    if (!this.records.has(key)) this.records.set(key, claim);
  }

  async listClaims(query: { conversationId: string; subject?: string; scope?: string; limit?: number }): Promise<UserModelClaimRecord[]> {
    let rows = [...this.records.values()].filter(row => row.conversationId === query.conversationId);
    if (query.subject) rows = rows.filter(row => row.subject === query.subject);
    if (query.scope) rows = rows.filter(row => row.scope === query.scope);
    // Newest-first, matching the real store -- a conversation with more
    // claims than the limit must keep its most recent, not its oldest.
    rows = rows.slice().sort((left, right) => right.observedAt - left.observedAt);
    return rows.slice(0, query.limit ?? 200);
  }
}

describe("userModelClaimInputFromCorrectionRule (real mapping, item 219)", () => {
  it("maps a real terminology correction to a real terminology claim, always explicit_instruction", () => {
    const claim = userModelClaimInputFromCorrectionRule(correctionRule());
    expect(claim.kind).toBe("terminology");
    expect(claim.value).toBe("colour");
    expect(claim.source).toBe("explicit_instruction");
    expect(claim.scope).toBe("global");
    expect(claim.confidence).toBe(0.9);
  });

  it("uses the pattern itself as the value when there is no real replacement", () => {
    const claim = userModelClaimInputFromCorrectionRule(correctionRule({ replacement: undefined, pattern: "avoid semicolons" }));
    expect(claim.value).toBe("avoid semicolons");
  });

  it("maps every real CorrectionRuleKind to a real UserModelClaimKind, never leaving one unmapped", () => {
    const kinds: CorrectionRuleRecord["ruleKind"][] = [
      "surface_note", "preferred_surface", "style_shift", "register_shift", "meter_constraint",
      "translation_preference", "terminology_preference", "verbosity_preference", "semantic_error",
      "pronunciation_or_transliteration", "script_preference"
    ];
    for (const ruleKind of kinds) {
      const claim = userModelClaimInputFromCorrectionRule(correctionRule({ ruleKind }));
      expect(["preference", "expertise", "terminology", "boundary"]).toContain(claim.kind);
    }
  });
});

describe("applyDetectedCorrectionsToUserModelStore (real, idempotent recording)", () => {
  it("records a real new claim for each real detected correction", () => {
    const store = applyDetectedCorrectionsToUserModelStore(EMPTY_USER_MODEL_STORE, [correctionRule()]);
    const claim = activeClaim(store, "terminology_preference:global:color", "global");
    expect(claim).toBeDefined();
    expect(isExplicit(claim!)).toBe(true);
  });

  it("is idempotent: the same correction detected again does not throw or duplicate", () => {
    const once = applyDetectedCorrectionsToUserModelStore(EMPTY_USER_MODEL_STORE, [correctionRule()]);
    const twice = applyDetectedCorrectionsToUserModelStore(once, [correctionRule()]);
    expect(twice.claims.size).toBe(1);
  });
});

describe("claimFromClaimRecord / claimRecordFromClaim (real storage <-> business-logic conversion)", () => {
  it("round-trips a real claim through the storage-record shape exactly", () => {
    const store = recordUserModelClaim(EMPTY_USER_MODEL_STORE, {
      id: "claim.1", kind: "preference", subject: "code_style.indentation", value: "spaces",
      source: "explicit_instruction", scope: "global", confidence: 1, observedAt: 1000
    });
    const claim = store.claims.get("claim.1")!;
    const record = claimRecordFromClaim(claim, "conversation.a");
    expect(record.conversationId).toBe("conversation.a");
    expect(claimFromClaimRecord(record)).toEqual(claim);
  });
});

describe("syncUserModelStoreForTurn (real, durable persistence -- item 219-220 live wiring)", () => {
  it("persists a genuinely new claim to the real store and returns it as active", async () => {
    const claimStore = new MemoryUserModelClaimStore();
    const result = await syncUserModelStoreForTurn(claimStore, [correctionRule()], "conversation.a");
    expect(result.claims.size).toBe(1);
    expect(claimStore.putCalls).toHaveLength(1);
    expect(claimStore.putCalls[0]!.conversationId).toBe("conversation.a");
  });

  it("real cross-turn persistence: a claim recorded on turn 1 is genuinely visible on turn 2 without the caller resupplying anything", async () => {
    const claimStore = new MemoryUserModelClaimStore();
    const first = await syncUserModelStoreForTurn(claimStore, [correctionRule()], "conversation.a");
    expect(first.claims.size).toBe(1);
    // Turn 2: no corrections detected this turn, but the store must still
    // reflect turn 1's real persisted claim -- proving this is genuine
    // durable storage, not a per-turn artifact that vanishes.
    const second = await syncUserModelStoreForTurn(claimStore, [], "conversation.a");
    expect(second.claims.size).toBe(1);
    expect(second.claims.get("claim.correction.correction.1")).toEqual(first.claims.get("claim.correction.correction.1"));
  });

  it("does not re-persist an already-recorded correction (idempotent write, matches the pure function's own idempotence)", async () => {
    const claimStore = new MemoryUserModelClaimStore();
    await syncUserModelStoreForTurn(claimStore, [correctionRule()], "conversation.a");
    await syncUserModelStoreForTurn(claimStore, [correctionRule()], "conversation.a");
    expect(claimStore.putCalls).toHaveLength(1);
  });

  it("real multi-turn accumulation: a second, distinct correction adds to (not replaces) the first turn's claim", async () => {
    const claimStore = new MemoryUserModelClaimStore();
    await syncUserModelStoreForTurn(claimStore, [correctionRule({ id: "c1", pattern: "color", replacement: "colour" })], "conversation.a");
    const second = await syncUserModelStoreForTurn(claimStore, [correctionRule({ id: "c2", ruleKind: "verbosity_preference", scope: "project:scce", pattern: "be terse", replacement: undefined })], "conversation.a");
    expect(second.claims.size).toBe(2);
  });

  it("CRITICAL: a claim recorded in one conversation is never visible to, or returned in, a different, unrelated conversation's turn", async () => {
    const claimStore = new MemoryUserModelClaimStore();
    await syncUserModelStoreForTurn(claimStore, [correctionRule()], "conversation.a");
    const otherConversation = await syncUserModelStoreForTurn(claimStore, [], "conversation.b");
    expect(otherConversation.claims.size).toBe(0);
  });

  it("CRITICAL: two unrelated conversations recording the identical correction content (same content-derived claim id) never collide -- both are durably persisted, not silently dropped", async () => {
    const claimStore = new MemoryUserModelClaimStore();
    const rule = correctionRule();
    const inConversationA = await syncUserModelStoreForTurn(claimStore, [rule], "conversation.a");
    const inConversationB = await syncUserModelStoreForTurn(claimStore, [rule], "conversation.b");
    expect(inConversationA.claims.size).toBe(1);
    expect(inConversationB.claims.size).toBe(1);
    expect(claimStore.putCalls).toHaveLength(2);
  });
});

describe("userModelStoreFromClaimRecords", () => {
  it("builds a real store keyed by claim id from real storage records", () => {
    const store = userModelStoreFromClaimRecords([
      { id: "c1", conversationId: "conversation.a", kind: "preference", subject: "s", value: "v", source: "explicit_instruction", scope: "global", confidence: 1, observedAt: 1000, evidenceIds: [] }
    ]);
    expect(store.claims.size).toBe(1);
    expect(store.claims.get("c1")?.value).toBe("v");
  });
});
