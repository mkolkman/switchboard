const test = require('node:test');
const assert = require('node:assert/strict');
const { countedBranch, parseFolderGit } = require('../session-branch');

test('in its start folder a session counts the branch Claude recorded, not the one checked out now', () => {
  assert.equal(countedBranch({ recorded: 'feat/a', moved: false, folder: { branch: 'fix/other', worktree: false } }), 'feat/a');
  assert.equal(countedBranch({ recorded: null, moved: false, folder: { branch: 'fix/other', worktree: false } }), null);
});

test('a session that moved into a worktree counts that worktree\'s branch', () => {
  assert.equal(countedBranch({ recorded: 'main', moved: true, folder: { branch: 'feat/b', worktree: true } }), 'feat/b');
  assert.equal(countedBranch({ recorded: null, moved: true, folder: { branch: 'HEAD', worktree: true } }), null);
});

test('a shared checkout the session only moved into counts nothing', () => {
  assert.equal(countedBranch({ recorded: null, moved: true, folder: { branch: 'fix/undo-deletion-link-single-use', worktree: false } }), null);
  assert.equal(countedBranch({ recorded: 'main', moved: true, folder: null }), null);
});

test('a folder is a linked worktree when its git dir differs from the common one', () => {
  assert.deepEqual(parseFolderGit('/r/.git/worktrees/x\n/r/.git\nfeat/x\n', '/w'), { branch: 'feat/x', worktree: true });
  assert.deepEqual(parseFolderGit('.git\n.git\nmain\n', '/r'), { branch: 'main', worktree: false });
  assert.deepEqual(parseFolderGit('/r/.git\n.git\nmain\n', '/r'), { branch: 'main', worktree: false });
  assert.equal(parseFolderGit('', '/r'), null);
});
