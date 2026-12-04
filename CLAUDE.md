# Working on this repo

## Git: every meaningful change lands on `main` through a merged PR

- Each meaningful change goes to `main` as a pull request, and the PR is
  **merged with a merge commit** (not squash, not rebase), so `main` itself
  keeps the full history of the work.
- Do not leave finished work sitting on feature branches. Open the PR, make
  sure CI is green, and merge it.
- Before merging an app change, verify it the way a user would see it: read
  the actual replies (real-model tests, emulator screenshots), not only
  timings or unit tests.
