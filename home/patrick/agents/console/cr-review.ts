import { displayId, readItemReviewActivity, runBin, serializedRead } from './data.ts'
import type { ItemReviewActivity } from './data.ts'

export type CrCommitInfo = {
  hash: string
  shortHash: string
  subject: string
  body: string
  bullets: string[]
  author: string
  dateIso: string
  relativeDate: string
}

export type CrChangedFile = {
  path: string
  oldPath?: string
  status: 'A' | 'M' | 'D' | 'R' | 'C' | 'T'
  additions: number
  deletions: number
  binary: boolean
}

export type CrReviewComment = {
  author: string
  createdAt: string
  text: string
  kind: 'review' | 'verify' | 'check' | 'note'
}

export type CrReviewOverview = {
  ok: boolean
  error?: string
  id: string
  displayId: string
  title: string
  status: string
  priority: number
  labels: string[]
  description: string
  design: string
  acceptance: string
  notes: string
  look: string | null
  view: string | null
  checkResult: string | null
  checkKind: string | null
  checkAt: string | null
  checkCommand: string | null
  checkNew: string | null
  checkOutput: string | null
  reviewActivity: ItemReviewActivity | null
  author: string | null
  branch: {
    hasBranch: boolean
    headRef: string | null
    headSha: string | null
    baseRef: string
    baseSha: string | null
    aheadCount: number
    behindMainCount: number
    staleAgainstMain: boolean
    activeCommit: string | null
  }
  stats: {
    fileCount: number
    additions: number
    deletions: number
    commitCount: number
  }
  summary: {
    commitBullets: string[]
    reviewComments: CrReviewComment[]
    childTasks: Array<{ id: string; displayId: string; title: string; status: string }>
  }
  commits: CrCommitInfo[]
  files: CrChangedFile[]
}

export type DiffSegment = {
  text: string
  changed: boolean
}

export type SideBySideRow = {
  kind: 'hunk' | 'ctx' | 'add' | 'del' | 'mod'
  hunkIdx?: number
  hunkHeader?: string
  leftNum?: number | null
  leftText?: string
  rightNum?: number | null
  rightText?: string
  leftSegs?: DiffSegment[]
  rightSegs?: DiffSegment[]
}

export type CrFileDiffResult = {
  ok: boolean
  error?: string
  id: string
  path: string
  oldPath?: string
  commit: string | null
  full: boolean
  language: string
  binary: boolean
  truncated: boolean
  additions: number
  deletions: number
  hunkCount: number
  rows: SideBySideRow[]
}

const VALID_ID = /^[A-Za-z0-9._-]+$/
const VALID_SHA = /^[0-9a-f]{7,40}$/i

async function git(repoRoot: string, args: string[], timeoutMs = 15_000): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(['git', ...args], { cwd: repoRoot, stdout: 'pipe', stderr: 'pipe' })
  const timer = setTimeout(() => {
    try { proc.kill() } catch {}
  }, timeoutMs)
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  clearTimeout(timer)
  return { code, stdout, stderr }
}

function detectLanguage(filePath: string): string {
  const lower = filePath.toLowerCase()
  const base = lower.split('/').pop() || ''
  if (base === 'dockerfile') return 'shell'
  if (/\.(tsx?|mts|cts)$/.test(lower)) return 'ts'
  if (/\.(jsx?|mjs|cjs)$/.test(lower)) return 'js'
  if (/\.(html?|xml|svg)$/.test(lower)) return 'html'
  if (/\.(css|scss|less)$/.test(lower)) return 'css'
  if (/\.jsonc?$/.test(lower)) return 'json'
  if (/\.sql$/.test(lower)) return 'sql'
  if (/\.md$/.test(lower)) return 'md'
  if (/\.py$/.test(lower)) return 'py'
  if (/\.nix$/.test(lower)) return 'nix'
  if (/\.(sh|bash|zsh)$/.test(lower)) return 'shell'
  if (/\.(ya?ml|toml)$/.test(lower)) return 'yaml'
  return 'plain'
}

