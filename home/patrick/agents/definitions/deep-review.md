---
name: deep-review
description: >-
  Reviews independently and adversarially on a stronger model, with review's
  method. Use only on escalation from a review, at the retry limit, or on the
  user's request. May write the review to an assigned path.
agy-tier: pro
effort: high
claude-tools: Agent, Read, Edit, Write, Grep, Glob, Bash, WebSearch, WebFetch, Skill
claude-model: opus
codex-sandbox: workspace-write
codex-model: gpt-6.2-sol
---

<!-- @include shared/roles/review.md -->
