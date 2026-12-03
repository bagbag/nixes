#!/usr/bin/env bun
import { existsSync, openSync, readdirSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

import { resolveRepoRoot } from './data.ts'
import { runPlainOnce, runTui } from './tui.ts'
import { runWeb, webStateDir, webStatePathForRepo } from './web.ts'

type WebStateRecord = {
  pid: number
  port: number
  url: string
  repoRoot: string
  startedAt: string
}

function printHelp(): void {
  console.log(`agents console — Board, Kanban, Decisions & Lead Console (TUI + Web)

Usage:
  agents console                   Start interactive Terminal TUI (right-pane companion)
  agents console --web             Start local Web Dashboard in foreground (default port 4317)
  agents console --ensure-web      Ensure one background Web Dashboard runs for this repo & open it
  agents console --stop-web        Stop the background Web Dashboard for this repo
  agents console --web-status      List running Web Dashboard instances
  agents console --once            Render one ANSI TUI snapshot and exit
  agents console --plain           Render plain /console text snapshot and exit

Options:
  --session <id|actor>             Pin to a specific session ID or 8-char actor
  --cwd <path>                     Repository directory (default: current directory)
  --interval <sec>                 Auto-refresh interval in seconds (default: 30)
  --port <num>                     Preferred port for --web / --ensure-web (default: 4317)
  --no-open                        Do not open browser automatically
  --open                           Force opening browser even when already running (--ensure-web)
  --if-autostart                   No-op when AGENTS_CONSOLE_AUTOSTART=0 or repo has no .beads/
  -h, --help                       Show this help

Tip: Start agent sessions via \`agents wrap [--web] <tool>\` so buttons in
\`agents console --web\` and \`agents send\` push prompts directly into running sessions.`)
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function probeHealth(port: number): Promise<{ ok: boolean; pid?: number; repoRoot?: string; url?: string } | null> {
  try {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), 500)
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: ac.signal })
      if (!res.ok) return null
      const json = (await res.json()) as { ok?: boolean; pid?: number; repoRoot?: string; url?: string }
      return json.ok ? { ok: true, pid: json.pid, repoRoot: json.repoRoot, url: json.url } : null
    } finally {
      clearTimeout(timer)
    }
  } catch {
    return null
  }
}

function openUrlInBrowser(url: string): void {
  try {
    const opener = process.platform === 'darwin' ? 'open' : 'xdg-open'
    const proc = Bun.spawn([opener, url], { stdout: 'ignore', stderr: 'ignore', stdin: 'ignore' })
    proc.unref()
  } catch {}
}

async function ensureWeb(opts: {
  cwd: string
  preferredSession: string | null
  port: number
  openBrowser: boolean
  forceOpen: boolean
  ifAutostart: boolean
}): Promise<number> {
  if (opts.ifAutostart && process.env.AGENTS_CONSOLE_AUTOSTART === '0') {
    return 0
  }
  const repoRoot = await resolveRepoRoot(opts.cwd)
  if (opts.ifAutostart && !existsSync(join(repoRoot, '.beads'))) {
    return 0
  }

  const statePath = webStatePathForRepo(repoRoot)
  if (existsSync(statePath)) {
    try {
      const rec = JSON.parse(readFileSync(statePath, 'utf8')) as WebStateRecord
      if (isPidAlive(rec.pid)) {
        const health = await probeHealth(rec.port)
        if (health?.ok && health.repoRoot?.toLowerCase() === repoRoot.toLowerCase()) {
          console.log(`already running: ${rec.url} (pid ${rec.pid})`)
          if (opts.forceOpen) openUrlInBrowser(rec.url)
          return 0
        }
      }
      try { unlinkSync(statePath) } catch {}
    } catch {
      try { unlinkSync(statePath) } catch {}
    }
  }

  // Also check if a manually-started instance already serves this repo on opts.port..opts.port+5.
  for (let offset = 0; offset < 6; offset++) {
    const p = opts.port + offset
    const health = await probeHealth(p)
    if (health?.ok && health.repoRoot?.toLowerCase() === repoRoot.toLowerCase()) {
      const url = health.url || `http://127.0.0.1:${p}`
      console.log(`already running: ${url} (pid ${health.pid ?? '?'})`)
      if (opts.forceOpen) openUrlInBrowser(url)
      return 0
    }
  }

  const logPath = statePath.replace(/\.json$/, '.log')
  const logFd = openSync(logPath, 'a')
  const args = [
    process.execPath,
    import.meta.path,
    '--web',
    '--no-open',
    '--cwd',
    repoRoot,
    '--port',
    String(opts.port),
  ]
  if (opts.preferredSession) args.push('--session', opts.preferredSession)

  const child = Bun.spawn(args, {
    cwd: repoRoot,
    stdin: 'ignore',
    stdout: logFd,
    stderr: logFd,
    detached: true,
  })
  child.unref()

  // Wait up to 4 seconds for the state file + /api/health to report ready.
  const deadline = Date.now() + 4000
  while (Date.now() < deadline) {
    await Bun.sleep(120)
    if (existsSync(statePath)) {
      try {
        const rec = JSON.parse(readFileSync(statePath, 'utf8')) as WebStateRecord
        const health = await probeHealth(rec.port)
        if (health?.ok) {
          console.log(`started: ${rec.url} (pid ${rec.pid})`)
          if (opts.openBrowser) openUrlInBrowser(rec.url)
          return 0
        }
      } catch {}
    }
  }

  console.error(`agents console: web server did not become healthy within 4s (check ${logPath})`)
  return 1
}

