---
name: deep-review
description: >-
  Reviews independently and adversarially on a stronger model, with review's
  method. Use only on escalation from a review, at the retry limit, or on the
  user's request. May write the review to an assigned path.
model-tier: large
effort: high
claude-tools: Agent, Read, Edit, Write, Grep, Glob, Bash, WebSearch, WebFetch, Skill
codex-sandbox: workspace-write
---

<!-- @include shared/roles/review.md -->
