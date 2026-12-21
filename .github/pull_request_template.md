## Summary

<!-- What this pull request does, in two or three short sentences. -->

## Linked issue

Fixes #

<!-- Put the number of the issue this PR closes after "Fixes #". Bugs are tracked as issues, not roadmap nodes. Delete the line if no issue applies. -->

## Kind

<!-- Tick one box and delete the other. Release-train policy: a node PR into the current release/<version> train needs its fast checks green before merge into the train; CI may run more. A train PR into main, the integration branch, needs the full suite green on the train head. -->

- [ ] Node PR. Base is the current `release/<version>` train branch.
- [ ] Train PR. Base is `main`, the integration branch.

## Changes

<!-- One bullet per change. -->

## Validation

<!-- Release-train policy. Node PR into release/<version>: before merge into the train, the fast checks must be green. In this repo the fast checks are the steps Validate the plugin, Vendored types match the pinned CLI, Type check and Gallery images match the costumes (CI job "mod" and workflow "Costumes"). CI may run more. Train PR into main, the integration branch: the full suite must be green on the train head. In this repo the full checks are those fast checks plus Run the plugin tests and Panel images match their fixtures. List each check and its result. -->


<!-- Checks not run, and why: name each one and the reason. -->

## Risk and rollback

<!-- What could break, and how to undo this change (revert commit, config switch, or data step). -->

## Checklist

- [ ] Base is the current `release/<version>` train branch for a node PR, or `main` for a train PR
- [ ] Affected docs are updated, or the PR says why none need it
- [ ] No secrets, tokens, keys or private paths are in the diff or the description
- [ ] If this is a security PR, the description names the OS coverage it needs and the result on each
