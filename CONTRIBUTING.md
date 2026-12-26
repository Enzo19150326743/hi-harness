# Contributing to hi harness

English is the preferred language for issues and discussions. Use English for pull requests, commit messages, code, and code comments.

## Open an issue

Choose [Bug report or Feature request](https://github.com/hi-harness/hi-harness/issues/new/choose). For a bug, describe what happened and how to reproduce it. For a new feature or an improvement, describe the problem and the outcome you want.

Ask setup and usage questions in [Q&A](https://github.com/hi-harness/hi-harness/discussions/categories/q-a). Explore early proposals in [Ideas](https://github.com/hi-harness/hi-harness/discussions/categories/ideas). Report suspected vulnerabilities privately using the [security policy](SECURITY.md).

## Branching Workflow

Create a working branch from the latest `main` and open your pull request against `main`. [Milestones](https://github.com/hi-harness/hi-harness/milestones) track planned work for upcoming releases.

## Open a pull request

Follow the developer contribution guide ([English](docs/developers/contribute.md) or [Simplified Chinese](docs/zh/developers/contribute.md)) and keep each pull request focused on one change. Explain what changed, why, what you verified, and who or what the change affects. Use `Closes #123` for a complete fix or `#123` for partial work.

Merging into `main` requires one approval, resolved review threads, and passing required checks. New code changes invalidate existing approvals. Maintainers normally use **Squash and merge**.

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

To see which checks your PR selects, compare your branch with `upstream/main`. Here, `upstream` points to the official hi harness repository.

```sh
git fetch upstream
base=$(git merge-base HEAD upstream/main)
node scripts/dev/ci-scope.mjs "$base" HEAD
```

Driver tests install the selected CLI and print its version. DeepSeek Harness installs from npm and exercises a conversation against a local model fixture. No model account or API key is needed.
