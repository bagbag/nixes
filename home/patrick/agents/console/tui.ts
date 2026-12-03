import {
  canAcceptCr,
  canUpdateCr,
  consoleText,
  copyToClipboard,
  COUNT_GROUPS,
  countText,
  crCheckText,
  crDetailsText,
  crKind,
  crMarks,
  crPriorityText,
  crRows,
  crStageText,
  crSummaryText,
  crUnblocksText,
  displayId,
  fetchItemDetails,
  fetchSnapshot,
  fitText,
  isCrAccepting,
  isRoundOpen,
  openCrReview,
  pullsText,
  recommendationMark,
  RELEASE_COMMAND,
  roleText,
  roundWords,
  runNoun,
  sendToPty,
  skillPrefixForTool,
  staleHolds,
  staleSessions,
  START_COMMAND,
  suggestionText,
} from './data.ts'
import type { ConsoleSnapshot, ItemDetail } from './data.ts'

const ESC = '\x1b['
const RESET = `${ESC}0m`
const BOLD = `${ESC}1m`
const DIM = `${ESC}2m`
const INVERSE = `${ESC}7m`
const FG = {
  green: `${ESC}32m`,
  yellow: `${ESC}33m`,
  red: `${ESC}31m`,
  cyan: `${ESC}36m`,
  blue: `${ESC}34m`,
  magenta: `${ESC}35m`,
  lime: `${ESC}38;2;212;255;58m`,
  gray: `${ESC}90m`,
  white: `${ESC}97m`,
}
const BG_SEL = `${ESC}48;2;38;43;52m`

