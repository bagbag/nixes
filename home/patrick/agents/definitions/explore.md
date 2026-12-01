---
name: explore
claude-name: Explore
codex-name: explorer
description: >-
  Discovers broadly and read-only across files, naming conventions or the web;
  returns a factual map of locations, relationships and capabilities. A single
  fact is scout's; review and recommendations belong to other roles.
model-tier: small
effort: medium
codex-effort: high
claude-tools: Read, Write, Grep, Glob, Bash, WebSearch, WebFetch, Skill
claude-hooks: readonly-bash
codex-sandbox: workspace-write
---

<!-- @include shared/roles/explore.md -->
