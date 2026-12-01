---
name: verify
description: >-
  Checks claims, brief and pattern conformance, reuse and scope independently
  where answers are checkable; returns CONFIRMED, REFUTED or UNVERIFIABLE with
  evidence. Judgment-based assessment belongs to review. May run authorized
  verification commands with their declared side effects, and write the
  verdict to an assigned path.
agy-tier: flash
effort: medium
codex-effort: high
claude-tools: Agent, Read, Edit, Write, Grep, Glob, Bash, WebSearch, WebFetch, Skill
claude-model: sonnet
codex-sandbox: workspace-write
codex-model: gpt-6-luna
---

<!-- @include shared/roles/verify.md -->
