// Pure site-specific recipes for the review inbox.
//
// Each recipe describes how one kind of control reports its result on the page
// (`done`, `doneLabel`, `refused`) and, when the application exposes a read-only
// record of the approved target, how to read and check it (`record`, `view`,
// `recordCoverage`).
//
// Everything here is a value or a pure function with no browser or Chrome API
// dependencies. A recipe's `record` function receives only a read-only GET JSON
// reader bound to the reviewed page's origin; nothing here clicks or writes.

const short = sha => sha ? sha.slice(0, 10) : 'none';

export const RECIPES = Object.freeze({
  'forgejo-merge': Object.freeze({
    noun: 'merge',
    done: '.issue-state-label.purple',
    doneLabel: 'Merge confirmed',
    refused: '.flash-error, .toastify.on',
    recordCoverage: "Forgejo's record of this pull request at this commit",
    record: (target, read) => read(`${target.base}/api/v1/repos/${target.repo}/pulls/${target.number}`),
    // The approval is for one pull request, open and unmerged, at the head commit that was reviewed. The
    // merge it sends names that commit, so only a merge of it is this approval's.
    view: (target, pull) => {
      if (!pull || typeof pull !== 'object') throw new Error('unexpected record format');
      const head = pull.head?.sha ?? null, number = `#${target.number}`, changes = [];
      const same = pull.number === target.number && String(pull.base?.repo?.full_name).toLowerCase() === target.repo.toLowerCase();
      if (!same) changes.push(`Forgejo answered for ${pull.base?.repo?.full_name ?? '?'}#${pull.number}, not ${target.repo}${number}`);
      if (head !== target.head) changes.push(`pull request ${number} now has head commit ${short(head)}; the reviewed one was ${short(target.head)}`);
      if (pull.merged) changes.push(`pull request ${number} is already merged`);
      else if (pull.state !== 'open') changes.push(`pull request ${number} is ${pull.state}`);
      return {
        applied: same && pull.merged === true && head === target.head,
        changes,
        evidence: pull.merged
          ? `pull request ${number} merged${pull.merged_by?.login ? ' by ' + pull.merged_by.login : ''} as commit ${short(pull.merge_commit_sha)} from head ${short(head)}`
          : `pull request ${number} is ${pull.state} and not merged, at head ${short(head)}`,
        signature: JSON.stringify([pull.state, !!pull.merged, head, pull.merge_commit_sha ?? null]),
      };
    },
  }),
});

export const recipeOf = item => RECIPES[item?.summary?.recipe] ?? null;
export const nounOf = item => recipeOf(item)?.noun ?? 'result';
export const wordsOf = item => {
  const recipe = recipeOf(item);
  return { noun: recipe?.noun ?? 'result', doneLabel: recipe?.doneLabel ?? 'Confirmed' };
};
export const recordCoverageOf = item => recipeOf(item)?.recordCoverage ?? "the application's record";

// What the record shows now, measured against the approved terms; null when the control has no record.
export async function readRecord(item, read) {
  const recipe = recipeOf(item), target = item?.summary?.target;
  if (!recipe?.record || !target) return null;
  return recipe.view(target, await recipe.record(target, read));
}
