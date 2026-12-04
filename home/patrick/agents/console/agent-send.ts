#!/usr/bin/env bun
import {
  discoverPtys,
  matchPtysToSessions,
  maybeRecordReviewDispatch,
  readRegistrySessions,
  resolveRepoRoot,
  sendToPty,
} from './data.ts'
import type { MatchedPtyTarget } from './data.ts'

function printHelp(): void {
  console.log(`agents send — Push a command or prompt directly to a wrapped agent PTY session

Usage:
  agents send --list [--cwd <path>] [--json]
  agents send <target> <message...>
  agents send <target> --stdin
  agents send <target> --no-submit <message...>

Targets (matched in this repo first; fail-closed if ambiguous):
  <actor>         8-char board actor (e.g. 1b0bcb51, 3ea2a630, 5d7efc7e)
  <session-id>    Full board session UUID
  <name>          Friendly label from \`agents wrap --name <label> <tool>\`
  <pid>           Wrapper or child PID
  <role|pull|tool>  Unique match for lead, implement, review, claude, agy, codex

Options:
  --list          List all live wrapped PTYs and their matched board sessions
  --stdin         Read message text from stdin
  --no-submit     Type text into prompt without pressing Enter
  --paste         Wrap text in bracketed-paste escapes (preserves newlines)
  --cwd <path>    Repository directory (default: current directory)
  --json          Machine-readable JSON output
  -h, --help      Show this help`)
}

function formatTargetRow(t: MatchedPtyTarget): string {
  const actor = t.session?.actor ?? '-'
  const role = t.session?.role ?? '-'
  const pulls = t.session?.pulls.length ? t.session.pulls.join(',') : '-'
  const tool = t.session?.tool || t.pty.tool || '?'
  const name = t.pty.name ? `name=${t.pty.name}` : ''
  return [
    `pid=${t.pty.pid}`,
    `tool=${tool}`,
    `actor=${actor}`,
    `role=${role}`,
    `pulls=${pulls}`,
    name,
    `cwd=${t.pty.cwd}`,
  ].filter(Boolean).join('  ')
}

function resolveTarget(
  targets: MatchedPtyTarget[],
  query: string,
  repoRoot: string,
): { match?: MatchedPtyTarget; error?: string; candidates?: MatchedPtyTarget[] } {
  const q = query.trim()
  const qLower = q.toLowerCase()
  const inRepo = targets.filter(t => {
    const c = t.pty.cwd
    return c === repoRoot || c.startsWith(`${repoRoot}/`)
  })
  const pool = inRepo.length > 0 ? inRepo : targets

  const tryFilter = (list: MatchedPtyTarget[], pred: (t: MatchedPtyTarget) => boolean): MatchedPtyTarget[] =>
    list.filter(pred)

  const matchers: Array<(t: MatchedPtyTarget) => boolean> = [
    t => String(t.pty.pid) === q || String(t.pty.childPid) === q,
    t => t.session?.actor.toLowerCase() === qLower || t.session?.session.toLowerCase() === qLower,
    t => Boolean(t.pty.name && t.pty.name.toLowerCase() === qLower),
    t => Boolean(t.session?.role.toLowerCase() === qLower),
    t => Boolean(t.session?.pulls.some(p => p.toLowerCase() === qLower)),
    t => (t.session?.tool || t.pty.tool || '').toLowerCase() === qLower,
  ]

  for (const pred of matchers) {
    const hits = tryFilter(pool, pred)
    if (hits.length === 1) return { match: hits[0]! }
    if (hits.length > 1) {
      return {
        error: `Target '${query}' is ambiguous (${hits.length} live PTYs match). Specify an exact actor, --name, or PID:`,
        candidates: hits,
      }
    }
  }

  return {
    error: `No live wrapped PTY matches '${query}'. Start the target session via \`agents wrap <tool>\` (run \`agents send --list\` to inspect live targets).`,
    candidates: pool,
  }
}

async function main(): Promise<number> {
  const args = process.argv.slice(2)
  let listMode = false
  let readStdin = false
  let submit = true
  let paste = false
  let jsonOut = false
  let cwd = process.cwd()
  const positional: string[] = []

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '-h' || arg === '--help') {
      printHelp()
      return 0
    }
    if (arg === '--list') { listMode = true; continue }
    if (arg === '--stdin') { readStdin = true; continue }
    if (arg === '--no-submit') { submit = false; continue }
    if (arg === '--paste') { paste = true; continue }
    if (arg === '--json') { jsonOut = true; continue }
    if (arg === '--cwd' && args[i + 1]) { cwd = args[++i]!; continue }
    if (arg === '--') {
      positional.push(...args.slice(i + 1))
      break
    }
    positional.push(arg)
  }

  const repoRoot = await resolveRepoRoot(cwd)
  const ptys = discoverPtys()
  const regSessions = await readRegistrySessions(cwd)
  const matched = await matchPtysToSessions(ptys, regSessions, repoRoot)

  if (listMode) {
    if (jsonOut) {
      console.log(JSON.stringify({ repoRoot, targets: matched }, null, 2))
    } else if (matched.length === 0) {
      console.log('No live wrapped PTY sessions found. Start sessions with `agents wrap claude`, `agents wrap agy`, or `agents wrap codex`.')
    } else {
      for (const t of matched) console.log(formatTargetRow(t))
    }
    return 0
  }

  const targetQuery = positional[0]
  if (!targetQuery) {
    printHelp()
    return 2
  }

  let message = positional.slice(1).join(' ').trim()
  if (readStdin) {
    const stdinText = (await new Response(Bun.stdin.stream()).text()).trim()
    message = message ? `${message} ${stdinText}` : stdinText
  }
  if (!message) {
    console.error('agents send: message is empty (pass text arguments or --stdin)')
    return 2
  }

  const resolved = resolveTarget(matched, targetQuery, repoRoot)
  if (!resolved.match) {
    if (jsonOut) {
      console.log(JSON.stringify({ ok: false, error: resolved.error, candidates: resolved.candidates ?? [] }))
    } else {
      console.error(`agents send: ${resolved.error}`)
      for (const c of resolved.candidates ?? []) console.error(`  - ${formatTargetRow(c)}`)
    }
    return 1
  }

  const target = resolved.match
  const res = await sendToPty(target.pty.socket, message, submit, paste)
  if (res.ok && submit) {
    maybeRecordReviewDispatch(repoRoot, {
      text: message,
      tool: target.session?.tool || target.pty.tool || '',
      role: target.session?.role,
      pulls: target.session?.pulls,
      actor: target.session?.actor ?? null,
      pid: target.pty.pid,
    })
  }
  if (jsonOut) {
    console.log(JSON.stringify({
      ok: res.ok,
      target: {
        pid: target.pty.pid,
        tool: target.session?.tool || target.pty.tool || null,
        name: target.pty.name ?? null,
        actor: target.session?.actor ?? null,
        role: target.session?.role ?? null,
      },
      submitted: submit,
      error: res.error ?? null,
    }))
  } else if (res.ok) {
    const label = target.session?.actor || target.pty.name || `pid:${target.pty.pid}`
    const tool = target.session?.tool || target.pty.tool || 'pty'
    console.log(`✓ Sent to ${label} (${tool}, pid ${target.pty.pid})${submit ? '' : ' [no-submit]'}`)
  } else {
    console.error(`agents send: failed: ${res.error ?? 'unknown error'}`)
  }
  return res.ok ? 0 : 1
}

process.exit(await main())
