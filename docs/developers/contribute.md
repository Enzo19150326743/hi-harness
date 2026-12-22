# Contribute a change

Prepare a focused change and show how you verified it.

## Start Development

Use the [contribution guide](https://github.com/hi-harness/hi-harness/blob/main/CONTRIBUTING.md#branching-and-release-workflow) and [Milestones](https://github.com/hi-harness/hi-harness/milestones) to identify your target branch.

Replace `<your-branch>` with the name of your new working branch and `<target-branch>` with the branch you chose. Here, `upstream` points to the official hi harness repository.

```sh
git fetch upstream
git switch -c "<your-branch>" "upstream/<target-branch>"
```

When opening your pull request, select the same target branch as its **base**.

## Choose the right module

Find the package that owns the behavior and read its README, exported interface, implementation and tests. See the distribution settings for packaging choices. Use the [project file layout](file-layout.md) to place new files and plan directory moves.

## Verify the change

Run the relevant tests and `pnpm check`. For a desktop or native change, describe the platform and whether you exercised the actual app.

## Describe the result

In the change request, explain the behavior a reader can observe, where you changed it, and how to reproduce the verification.

## Choose the owning interface

Edit product records under `packages/contracts`, client operations under `packages/client-sdk`, and plugin host contracts under `packages/plugin-sdk`. Runtime-specific settings belong with their driver. Update both language editions of the guide and its example in the same change when the public behavior changes. Use a fictional account and source data for screenshots.

## Document the evidence

Separate a contract check, an integration test with a controlled provider, and an observed run against a real service. A change to a connector’s authorization flow may need all three. Include enough detail for another contributor to repeat the check safely.
