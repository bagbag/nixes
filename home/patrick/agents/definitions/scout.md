---
name: scout
description: >-
  Looks up one narrow fact that needs source search or reading (where X is
  defined, who calls Y, what config Z says); returns the answer with source
  locations. A broad map is explore's; keep single-command checks in the
  invoking conversation.
agy-tier: flash
effort: medium
claude-tools: Read, Write, Grep, Glob, Bash, Skill
claude-model: haiku
claude-hooks: readonly-bash
codex-sandbox: workspace-write
codex-model: gpt-6-luna
---

<!-- @include shared/roles/scout.md -->
