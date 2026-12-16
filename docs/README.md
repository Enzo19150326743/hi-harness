# hi harness documentation

[Read the documentation website](https://hi-harness.com/docs/). The English articles are listed below. The [Simplified Chinese edition](https://hi-harness.com/docs/zh/) uses the same page order and illustrations. Its Markdown source lives in [zh/](zh/).

## Get started

- [Download and install](guides/install.md)
- [Choose a runtime and model](guides/runtime-model.md)
- [Track your first goal](guides/first-goal.md)

## User guides

- [Connect devices with Direct or Relay Hub](guides/multi-device.md)
- [Manage goals and tasks](guides/goals.md)
- [Schedule a check-in](guides/schedules.md)
- [Connect a message source](guides/sources.md)
- [Approvals and permissions](guides/approvals.md)
- [Memory and history](guides/memory.md)

## Developers

- [Run from source](developers/source-dev.md)
- [Follow a request](developers/request.md)
- [Build your first plugin](developers/plugin.md)
- [Use the Harness Adapter](developers/adapter.md)
- [Project file layout](developers/file-layout.md)
- [Contribute a change](developers/contribute.md)

## Reference

- [Runtime support](reference/runtimes.md)
- [Configuration and data](reference/config.md)
- [SDKs and protocols](reference/sdk.md)

## Troubleshooting

- [My assistant does not reply](troubleshooting/no-reply.md)
- [A goal did not react](troubleshooting/no-event.md)
- [The service will not start](troubleshooting/startup.md)

## Build and maintain the site

Run `pnpm install --frozen-lockfile` and `pnpm docs:build` from the repository root. Serve the generated `dist/docs/` directory with any static HTTP server. The site works under the `/docs/` path.

For a local preview with the standalone Hub request service, set `HH_HUB_APPLY_ORIGIN=http://127.0.0.1:4181` when building. Leave it unset in published builds to link to `https://apply.hi-harness.com`.

Edit the Markdown for article content. Keep screenshots from the English desktop app in `assets/<topic>/`, with sample data and descriptive alt text. The guide screenshots in this edition show the desktop components rendered with fictional records. Navigation is listed in `site/navigation.json`; the shared template, styles, search and overview are in `site/`. Only listed articles enter the build. For each listed path, keep a matching translation under `zh/` with the same section order. Both editions use the English section anchors so readers can switch languages at the same section. To preview or publish the homepage and both editions together, see the [website instructions](../website/README.md).
