/**
 * Local cached translation engine for Agents Console (`DE` <-> `EN`).
 *
 * Uses ONLY the locally installed agent CLI (`agy`, `claude`, or `codex` — matching
 * the active Lead session's tool by default, with automatic fallback).
 * NEVER reads project `.env` files and NEVER calls paid project API keys.
 *
 * - Persistent SHA-256 disk cache under `${XDG_STATE_HOME:-~/.local/state}/agents/console/translations/<lang>.json`
 * - Fast local language detection skips strings already in the target language
 * - Batches up to 30 uncached strings into one local CLI call, serialized to avoid CPU spikes
 * - Preserves board item IDs (e.g. `proj-a1b2c`), file paths, code identifiers, and Markdown
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

export type TargetLang = 'de' | 'en'
export type AgentCliKind = 'agy' | 'claude' | 'codex'

export type TranslateBatchResult = {
  ok: boolean
  configured: boolean
  backend: AgentCliKind | null
  targetLang: TargetLang
  translations: Record<string, string>
  translatedCount: number
  cachedCount: number
  skippedCount: number
  error?: string
}

const MAX_BATCH_ITEMS = 30
const MAX_BATCH_CHARS = 14_000
const CLI_TIMEOUT_MS = 60_000

function cacheDir(): string {
  const xdg = process.env.XDG_STATE_HOME || ''
  const stateBase = xdg.startsWith('/') ? xdg : join(homedir(), '.local', 'state')
  return join(stateBase, 'agents', 'console', 'translations')
}

const cacheByLang = new Map<TargetLang, Map<string, string>>()
const dirtyLangs = new Set<TargetLang>()
const inFlightByKey = new Map<string, Promise<string | null>>()
let flushTimer: ReturnType<typeof setTimeout> | null = null
let cliQueue: Promise<void> = Promise.resolve()

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function loadCache(lang: TargetLang): Map<string, string> {
  const existing = cacheByLang.get(lang)
  if (existing) return existing
  const map = new Map<string, string>()
  const file = join(cacheDir(), `${lang}.json`)
  try {
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
      if (parsed && typeof parsed === 'object') {
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === 'string') map.set(k, v)
        }
      }
    }
  } catch {
    // Ignore corrupt cache file; it will be rebuilt cleanly.
  }
  cacheByLang.set(lang, map)
  return map
}

function scheduleFlush(lang: TargetLang): void {
  dirtyLangs.add(lang)
  if (flushTimer) return
  flushTimer = setTimeout(() => {
    flushTimer = null
    for (const l of [...dirtyLangs]) {
      dirtyLangs.delete(l)
      const map = cacheByLang.get(l)
      if (!map) continue
      try {
        const dir = cacheDir()
        mkdirSync(dir, { recursive: true })
        const target = join(dir, `${l}.json`)
        const tmp = `${target}.${process.pid}.tmp`
        const obj: Record<string, string> = {}
        for (const [k, v] of map) obj[k] = v
        writeFileSync(tmp, JSON.stringify(obj))
        renameSync(tmp, target)
      } catch {
        // Non-fatal; in-memory cache still serves the session.
      }
    }
  }, 400)
}

function findCliBinary(kind: AgentCliKind): string | null {
  const found = Bun.which(kind)
  if (found) return found
  const fallbacks = [
    join(homedir(), '.local', 'bin', kind),
    `/opt/homebrew/bin/${kind}`,
    `/usr/local/bin/${kind}`,
  ]
  for (const p of fallbacks) {
    if (existsSync(p)) return p
  }
  return null
}

function resolveCliOrder(preferredTool?: string | null): Array<{ kind: AgentCliKind; bin: string }> {
  const envOverride = (process.env.AGENTS_CONSOLE_TRANSLATE_CLI || '').trim().toLowerCase()
  const baseOrder: AgentCliKind[] = ['agy', 'claude', 'codex']
  const ordered: AgentCliKind[] = []

  const addIfValid = (v: string | null | undefined) => {
    if (v === 'agy' || v === 'claude' || v === 'codex') {
      if (!ordered.includes(v)) ordered.push(v)
    }
  }

  addIfValid(envOverride)
  addIfValid(preferredTool?.toLowerCase())
  for (const k of baseOrder) addIfValid(k)

  const available: Array<{ kind: AgentCliKind; bin: string }> = []
  for (const kind of ordered) {
    const bin = findCliBinary(kind)
    if (bin) available.push({ kind, bin })
  }
  return available
}

const DE_WORDS = new Set([
  'der', 'die', 'das', 'den', 'dem', 'des', 'und', 'oder', 'für', 'mit', 'nicht', 'kein', 'keine', 'keinen',
  'wird', 'werden', 'wurde', 'wurden', 'sind', 'ist', 'war', 'sein', 'ein', 'eine', 'einen', 'einem', 'einer',
  'auf', 'aus', 'bei', 'nach', 'über', 'unter', 'vor', 'von', 'vom', 'zum', 'zur', 'bis', 'durch', 'gegen',
  'wenn', 'weil', 'dass', 'auch', 'noch', 'nur', 'schon', 'jetzt', 'hier', 'dort', 'alle', 'aller', 'alles',
  'soll', 'sollen', 'kann', 'können', 'muss', 'müssen', 'darf', 'dürfen', 'bleibt', 'bleiben', 'steht', 'stehen',
  'wartet', 'warten', 'prüfen', 'prüfung', 'entscheidung', 'empfehlung', 'optionen', 'welle', 'änderung',
  'sicherung', 'tausch', 'tauschen', 'einreichung', 'freigabe', 'freigeben', 'beheben', 'ersetzen', 'speichern',
  'löschen', 'verschlüsselt', 'ohne', 'statt', 'danach', 'weiter', 'offen', 'bereits', 'bestehende', 'neue',
  'neuer', 'neuen', 'alte', 'alten', 'je', 'pro', 'beim', 'übernehmen', 'anpassen', 'klären', 'festlegen',
])

const EN_WORDS = new Set([
  'the', 'and', 'for', 'with', 'not', 'from', 'that', 'this', 'these', 'those', 'have', 'has', 'had', 'will',
  'would', 'should', 'must', 'shall', 'could', 'which', 'what', 'when', 'where', 'who', 'why', 'how', 'does',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'to', 'of', 'in', 'on', 'by', 'as', 'at', 'or', 'if',
  'into', 'onto', 'over', 'under', 'before', 'after', 'only', 'without', 'within', 'between', 'each', 'every',
  'while', 'until', 'unless', 'whether', 'already', 'still', 'also', 'both', 'either', 'neither', 'instead',
  'existing', 'require', 'requires', 'accept', 'reject', 'replace', 'remove', 'keep', 'keeps', 'stay', 'stays',
  'wait', 'waits', 'hold', 'holds', 'block', 'blocks', 'allow', 'allows', 'deny', 'check', 'checks', 'verify',
  'review', 'update', 'create', 'delete', 'write', 'read', 'send', 'show', 'hide', 'move', 'copy', 'mirror',
  'add', 'fix', 'use', 'file', 'files', 'test', 'tests', 'change', 'changes', 'error', 'errors', 'fail', 'pass',
  'run', 'build', 'branch', 'commit', 'merge', 'rebase', 'config', 'session', 'worker', 'board', 'queue',
  'state', 'output', 'input', 'path', 'default', 'fallback', 'handle', 'guard', 'split', 'clean', 'cleanup',
  'separate', 'preserve', 'unresolved', 'publish', 'release', 'contract', 'visibility', 'browser', 'socket',
])

export function detectLanguage(text: string): 'de' | 'en' | 'neutral' {
  const stripped = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\b[a-z0-9_.-]+\/[a-z0-9_./-]+\b/gi, ' ')
    .replace(/\b[a-z][a-z0-9]{1,20}-(?=[a-z0-9]*[0-9])[a-z0-9]{4,8}(?:\.[0-9]+)*\b/gi, ' ')

  const umlautHits = (stripped.match(/[äöüÄÖÜß]/g) || []).length
  const words = stripped.toLowerCase().match(/[a-zäöüß]{2,}/g) || []
  if (words.length === 0) return 'neutral'

  let deScore = umlautHits * 2.2
  let enScore = 0
  for (const w of words) {
    if (DE_WORDS.has(w)) deScore += 1.4
    if (EN_WORDS.has(w)) enScore += 1.4
  }

  if (deScore === 0 && enScore === 0) return 'neutral'
  if (deScore >= enScore * 1.35 && deScore >= 1.4) return 'de'
  if (enScore >= deScore * 1.35 && enScore >= 1.4) return 'en'
  if (umlautHits > 0 && deScore > enScore) return 'de'
  if (enScore > deScore && enScore >= 2.8) return 'en'
  return 'neutral'
}

function needsTranslation(text: string, targetLang: TargetLang, force: boolean): boolean {
  const trimmed = text.trim()
  if (trimmed.length < 3) return false
  if (/^[a-z0-9_./:#-]+$/i.test(trimmed)) return false
  if (force) return true
  const detected = detectLanguage(trimmed)
  if (detected === targetLang) return false
  if (detected === 'de' || detected === 'en') return true
  return false
}

function buildTranslationPrompt(items: string[], targetLang: TargetLang): string {
  const targetName = targetLang === 'de' ? 'German (Deutsch)' : 'English'
  return [
    `Translate each string in the JSON array below into clear, natural ${targetName} for software developers.`,
    'Rules:',
    '1. Preserve ALL board item IDs (e.g. proj-1a2b3), file paths, line numbers, code identifiers, backticked symbols, CLI commands, SQL/JSON keys, URLs, and Markdown headings/lists verbatim.',
    '2. Keep common developer terms natural (e.g. Change Request, Worktree, Webhook, Fallback, Migration, Sync, Fail-Closed).',
    '3. If a string is already purely in the target language, return it unchanged.',
    '4. Output ONLY a single raw JSON object {"translations": [...]} with the EXACT same array length and order as the input. No markdown fences, no commentary.',
    '',
    'Input JSON array:',
    JSON.stringify(items),
  ].join('\n')
}

function parseTranslationsOutput(raw: string, expectedLen: number, originals: string[]): string[] {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()
  const firstBrace = cleaned.indexOf('{')
  const lastBrace = cleaned.lastIndexOf('}')
  if (firstBrace < 0 || lastBrace <= firstBrace) {
    throw new Error(`No JSON object in CLI output: ${cleaned.slice(0, 180)}`)
  }
  const parsed = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1)) as { translations?: unknown }
  if (!Array.isArray(parsed.translations) || parsed.translations.length !== expectedLen) {
    throw new Error(`Translation length mismatch: got ${Array.isArray(parsed.translations) ? parsed.translations.length : 'non-array'} for ${expectedLen} inputs`)
  }
  return parsed.translations.map((v, i) => (typeof v === 'string' && v.trim() ? v : originals[i]!))
}

const STRIPPED_SUBPROCESS_ENV = new Set([
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'ANTIGRAVITY_CONVERSATION_ID',
  'ANTIGRAVITY_SOURCE_METADATA',
  'BEADS_ACTOR',
  'CLAUDE_CODE_SESSION_ID',
  'CODEX_SESSION_ID',
  'CODEX_THREAD_ID',
])

function cleanSubprocessEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue
    // Strip project API keys and active agent session vars so the local agent CLI runs cleanly on the user's own subscription.
    if (STRIPPED_SUBPROCESS_ENV.has(k)) continue
    env[k] = v
  }
  return env
}

async function runCliTranslate(
  cli: { kind: AgentCliKind; bin: string },
  items: string[],
  targetLang: TargetLang,
): Promise<string[]> {
  const prompt = buildTranslationPrompt(items, targetLang)
  const env = cleanSubprocessEnv()
  const safeCwd = tmpdir()

  let cmd: string[]
  let stdinText: string | null = null

  if (cli.kind === 'agy') {
    cmd = [
      cli.bin,
      '--disable-slash-commands',
      '--effort', 'low',
      '--output-format', 'text',
      '--print-timeout', '55s',
      `-p=${prompt}`,
    ]
  } else if (cli.kind === 'claude') {
    cmd = [
      cli.bin,
      '-p',
      '--no-session-persistence',
      '--tools', '',
      '--model', 'haiku',
    ]
    stdinText = prompt
  } else {
    cmd = [
      cli.bin,
      'exec',
      '--ephemeral',
      '-s', 'read-only',
      '--skip-git-repo-check',
      '-',
    ]
    stdinText = prompt
  }

  const proc = Bun.spawn(cmd, {
    cwd: safeCwd,
    env,
    stdin: stdinText !== null ? 'pipe' : 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  })

  if (stdinText !== null && proc.stdin) {
    proc.stdin.write(stdinText)
    proc.stdin.end()
  }

  const timer = setTimeout(() => {
    try { proc.kill() } catch {}
  }, CLI_TIMEOUT_MS)

  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    if (code !== 0) {
      throw new Error(`${cli.kind} exited ${code}: ${(stderr || stdout).trim().slice(0, 220)}`)
    }
    return parseTranslationsOutput(stdout, items.length, items)
  } finally {
    clearTimeout(timer)
  }
}

function enqueueCli<T>(fn: () => Promise<T>): Promise<T> {
  const run = cliQueue.then(fn, fn)
  cliQueue = run.then(() => undefined, () => undefined)
  return run
}

export function getTranslationStatus(preferredTool?: string | null): {
  configured: boolean
  backend: AgentCliKind | null
  availableBackends: AgentCliKind[]
  cacheCounts: { de: number; en: number }
} {
  const clis = resolveCliOrder(preferredTool)
  return {
    configured: clis.length > 0,
    backend: clis[0]?.kind ?? null,
    availableBackends: clis.map(c => c.kind),
    cacheCounts: {
      de: loadCache('de').size,
      en: loadCache('en').size,
    },
  }
}

export async function translateBatch(opts: {
  targetLang: TargetLang
  texts: string[]
  preferredTool?: string | null
  force?: boolean
}): Promise<TranslateBatchResult> {
  const { targetLang, preferredTool } = opts
  const force = opts.force === true
  const cache = loadCache(targetLang)
  const translations: Record<string, string> = {}

  let cachedCount = 0
  let skippedCount = 0
  const pendingUnique = new Map<string, string>()
  const waitPromises: Array<{ text: string; promise: Promise<string | null> }> = []

  const uniqueTexts = [...new Set(opts.texts.filter(t => typeof t === 'string' && t.trim().length > 0))]

  for (const text of uniqueTexts) {
    const hash = sha256(text)
    if (!force && cache.has(hash)) {
      translations[text] = cache.get(hash)!
      cachedCount++
      continue
    }
    if (!needsTranslation(text, targetLang, force)) {
      translations[text] = text
      skippedCount++
      continue
    }
    const flightKey = `${targetLang}:${hash}`
    const existingFlight = inFlightByKey.get(flightKey)
    if (existingFlight) {
      waitPromises.push({ text, promise: existingFlight })
      continue
    }
    pendingUnique.set(hash, text)
  }

  const clis = resolveCliOrder(preferredTool)
  let usedBackend: AgentCliKind | null = clis[0]?.kind ?? null
  let translatedCount = 0
  let errorMsg: string | undefined

  if (pendingUnique.size > 0) {
    if (clis.length === 0) {
      return {
        ok: false,
        configured: false,
        backend: null,
        targetLang,
        translations,
        translatedCount: 0,
        cachedCount,
        skippedCount,
        error: 'No local agent CLI (agy, claude, or codex) found in PATH',
      }
    }

    const entries = [...pendingUnique.entries()]
    const chunks: Array<Array<[string, string]>> = []
    let curChunk: Array<[string, string]> = []
    let curChars = 0
    for (const entry of entries) {
      const len = entry[1].length
      if (curChunk.length > 0 && (curChunk.length >= MAX_BATCH_ITEMS || curChars + len > MAX_BATCH_CHARS)) {
        chunks.push(curChunk)
        curChunk = []
        curChars = 0
      }
      curChunk.push(entry)
      curChars += len
    }
    if (curChunk.length > 0) chunks.push(curChunk)

    for (const chunk of chunks) {
      const resolvers = new Map<string, (val: string | null) => void>()
      for (const [hash] of chunk) {
        const flightKey = `${targetLang}:${hash}`
        const p = new Promise<string | null>(resolve => {
          resolvers.set(flightKey, resolve)
        })
        inFlightByKey.set(flightKey, p)
      }

      try {
        const out = await enqueueCli(async () => {
          let lastErr: Error | null = null
          for (const cli of clis) {
            try {
              const res = await runCliTranslate(cli, chunk.map(c => c[1]), targetLang)
              usedBackend = cli.kind
              return res
            } catch (err) {
              lastErr = err instanceof Error ? err : new Error(String(err))
            }
          }
          throw lastErr ?? new Error('All local agent CLIs failed')
        })

        for (let i = 0; i < chunk.length; i++) {
          const [hash, orig] = chunk[i]!
          const translated = out[i]!
          cache.set(hash, translated)
          translations[orig] = translated
          translatedCount++
          const flightKey = `${targetLang}:${hash}`
          resolvers.get(flightKey)?.(translated)
          inFlightByKey.delete(flightKey)
        }
        scheduleFlush(targetLang)
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : String(err)
        for (const [hash, orig] of chunk) {
          translations[orig] = orig
          const flightKey = `${targetLang}:${hash}`
          resolvers.get(flightKey)?.(null)
          inFlightByKey.delete(flightKey)
        }
      }
    }
  }

  for (const w of waitPromises) {
    const val = await w.promise
    if (val) {
      translations[w.text] = val
      cachedCount++
    } else {
      translations[w.text] = w.text
    }
  }

  return {
    ok: !errorMsg,
    configured: clis.length > 0,
    backend: usedBackend,
    targetLang,
    translations,
    translatedCount,
    cachedCount,
    skippedCount,
    ...(errorMsg ? { error: errorMsg } : {}),
  }
}
