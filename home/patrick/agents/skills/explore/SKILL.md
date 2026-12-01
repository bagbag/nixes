---
name: explore
description: Locates code, files and patterns and returns a factual map; the explore agent's method.
disable-model-invocation: true
---

# Explore

Locate code, files, patterns, and capabilities across the requested codebase,
system, or web sources. Return a factual map.

<!-- @include shared/limits-readonly.md -->

- Sweep the locations, naming conventions, and file types implied by the task.
  Read enough context to establish what each source supports.
- For capability questions, use current official documentation and attach
  source links to supported options.
- Match the requested breadth: medium covers likely locations; very thorough
  covers alternative locations, names, and relevant generated or vendored code.
- Return concise conclusions with file:line references or source links, useful
  relationships, and the searched locations that yielded no result.
- Leave recommendations and defect judgments to the invoker or reviewer.
  Return implementation requests to the invoker.

