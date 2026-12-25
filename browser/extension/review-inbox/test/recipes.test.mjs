// Pure site recipes, checked without a browser or Chrome stubs:
//   node --test test/recipes.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RECIPES, recipeOf, nounOf, wordsOf, recordCoverageOf, readRecord } from '../recipes.js';

const HEAD = 'a'.repeat(40), OTHER = 'b'.repeat(40), MERGE = 'c'.repeat(40);
const target = { base: 'http://forgejo.test', repo: 'ana/payables', number: 12, head: HEAD };
const pull = (more = {}) => ({
  number: 12,
  state: 'open',
  merged: false,
  merge_commit_sha: null,
  head: { sha: HEAD },
  base: { repo: { full_name: 'ana/payables' } },
  ...more,
});

test('forgejo-merge recipe accepts matching open PR, flags stale/mismatched/closed PRs, and confirms exact merge', () => {
  const recipe = RECIPES['forgejo-merge'];
  const open = recipe.view(target, pull());
  assert.deepEqual([open.applied, open.changes], [false, []]);
  assert.equal(open.evidence, 'pull request #12 is open and not merged, at head aaaaaaaaaa');

  const merged = recipe.view(target, pull({ state: 'closed', merged: true, merge_commit_sha: MERGE, merged_by: { login: 'ben' } }));
  assert.equal(merged.applied, true);
  assert.deepEqual(merged.changes, ['pull request #12 is already merged']);
  assert.equal(merged.evidence, 'pull request #12 merged by ben as commit cccccccccc from head aaaaaaaaaa');

  // Merged at a different head commit is NOT this approval's merge.
  const wrongHeadMerged = recipe.view(target, pull({ state: 'closed', merged: true, head: { sha: OTHER }, merge_commit_sha: MERGE }));
  assert.equal(wrongHeadMerged.applied, false);
  assert.ok(wrongHeadMerged.changes.some(c => c.includes('now has head commit bbbbbbbbbb; the reviewed one was aaaaaaaaaa')));
  assert.ok(wrongHeadMerged.changes.some(c => c.includes('already merged')));

  // Closed unmerged and wrong repo/PR number both report changes and never mark applied.
  const closed = recipe.view(target, pull({ state: 'closed' }));
  assert.deepEqual([closed.applied, closed.changes], [false, ['pull request #12 is closed']]);

  const wrongRepo = recipe.view(target, pull({ number: 99, merged: true, base: { repo: { full_name: 'other/repo' } } }));
  assert.equal(wrongRepo.applied, false);
  assert.ok(wrongRepo.changes.some(c => c.includes('Forgejo answered for other/repo#99, not ana/payables#12')));

  // Malformed record payloads fail closed.
  assert.throws(() => recipe.view(target, null), /unexpected record format/);
  assert.throws(() => recipe.view(target, 'not-an-object'), /unexpected record format/);
});

test('helpers return safe defaults for generic controls without recipes and delegate reads cleanly', async () => {
  const generic = { summary: { title: 'Click "Pay"', lines: [], recipe: null } };
  const forgejo = { summary: { title: 'Merge #12', lines: [], recipe: 'forgejo-merge', target } };

  assert.equal(recipeOf(generic), null);
  assert.equal(nounOf(generic), 'result');
  assert.deepEqual(wordsOf(generic), { noun: 'result', doneLabel: 'Confirmed' });
  assert.equal(recordCoverageOf(generic), "the application's record");
  assert.equal(await readRecord(generic, () => { throw new Error('must not read'); }), null);

  assert.equal(nounOf(forgejo), 'merge');
  assert.deepEqual(wordsOf(forgejo), { noun: 'merge', doneLabel: 'Merge confirmed' });
  assert.equal(recordCoverageOf(forgejo), "Forgejo's record of this pull request at this commit");

  const urls = [];
  const viewed = await readRecord(forgejo, async url => { urls.push(url); return pull(); });
  assert.deepEqual(urls, ['http://forgejo.test/api/v1/repos/ana/payables/pulls/12']);
  assert.deepEqual([viewed.applied, viewed.changes], [false, []]);
});
