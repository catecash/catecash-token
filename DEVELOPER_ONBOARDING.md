# Developer onboarding: catecash-token

## Start here

This repository contains the cate-20 writer and indexer. Start with [README](README.md) for the current behavior and operating instructions. Read any local `AGENTS.md`, `CONTRIBUTING.md`, `CODEX.md`, and security guidance before changing code. This workspace contains independent Git repositories; run Git commands inside this repository.

Read [SPEC.md](SPEC.md). Install Node dependencies as declared by [package.json](package.json); build the Rust writer from `writer/` when changing transaction output.

## Shared development workflow

Follow the [Catecash development workflow](https://github.com/catecash/.github/blob/main/docs/DEVELOPMENT_WORKFLOW.md) for project item selection, solution and step planning, parallel work, verification, pushes, and status updates. Apply the repository-specific checks and release instructions below.

## Local verification

`npm test`; run `cargo test --manifest-path writer/Cargo.toml` for writer changes.

## Naming conventions

Use `camelCase` for JavaScript functions and variables, `PascalCase` for classes and React components, and `UPPER_SNAKE_CASE` for true constants. Match the directory's filename style. Use descriptive `*.test.mjs` names where that pattern exists. Keep network and wallet terms consistent with the current specification.

## Review and release

Confirm deterministic replay, reorg handling, amount bounds, and activation heights on a local node before network rollout.