function classifyComment(text: string): CrReviewComment['kind'] {
  const low = text.toLowerCase()
  if (/\b(review|codex|befund|finding|adversarial|deep-review)\b/.test(low)) return 'review'
  if (/\b(verify|verifiz|confirmed|bestätigt|pass(ed)?|green|grün|test|coverage|typecheck)\b/.test(low)) return 'verify'
  if (/\b(check|gate|handover|refresh|rebase)\b/.test(low)) return 'check'
  return 'note'
}

function extractCommitBullets(subject: string, body: string): string[] {
  const bullets: string[] = []
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (/^[-*•]\s+/.test(line)) {
      bullets.push(line.replace(/^[-*•]\s+/, '').trim())
    }
  }
  if (bullets.length === 0 && subject.trim()) {
    bullets.push(subject.trim())
  }
  return bullets
}

export async function resolveCrRange(
  repoRoot: string,
  id: string,
  meta: Record<string, unknown>,
  defaultTarget = 'main',
): Promise<{
  hasBranch: boolean
  headRef: string | null
  headSha: string | null
  baseRef: string
  baseSha: string | null
  aheadCount: number
  behindMainCount: number
}> {
  const target = defaultTarget.trim() || 'main'
  const rawBase = typeof meta.base === 'string' && meta.base.trim() ? meta.base.trim() : target
  const baseRef = rawBase === target ? target : (
    (await git(repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/cr/${rawBase}`])).code === 0
      ? `cr/${rawBase}`
      : rawBase
  )
  const candidates = [`refs/heads/cr/${id}`, `refs/remotes/board/cr/${id}`]
  if (typeof meta.check_tip === 'string' && VALID_SHA.test(meta.check_tip)) {
    candidates.push(meta.check_tip)
  }

  let headRef: string | null = null
  let headSha: string | null = null
  for (const cand of candidates) {
    const r = await git(repoRoot, ['rev-parse', '--verify', '--quiet', cand])
    if (r.code === 0 && r.stdout.trim()) {
      headRef = cand.replace(/^refs\/(?:heads|remotes\/board)\//, '')
      headSha = r.stdout.trim()
      break
    }
  }

  if (!headSha) {
    return { hasBranch: false, headRef: null, headSha: null, baseRef, baseSha: null, aheadCount: 0, behindMainCount: 0 }
  }

  let baseSha: string | null = null
  const mb = await git(repoRoot, ['merge-base', baseRef, headSha])
  if (mb.code === 0 && mb.stdout.trim()) {
    baseSha = mb.stdout.trim()
  } else if (typeof meta.check_base_tip === 'string' && VALID_SHA.test(meta.check_base_tip)) {
    baseSha = meta.check_base_tip
  } else if (typeof meta.base_sha === 'string' && VALID_SHA.test(meta.base_sha)) {
    baseSha = meta.base_sha
  }

  let aheadCount = 0
  let behindMainCount = 0
  const lr = await git(repoRoot, ['rev-list', '--left-right', '--count', `${baseRef}...${headSha}`])
  if (lr.code === 0) {
    const parts = lr.stdout.trim().split(/\s+/)
    behindMainCount = Number(parts[0] || 0) || 0
    aheadCount = Number(parts[1] || 0) || 0
  }

  return { hasBranch: true, headRef, headSha, baseRef, baseSha, aheadCount, behindMainCount }
}

async function listChangedFiles(repoRoot: string, rangeSpec: string[]): Promise<CrChangedFile[]> {
  const [nsRes, numRes] = await Promise.all([
    git(repoRoot, ['diff', '--name-status', '-M', '-z', ...rangeSpec]),
    git(repoRoot, ['diff', '--numstat', '-M', '-z', ...rangeSpec]),
  ])
  if (nsRes.code !== 0) return []

  const statusMap = new Map<string, { status: CrChangedFile['status']; oldPath?: string }>()
  const nsTokens = nsRes.stdout.split('\0').filter(t => t.length > 0)
  for (let i = 0; i < nsTokens.length; ) {
    const code = nsTokens[i++] || ''
    const kind = (code[0] || 'M') as CrChangedFile['status']
    if (kind === 'R' || kind === 'C') {
      const oldPath = nsTokens[i++] || ''
      const newPath = nsTokens[i++] || ''
      if (newPath) statusMap.set(newPath, { status: kind, oldPath })
    } else {
      const p = nsTokens[i++] || ''
      if (p) statusMap.set(p, { status: kind })
    }
  }

  const files: CrChangedFile[] = []
  const numTokens = numRes.stdout.split('\0')
  for (let i = 0; i < numTokens.length; i++) {
    const tok = numTokens[i]
    if (!tok) continue
    const tabParts = tok.split('\t')
    if (tabParts.length < 3) continue
    const addRaw = tabParts[0]
    const delRaw = tabParts[1]
    const binary = addRaw === '-' || delRaw === '-'
    const additions = binary ? 0 : Number(addRaw) || 0
    const deletions = binary ? 0 : Number(delRaw) || 0
    let filePath = tabParts[2]
    let oldPath: string | undefined
    if (filePath === '') {
      // Rename in -z numstat: "add\tdel\t\0old\0new\0"
      oldPath = numTokens[++i] || undefined
      filePath = numTokens[++i] || ''
    }
    if (!filePath) continue
    const st = statusMap.get(filePath)
    files.push({
      path: filePath,
      oldPath: st?.oldPath ?? oldPath,
      status: st?.status ?? 'M',
      additions,
      deletions,
      binary,
    })
  }

  files.sort((a, b) => a.path.localeCompare(b.path))
  return files
}

async function readBoardShowItem(cwd: string, id: string): Promise<Record<string, unknown>> {
  const showRes = await serializedRead(() => runBin('board', ['show', id, '--full', '--comments', '--json'], cwd, undefined, 20_000))
  if (showRes.exitCode !== 0) return {}
  try {
    const parsed = JSON.parse(showRes.stdout)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const keyed = (parsed as Record<string, unknown>)[id]
      if (keyed && typeof keyed === 'object') return keyed as Record<string, unknown>
      const firstVal = Object.values(parsed)[0]
      if (firstVal && typeof firstVal === 'object') return firstVal as Record<string, unknown>
    }
    if (Array.isArray(parsed) && parsed[0] && typeof parsed[0] === 'object') {
      return parsed[0] as Record<string, unknown>
    }
  } catch {}
  return {}
}

export async function fetchCrReviewOverview(opts: {
  cwd: string
  repoRoot: string
  id: string
  prefix?: string | null
  commit?: string | null
  targetBranch?: string | null
}): Promise<CrReviewOverview> {
  const id = opts.id.trim()
  const target = opts.targetBranch?.trim() || 'main'
  if (!VALID_ID.test(id)) {
    return {
      ok: false, error: `Ungültige CR-ID: ${id}`, id, displayId: id, title: '', status: '', priority: 2,
      labels: [], description: '', design: '', acceptance: '', notes: '',
      look: null, view: null, checkResult: null, checkKind: null, checkAt: null, checkCommand: null,
      checkNew: null, checkOutput: null, reviewActivity: null, author: null,
      branch: { hasBranch: false, headRef: null, headSha: null, baseRef: target, baseSha: null, aheadCount: 0, behindMainCount: 0, staleAgainstMain: false, activeCommit: null },
      stats: { fileCount: 0, additions: 0, deletions: 0, commitCount: 0 },
      summary: { commitBullets: [], reviewComments: [], childTasks: [] },
      commits: [], files: [],
    }
  }

  const item = await readBoardShowItem(opts.cwd, id)

  const meta = (item.metadata && typeof item.metadata === 'object' ? item.metadata : {}) as Record<string, unknown>
  const branch = await resolveCrRange(opts.repoRoot, id, meta, target)

  // Read commits between baseSha..headSha
  const commits: CrCommitInfo[] = []
  const allBullets: string[] = []
  if (branch.hasBranch && branch.headSha) {
    const revRange = branch.baseSha ? `${branch.baseSha}..${branch.headSha}` : `${branch.headSha} -n 20`
    const logArgs = branch.baseSha
      ? ['log', `${branch.baseSha}..${branch.headSha}`, '--format=%H%x1f%h%x1f%s%x1f%b%x1f%an%x1f%aI%x1f%cr%x1e']
      : ['log', '-n', '20', branch.headSha, '--format=%H%x1f%h%x1f%s%x1f%b%x1f%an%x1f%aI%x1f%cr%x1e']
    const logRes = await git(opts.repoRoot, logArgs)
    if (logRes.code === 0) {
      for (const rec of logRes.stdout.split('\x1e')) {
        const trimmed = rec.trim()
        if (!trimmed) continue
        const [hash, shortHash, subject, body, author, dateIso, relativeDate] = trimmed.split('\x1f')
        if (!hash) continue
        const bullets = extractCommitBullets(subject || '', body || '')
        for (const b of bullets) {
          if (!allBullets.includes(b)) allBullets.push(b)
        }
        commits.push({
          hash,
          shortHash: shortHash || hash.slice(0, 8),
          subject: subject || '',
          body: (body || '').trim(),
          bullets,
          author: author || '',
          dateIso: dateIso || '',
          relativeDate: relativeDate || '',
        })
      }
    }
    void revRange
  }

  // Validate optional single-commit filter (must belong to this CR's commits!)
  let activeCommit: string | null = null
  if (opts.commit && VALID_SHA.test(opts.commit)) {
    const found = commits.find(c => c.hash === opts.commit || c.hash.startsWith(opts.commit!))
    if (found) activeCommit = found.hash
  }

  let files: CrChangedFile[] = []
  if (branch.hasBranch && branch.headSha) {
    if (activeCommit) {
      const parentCheck = await git(opts.repoRoot, ['rev-parse', '--verify', '--quiet', `${activeCommit}^`])
      const rangeSpec = parentCheck.code === 0
        ? [`${activeCommit}^`, activeCommit]
        : ['4b825dc642cb6eb9a060e54bf8d69288fbee4904', activeCommit]
      files = await listChangedFiles(opts.repoRoot, rangeSpec)
    } else if (branch.baseSha) {
      files = await listChangedFiles(opts.repoRoot, [branch.baseSha, branch.headSha])
    }
  }

  const additions = files.reduce((sum, f) => sum + f.additions, 0)
  const deletions = files.reduce((sum, f) => sum + f.deletions, 0)

  const rawComments = Array.isArray(item.comments) ? (item.comments as Array<Record<string, unknown>>) : []
  const reviewComments: CrReviewComment[] = rawComments
    .map(c => {
      const text = typeof c.text === 'string' ? c.text.trim() : ''
      return {
        author: typeof c.author === 'string' ? c.author : '',
        createdAt: typeof c.created_at === 'string' ? c.created_at : '',
        text,
        kind: classifyComment(text),
      }
    })
    .filter(c => c.text.length > 0)
    .reverse()

  const rawDeps = Array.isArray(item.dependents) ? (item.dependents as Array<Record<string, unknown>>) : []
  const childTasks = rawDeps
    .filter(d => (d.dependency_type === 'parent-child' || d.type === 'parent-child') && typeof d.id === 'string')
    .map(d => ({
      id: String(d.id),
      displayId: displayId(String(d.id), opts.prefix ?? null),
      title: typeof d.title === 'string' ? d.title : '',
      status: typeof d.status === 'string' ? d.status : 'open',
    }))

  return {
    ok: true,
    id,
    displayId: displayId(id, opts.prefix ?? null),
    title: typeof item.title === 'string' ? item.title : id,
    status: typeof item.status === 'string' ? item.status : 'open',
    priority: typeof item.priority === 'number' ? item.priority : 2,
    labels: Array.isArray(item.labels) ? (item.labels as string[]) : [],
    description: typeof item.description === 'string' ? item.description : '',
    design: typeof item.design === 'string' ? item.design : '',
    acceptance: typeof item.acceptance_criteria === 'string' ? item.acceptance_criteria : '',
    notes: typeof item.notes === 'string' ? item.notes : '',
    look: typeof meta.look === 'string' ? meta.look : null,
    view: typeof meta.view === 'string' ? meta.view : null,
    checkResult: typeof meta.check_result === 'string' ? meta.check_result : null,
    checkKind: typeof meta.check_kind === 'string' ? meta.check_kind : null,
    checkAt: typeof meta.check_at === 'string' ? meta.check_at : null,
    checkCommand: typeof meta.check_command === 'string' ? meta.check_command : null,
    checkNew: typeof meta.check_new === 'string' ? meta.check_new : null,
    checkOutput: typeof meta.check_output === 'string' ? meta.check_output : null,
    reviewActivity: item.status === 'in_review'
      ? readItemReviewActivity(opts.repoRoot, id, typeof meta.check_at === 'string' ? meta.check_at : null)
      : null,
    author: typeof meta.author === 'string' ? meta.author : null,
    branch: {
      ...branch,
      staleAgainstMain: branch.behindMainCount > 0,
      activeCommit,
    },
    stats: {
      fileCount: files.length,
      additions,
      deletions,
      commitCount: commits.length,
    },
    summary: {
      commitBullets: allBullets,
      reviewComments,
      childTasks,
    },
    commits,
    files,
  }
}

function tokenizeWords(line: string): string[] {
  return line.match(/[A-Za-z0-9_äöüÄÖÜß]+|\s+|[^\sA-Za-z0-9_äöüÄÖÜß]/g) ?? []
}

function mergeSegments(segs: DiffSegment[]): DiffSegment[] {
  const out: DiffSegment[] = []
  for (const s of segs) {
    if (!s.text) continue
    const prev = out[out.length - 1]
    if (prev && prev.changed === s.changed) prev.text += s.text
    else out.push({ ...s })
  }
  return out
}

export function computeInlineWordDiff(leftLine: string, rightLine: string): { leftSegs: DiffSegment[]; rightSegs: DiffSegment[] } {
  if (leftLine === rightLine) {
    return { leftSegs: [{ text: leftLine, changed: false }], rightSegs: [{ text: rightLine, changed: false }] }
  }
  const a = tokenizeWords(leftLine)
  const b = tokenizeWords(rightLine)
  if (a.length > 160 || b.length > 160) {
    // Fast common prefix/suffix fallback for very long lines
    let p = 0
    while (p < leftLine.length && p < rightLine.length && leftLine[p] === rightLine[p]) p++
    let s = 0
    while (s < leftLine.length - p && s < rightLine.length - p && leftLine[leftLine.length - 1 - s] === rightLine[rightLine.length - 1 - s]) s++
    return {
      leftSegs: mergeSegments([
        { text: leftLine.slice(0, p), changed: false },
        { text: leftLine.slice(p, leftLine.length - s), changed: true },
        { text: leftLine.slice(leftLine.length - s), changed: false },
      ]),
      rightSegs: mergeSegments([
        { text: rightLine.slice(0, p), changed: false },
        { text: rightLine.slice(p, rightLine.length - s), changed: true },
        { text: rightLine.slice(rightLine.length - s), changed: false },
      ]),
    }
  }

  // Trim matching prefix & suffix tokens before LCS
  let pre = 0
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++
  let suf = 0
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++

  const am = a.slice(pre, a.length - suf)
  const bm = b.slice(pre, b.length - suf)
  const m = am.length
  const n = bm.length

  const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1))
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i]![j] = am[i] === bm[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!)
    }
  }

  const leftSegs: DiffSegment[] = []
  const rightSegs: DiffSegment[] = []
  if (pre > 0) {
    const t = a.slice(0, pre).join('')
    leftSegs.push({ text: t, changed: false })
    rightSegs.push({ text: t, changed: false })
  }

  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (am[i] === bm[j]) {
      leftSegs.push({ text: am[i]!, changed: false })
      rightSegs.push({ text: bm[j]!, changed: false })
      i++
      j++
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      leftSegs.push({ text: am[i]!, changed: true })
      i++
    } else {
      rightSegs.push({ text: bm[j]!, changed: true })
      j++
    }
  }
  while (i < m) leftSegs.push({ text: am[i++]!, changed: true })
  while (j < n) rightSegs.push({ text: bm[j++]!, changed: true })

  if (suf > 0) {
    const t = a.slice(a.length - suf).join('')
    leftSegs.push({ text: t, changed: false })
    rightSegs.push({ text: t, changed: false })
  }

  return { leftSegs: mergeSegments(leftSegs), rightSegs: mergeSegments(rightSegs) }
}

export function parseUnifiedDiff(diffText: string): { rows: SideBySideRow[]; additions: number; deletions: number; hunkCount: number; binary: boolean } {
  const lines = diffText.split('\n')
  const rows: SideBySideRow[] = []
  let additions = 0
  let deletions = 0
  let hunkCount = 0
  let binary = false

  let leftLine = 0
  let rightLine = 0
  let delBuf: Array<{ num: number; text: string }> = []
  let addBuf: Array<{ num: number; text: string }> = []

  const flushBuffers = () => {
    const maxLen = Math.max(delBuf.length, addBuf.length)
    for (let k = 0; k < maxLen; k++) {
      const d = delBuf[k]
      const a = addBuf[k]
      if (d && a) {
        const { leftSegs, rightSegs } = computeInlineWordDiff(d.text, a.text)
        rows.push({
          kind: 'mod',
          leftNum: d.num,
          leftText: d.text,
          rightNum: a.num,
          rightText: a.text,
          leftSegs,
          rightSegs,
        })
      } else if (d) {
        rows.push({ kind: 'del', leftNum: d.num, leftText: d.text, rightNum: null, rightText: '' })
      } else if (a) {
        rows.push({ kind: 'add', leftNum: null, leftText: '', rightNum: a.num, rightText: a.text })
      }
    }
    delBuf = []
    addBuf = []
  }

  let inHunk = false
  for (const raw of lines) {
    if (raw.startsWith('Binary files ') || raw === 'GIT binary patch') {
      binary = true
      continue
    }
    const hm = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw)
    if (hm) {
      flushBuffers()
      inHunk = true
      leftLine = Number(hm[1])
      rightLine = Number(hm[2])
      hunkCount++
      rows.push({
        kind: 'hunk',
        hunkIdx: hunkCount,
        hunkHeader: raw,
      })
      continue
    }
    if (!inHunk) continue
    if (raw.startsWith('\\ No newline at end of file')) continue
    if (raw.startsWith('-')) {
      delBuf.push({ num: leftLine++, text: raw.slice(1) })
      deletions++
    } else if (raw.startsWith('+')) {
      addBuf.push({ num: rightLine++, text: raw.slice(1) })
      additions++
    } else if (raw.startsWith(' ')) {
      flushBuffers()
      const text = raw.slice(1)
      rows.push({ kind: 'ctx', leftNum: leftLine++, leftText: text, rightNum: rightLine++, rightText: text })
    }
  }
  flushBuffers()
  return { rows, additions, deletions, hunkCount, binary }
}

export async function fetchCrFileDiff(opts: {
  cwd: string
  repoRoot: string
  id: string
  filePath: string
  oldPath?: string | null
  commit?: string | null
  full?: boolean
  targetBranch?: string | null
}): Promise<CrFileDiffResult> {
  const id = opts.id.trim()
  const filePath = opts.filePath.trim()
  const oldPath = opts.oldPath?.trim() || undefined
  const language = detectLanguage(filePath)
  const emptyFail = (error: string): CrFileDiffResult => ({
    ok: false, error, id, path: filePath, oldPath, commit: opts.commit ?? null,
    full: opts.full === true, language, binary: false, truncated: false,
    additions: 0, deletions: 0, hunkCount: 0, rows: [],
  })

  if (!VALID_ID.test(id)) return emptyFail('Ungültige CR-ID')
  if (!filePath || filePath.startsWith('/') || filePath.includes('..') || filePath.includes('\0')) {
    return emptyFail('Ungültiger Dateipfad')
  }
  if (oldPath && (oldPath.startsWith('/') || oldPath.includes('..') || oldPath.includes('\0'))) {
    return emptyFail('Ungültiger alter Dateipfad')
  }

  const item = await readBoardShowItem(opts.cwd, id)
  const meta = (item.metadata && typeof item.metadata === 'object' ? item.metadata : {}) as Record<string, unknown>

  const branch = await resolveCrRange(opts.repoRoot, id, meta, opts.targetBranch?.trim() || 'main')
  if (!branch.hasBranch || !branch.headSha) {
    return emptyFail(`Kein Git-Branch cr/${id} gefunden`)
  }

  let leftRef = branch.baseSha || branch.baseRef
  let rightRef = branch.headSha
  let usedCommit: string | null = null

  if (opts.commit && VALID_SHA.test(opts.commit)) {
    const verify = await git(opts.repoRoot, ['rev-parse', '--verify', '--quiet', opts.commit])
    if (verify.code === 0 && verify.stdout.trim()) {
      usedCommit = verify.stdout.trim()
      const parent = await git(opts.repoRoot, ['rev-parse', '--verify', '--quiet', `${usedCommit}^`])
      leftRef = parent.code === 0 ? `${usedCommit}^` : '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
      rightRef = usedCommit
    }
  }

  const contextFlag = opts.full ? '-U99999' : '-U4'
  const pathSpecs = oldPath && oldPath !== filePath ? [oldPath, filePath] : [filePath]
  const diffRes = await git(opts.repoRoot, ['diff', '--no-color', '-M', contextFlag, leftRef, rightRef, '--', ...pathSpecs], 20_000)
  if (diffRes.code !== 0) {
    return emptyFail(diffRes.stderr.trim() || 'git diff fehlgeschlagen')
  }

  const MAX_BYTES = 750_000
  let truncated = false
  let diffText = diffRes.stdout
  if (diffText.length > MAX_BYTES) {
    diffText = diffText.slice(0, MAX_BYTES)
    truncated = true
  }

  const parsed = parseUnifiedDiff(diffText)
  // Compute real change blocks count when full=true (since -U99999 produces 1 big @@ hunk)
  let hunkCount = parsed.hunkCount
  if (opts.full) {
    let blocks = 0
    let inChange = false
    for (const r of parsed.rows) {
      const ch = r.kind === 'add' || r.kind === 'del' || r.kind === 'mod'
      if (ch && !inChange) {
        blocks++
        r.hunkIdx = blocks
      }
      inChange = ch
    }
    hunkCount = blocks
  }

  return {
    ok: true,
    id,
    path: filePath,
    oldPath,
    commit: usedCommit,
    full: opts.full === true,
    language,
    binary: parsed.binary,
    truncated,
    additions: parsed.additions,
    deletions: parsed.deletions,
    hunkCount,
    rows: parsed.rows,
  }
}
