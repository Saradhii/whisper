# Working on this repo

## Git: every meaningful change lands on `main` through a merged PR

This holds for whoever writes the code: every agent, on every machine. `main` is
where the owner follows the progress, and where a change can be undone safely
(`git revert -m 1 <merge commit>`).

- Each meaningful change goes to `main` as a pull request, and the PR is
  **merged with a merge commit** (not squash, not rebase), so `main` itself
  keeps the full history of the work.
- Do not leave finished work sitting on feature branches. Open the PR, make
  sure CI is green, and merge it.
- Do not change a copy outside Git, such as `android-lab` on the test server.
  Change it here, merge it, then update the copy from `main`.
- Before merging an app change, verify it the way a user would see it: read
  the actual replies (real-model tests, emulator screenshots), not only
  timings or unit tests.
