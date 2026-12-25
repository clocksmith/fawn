// The rules that make a choice repeatable, as config/determinism-policy.json states them. A test keeps the two equal.

const PROOF_ARTIFACT_PATH = 'pipeline/lean/artifacts/proven-conditions.json';

const proofLink = (theorem, relation) => Object.freeze({
  theorem,
  module: 'Doe.Core.DeterminismPolicy',
  category: 'lean_verified',
  relation,
  artifactPath: PROOF_ARTIFACT_PATH,
});

export const DOE_DETERMINISM_POLICY_REGISTRY = Object.freeze({
  schemaVersion: 1,
  registryVersion: '2026-03-28',
  policyRegistryPath: 'config/determinism-policy.json',
  proofArtifactPath: PROOF_ARTIFACT_PATH,
  candidateSetSources: Object.freeze([
    'fixture-declared',
    'registry-resolved',
    'source-report-resolved',
  ]),
  stableToken: Object.freeze({
    policyId: 'stable-token/lowest-index-among-max-v1',
    comparator: 'scalar-f32-greedy',
    tieBreakRule: 'lowest-index-among-max',
    selectedBy: 'stable-token-policy',
    proofLinks: Object.freeze([
      proofLink('stableTokenChoose_mem_tiedMaxIndices', 'stable-token-tie-break-membership'),
      proofLink('stableTokenChoose_le_all_tiedMaxIndices', 'stable-token-lowest-index-among-max'),
    ]),
  }),
  stableChoice: Object.freeze({
    baseRuleId: 'stable-token/lowest-index-among-max-v1',
    defaultPolicyId: 'stable-choice/fixed-priority-v1',
    evaluatorKind: 'fixed-priority',
    selectedBy: Object.freeze({
      policy: 'stable-choice-policy',
      fallback: 'stable-token-fallback',
    }),
    proofLinksByTriggerMode: Object.freeze({
      'exact-max-tie': Object.freeze([
        proofLink('stableTokenChoose_mem_tiedMaxIndices', 'stable-token-tie-break-membership'),
        proofLink('stableTokenChoose_le_all_tiedMaxIndices', 'stable-token-lowest-index-among-max'),
        proofLink('exactMaxTieTriggered_iff_two_or_more_candidates', 'stable-choice-exact-max-tie-trigger'),
        proofLink('fixedPriorityBetter_true_implies_lexicographic_preference', 'stable-choice-fixed-priority-evaluator'),
      ]),
      'candidate-margin-band': Object.freeze([
        proofLink('stableTokenChoose_mem_tiedMaxIndices', 'stable-token-tie-break-membership'),
        proofLink('stableTokenChoose_le_all_tiedMaxIndices', 'stable-token-lowest-index-among-max'),
        proofLink('candidateMarginBandTriggered_iff_gap_within_epsilon', 'stable-choice-candidate-margin-band-trigger'),
        proofLink('fixedPriorityBetter_true_implies_lexicographic_preference', 'stable-choice-fixed-priority-evaluator'),
      ]),
    }),
  }),
  reviewedChoice: Object.freeze({
    baseRuleId: 'stable-token/lowest-index-among-max-v1',
    defaultPolicyId: 'reviewed-choice/explicit-review-decision-v1',
    evaluatorKind: 'explicit-review-decision',
    selectedBy: Object.freeze({
      decision: 'reviewed-choice-decision',
      fallback: 'stable-token-fallback',
    }),
    decisionAcceptanceReasons: Object.freeze({
      accepted: 'reviewed-choice-decision',
      notTriggered: 'stable-token-fallback/not-triggered',
      notInCandidateSet: 'stable-token-fallback/not-in-candidate-set',
      notAmbiguous: 'stable-token-fallback/not-ambiguous',
    }),
    proofLinksByTriggerMode: Object.freeze({
      'exact-max-tie': Object.freeze([
        proofLink('stableTokenChoose_mem_tiedMaxIndices', 'stable-token-tie-break-membership'),
        proofLink('stableTokenChoose_le_all_tiedMaxIndices', 'stable-token-lowest-index-among-max'),
        proofLink('exactMaxTieTriggered_iff_two_or_more_candidates', 'stable-choice-exact-max-tie-trigger'),
        proofLink('reviewedChoiceSelect_uses_review_token_when_present', 'reviewed-choice-decision-evaluator'),
      ]),
      'candidate-margin-band': Object.freeze([
        proofLink('stableTokenChoose_mem_tiedMaxIndices', 'stable-token-tie-break-membership'),
        proofLink('stableTokenChoose_le_all_tiedMaxIndices', 'stable-token-lowest-index-among-max'),
        proofLink('candidateMarginBandTriggered_iff_gap_within_epsilon', 'stable-choice-candidate-margin-band-trigger'),
        proofLink('reviewedChoiceSelect_uses_review_token_when_present', 'reviewed-choice-decision-evaluator'),
      ]),
    }),
  }),
});