async function stopWeb(cwd: string): Promise<number> {
  const repoRoot = await resolveRepoRoot(cwd)
  const statePath = webStatePathForRepo(repoRoot)
  if (!existsSync(statePath)) {
    console.log(`No tracked Web Dashboard running for ${repoRoot}.`)
    return 0
  }
  try {
    const rec = JSON.parse(readFileSync(statePath, 'utf8')) as WebStateRecord
    if (isPidAlive(rec.pid)) {
      process.kill(rec.pid, 'SIGTERM')
      console.log(`Stopped Web Dashboard ${rec.url} (pid ${rec.pid}).`)
    } else {
      console.log(`Cleaned up stale Web Dashboard state for ${repoRoot}.`)
    }
  } catch (err) {
    console.error(`agents console: could not stop web dashboard: ${err instanceof Error ? err.message : String(err)}`)
  } finally {
    try { if (existsSync(statePath)) unlinkSync(statePath) } catch {}
  }
  return 0
}

async function webStatus(): Promise<number> {
  const dir = webStateDir()
  const files = readdirSync(dir).filter(f => f.startsWith('web-') && f.endsWith('.json'))
  let live = 0
  for (const f of files) {
    const full = join(dir, f)
    try {
      const rec = JSON.parse(readFileSync(full, 'utf8')) as WebStateRecord
      if (isPidAlive(rec.pid) && (await probeHealth(rec.port))?.ok) {
        console.log(`${rec.url}  pid=${rec.pid}  repo=${rec.repoRoot}`)
        live++
      } else {
        try { unlinkSync(full) } catch {}
      }
    } catch {
      try { unlinkSync(full) } catch {}
    }
  }
  if (live === 0) console.log('No running agents console web dashboards.')
  return 0
}

async function main(): Promise<number> {
  const args = process.argv.slice(2)
  let mode: 'tui' | 'web' | 'ensure-web' | 'stop-web' | 'web-status' | 'once' | 'plain' = 'tui'
  let session: string | null = null
  let cwd = process.cwd()
  let intervalSec = 30
  let port = 4317
  let openBrowser = true
  let forceOpen = false
  let ifAutostart = false

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '-h' || arg === '--help') {
      printHelp()
      return 0
    }
    if (arg === '--web') { mode = 'web'; continue }
    if (arg === '--ensure-web') { mode = 'ensure-web'; continue }
    if (arg === '--stop-web') { mode = 'stop-web'; continue }
    if (arg === '--web-status') { mode = 'web-status'; continue }
    if (arg === '--once') { mode = 'once'; continue }
    if (arg === '--plain') { mode = 'plain'; continue }
    if (arg === '--no-open') { openBrowser = false; continue }
    if (arg === '--open') { openBrowser = true; forceOpen = true; continue }
    if (arg === '--if-autostart') { ifAutostart = true; continue }
    if (arg === '--session' && args[i + 1]) { session = args[++i]!; continue }
    if (arg === '--cwd' && args[i + 1]) { cwd = args[++i]!; continue }
    if (arg === '--interval' && args[i + 1]) {
      const n = Number(args[++i])
      if (Number.isFinite(n) && n >= 5) intervalSec = n
      continue
    }
    if (arg === '--port' && args[i + 1]) {
      const n = Number(args[++i])
      if (Number.isInteger(n) && n > 0 && n < 65536) port = n
      continue
    }
    console.error(`agents console: unknown argument ${arg} (see --help)`)
    return 2
  }

  if (mode === 'ensure-web') {
    return ensureWeb({ cwd, preferredSession: session, port, openBrowser, forceOpen, ifAutostart })
  }
  if (mode === 'stop-web') return stopWeb(cwd)
  if (mode === 'web-status') return webStatus()
  if (mode === 'plain') return runPlainOnce({ cwd, preferredSession: session })
  if (mode === 'web') return runWeb({ cwd, preferredSession: session, port, openBrowser })
  return runTui({ cwd, preferredSession: session, intervalSec, once: mode === 'once' })
}

process.exit(await main())
