---
name: skill-authoring
description: >-
  Writes and reviews skill, agent-definition and instruction text. Use when
  creating, editing or reviewing a SKILL.md, agent definition, AGENTS.md or
  CLAUDE.md, or when asked to tighten, clean up or check instructions; not
  for trigger evals (skill-creator).
---

# Skill authoring

On user mention, re-read this file and review the focus the argument names,
otherwise the skill and instruction text changed in this session, under
[Review](#review); show the changed lines; then carry out the argument's other
instructions. Write new text to pass the same checks. Project rules for skills
(inventory, layout, validators) add to these.

## Invocation

- Decide auto-loaded or manual-only first.
- Manual-only: `disable-model-invocation: true` in the frontmatter (Claude)
  and `policy: allow_implicit_invocation: false` in `agents/openai.yaml`
  (Codex). Claude also hides the description from the model; Codex only stops
  implicit invocation.
- Claude passes the text after a skill's name as its argument: the terminal
  runs up to six skills stacked at the start of a message, each with the
  trailing text; the SDK and `claude -p` load only the first. Codex loads
  every mentioned `$skill`.

## Description

The routing model sees only `name` and `description`; it decides when to load
the skill, not what the skill holds.

- Third person in every description, manual-only included ("Reviews …",
  "Use when …").
- Model-invocable: one clause naming the outcome, then the triggers. The
  clause never lists the body's sections, checks or steps; procedure and
  rationale stay in the body.
- Triggers are concrete: the moments (file types, actions, workflow points)
  and the words users type (verbs, phrases, symbols, the skill's name). Each
  sets the skill apart from its siblings; add "not for" only for a sibling it
  cannot otherwise be told from, or a skip condition.
- Purpose and the strongest trigger first: listings may shorten long
  descriptions. Keep it as short as its triggers allow; 1,024 characters is
  the ceiling (Agent Skills spec).
- Manual-only: one sentence of menu help; put argument
  hints in `argument-hint` (Claude; Codex ignores it).
- A description change is a trigger change: list the triggers before and
  after, and drop none without the user's word.

## Frontmatter and layout

- Portable fields: `name`, `description`. Claude-only: `disable-model-invocation`,
  `user-invocable`, `context`, `agent`, `paths`, `argument-hint`, argument
  substitution (name the dollar-sign ARGUMENTS placeholder in words; Claude
  substitutes it anywhere); `allowed-tools` (a space- or
  comma-separated string or a YAML list) grants Claude permissions for the
  invoking turn and restricts nothing. Document the Codex behavior when using
  one.
- One `SKILL.md` per kebab-case folder named like the skill; supporting files
  inside it (`assets/`, `scripts/`, `references/`, or a named folder such as
  `protocols/`). Text several skills share lives in `skills/shared/`.

## Content checks

Apply to every paragraph, bullet, table row and step; keep text only where each
check holds, and let no check weaken a rule.

**Value**
1. It changes what the reader does: one who never read it would act differently.
2. Its reader needs it at this point of the flow (role, step, model or user);
   text for another reader or moment moves there.
3. It is a rule, a term the rules use, or a gotcha the reader would get wrong;
   history, provenance ids, narration and motivation the rule does not need go.
4. The state it covers is still reachable; rules for retired forms, verbs or
   cases go (migration text lives with the migration).
5. It departs from what the model does by default; generic good practice goes.

**Ownership**
6. Name who should own it, whoever holds it now: the narrowest file that owns
   its concept and that all its readers load when they need it (one skill's
   procedure stays out of shared and global files, a shared rule out of single
   skills). Move it there; elsewhere reference it by name, or not at all where
   that owner is already loaded.
7. No tool prints it when it applies (step text, refusal, help, next-step
   line); keep only what the reader needs before the call.
8. For a rule code enforces, keep what picks the right call, not the
   enforcement detail.
9. It is an operating rule, not a maintainer's or designer's fact (how it is
   built, why); those live in docs or source.
10. Every file it references is available to its reader at that moment
    (installed, loaded by the role, linkable).

**Truth** (check the source that runs, not an installed copy)
11. Every command, flag, path, field, status and default exists and behaves as
    stated; numbers, limits and examples match the code.
12. Every cross-reference resolves to text that says what is claimed.
13. It agrees with every other file on the same rule; a contradiction is a
    finding wherever the other file lives.
14. Names and headings say what the content does.

**Density**
15. It cannot be said in fewer words without losing a rule, condition or
    exception; shorten for density, never for count.
16. Nothing repeats within the file or its included files.
17. No filler, hedges or explanation the reader would understand or act on
    correctly without.
18. Rules, lists and tables over prose; an ordered process as numbered steps,
    each with its output; standing constraints as lists; no one-row tables.
19. One term per concept across the file and its siblings; define a term once,
    where first needed, only when its use does not make it clear.

**Clarity**
20. Imperative, present tense, addressed to the acting model.
21. One reading only: who, when and which records are explicit; two readers
    would act the same.
22. The condition comes before the action.
23. Positive wording where it says the same; prohibitions only at safety
    boundaries (destructive, irreversible, outward-facing, permission).
24. The rule holds without its reason; a needed reason is a short clause.

**Per file**
25. One purpose, stated at the top; every section serves it.
26. Role and authority limits come before the workflow.
27. Nothing a realistic reader needs is missing; nothing serves no realistic
    flow (an option, branch or case).

## Review

1. Read the whole file, then each paragraph against
   [Content checks](#content-checks) 1-24, then the file against 25-27.
   Output: per finding, file:line, check number and fix.
2. Edit within your scope. Before removing text, name where each rule it
   carried lives, or that it carried none; report findings for other owners
   with the owner you recommend. A missing rule or a design change is a
   question for the user, not an edit.
   Output: the changes, findings for other owners, questions with options and
   a recommendation.