function stripAnsi(str: string): string {
  return str.replace(/\x1b\[[0-9;]*m/g, '')
}

function padVisible(str: string, width: number): string {
  const len = stripAnsi(str).length
  if (len >= width) return str
  return str + ' '.repeat(width - len)
}

function truncateLine(str: string, width: number): string {
  // Preserve ANSI while truncating visible length cleanly.
  let vis = 0
  let out = ''
  let i = 0
  while (i < str.length) {
    if (str[i] === '\x1b' && str[i + 1] === '[') {
      const end = str.indexOf('m', i)
      if (end !== -1) {
        out += str.slice(i, end + 1)
        i = end + 1
        continue
      }
    }
    if (vis >= Math.max(1, width - 1)) {
      out += '…' + RESET
      break
    }
    out += str[i]
    vis++
    i++
  }
  return out
}

type SelectableRow =
  | { kind: 'cr'; id: string; label: string }
  | { kind: 'item'; id: string; label: string }
  | { kind: 'question'; id: string; boardId: string | null; label: string }
  | { kind: 'proposal'; number: number; ids: string[]; idTitles: Record<string, string>; label: string }

function stateColor(state: string): string {
  switch (state) {
    case 'active': return FG.green
    case 'idle': return FG.yellow
    case 'stopped': return FG.red
    default: return FG.gray
  }
}

function qStatusColor(status: string): string {
  switch (status) {
    case 'answered': return FG.green
    case 'asked': return FG.lime
    case 'ready': return FG.cyan
    case 'held':
    case 'parked': return FG.yellow
    default: return FG.gray
  }
}

function crBarColor(kind: ReturnType<typeof crKind>): string {
  if (kind === 'code') return FG.cyan
  if (kind === 'result') return FG.blue
  return FG.green
}

function renderBanner(title: string, meta: string): string {
  return `${INVERSE}${BOLD} ${title} ${RESET} ${FG.gray}${meta}${RESET}`
}

export function renderFrame(
  snap: ConsoleSnapshot | null,
  state: {
    width: number
    height: number
    cursor: number
    expandedAll: boolean
    openedId: string | null
    openedDetail: ItemDetail | null
    loadingDetail: boolean
    refreshing: boolean
    toast: string | null
  },
): { lines: string[]; selectables: SelectableRow[] } {
  const w = Math.max(50, state.width)
  const lines: string[] = []
  const selectables: SelectableRow[] = []

  if (!snap) {
    lines.push(renderBanner('Board', 'loading…'))
    lines.push(`${FG.gray}Reading board console & protocol state…${RESET}`)
    return { lines, selectables }
  }

  const prefix = snap.board?.prefix ?? null
  const shown = (id: string) => displayId(id, prefix)
  const timeStr = new Date(snap.updatedAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  const ptyBadge = snap.targetPty
    ? `${FG.lime}● PTY pid:${snap.targetPty.pid}${RESET}`
    : `${FG.gray}○ copy-only (use agents wrap)${RESET}`
  const roleHeader = snap.role
    ? `${snap.role.role} ${snap.role.tool} ${snap.role.actor}`
    : 'no active role'
  const spin = state.refreshing ? ` ${FG.yellow}↻ refreshing…${RESET}` : ''

  lines.push(renderBanner('Board', `${roleHeader} · ${timeStr}`) + `  ${ptyBadge}${spin}`)

  if (snap.errors.length > 0) {
    for (const err of snap.errors) lines.push(`  ${FG.red}error: ${err}${RESET}`)
  }

  const board = snap.board
  if (!board) {
    lines.push(`  ${FG.gray}board data unavailable${RESET}`)
  } else if (board.isMissing) {
    lines.push(`  ${FG.gray}no .beads board in ${snap.cwd}${RESET}`)
  } else {
    // Counts
    if (board.counts) {
      for (const group of COUNT_GROUPS) {
        const label = group.key.padEnd(7)
        const parts = group.counts.map(([k, name]) => {
          const val = countText(board.counts?.[k])
          const num = board.counts?.[k]?.ready ?? 0
          const color = num > 0 && (k === 'toAccept' || k === 'toReview' || k === 'decided')
            ? FG.lime
            : num > 0 ? FG.white : FG.gray
          return `${FG.gray}${name}${RESET} ${color}${val}${RESET}`
        })
        lines.push(`  ${FG.gray}${label}${RESET} ${parts.join(` ${FG.gray}·${RESET} `)}`)
      }
    }

    if (board.sync) lines.push(`  ${FG.yellow}sync:${RESET} ${board.sync}`)
    if (board.queues) lines.push(`  ${FG.gray}queues:${RESET} ${board.queues}`)
    if (board.scratch) {
      const sLine = board.scratch.startsWith('scratch:') ? board.scratch : `scratch: ${board.scratch}`
      lines.push(`  ${FG.gray}${sLine}${RESET}`)
    }

    // Sessions table
    const stale = staleSessions(board)
    const liveSessions = board.sessions.filter(s => !stale.has(s.actor))
    if (liveSessions.length > 0) {
      lines.push('')
      lines.push(`  ${FG.gray}${BOLD}${'ROLE'.padEnd(7)} ${'TOOL'.padEnd(7)} ${'ACTOR'.padEnd(10)} ${'PULLS'.padEnd(7)} ${'HOLDS'.padEnd(6)} ${'WORKERS'.padEnd(9)} ${'STATE'.padEnd(8)} PTY${RESET}`)
      for (const s of liveSessions) {
        const isSel = snap.selectedSessionId === s.session
        const mark = isSel ? `${FG.lime}▸${RESET}` : ' '
        const roleCol = roleText(s.role).padEnd(7)
        const toolCol = (s.tool || '?').padEnd(7)
        const actorCol = s.actor.padEnd(10)
        const pullsCol = (pullsText(s.pulls) || '· · ·').padEnd(7)
        const holdsCol = String(s.holds).padEnd(6)
        const workersCol = (s.workers ? `${s.workers.active}/${s.workers.cap}` : '-').padEnd(9)
        const stCol = `${stateColor(s.state)}${(s.state || 'unknown').padEnd(8)}${RESET}`
        const ptyCol = snap.ptyBySession[s.session] ? `${FG.lime}●${RESET}` : `${FG.gray}·${RESET}`
        lines.push(`${mark} ${isSel ? BOLD : ''}${roleCol}${RESET} ${toolCol} ${FG.cyan}${actorCol}${RESET} ${pullsCol} ${holdsCol} ${workersCol} ${stCol} ${ptyCol}`)
      }
    }

    const sHolds = staleHolds(board, stale)
    if (sHolds.length > 0) {
      lines.push(`  ${FG.yellow}stale holds:${RESET} ${sHolds.map(h => `${shown(h.id)} (${h.actor})`).join(', ')}`)
    }

    // This session holds
    if (board.items.length > 0) {
      lines.push(`  ${BOLD}this session holds:${RESET}`)
      for (const item of board.items) {
        const idx = selectables.length
        selectables.push({ kind: 'item', id: item.id, label: item.title })
        const hl = idx === state.cursor ? BG_SEL : ''
        lines.push(`${hl}  ${FG.cyan}${shown(item.id).padEnd(10)}${RESET} ${FG.gray}${item.status.padEnd(10)}${RESET} ${item.title}${RESET}`)
        if (state.openedId === item.id) lines.push(...renderOpenedItem(state.openedDetail, state.loadingDetail))
      }
    }

    // Change Requests
    if (board.crs.length > 0 || board.queued > 0 || board.waitingOnYou > 0) {
      lines.push('')
      lines.push(renderBanner('Change Requests', crSummaryText(board)))
      const rows = crRows(board.crs)
      const cap = state.expandedAll ? rows.length : Math.min(rows.length, 6)
      for (const { cr, branch, rail } of rows.slice(0, cap)) {
        const idx = selectables.length
        selectables.push({ kind: 'cr', id: cr.id, label: cr.title })
        const hl = idx === state.cursor ? BG_SEL : ''
        const bar = `${crBarColor(crKind(cr))}▌${RESET}`
        const stage = crStageText(cr)
        const check = crCheckText(cr)
        const unblocks = crUnblocksText(cr)
        const marks = crMarks(cr, prefix)
        const metaParts = [
          isCrAccepting(cr) ? `${FG.lime}${stage}${RESET}` : `${FG.yellow}${stage}${RESET}`,
          `${FG.gray}${crPriorityText(cr)}${RESET}`,
          unblocks ? `${FG.cyan}${unblocks}${RESET}` : null,
          cr.milestone ? `${FG.magenta}${cr.milestone}${RESET}` : null,
          check ? (check.includes('fail') || check.includes('conflict') ? `${FG.red}${check}${RESET}` : `${FG.green}${check}${RESET}`) : null,
          cr.holder ? `${FG.gray}held:${cr.holder}${RESET}` : null,
          ...marks.map(m => m.isProblem ? `${FG.red}${m.text}${RESET}` : `${FG.yellow}${m.text}${RESET}`),
        ].filter(Boolean)
        lines.push(`${hl}${FG.gray}${branch}${RESET}${bar} ${BOLD}${cr.title}${RESET}`)
        lines.push(`${hl}${FG.gray}${rail}  ${shown(cr.id)}${RESET}  ${metaParts.join(` ${FG.gray}·${RESET} `)}${RESET}`)
        if (state.openedId === cr.id) {
          const det = crDetailsText(cr, prefix)
          if (det) lines.push(`    ${FG.gray}${det}${RESET}`)
          lines.push(...renderOpenedItem(state.openedDetail, state.loadingDetail))
        }
      }
      if (rows.length > cap) {
        lines.push(`  ${FG.gray}+${rows.length - cap} more CRs (press f to expand)${RESET}`)
      }
    }

    // For you (compact unless expanded)
    if (board.forYou.length > 0) {
      lines.push('')
      const cap = state.expandedAll ? board.forYou.length : Math.min(board.forYou.length, 4)
      lines.push(renderBanner('For You', `${board.forYou.length} waiting`))
      for (const item of board.forYou.slice(0, cap)) {
        const idx = selectables.length
        selectables.push({ kind: 'item', id: item.id, label: item.title })
        const hl = idx === state.cursor ? BG_SEL : ''
        lines.push(`${hl}  ${FG.gray}${shown(item.id).padEnd(10)} ${item.type.padEnd(6)}${RESET} ${item.title}${RESET}`)
        if (state.openedId === item.id) lines.push(...renderOpenedItem(state.openedDetail, state.loadingDetail))
      }
      if (board.forYou.length > cap) {
        lines.push(`  ${FG.gray}+${board.forYou.length - cap} more gates/items (press f to expand)${RESET}`)
      }
    }
  }

  // Round / Proposals section
  if (snap.isRoundRole) {
    lines.push('')
    const round = snap.round
    if (snap.roundError) {
      lines.push(renderBanner('Round', 'error'))
      lines.push(`  ${FG.red}${snap.roundError}${RESET}`)
    } else if (round && isRoundOpen(round)) {
      lines.push(renderBanner(`${runNoun(round)} ${round.round ?? ''}`, `${round.title ?? ''} · ${roundWords(round)}`))
      if (round.summary) lines.push(`  ${FG.gray}${round.summary}${RESET}`)
      if (round.batch) lines.push(`  ${FG.yellow}● waiting on your answer (batch ${round.batch.marker})${RESET}`)
      for (const rec of round.records) {
        lines.push(`  ${FG.cyan}${rec.state.padEnd(9)}${RESET} ${FG.gray}${shown(rec.id).padEnd(12)}${RESET} ${rec.title}`)
      }
      const qCap = state.expandedAll ? round.questions.length : Math.min(round.questions.length, 10)
      for (const q of round.questions.slice(0, qCap)) {
        const idx = selectables.length
        selectables.push({ kind: 'question', id: q.id, boardId: q.board, label: q.title })
        const hl = idx === state.cursor ? BG_SEL : ''
        const mark = recommendationMark(q)
        const markStr = mark ? ` ${FG.gray}[${mark.text}]${RESET}` : ''
        lines.push(`${hl}  ${qStatusColor(q.status)}${q.status.padEnd(8)}${RESET} ${FG.gray}${q.id.padEnd(5)}${RESET} ${q.title}${markStr}${RESET}`)
        if (q.board && state.openedId === q.board) {
          lines.push(...renderOpenedItem(state.openedDetail, state.loadingDetail))
        }
      }
      if (round.log.length > 0) {
        lines.push(`  ${FG.gray}recent log:${RESET}`)
        for (const entry of round.log.slice(-4)) {
          lines.push(`    ${FG.gray}${entry.at}${RESET} ${entry.text}`)
        }
      }
    } else {
      lines.push(renderBanner('Next Rounds', snap.suggestions.length > 0 ? 'press 1–3 to start' : 'no proposal stored'))
      if (round?.stopped) {
        lines.push(`  ${FG.yellow}Release ${round.stopped.run} stopped:${RESET} ${round.stopped.reason}`)
      }
      for (const s of snap.suggestions) {
        if (s.kind === 'round') {
          const idx = selectables.length
          selectables.push({ kind: 'proposal', number: s.number, ids: s.ids, idTitles: s.idTitles, label: s.title })
          const hl = idx === state.cursor ? BG_SEL : ''
          const badge = s.isRecommended ? `${FG.lime}[${s.number}] ★${RESET}` : `${FG.cyan}[${s.number}]${RESET}`
          lines.push(`${hl}  ${badge} ${BOLD}${suggestionText(s)}${RESET}`)
          if (s.summary) lines.push(`${hl}      ${FG.gray}${s.summary}${RESET}`)
          if (state.openedId === `proposal-${s.number}`) {
            if (s.why) lines.push(`      ${FG.cyan}why:${RESET} ${s.why}`)
            for (const qid of s.ids) {
              lines.push(`      ${FG.gray}• ${shown(qid)}:${RESET} ${s.idTitles[qid] ?? ''}`)
            }
          }
        } else if (s.kind === 'release') {
          lines.push(`  ${FG.lime}[R] Release Round${RESET} · ${s.count} decided records`)
        }
      }
    }
  }

  // Footer help + toast
  lines.push('')
  if (state.toast) {
    lines.push(`  ${FG.lime}▸ ${state.toast}${RESET}`)
  }
  const keyHints = `${FG.gray}keys: ${FG.white}↑↓${FG.gray} select · ${FG.white}Enter${FG.gray} details · ${FG.white}1-3${FG.gray} start · ${FG.white}R${FG.gray} release · ${FG.white}B${FG.gray} step-back · ${FG.white}G${FG.gray} ground · ${FG.white}C${FG.gray} compact · ${FG.white}o${FG.gray} open CR · ${FG.white}s${FG.gray} session · ${FG.white}f${FG.gray} expand · ${FG.white}r${FG.gray} refresh · ${FG.white}q${FG.gray} quit${RESET}`
  lines.push(keyHints)

  return {
    lines: lines.map(line => truncateLine(line, w)),
    selectables,
  }
}

function renderOpenedItem(detail: ItemDetail | null, loading: boolean): string[] {
  if (loading) return [`    ${FG.gray}loading item details…${RESET}`]
  if (!detail) return []
  const out: string[] = []
  if (detail.error && !detail.slot) {
    out.push(`    ${FG.red}${detail.error}${RESET}`)
    return out
  }
  if (detail.slot) {
    for (const line of detail.slot.lines) out.push(`    ${FG.white}${line}${RESET}`)
    if (detail.slot.facts) out.push(`    ${FG.gray}${detail.slot.facts}${RESET}`)
    if (detail.slot.linked) out.push(`    ${FG.cyan}${detail.slot.linked}${RESET}`)
  } else if (detail.plain) {
    for (const line of detail.plain.split('\n').slice(0, 6)) out.push(`    ${FG.gray}${line}${RESET}`)
  }
  return out
}

export async function runPlainOnce(opts: { cwd: string; preferredSession?: string | null }): Promise<number> {
  const snap = await fetchSnapshot(opts)
  if (snap.role && snap.board) {
    console.log(consoleText(snap.role, snap.board, snap.round, snap.isRoundRole, snap.suggestions))
  } else {
    const { lines } = renderFrame(snap, {
      width: process.stdout.columns || 100,
      height: process.stdout.rows || 40,
      cursor: -1,
      expandedAll: false,
      openedId: null,
      openedDetail: null,
      loadingDetail: false,
      refreshing: false,
      toast: null,
    })
    console.log(lines.join('\n'))
  }
  return 0
}

export async function runTui(opts: {
  cwd: string
  preferredSession?: string | null
  intervalSec: number
  once?: boolean
}): Promise<number> {
  if (opts.once) {
    const snap = await fetchSnapshot(opts)
    const { lines } = renderFrame(snap, {
      width: process.stdout.columns || 110,
      height: process.stdout.rows || 40,
      cursor: -1,
      expandedAll: false,
      openedId: null,
      openedDetail: null,
      loadingDetail: false,
      refreshing: false,
      toast: null,
    })
    console.log(lines.join('\n'))
    return 0
  }

  let snap: ConsoleSnapshot | null = null
  let preferredSession: string | null = opts.preferredSession ?? null
  let cursor = 0
  let expandedAll = false
  let openedId: string | null = null
  let openedDetail: ItemDetail | null = null
  let loadingDetail = false
  let refreshing = false
  let toast: string | null = null
  let selectables: SelectableRow[] = []
  let closed = false

  const draw = () => {
    if (closed) return
    const width = process.stdout.columns || 100
    const height = process.stdout.rows || 40
    const rendered = renderFrame(snap, {
      width,
      height,
      cursor,
      expandedAll,
      openedId,
      openedDetail,
      loadingDetail,
      refreshing,
      toast,
    })
    selectables = rendered.selectables
    if (selectables.length === 0) cursor = 0
    else if (cursor >= selectables.length) cursor = selectables.length - 1
    const clipped = rendered.lines.slice(0, Math.max(5, height - 1))
    process.stdout.write(`${ESC}H${ESC}2J${clipped.join('\n')}`)
  }

  const setToast = (msg: string) => {
    toast = msg
    draw()
  }

  const refresh = async () => {
    if (refreshing || closed) return
    refreshing = true
    draw()
    try {
      snap = await fetchSnapshot({ cwd: opts.cwd, preferredSession })
    } catch (err) {
      setToast(`Refresh failed: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      refreshing = false
      draw()
    }
  }

  const dispatchCommand = async (cmd: string) => {
    if (snap?.targetPty) {
      const res = await sendToPty(snap.targetPty.socket, cmd, true)
      if (res.ok) {
        setToast(`Sent "${cmd}" to ${snap.targetPty.name || snap.targetPty.tool || 'pty'} (pid ${snap.targetPty.pid})`)
        return
      }
      setToast(`PTY send failed (${res.error}); copying instead…`)
    }
    const copied = await copyToClipboard(cmd)
    if (copied.ok) setToast(`Copied "${cmd}" (start sessions via agents wrap <tool> for direct send)`)
    else setToast(`Command: ${cmd}`)
  }

  const cleanup = () => {
    if (closed) return
    closed = true
    clearInterval(timer)
    if (process.stdin.isTTY) {
      try { process.stdin.setRawMode(false) } catch {}
    }
    process.stdout.write(`${ESC}?25h${ESC}?1049l`)
  }

  // Enter alternate screen & hide cursor
  process.stdout.write(`${ESC}?1049h${ESC}?25l`)
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true)
    process.stdin.resume()
  }
  process.stdout.on('resize', draw)

  const timer = setInterval(() => { void refresh() }, Math.max(5, opts.intervalSec) * 1000)

  const exitPromise = new Promise<number>(resolveExit => {
    const quit = (code = 0) => {
      cleanup()
      resolveExit(code)
    }
    process.on('SIGINT', () => quit(0))
    process.on('SIGTERM', () => quit(0))

    process.stdin.on('data', async (buf: Buffer) => {
      const key = buf.toString('utf8')
      if (key === 'q' || key === '\x03') {
        quit(0)
        return
      }
      if (key === 'r') {
        void refresh()
        return
      }
      if (key === 'f') {
        expandedAll = !expandedAll
        draw()
        return
      }
      if (key === 'j' || key === '\x1b[B') {
        if (selectables.length > 0) cursor = (cursor + 1) % selectables.length
        draw()
        return
      }
      if (key === 'k' || key === '\x1b[A') {
        if (selectables.length > 0) cursor = (cursor - 1 + selectables.length) % selectables.length
        draw()
        return
      }
      if (key === '\r' || key === '\n') {
        const row = selectables[cursor]
        if (!row) return
        if (row.kind === 'proposal') {
          const id = `proposal-${row.number}`
          openedId = openedId === id ? null : id
          openedDetail = null
          draw()
          return
        }
        const targetId = row.kind === 'question' ? row.boardId : row.id
        if (!targetId) {
          setToast(`Question ${row.id} has no board item id`)
          return
        }
        if (openedId === targetId) {
          openedId = null
          openedDetail = null
          draw()
          return
        }
        openedId = targetId
        openedDetail = null
        loadingDetail = true
        draw()
        openedDetail = await fetchItemDetails(opts.cwd, targetId, snap?.selectedSessionId ?? null)
        loadingDetail = false
        draw()
        return
      }
      if (key === '1' || key === '2' || key === '3') {
        const pfx = skillPrefixForTool(snap?.role?.tool)
        await dispatchCommand(`${pfx}${START_COMMAND} ${key}`)
        return
      }
      if (key === 'R') {
        const pfx = skillPrefixForTool(snap?.role?.tool)
        await dispatchCommand(`${pfx}${RELEASE_COMMAND}`)
        return
      }
      if (key === 'C') {
        await dispatchCommand('/compact')
        return
      }
      if (key === 'B') {
        const pfx = skillPrefixForTool(snap?.role?.tool)
        await dispatchCommand(`${pfx}step-back`)
        return
      }
      if (key === 'G') {
        const pfx = skillPrefixForTool(snap?.role?.tool)
        await dispatchCommand(`${pfx}ground`)
        return
      }
      if (key === 'o') {
        const row = selectables[cursor]
        if (!row || row.kind !== 'cr') {
          setToast('Select a CR row first to open its review worktree')
          return
        }
        setToast(`Opening ${row.id}…`)
        const res = await openCrReview(opts.cwd, row.id, snap?.selectedSessionId ?? null)
        if (res.ok && res.path) {
          await copyToClipboard(res.path)
          setToast(`Opened ${row.id}: ${res.path} (path copied)`)
        } else {
          setToast(`Open failed: ${res.error ?? 'unknown error'}`)
        }
        return
      }
      if (key === 's') {
        const live = snap?.board?.sessions.filter(s => s.state !== 'gone') ?? []
        if (live.length <= 1) {
          setToast('Only one live session on this board')
          return
        }
        const curIdx = live.findIndex(s => s.session === snap?.selectedSessionId)
        const next = live[(curIdx + 1) % live.length]!
        preferredSession = next.session
        setToast(`Switched session → ${next.role} ${next.tool} ${next.actor}`)
        void refresh()
        return
      }
    })
  })

  draw()
  void refresh()
  return exitPromise
}
