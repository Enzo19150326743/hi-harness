# Contributing to hi harness

English is the preferred language for issues and discussions. Use English for pull requests, commit messages, code, and code comments.

## Open an issue

Choose [Bug report or Feature request](https://github.com/hi-harness/hi-harness/issues/new/choose). For a bug, describe what happened and how to reproduce it. For a new feature or an improvement, describe the problem and the outcome you want.

Ask setup and usage questions in [Q&A](https://github.com/hi-harness/hi-harness/discussions/categories/q-a). Explore early proposals in [Ideas](https://github.com/hi-harness/hi-harness/discussions/categories/ideas). Report suspected vulnerabilities privately using the [security policy](SECURITY.md).

## Branching and Release Workflow

We develop, integrate and test each release on a dedicated branch before merging it into `main`.

| Change                                               | Target branch               |
| ---------------------------------------------------- | --------------------------- |
| New features and improvements                        | `release-<version>`         |
| Fixes for bugs introduced during release development | The affected release branch |
| Patches for released versions                        | `hotfix-<version>`          |
| Changes independent of a release                     | `main`                      |

Check [Milestones](https://github.com/hi-harness/hi-harness/milestones) for upcoming releases, planned work and development branches.

Create your working branch from the target branch and select the same branch as the **base** of your pull request. If you’re unsure which branch to use, ask a maintainer in the relevant issue or in [Discussions](https://github.com/hi-harness/hi-harness/discussions).

Release branch maintainers are responsible for keeping their branches up to date with relevant changes from `main`.

## Open a pull request

Follow the developer contribution guide ([English](docs/developers/contribute.md) or [Simplified Chinese](docs/zh/developers/contribute.md)) and open a focused pull request against your chosen target branch. Explain what changed, why, what you verified, and who or what the change affects. Use `Closes #123` for a complete fix or `#123` for partial work.

The [Code of Conduct](CODE_OF_CONDUCT.md) applies to all community spaces.

## Run the CI checks locally

Use the Node.js version in `.nvmrc` and the pnpm version in `package.json`. From the repository root, run `pnpm install --frozen-lockfile`, then:

| Check                                         | Command                                                                                                                                              |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core Checks                                   | `pnpm check:full`                                                                                                                                    |
| Documentation                                 | `pnpm format:check && pnpm docs:build`                                                                                                               |
| Website (includes documentation)              | `pnpm format:check && pnpm site:build`                                                                                                               |
| macOS Desktop (on macOS with Xcode)           | `pnpm check:desktop:macos`                                                                                                                           |
| Windows Desktop (on Windows x64 with .NET 10) | `pnpm check:desktop:windows`                                                                                                                         |
| Driver Compatibility (Node.js 24, Bash)       | `bash scripts/dev/test-harness.sh pi fixed`. Replace `pi` with `codex`, `openclaw`, `opencode`, or `dsh`. Use `latest` to reproduce the daily check. |

To see which checks your PR selects, replace `<target-branch>` with the PR base. Here, `upstream` points to the official hi harness repository.

```sh
git fetch upstream
base=$(git merge-base HEAD "upstream/<target-branch>")
node scripts/dev/ci-scope.mjs "$base" HEAD
```

Driver tests install the selected CLI and print its version. DeepSeek Harness installs from npm and exercises a conversation against a local model fixture. No model account or API key is needed.
