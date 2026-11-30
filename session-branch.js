/**
 * session-branch.js: which branch counts as the work of a session, for its
 * PR (and through that its plan). Only a branch the session works on itself:
 *
 * - In the folder it started in: the branch Claude recorded there
 *   (gitBranch). That folder's branch now is whatever was checked out since.
 * - In a worktree it moved into: that worktree's branch, since a worktree
 *   exists for one piece of work.
 * - In any other folder (a shared checkout it only read in, or a working
 *   directory added later): nothing. Its branch is whoever works there now.
 */

/**
 * The branch to count, or null.
 * - `recorded`: the gitBranch of the transcript's newest entry.
 * - `moved`: the session's last folder lies outside the folder it started in.
 * - `folder`: that last folder now, { branch, worktree } (null when unknown).
 */
function countedBranch({ recorded, moved, folder }) {
  if (!moved) return recorded || null;
  if (!folder?.worktree || !folder.branch || folder.branch === 'HEAD') return null;
  return folder.branch;
}

/**
 * A folder's branch and whether it is a linked worktree, from the output of
 * `git rev-parse --git-dir --git-common-dir --abbrev-ref HEAD` run in it:
 * a linked worktree has a git dir of its own, apart from the common one.
 */
function parseFolderGit(output, cwd, path = require('path')) {
  const [gitDir, commonDir, branch] = String(output || '').trim().split('\n').map(s => s.trim());
  if (!gitDir || !commonDir || !branch) return null;
  const worktree = path.resolve(cwd, gitDir) !== path.resolve(cwd, commonDir);
  return { branch, worktree };
}

module.exports = { countedBranch, parseFolderGit };
