import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, unlinkSync, watch, writeFileSync } from 'node:fs'
import type { FSWatcher } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  acceptText,
  assignBoardItem,
  canAcceptCr,
  canUpdateCr,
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
  enqueueRefreshCr,
  ensureScratchItemsRoot,
  fetchItemDetails,
  fetchSnapshot,
  discoverPtys,
  getWatchPaths,
  getWorkingQueueSnapshot,
  invalidateFullBoardCoalescing,
  isCrAccepting,
  isRoundOpen,
  maybeRecordReviewDispatch,
  openCrReview,
  pullsText,
  recommendationMark,
  RELEASE_COMMAND,
  requestReviewText,
  resolveItemScratchDir,
  resolveRepoRoot,
  returnText,
  reviewEditsRef,
  roleText,
  roundWords,
  runNoun,
  sendToPty,
  setWorkingQueueListener,
  skillPrefixForTool,
  staleHolds,
  staleSessions,
  START_COMMAND,
  suggestionText,
  triggerBoardSync,
  updateText,
} from './data.ts'
import type { ConsoleSnapshot } from './data.ts'
import {
  approveConsolidationRun,
  consolidationRootDir,
  exportBoardJsonl,
  listConsolidationRuns,
  previewConsolidation,
  readConsolidationRun,
  stageConsolidationForLead,
  switchToSharedBoard,
  updateConsolidationDecisions,
} from './consolidate.ts'
import type { ConsolidatePreviewResult, ConsolidationAction } from './consolidate.ts'
import { fetchDecisionsSnapshot, readSourceSnippet } from './decisions.ts'
import { fetchCrFileDiff, fetchCrReviewOverview } from './cr-review.ts'
import { fetchKanbanSnapshot } from './kanban.ts'
import { getTranslationStatus, translateBatch } from './translate.ts'
import { loadWorkflows, saveWorkflows } from './workflows.ts'
import type { TargetLang } from './translate.ts'

export function enrichSnapshot(snap: ConsoleSnapshot) {
  const prefix = snap.board?.prefix ?? null
  const shown = (id: string) => displayId(id, prefix)
  const skillPrefix = skillPrefixForTool(snap.role?.tool)
  const board = snap.board
  const stale = board ? staleSessions(board) : new Set<string>()
  const counts = board?.counts
    ? COUNT_GROUPS.map(g => ({
      group: g.key,
      items: g.counts.map(([key, label]) => ({
        key,
        label,
        ready: board.counts?.[key]?.ready ?? 0,
        held: board.counts?.[key]?.held ?? 0,
        waiting: board.counts?.[key]?.waiting ?? 0,
        text: countText(board.counts?.[key]),
      })),
    }))
    : []

  const sessions = (board?.sessions ?? [])
    .filter(s => !stale.has(s.actor))
    .map(s => ({
      ...s,
      roleShort: roleText(s.role),
      pullsShort: pullsText(s.pulls) || '· · ·',
      pty: snap.ptyBySession[s.session] ?? null,
      selected: s.session === snap.selectedSessionId,
    }))

  const crs = board
    ? crRows(board.crs).map(({ cr, depth, branch }) => ({
      ...cr,
      displayId: shown(cr.id),
      depth,
      branch,
      kind: crKind(cr),
      stageText: crStageText(cr),
      priorityText: crPriorityText(cr),
      unblocksText: crUnblocksText(cr),
      checkText: crCheckText(cr),
      detailsText: crDetailsText(cr, prefix),
      marks: crMarks(cr, prefix),
      accepting: isCrAccepting(cr),
      canAccept: canAcceptCr(cr),
      canUpdate: canUpdateCr(cr, snap.isRoundRole, sessions.find(s => s.selected)?.pulls ?? []),
      commands: {
        accept: acceptText(cr, cr.tip, cr.baseTip, reviewEditsRef(cr)),
        return: returnText(cr, reviewEditsRef(cr)),
        review: requestReviewText(cr),
        update: updateText(cr),
      },
    }))
    : []

  const forYou = (board?.forYou ?? []).map(item => ({
    ...item,
    displayId: shown(item.id),
  }))

  const heldItems = (board?.items ?? []).map(item => ({
    ...item,
    displayId: shown(item.id),
  }))

  const staleHoldList = board ? staleHolds(board, stale).map(h => ({ ...h, displayId: shown(h.id) })) : []

  const crById = new Map(crs.map(c => [c.id, c]))
  const sessionByActor = new Map(sessions.map(s => [s.actor, s]))
  const allHeld = (board?.held ?? []).map(h => {
    const [sessionActor, workerId] = String(h.holder || '').split('/')
    const sess = sessionByActor.get(sessionActor ?? '') ?? null
    const cr = crById.get(h.id) ?? null
    const workKind = h.status === 'in_review' ? 'review'
      : h.status === 'passed' ? 'refresh'
      : sess?.role === 'lead' ? 'plan' : 'implement'
    const workKindLabel = workKind === 'review' ? 'Review'
      : workKind === 'refresh' ? 'Refresh'
      : workKind === 'plan' ? 'Planung' : 'Implementierung'
    return {
      id: h.id,
      displayId: shown(h.id),
      title: cr?.title ?? '',
      status: h.status,
      holder: h.holder,
      actor: sessionActor || h.holder,
      workerId: workerId || null,
      executorMode: workerId ? 'worker' : 'agent',
      executorLabel: workerId ? 'Worker' : 'Agent',
      tool: sess?.tool || '?',
      role: sess?.roleShort || sess?.role || '',
      sessionState: sess?.state || (h.mark || 'active'),
      mark: h.mark || null,
      workKind,
      workKindLabel,
    }
  })

  const round = snap.round
  const roundView = round && isRoundOpen(round)
    ? {
      open: true as const,
      noun: runNoun(round),
      round: round.round,
      title: round.title,
      summary: round.summary,
      words: roundWords(round),
      waitingOnAnswer: round.batch !== null,
      batchMarker: round.batch?.marker ?? null,
      records: round.records.map(r => ({ ...r, displayId: shown(r.id) })),
      questions: round.questions.map(q => ({
        ...q,
        displayBoard: q.board ? shown(q.board) : null,
        mark: recommendationMark(q),
      })),
      log: round.log.slice(-12),
    }
    : {
      open: false as const,
      stopped: round?.stopped ?? null,
      suggestions: snap.suggestions.map(s => (
        s.kind === 'round'
          ? {
            ...s,
            headline: suggestionText(s),
            command: `${skillPrefix}${START_COMMAND} ${s.number}`,
            leads: s.ids.map(id => ({ id, displayId: shown(id), title: s.idTitles[id] ?? '' })),
          }
          : s.kind === 'release'
            ? { ...s, command: `${skillPrefix}${RELEASE_COMMAND}` }
            : { ...s, command: '/compact' }
      )),
    }

  return {
    cwd: snap.cwd,
    repoRoot: snap.repoRoot,
    updatedAt: snap.updatedAt,
    selectedSessionId: snap.selectedSessionId,
    role: snap.role,
    skillPrefix,
    isRoundRole: snap.isRoundRole,
    targetPty: snap.targetPty,
    allPtys: snap.allPtys,
    syncStatus: snap.syncStatus,
    workingQueue: snap.workingQueue,
    errors: snap.errors,
    roundError: snap.roundError,
    board: board
      ? {
        isMissing: board.isMissing,
        prefix: board.prefix,
        sync: board.sync,
        queues: board.queues,
        scratch: board.scratch,
        crSummary: crSummaryText(board),
        counts,
        sessions,
        staleHolds: staleHoldList,
        heldItems,
        allHeld,
        crs,
        forYou,
      }
      : null,
    round: roundView,
  }
}

const HTML = `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Agents Console</title>
<style>
  :root {
    --bg: #0c0e12;
    --panel: #141820;
    --panel-alt: #191e28;
    --border: #262d3b;
    --text: #e6ebf5;
    --muted: #8a95ab;
    --lime: #d4ff3a;
    --cyan: #38bdf8;
    --blue: #60a5fa;
    --green: #4ade80;
    --yellow: #fbbf24;
    --amber: #fbbf24;
    --warn: #fbbf24;
    --red: #f87171;
    --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--text);
    font-family: var(--sans);
    font-size: 13px;
    line-height: 1.45;
  }
  .topbar {
    position: sticky; top: 0; z-index: 10;
    display: flex; flex-wrap: wrap; align-items: center; gap: 10px;
    padding: 10px 16px;
    background: rgba(12, 14, 18, 0.92);
    backdrop-filter: blur(8px);
    border-bottom: 1px solid var(--border);
  }
  .brand { font-weight: 700; letter-spacing: 0.02em; display: flex; align-items: center; gap: 8px; }
  .dot { width: 9px; height: 9px; border-radius: 999px; display: inline-block; }
  .dot.ok { background: var(--lime); box-shadow: 0 0 8px rgba(212,255,58,0.6); }
  .dot.off { background: var(--muted); }
  .pill {
    display: inline-flex; align-items: center; gap: 6px;
    padding: 3px 9px; border-radius: 999px;
    border: 1px solid var(--border); background: var(--panel);
    font-size: 12px; color: var(--muted);
  }
  .pill.linked { border-color: rgba(212,255,58,0.45); color: var(--lime); }
  .spacer { flex: 1; }
  select, input[type=text] {
    background: var(--panel); color: var(--text);
    border: 1px solid var(--border); border-radius: 6px;
    padding: 5px 8px; font-size: 12px; font-family: var(--sans);
  }
  button {
    cursor: pointer; border-radius: 6px; font-size: 12px; font-weight: 600;
    padding: 5px 10px; border: 1px solid var(--border);
    background: var(--panel-alt); color: var(--text);
    transition: border-color 0.15s, background 0.15s, transform 0.05s;
  }
  button:hover { border-color: #46536b; background: #222938; }
  button:active { transform: translateY(1px); }
  button.primary {
    background: var(--lime); color: #0c0e12; border-color: var(--lime);
  }
  button.primary:hover { background: #e2ff72; border-color: #e2ff72; }
  button.warn { border-color: rgba(251,191,36,0.45); color: var(--yellow); }
  button.sm { padding: 3px 8px; font-size: 11px; }
  button.err { border-color: rgba(248,113,113,0.45); color: var(--red); }
  button.err:hover { border-color: var(--red); background: rgba(248,113,113,0.12); }
  button:disabled { opacity: 0.5; cursor: wait; }

  .wrap { max-width: 1440px; margin: 0 auto; padding: 14px 16px 40px; display: grid; gap: 14px; }
  .grid-2 { display: grid; grid-template-columns: 1.1fr 0.9fr; gap: 14px; }
  @media (max-width: 980px) { .grid-2 { grid-template-columns: 1fr; } }

  .card {
    background: var(--panel); border: 1px solid var(--border);
    border-radius: 10px; padding: 12px 14px;
  }
  .card-head {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    margin-bottom: 10px; padding-bottom: 8px; border-bottom: 1px solid var(--border);
  }
  .card-title { font-weight: 700; font-size: 13px; letter-spacing: 0.02em; text-transform: uppercase; color: #cbd5e1; }
  .card-meta { color: var(--muted); font-size: 12px; }

  .count-row { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 8px; }
  .count-group-label {
    width: 64px; font-size: 11px; text-transform: uppercase; color: var(--muted);
    display: flex; align-items: center; font-weight: 600;
  }
  .stat {
    background: var(--panel-alt); border: 1px solid var(--border);
    border-radius: 8px; padding: 5px 10px; min-width: 92px;
  }
  .stat .k { font-size: 11px; color: var(--muted); }
  .stat .v { font-family: var(--mono); font-size: 14px; font-weight: 700; font-variant-numeric: tabular-nums; }
  .stat.hi { border-color: rgba(212,255,58,0.4); }
  .stat.hi .v { color: var(--lime); }

  table { width: 100%; border-collapse: collapse; font-family: var(--mono); font-size: 12px; }
  th { text-align: left; color: var(--muted); font-weight: 600; padding: 4px 6px; border-bottom: 1px solid var(--border); font-size: 11px; }
  td { padding: 5px 6px; border-bottom: 1px solid rgba(38,45,59,0.5); }
  tr.selected td { background: rgba(212,255,58,0.06); }
  .st-active { color: var(--green); }
  .st-idle { color: var(--yellow); }
  .st-stopped { color: var(--red); }
  .st-gone { color: var(--muted); }

  .cr-row {
    display: flex; flex-direction: column; gap: 4px;
    padding: 8px 10px; border-radius: 8px; margin-bottom: 6px;
    background: var(--panel-alt); border: 1px solid var(--border);
    border-left-width: 4px;
  }
  .cr-row.kind-code { border-left-color: var(--cyan); }
  .cr-row.kind-result { border-left-color: var(--blue); }
  .cr-row.kind-in-work { border-left-color: var(--green); }
  .cr-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .cr-title { font-weight: 600; flex: 1; min-width: 180px; cursor: pointer; }
  .cr-title:hover { color: var(--lime); }
  .cr-meta { display: flex; flex-wrap: wrap; gap: 6px; font-size: 11.5px; color: var(--muted); font-family: var(--mono); }
  .badge { padding: 1px 6px; border-radius: 4px; background: rgba(255,255,255,0.05); font-family: var(--mono); font-size: 11px; }
  .badge.ok { color: var(--green); background: rgba(74,222,128,0.1); }
  .badge.warn { color: var(--yellow); background: rgba(251,191,36,0.12); }
  .badge.err { color: var(--red); background: rgba(248,113,113,0.12); }
  .badge.lime { color: var(--lime); background: rgba(212,255,58,0.12); }
  .badge.cyan { color: var(--cyan); background: rgba(56,189,248,0.12); }

  .proposal {
    padding: 10px 12px; border-radius: 8px; margin-bottom: 8px;
    background: var(--panel-alt); border: 1px solid var(--border);
  }
  .proposal.rec { border-color: rgba(212,255,58,0.45); }
  .proposal-top { display: flex; align-items: flex-start; gap: 10px; }
  .proposal-title { font-weight: 600; flex: 1; }
  .proposal-summary { color: var(--muted); margin-top: 4px; font-size: 12px; }
  .proposal-why { color: #9ec5fe; margin-top: 4px; font-size: 11.5px; }
  .leads { margin-top: 6px; padding-left: 12px; border-left: 2px solid var(--border); font-size: 12px; color: var(--muted); }

  .item-row {
    display: flex; align-items: center; gap: 8px; padding: 5px 6px;
    border-bottom: 1px solid rgba(38,45,59,0.5); cursor: pointer;
  }
  .item-row:hover { background: rgba(255,255,255,0.03); }
  .id-tag { font-family: var(--mono); color: var(--cyan); font-size: 11.5px; white-space: nowrap; }

  .detail-box {
    margin-top: 6px; padding: 8px 10px; border-radius: 6px;
    background: #0d1016; border: 1px solid var(--border);
    font-family: var(--mono); font-size: 11.5px; white-space: pre-wrap; color: #cbd5e1;
  }

  .actions-bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .quick-send { display: flex; gap: 6px; flex: 1; min-width: 240px; }
  .quick-send input { flex: 1; font-family: var(--mono); }

  .toast {
    position: fixed; bottom: 68px; right: 18px; z-index: 95;
    max-width: 520px; padding: 10px 14px; border-radius: 8px;
    background: #1b2230; border: 1px solid var(--lime); color: var(--text);
    box-shadow: 0 10px 32px rgba(0,0,0,0.55); font-size: 12.5px;
    display: none;
  }
  .toast.show { display: block; }
  .muted { color: var(--muted); }
  .err-banner { background: rgba(248,113,113,0.12); border: 1px solid rgba(248,113,113,0.4); color: var(--red); padding: 8px 12px; border-radius: 8px; }

  /* Topbar navigation tabs */
  .nav-tabs {
    display: inline-flex; gap: 2px; padding: 2px;
    background: var(--panel); border: 1px solid var(--border); border-radius: 8px;
  }
  .nav-tab {
    border: none; background: transparent; color: var(--muted);
    padding: 5px 12px; border-radius: 6px; font-size: 12.5px; font-weight: 600;
    display: inline-flex; align-items: center; gap: 6px;
  }
  .nav-tab:hover { color: var(--text); background: rgba(255,255,255,0.04); }
  .nav-tab.active { background: var(--lime); color: #0c0e12; }
  .nav-tab .tab-pill {
    font-family: var(--mono); font-size: 10.5px; padding: 0 5px; border-radius: 999px;
    background: rgba(255,255,255,0.12);
  }
  .nav-tab.active .tab-pill { background: rgba(12,14,18,0.18); color: #0c0e12; }

  /* Board view (Kanban) */
  .board-wrap { max-width: 100%; padding: 14px 16px 40px; display: grid; gap: 12px; }
  .filter-bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .board-top-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px; }
  .ms-bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .ms-chip {
    display: inline-flex; align-items: center; gap: 8px;
    padding: 6px 10px; border-radius: 8px; cursor: pointer;
    background: var(--panel-alt); border: 1px solid var(--border); color: var(--text);
    font-size: 12px; font-weight: 600;
  }
  .ms-chip:hover { border-color: #46536b; }
  .ms-chip.active { border-color: var(--lime); background: rgba(212,255,58,0.09); color: var(--lime); }
  .ms-prog { width: 54px; height: 5px; border-radius: 999px; background: rgba(255,255,255,0.08); overflow: hidden; }
  .ms-prog > i { display: block; height: 100%; background: var(--lime); }

  .kanban {
    display: grid; grid-auto-flow: column; grid-auto-columns: minmax(280px, 1fr);
    gap: 12px; overflow-x: auto; align-items: start; padding-bottom: 8px;
  }
  .k-col {
    background: var(--panel); border: 1px solid var(--border); border-radius: 10px;
    display: flex; flex-direction: column; max-height: calc(100vh - 210px); min-height: 220px;
  }
  .k-col-head {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 10px 12px; border-bottom: 1px solid var(--border);
    position: sticky; top: 0; background: var(--panel); border-radius: 10px 10px 0 0; z-index: 2;
  }
  .k-col-title { font-weight: 700; font-size: 12px; text-transform: uppercase; letter-spacing: 0.03em; display: flex; align-items: center; gap: 7px; }
  .k-dot { width: 8px; height: 8px; border-radius: 999px; display: inline-block; }
  .k-col-body { padding: 8px; display: grid; gap: 8px; overflow-y: auto; align-content: start; }

  .k-card {
    background: var(--panel-alt); border: 1px solid var(--border); border-radius: 8px;
    padding: 9px 10px; display: grid; gap: 6px; cursor: pointer;
    transition: border-color 0.14s, opacity 0.14s, box-shadow 0.14s;
  }
  .k-card:hover { border-color: #46536b; }
  .k-card.hl-dim { opacity: 0.35; }
  .k-card.hl-selected { border-color: var(--lime); box-shadow: 0 0 0 1px rgba(212,255,58,0.45); opacity: 1; }
  .k-card.hl-blocker { border-color: var(--red); box-shadow: 0 0 0 1px rgba(248,113,113,0.45); opacity: 1; }
  .k-card.hl-unblocks { border-color: var(--cyan); box-shadow: 0 0 0 1px rgba(56,189,248,0.45); opacity: 1; }
  .k-card.hl-conflict { border-color: var(--yellow); box-shadow: 0 0 0 1px rgba(251,191,36,0.65); opacity: 1; }
  .pill.warn { border-color: rgba(251,191,36,0.5); color: var(--yellow); }
  .pill.err { border-color: rgba(248,113,113,0.5); color: var(--red); }
  .team-bar { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-left: auto; justify-content: flex-end; }
  .person-tag {
    display: inline-flex; align-items: center; gap: 4px; padding: 1px 6px; border-radius: 999px;
    font-size: 10.5px; font-weight: 700; font-family: var(--mono);
    background: rgba(56,189,248,0.12); color: var(--cyan);
  }
  .person-tag.other { background: rgba(167,139,250,0.16); color: #c4b5fd; }
  .person-tag.inbox { background: rgba(251,191,36,0.16); color: var(--yellow); }

  .k-card-top { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .k-card-title { font-weight: 600; font-size: 12.5px; line-height: 1.35; color: var(--text); }
  .k-card-meta { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; }

  .k-agent-box {
    display: flex; flex-wrap: wrap; align-items: center; gap: 5px;
    padding: 5px 7px; border-radius: 6px; font-family: var(--mono); font-size: 11px;
    background: rgba(74,222,128,0.08); border: 1px solid rgba(74,222,128,0.3);
  }
  .k-agent-box.kind-review { background: rgba(251,191,36,0.09); border-color: rgba(251,191,36,0.35); }
  .k-agent-box.kind-plan { background: rgba(167,139,250,0.1); border-color: rgba(167,139,250,0.35); }
  .k-agent-box.kind-refresh { background: rgba(56,189,248,0.09); border-color: rgba(56,189,248,0.35); }
  .k-agent-box.kind-refresh.pending { background: rgba(251,191,36,0.09); border-color: rgba(251,191,36,0.4); }
  .k-agent-box.kind-refresh.done { background: rgba(74,222,128,0.09); border-color: rgba(74,222,128,0.4); }
  .k-agent-box.kind-refresh.error { background: rgba(248,113,113,0.1); border-color: rgba(248,113,113,0.45); }
  .k-agent-box.stale { background: rgba(248,113,113,0.1); border-color: rgba(248,113,113,0.4); }
  .wq-group { display: grid; gap: 6px; margin-bottom: 10px; }
  .wq-group:last-child { margin-bottom: 0; }
  .wq-label { font-size: 10.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
  .wq-row {
    display: flex; flex-wrap: wrap; align-items: center; gap: 6px;
    padding: 7px 9px; border-radius: 7px; border: 1px solid var(--border);
    background: var(--panel-alt); font-size: 12px;
  }
  .wq-row.running { border-color: rgba(56,189,248,0.45); background: rgba(56,189,248,0.08); }
  .wq-row.pending { border-color: rgba(251,191,36,0.4); background: rgba(251,191,36,0.07); }
  .wq-row.agent { border-color: rgba(74,222,128,0.35); background: rgba(74,222,128,0.06); }
  .wq-row.error { border-color: rgba(248,113,113,0.45); background: rgba(248,113,113,0.07); }
  .wq-spin { display: inline-block; animation: wq-rot 1.4s linear infinite; }
  @keyframes wq-rot { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }

  .badge.purple { color: #c4b5fd; background: rgba(167,139,250,0.14); }
  .k-actions { display: flex; flex-wrap: wrap; gap: 5px; padding-top: 2px; }

  /* Right-hand detail drawer */
  .drawer-backdrop {
    position: fixed; inset: 0; background: rgba(0,0,0,0.45); z-index: 40; display: none;
  }
  .drawer-backdrop.open { display: block; }
  .drawer {
    position: fixed; top: 0; right: 0; bottom: 0; width: min(500px, 94vw); z-index: 45;
    background: var(--panel); border-left: 1px solid var(--border);
    display: none; flex-direction: column; box-shadow: -12px 0 36px rgba(0,0,0,0.55);
  }
  .drawer.open { display: flex; }
  .drawer-head {
    padding: 12px 16px; border-bottom: 1px solid var(--border);
    display: flex; align-items: flex-start; gap: 10px;
  }
  .drawer-body { padding: 14px 16px 28px; overflow-y: auto; display: grid; gap: 12px; align-content: start; }
  .drawer-sec-title { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); font-weight: 700; margin-bottom: 5px; }
  .dep-chip {
    display: inline-flex; align-items: center; gap: 5px; padding: 3px 7px; border-radius: 6px;
    background: var(--panel-alt); border: 1px solid var(--border); font-size: 11.5px; cursor: pointer;
    margin: 0 5px 5px 0;
  }
  .dep-chip:hover { border-color: var(--lime); }
  /* Subtle dark scrollbars for Board columns, horizontal Kanban, Decisions & Drawer */
  .kanban, .k-col-body, .drawer-body, .dec-list, .dec-detail {
    scrollbar-width: thin;
    scrollbar-color: rgba(138, 149, 171, 0.28) transparent;
  }
  .kanban::-webkit-scrollbar,
  .k-col-body::-webkit-scrollbar,
  .drawer-body::-webkit-scrollbar,
  .dec-list::-webkit-scrollbar,
  .dec-detail::-webkit-scrollbar {
    width: 6px;
    height: 6px;
  }
  .kanban::-webkit-scrollbar-track,
  .k-col-body::-webkit-scrollbar-track,
  .drawer-body::-webkit-scrollbar-track,
  .dec-list::-webkit-scrollbar-track,
  .dec-detail::-webkit-scrollbar-track {
    background: transparent;
  }
  .kanban::-webkit-scrollbar-thumb,
  .k-col-body::-webkit-scrollbar-thumb,
  .drawer-body::-webkit-scrollbar-thumb,
  .dec-list::-webkit-scrollbar-thumb,
  .dec-detail::-webkit-scrollbar-thumb {
    background: rgba(138, 149, 171, 0.22);
    border-radius: 999px;
  }
  .kanban:hover::-webkit-scrollbar-thumb,
  .k-col-body:hover::-webkit-scrollbar-thumb,
  .drawer-body:hover::-webkit-scrollbar-thumb,
  .dec-list:hover::-webkit-scrollbar-thumb,
  .dec-detail:hover::-webkit-scrollbar-thumb {
    background: rgba(138, 149, 171, 0.42);
  }
  .kanban::-webkit-scrollbar-thumb:hover,
  .k-col-body::-webkit-scrollbar-thumb:hover,
  .drawer-body::-webkit-scrollbar-thumb:hover,
  .dec-list::-webkit-scrollbar-thumb:hover,
  .dec-detail::-webkit-scrollbar-thumb:hover {
    background: rgba(212, 255, 58, 0.55);
  }
  .kanban::-webkit-scrollbar-corner,
  .k-col-body::-webkit-scrollbar-corner,
  .drawer-body::-webkit-scrollbar-corner,
  .dec-list::-webkit-scrollbar-corner,
  .dec-detail::-webkit-scrollbar-corner {
    background: transparent;
  }

  /* Entscheidungen (Decisions) Split View */
  .dec-wrap {
    max-width: 1480px; margin: 0 auto; padding: 14px 16px 32px;
    display: grid; grid-template-columns: 360px 1fr; gap: 14px; align-items: start;
  }
  @media (max-width: 980px) { .dec-wrap { grid-template-columns: 1fr; } }
  .dec-sidebar {
    background: var(--panel); border: 1px solid var(--border); border-radius: 10px;
    display: flex; flex-direction: column; max-height: calc(100vh - 90px);
  }
  .dec-sidebar-head {
    padding: 10px 12px; border-bottom: 1px solid var(--border); display: grid; gap: 8px;
  }
  .dec-list { padding: 8px; display: grid; gap: 6px; overflow-y: auto; align-content: start; }
  .dec-row {
    padding: 9px 10px; border-radius: 8px; cursor: pointer;
    background: var(--panel-alt); border: 1px solid var(--border);
    display: grid; gap: 4px; transition: border-color 0.14s, background 0.14s;
  }
  .dec-row:hover { border-color: #46536b; }
  .dec-row.active { border-color: var(--lime); background: rgba(212,255,58,0.06); }
  .dec-detail {
    background: var(--panel); border: 1px solid var(--border); border-radius: 10px;
    padding: 16px 18px; display: grid; gap: 14px; align-content: start;
    max-height: calc(100vh - 90px); overflow-y: auto;
  }
  .dec-question-box {
    padding: 12px 14px; border-radius: 8px;
    background: rgba(56,189,248,0.07); border: 1px solid rgba(56,189,248,0.3);
    font-size: 13.5px; line-height: 1.55;
  }
  .dec-section {
    padding: 10px 12px; border-radius: 8px;
    background: var(--panel-alt); border: 1px solid var(--border);
    font-size: 12.5px; line-height: 1.55;
  }
  .dec-section.rec-box {
    background: rgba(212,255,58,0.06); border-color: rgba(212,255,58,0.35);
  }
  .dec-section.decided-box {
    background: rgba(52,211,153,0.08); border-color: rgba(52,211,153,0.45);
  }
  .dec-section.awaiting-release-box {
    background: rgba(251,191,36,0.10); border-color: rgba(251,191,36,0.55);
  }
  .release-banner {
    display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
    padding: 8px 10px; border-radius: 8px;
    background: rgba(251,191,36,0.12); border: 1px solid rgba(251,191,36,0.55);
    font-size: 12px;
  }
  .dec-lifecycle-bar {
    display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
    padding: 9px 11px; border-radius: 8px; font-size: 12px;
  }
  .dec-lifecycle-bar.awaiting {
    background: rgba(251,191,36,0.11); border: 1px solid rgba(251,191,36,0.55);
  }
  .dec-lifecycle-bar.in-force {
    background: rgba(52,211,153,0.09); border: 1px solid rgba(52,211,153,0.45);
  }
  .pipeline-bar {
    display: flex; align-items: stretch; gap: 6px; flex-wrap: wrap;
    margin-bottom: 10px; padding-bottom: 10px; border-bottom: 1px solid var(--border);
  }
  .pipe-step {
    flex: 1 1 112px; min-width: 102px; padding: 7px 9px; border-radius: 8px;
    background: var(--panel-alt); border: 1px solid var(--border);
    cursor: pointer; text-align: left; display: flex; flex-direction: column; gap: 2px;
    transition: border-color 0.14s, background 0.14s;
  }
  .pipe-step:hover { border-color: #46536b; background: #1a2130; }
  .pipe-step.hot-warn { border-color: rgba(251,191,36,0.65); background: rgba(251,191,36,0.10); }
  .pipe-step.hot-lime { border-color: rgba(212,255,58,0.55); background: rgba(212,255,58,0.08); }
  .pipe-step.hot-cyan { border-color: rgba(56,189,248,0.50); background: rgba(56,189,248,0.07); }
  .pipe-step .pk { font-size: 10px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.03em; }
  .pipe-step .pv { font-family: var(--mono); font-size: 16px; font-weight: 700; line-height: 1.2; }
  .pipe-step .ps { font-size: 10.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .pipe-act {
    margin-top: 4px; padding: 3px 7px; font-size: 10.5px; font-weight: 600;
    border-radius: 5px; width: 100%; text-align: center;
  }
  .pipe-arrow { align-self: center; color: var(--muted); font-size: 12px; user-select: none; }
  .inforce-banner {
    display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
    padding: 8px 10px; border-radius: 8px;
    background: rgba(52,211,153,0.10); border: 1px solid rgba(52,211,153,0.45);
    font-size: 12px;
  }
  button.release-hot {
    box-shadow: 0 0 0 1px rgba(251,191,36,0.7), 0 0 12px rgba(212,255,58,0.22);
  }
  .round-modal {
    width: min(1340px, 95vw); height: min(88vh, 920px);
    background: var(--panel); border: 1px solid var(--border); border-radius: 12px;
    display: flex; flex-direction: column; overflow: hidden;
    box-shadow: 0 24px 60px rgba(0,0,0,0.65);
  }
  .round-modal-head {
    padding: 12px 16px; border-bottom: 1px solid var(--border);
    display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap;
    background: #131823;
  }
  .round-modal-body {
    flex: 1; min-height: 0;
    display: grid; grid-template-columns: 310px minmax(0, 1fr);
    overflow: hidden;
  }
  @media (max-width: 900px) {
    .round-modal-body { grid-template-columns: 1fr; grid-template-rows: 200px minmax(0, 1fr); }
  }
  .round-modal-sidebar {
    border-right: 1px solid var(--border); overflow-y: auto;
    padding: 10px; display: grid; gap: 6px; align-content: start;
    background: rgba(11,15,23,0.45);
  }
  .round-modal-detail {
    overflow-y: auto; padding: 14px 18px; display: grid; gap: 12px; align-content: start;
  }
  .round-modal-foot {
    padding: 10px 16px; border-top: 1px solid var(--border);
    display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
    background: #131823;
  }
  .dec-wave-bar {
    display: flex; flex-wrap: wrap; gap: 4px; padding-top: 2px;
  }
  .dec-wave-chip {
    font-size: 11px; padding: 3px 7px; border-radius: 6px;
    border: 1px solid var(--border); background: var(--panel-alt); color: var(--muted);
    cursor: pointer; display: inline-flex; align-items: center; gap: 4px;
    transition: border-color 0.14s, color 0.14s, background 0.14s;
  }
  .dec-wave-chip:hover { border-color: #46536b; color: var(--text); }
  .dec-wave-chip.active {
    border-color: var(--lime); background: rgba(212,255,58,0.12); color: var(--lime); font-weight: 600;
  }
  .dec-wave-group-head {
    position: sticky; top: 0; z-index: 2;
    padding: 5px 8px; margin-top: 4px; border-radius: 6px;
    background: #131823; border: 1px solid var(--border);
    display: flex; align-items: center; justify-content: space-between; gap: 6px;
    font-size: 11px; font-weight: 700; color: var(--cyan); letter-spacing: 0.02em;
  }
  .dec-wave-group-head:first-child { margin-top: 0; }
  .dec-options-grid {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 10px;
  }
  .dec-opt-card {
    padding: 11px 12px; border-radius: 8px; cursor: pointer;
    background: var(--panel-alt); border: 1px solid var(--border);
    display: grid; gap: 6px; align-content: start;
    transition: border-color 0.15s, background 0.15s, transform 0.06s;
  }
  .dec-opt-card:hover { border-color: #46536b; background: #1e2533; }
  .dec-opt-card.rec { border-color: rgba(212,255,58,0.4); }
  .dec-opt-card.picked {
    border-color: var(--lime); background: rgba(212,255,58,0.1);
    box-shadow: 0 0 0 1px rgba(212,255,58,0.4);
  }
  .src-chip {
    display: inline-flex; align-items: center; gap: 5px;
    padding: 4px 8px; border-radius: 6px; cursor: pointer;
    background: #10151f; border: 1px solid var(--border);
    font-family: var(--mono); font-size: 11.5px; color: var(--cyan);
    margin: 0 6px 6px 0;
  }
  .src-chip:hover, .src-chip.open { border-color: var(--lime); color: var(--lime); }
  .code-viewer {
    margin-top: 6px; border-radius: 8px; overflow: hidden;
    background: #0b0e14; border: 1px solid var(--border);
    font-family: var(--mono); font-size: 11.5px; line-height: 1.48;
  }
  .code-viewer-head {
    display: flex; align-items: center; justify-content: space-between;
    padding: 5px 10px; background: #121722; border-bottom: 1px solid var(--border);
    color: var(--muted); font-size: 11px;
  }
  .code-lines { overflow-x: auto; padding: 6px 0; }
  .code-line { display: flex; padding: 0 10px; white-space: pre; }
  .code-line.hl { background: rgba(212,255,58,0.12); }
  .code-ln {
    width: 44px; flex-shrink: 0; text-align: right; padding-right: 12px;
    color: #55627a; user-select: none;
  }
  .code-line.hl .code-ln { color: var(--lime); font-weight: 700; }
  .dec-reply-bar {
    position: sticky; bottom: 0; padding: 10px 12px; border-radius: 8px;
    background: rgba(20, 24, 32, 0.96); backdrop-filter: blur(8px);
    border: 1px solid rgba(212,255,58,0.35);
    display: grid; gap: 8px;
  }
  .live-pill {
    display: inline-flex; align-items: center; gap: 5px;
    font-family: var(--mono); font-size: 11px; color: var(--green);
  }
  .live-pill.off { color: var(--muted); }
  .batch-banner {
    padding: 8px 10px; border-radius: 8px;
    background: rgba(212,255,58,0.1); border: 1px solid rgba(212,255,58,0.45);
    display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 12px;
  }

  /* Team & Import Modal */
  .modal-backdrop {
    position: fixed; inset: 0; background: rgba(0,0,0,0.6); z-index: 60;
    display: none; align-items: center; justify-content: center; padding: 16px;
  }
  .modal-backdrop.open { display: flex; }
  .modal {
    width: min(880px, 96vw); max-height: 90vh;
    background: var(--panel); border: 1px solid var(--border); border-radius: 12px;
    display: flex; flex-direction: column; box-shadow: 0 20px 56px rgba(0,0,0,0.65);
  }
  .modal-head {
    padding: 12px 16px; border-bottom: 1px solid var(--border);
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
  }
  .modal-body {
    padding: 14px 16px; overflow-y: auto; display: grid; gap: 14px; align-content: start;
    scrollbar-width: thin; scrollbar-color: rgba(138, 149, 171, 0.28) transparent;
  }
  .dropzone {
    border: 2px dashed var(--border); border-radius: 10px; padding: 18px 14px;
    text-align: center; cursor: pointer; background: #10141d;
    transition: border-color 0.15s, background 0.15s;
  }
  .dropzone:hover, .dropzone.drag { border-color: var(--lime); background: rgba(212,255,58,0.06); }
  .imp-row {
    display: flex; align-items: flex-start; gap: 8px; padding: 8px 10px; border-radius: 8px;
    background: var(--panel-alt); border: 1px solid var(--border); margin-bottom: 6px;
  }
  .imp-row.cat-overlap { border-color: rgba(251,191,36,0.45); }
  .imp-row.cat-duplicate { opacity: 0.65; }
  .imp-row.cat-ignored { opacity: 0.5; }
  .imp-progress {
    display: grid; gap: 5px; padding: 8px 10px; border-radius: 8px;
    background: #10151f; border: 1px solid var(--border); font-size: 12px;
  }
  .imp-progress-track {
    width: 100%; height: 6px; border-radius: 999px; background: rgba(255,255,255,0.08); overflow: hidden;
  }
  .imp-progress-fill {
    height: 100%; background: var(--lime); border-radius: 999px;
    transition: width 0.25s ease, background 0.2s ease;
  }
  .imp-progress-fill.err { background: var(--red); }
  .imp-progress-fill.pulse { animation: impPulse 1.2s ease-in-out infinite; }
  @keyframes impPulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.45; } }
  .con-wrap { max-width: 1560px; margin: 0 auto; padding: 14px 18px 92px; display: grid; gap: 12px; }
  .con-steps { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 8px; }
  @media (max-width: 1120px) { .con-steps { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  .con-step {
    background: #10151f; border: 1px solid var(--border); border-radius: 10px; padding: 9px 10px;
    display: grid; gap: 4px;
  }
  .con-step.running { border-color: var(--lime); background: rgba(212,255,58,0.06); }
  .con-step.done { border-color: rgba(52,211,153,0.45); }
  .con-step.error { border-color: rgba(248,113,113,0.55); background: rgba(248,113,113,0.06); }
  .con-step-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 12px; font-weight: 600; }
  .con-step-detail { font-size: 11px; color: var(--muted); line-height: 1.35; }
  .con-kpi-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .con-kpi {
    display: inline-flex; align-items: center; gap: 6px; padding: 6px 11px; border-radius: 999px;
    border: 1px solid var(--border); background: var(--panel-alt); color: var(--text);
    cursor: pointer; font-size: 12px; font-weight: 600;
  }
  .con-kpi:hover { border-color: #3a465d; }
  .con-kpi.active { border-color: var(--lime); background: rgba(212,255,58,0.12); color: var(--lime); }
  .con-kpi.adopt.active { border-color: var(--green); background: rgba(52,211,153,0.14); color: var(--green); }
  .con-kpi.merge.active { border-color: var(--amber); background: rgba(251,191,36,0.14); color: var(--amber); }
  .con-kpi.reject.active { border-color: var(--red); background: rgba(248,113,113,0.14); color: var(--red); }
  .con-log {
    max-height: 150px; overflow-y: auto; background: #0d1118; border: 1px solid var(--border);
    border-radius: 8px; padding: 8px 10px; font-family: var(--mono); font-size: 11px; display: grid; gap: 3px;
  }
  .con-cluster { border: 1px solid var(--border); border-radius: 10px; background: var(--panel); overflow: hidden; }
  .con-cluster-head {
    display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 9px 12px;
    background: #141a26; border-bottom: 1px solid var(--border); cursor: pointer;
  }
  .con-cluster-body { padding: 8px 10px; display: grid; gap: 6px; }
  .con-row {
    display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 10px; align-items: start;
    padding: 9px 10px; border-radius: 8px; background: var(--panel-alt); border: 1px solid var(--border);
  }
  @media (max-width: 980px) { .con-row { grid-template-columns: 1fr; } }
  .con-row.act-adopt { border-left: 3px solid var(--green); }
  .con-row.act-merge { border-left: 3px solid var(--amber); }
  .con-row.act-reject { border-left: 3px solid var(--red); opacity: 0.72; }
  .seg-group { display: inline-flex; border: 1px solid var(--border); border-radius: 7px; overflow: hidden; }
  .seg-btn {
    border: none; border-radius: 0; background: #10151f; color: var(--muted); padding: 4px 8px;
    font-size: 11.5px; cursor: pointer; font-weight: 600;
  }
  .seg-btn + .seg-btn { border-left: 1px solid var(--border); }
  .seg-btn:hover { background: #1d2433; color: var(--text); }
  .seg-btn.active-adopt { background: rgba(52,211,153,0.22); color: var(--green); }
  .seg-btn.active-merge { background: rgba(251,191,36,0.22); color: var(--amber); }
  .seg-btn.active-reject { background: rgba(248,113,113,0.22); color: var(--red); }
  .codex-finding {
    padding: 8px 10px; border-radius: 8px; background: #10151f; border: 1px solid var(--border);
    display: grid; gap: 4px; font-size: 12px;
  }
  .con-footer {
    position: fixed; left: 0; right: 0; bottom: 0; z-index: 35;
    background: rgba(15,19,28,0.96); backdrop-filter: blur(8px);
    border-top: 1px solid var(--border); padding: 10px 18px;
    display: flex; flex-wrap: wrap; align-items: center; gap: 10px; justify-content: space-between;
  }

  /* Full-Viewport CR Review Overlay (VS-Code-style Explorer + A|B Diff) */
  .cr-modal {
    width: min(1720px, 96vw); height: 93vh; max-height: 93vh;
    background: #0d1118; border: 1px solid #2b3548; border-radius: 12px;
    display: flex; flex-direction: column; overflow: hidden;
    box-shadow: 0 24px 70px rgba(0,0,0,0.75);
  }
  .cr-head {
    padding: 10px 14px; background: #141923; border-bottom: 1px solid var(--border);
    display: flex; flex-wrap: wrap; align-items: center; gap: 8px; flex-shrink: 0;
  }
  .cr-body {
    flex: 1; min-height: 0; display: grid; grid-template-columns: 310px minmax(0, 1fr);
    overflow: hidden;
  }
  @media (max-width: 960px) {
    .cr-body { grid-template-columns: 1fr; grid-template-rows: 220px minmax(0, 1fr); }
  }
  .cr-side {
    background: #10151f; border-right: 1px solid var(--border);
    display: flex; flex-direction: column; min-height: 0; overflow: hidden;
  }
  .cr-side-sec {
    display: flex; flex-direction: column; min-height: 0;
  }
  .cr-side-sec.files { flex: 3; border-bottom: 1px solid var(--border); }
  .cr-side-sec.commits { flex: 2; }
  .cr-side-head {
    padding: 8px 10px; font-size: 11px; font-weight: 700; text-transform: uppercase;
    letter-spacing: 0.05em; color: var(--muted); background: #131824;
    border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; gap: 6px;
    flex-shrink: 0;
  }
  .cr-side-list {
    flex: 1; overflow-y: auto; padding: 6px; display: grid; gap: 2px; align-content: start;
    scrollbar-width: thin; scrollbar-color: rgba(138, 149, 171, 0.28) transparent;
  }
  .cr-folder {
    padding: 4px 6px; font-size: 11px; color: var(--muted); font-family: var(--mono);
    cursor: pointer; border-radius: 5px; display: flex; align-items: center; gap: 5px; user-select: none;
  }
  .cr-folder:hover { background: rgba(255,255,255,0.04); color: var(--text); }
  .cr-file {
    display: grid; grid-template-columns: 16px 16px minmax(0, 1fr) auto; align-items: center; gap: 5px;
    padding: 5px 6px 5px 14px; border-radius: 6px; cursor: pointer; font-size: 12px;
    border: 1px solid transparent;
  }
  .cr-file:hover { background: rgba(255,255,255,0.05); }
  .cr-file.active { background: rgba(212,255,58,0.1); border-color: rgba(212,255,58,0.4); }
  .cr-file.reviewed { opacity: 0.72; }
  .cr-fstat { font-family: var(--mono); font-size: 10.5px; font-weight: 700; text-align: center; }
  .cr-fstat.M { color: var(--amber); }
  .cr-fstat.A { color: var(--green); }
  .cr-fstat.D { color: var(--red); }
  .cr-fstat.R, .cr-fstat.C { color: var(--blue); }
  .cr-commit {
    padding: 6px 8px; border-radius: 6px; cursor: pointer; display: grid; gap: 2px;
    border: 1px solid transparent; font-size: 11.5px;
  }
  .cr-commit:hover { background: rgba(255,255,255,0.05); }
  .cr-commit.active { background: rgba(212,255,58,0.1); border-color: rgba(212,255,58,0.4); }
  .cr-main {
    display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden;
  }
  .cr-summary {
    background: #121722; border-bottom: 1px solid var(--border); flex-shrink: 0;
  }
  .cr-summary-bar {
    padding: 7px 12px; display: flex; align-items: center; justify-content: space-between; gap: 8px;
    cursor: pointer; font-size: 12px; font-weight: 600; background: #151b28;
  }
  .cr-summary-grid {
    display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px;
    padding: 10px 12px; max-height: 220px; overflow-y: auto; font-size: 12px; line-height: 1.45;
    scrollbar-width: thin; scrollbar-color: rgba(138, 149, 171, 0.28) transparent;
  }
  @media (max-width: 1100px) { .cr-summary-grid { grid-template-columns: 1fr; } }
  .cr-diff-bar {
    padding: 7px 12px; background: #141a26; border-bottom: 1px solid var(--border);
    display: flex; flex-wrap: wrap; align-items: center; gap: 8px; flex-shrink: 0; font-size: 12px;
  }
  .cr-diff-scroll {
    flex: 1; min-height: 0; overflow: auto; background: #0b0f17;
    scrollbar-width: thin; scrollbar-color: rgba(138, 149, 171, 0.35) transparent;
  }
  .diff-tbl {
    width: 100%; border-collapse: collapse; table-layout: fixed;
    font-family: var(--mono); font-size: 12px; line-height: 1.5;
  }
  .diff-tbl td { padding: 0 8px; vertical-align: top; border-bottom: 1px solid rgba(255,255,255,0.025); }
  .diff-ln {
    width: 48px; text-align: right; color: #5c6a82; user-select: none; cursor: pointer;
    padding: 0 6px !important; border-right: 1px solid #1e2636; position: relative; font-variant-numeric: tabular-nums;
  }
  .diff-ln:hover { background: rgba(212,255,58,0.14); color: var(--lime); }
  .diff-ln:hover::before { content: '+'; position: absolute; left: 4px; color: var(--lime); font-weight: 700; }
  .diff-code {
    white-space: pre-wrap; word-break: break-word; overflow-wrap: anywhere; tab-size: 2;
  }
  .diff-sep { border-right: 1px solid #263146; }
  .diff-hunk td {
    background: #131c2e; color: #7aa2f7; padding: 4px 10px; font-size: 11px;
    border-top: 1px solid #24324d; border-bottom: 1px solid #24324d;
  }
  .diff-del { background: rgba(248,113,113,0.11); }
  .diff-add { background: rgba(52,211,153,0.11); }
  .diff-empty { background: rgba(255,255,255,0.018); }
  .diff-ln.diff-del { background: rgba(248,113,113,0.18); color: #fca5a5; }
  .diff-ln.diff-add { background: rgba(52,211,153,0.18); color: #86efac; }
  mark.wd-del { background: rgba(248,113,113,0.34); color: inherit; border-radius: 2px; padding: 0 1px; }
  mark.wd-add { background: rgba(52,211,153,0.32); color: inherit; border-radius: 2px; padding: 0 1px; }
  .diff-note-row td { background: #191810; padding: 6px 12px !important; border-top: 1px solid rgba(251,191,36,0.35); border-bottom: 1px solid rgba(251,191,36,0.35); }
  .diff-note-card {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    font-family: var(--sans); font-size: 12px; color: #fde68a;
  }
  /* Offline VS-Code Dark+ inspired syntax colors */
  .tok-cm { color: #6b7a90; font-style: italic; }
  .tok-str { color: #ce9178; }
  .tok-kw { color: #c586c0; }
  .tok-type { color: #4ec9b0; }
  .tok-fn { color: #dcdcaa; }
  .tok-num { color: #b5cea8; }
  .tok-tag { color: #569cd6; }
  .tok-attr { color: #9cdcfe; }
  .lang-switch {
    display: inline-flex; align-items: center; gap: 2px;
    background: var(--panel); border: 1px solid var(--border); border-radius: 8px; padding: 2px;
  }
  .lang-btn {
    border: 0; background: transparent; color: var(--muted);
    padding: 3px 7px; border-radius: 6px; font-size: 11px; font-weight: 700; cursor: pointer;
  }
  .lang-btn:hover { color: var(--text); }
  .lang-btn.active { background: rgba(212,255,58,0.16); color: var(--lime); }
  .tx-pill {
    display: none; align-items: center; gap: 4px;
    padding: 3px 8px; border-radius: 999px; font-size: 11px;
    background: rgba(56,189,248,0.12); border: 1px solid rgba(56,189,248,0.4); color: var(--cyan);
  }
  .tx-pill.busy { display: inline-flex; }

  /* ==================== Visual Workflow Builder ==================== */
  .wf-wrap { padding: 14px 16px; display: grid; gap: 12px; }
  .wf-toolbar {
    display: flex; flex-wrap: wrap; gap: 8px; align-items: center;
    background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px;
  }
  .wf-pills { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .wf-layout {
    display: grid; grid-template-columns: minmax(0, 1fr) 400px; gap: 14px; align-items: start;
  }
  @media (max-width: 1120px) { .wf-layout { grid-template-columns: 1fr; } }
  .wf-canvas-card {
    background: var(--panel); border: 1px solid var(--border); border-radius: 12px;
    padding: 16px 18px; display: grid; gap: 12px; min-height: 520px;
  }
  .wf-canvas-head { display: flex; flex-wrap: wrap; gap: 8px; align-items: baseline; justify-content: space-between; border-bottom: 1px solid var(--border); padding-bottom: 10px; }
  .wf-flow-stage {
    position: relative; padding: 12px 180px 16px 12px; min-height: 360px; overflow-x: auto;
  }
  .wf-svg-overlay {
    position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: visible;
  }
  .wf-nodes-col { position: relative; z-index: 2; display: flex; flex-direction: column; align-items: stretch; max-width: 540px; }
  .wf-node {
    background: var(--panel-alt); border: 1.5px solid var(--border); border-radius: 11px;
    padding: 12px 14px; cursor: pointer; display: grid; gap: 7px;
    transition: border-color 0.14s, box-shadow 0.14s, transform 0.12s;
  }
  .wf-node:hover { border-color: #4b5a75; }
  .wf-node.active { border-color: var(--lime); box-shadow: 0 0 0 2px rgba(212,255,58,0.22); }
  .wf-node-head { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
  .wf-step-num {
    width: 22px; height: 22px; border-radius: 999px; display: inline-flex; align-items: center; justify-content: center;
    font-size: 11px; font-weight: 800; font-family: var(--mono);
    background: rgba(255,255,255,0.08); color: var(--text); flex-shrink: 0;
  }
  .wf-node-title { font-weight: 700; font-size: 13.5px; color: var(--text); }
  .wf-node-rule { font-size: 12px; color: var(--muted); line-height: 1.45; }
  .wf-node-badges { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; }
  .wf-role { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; }
  .wf-role.lead { background: rgba(212,255,58,0.16); color: var(--lime); }
  .wf-role.implementer { background: rgba(56,189,248,0.16); color: var(--cyan); }
  .wf-role.reviewer { background: rgba(167,139,250,0.18); color: #c4b5fd; }
  .wf-role.verifier { background: rgba(96,165,250,0.18); color: #93c5fd; }
  .wf-role.planner { background: rgba(251,191,36,0.18); color: var(--yellow); }
  .wf-role.human { background: rgba(74,222,128,0.18); color: var(--green); }
  .wf-access-ro { background: rgba(251,191,36,0.12); border: 1px solid rgba(251,191,36,0.4); color: var(--yellow); }
  .wf-access-rw { background: rgba(56,189,248,0.1); border: 1px solid rgba(56,189,248,0.35); color: var(--cyan); }
  .wf-access-gate { background: rgba(74,222,128,0.12); border: 1px solid rgba(74,222,128,0.4); color: var(--green); }
  .wf-live-pill { font-family: var(--mono); font-size: 10.5px; padding: 1px 7px; border-radius: 999px; background: rgba(74,222,128,0.1); color: var(--green); border: 1px solid rgba(74,222,128,0.3); }
  .wf-conn {
    height: 44px; display: flex; align-items: center; justify-content: center; gap: 10px; position: relative;
  }
  .wf-conn-line { width: 2px; height: 100%; background: linear-gradient(180deg, rgba(212,255,58,0.55), rgba(56,189,248,0.65)); position: relative; }
  .wf-conn-line::after {
    content: ''; position: absolute; bottom: -1px; left: -4px;
    border-left: 5px solid transparent; border-right: 5px solid transparent; border-top: 7px solid var(--cyan);
  }
  .wf-insert-btn {
    position: absolute; left: calc(50% + 14px);
    padding: 1px 7px; border-radius: 999px; font-size: 11px; font-weight: 700;
    background: var(--panel); border: 1px dashed var(--border); color: var(--muted); cursor: pointer;
  }
  .wf-insert-btn:hover { border-color: var(--lime); color: var(--lime); }
  .wf-editor-col { display: grid; gap: 12px; position: sticky; top: 62px; }
  .wf-form-card { background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 14px; display: grid; gap: 10px; }
  .wf-field { display: grid; gap: 4px; }
  .wf-field label { font-size: 11px; font-weight: 700; color: var(--muted); text-transform: uppercase; letter-spacing: 0.03em; }
  .wf-field input, .wf-field select, .wf-field textarea {
    width: 100%; background: var(--panel-alt); color: var(--text); border: 1px solid var(--border);
    border-radius: 7px; padding: 7px 9px; font-size: 12.5px; font-family: inherit;
  }
  .wf-field textarea { min-height: 76px; resize: vertical; line-height: 1.45; }
  .wf-field-row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
</style>
</head>
<body>
  <div class="topbar">
    <div class="brand">
      <span id="ptyDot" class="dot off"></span>
      <span>Agents Console</span>
    </div>
    <nav class="nav-tabs" aria-label="Ansichten">
      <button id="tab-dashboard" class="nav-tab active" onclick="setTab('dashboard')">Dashboard</button>
      <button id="tab-board" class="nav-tab" onclick="setTab('board')">Board <span id="boardTabBadge" class="tab-pill">·</span></button>
      <button id="tab-decisions" class="nav-tab" onclick="setTab('decisions')"><span id="tabDecLbl">Entscheidungen</span> <span id="decTabBadge" class="tab-pill">·</span></button>
      <button id="tab-consolidate" class="nav-tab" onclick="setTab('consolidate')"><span id="tabConLbl">Konsolidierung</span> <span id="conTabBadge" class="tab-pill">·</span></button>
      <button id="tab-workflows" class="nav-tab" onclick="setTab('workflows')"><span id="tabWfLbl">Workflows</span> <span id="wfTabBadge" class="tab-pill">·</span></button>
    </nav>
    <span id="ptyBadge" class="pill">Checking…</span>
    <span id="syncBadge" class="pill" title="GitHub Board-Sync Status" style="display:none;"></span>
    <span id="gitDriftBadge" class="pill" title="Abgleich Zielbranch gegen Remote" style="display:none;"></span>
    <button id="syncNowBtn" class="sm" onclick="doBoardSync()" title="Sofort-Sync mit geteiltem Board + git fetch" style="display:none;">⇅ Sync</button>
    <select id="sessionSelect" title="Active session"></select>
    <span class="spacer"></span>
    <span id="txSpinBadge" class="tx-pill">🌐 …</span>
    <div class="lang-switch" title="Sprache der Oberfläche & automatische Item-Übersetzung / UI language & auto-translation">
      <button id="langBtn-de" class="lang-btn active" onclick="setUiLang('de')">DE</button>
      <button id="langBtn-en" class="lang-btn" onclick="setUiLang('en')">EN</button>
      <button id="autoTxBtn" class="lang-btn active" onclick="toggleAutoTranslate()" title="Fremdsprachige Items automatisch übersetzen / Auto-translate items">🌐</button>
    </div>
    <span id="liveBadge" class="live-pill off" title="Automatische Live-Updates">● Connecting</span>
    <span id="updatedAt" class="muted" style="font-family:var(--mono);font-size:11.5px;"></span>
    <button id="refreshBtn" onclick="refreshActive()">↻ Refresh</button>
  </div>

  <div id="view-dashboard" class="wrap">
    <div id="errorsBox"></div>

    <!-- Actions bar -->
    <div class="card">
      <div class="actions-bar">
        <button id="releaseRoundBtn" class="primary" onclick="sendSkill('release-round', true)">Release Round</button>
        <button onclick="sendSkill('step-back')">Step Back</button>
        <button onclick="sendSkill('ground')">Ground</button>
        <button onclick="sendCmd('/compact')">Compact</button>
        <button onclick="sendSkill('retro')">Retro</button>
        <form class="quick-send" onsubmit="sendCustom(event)">
          <input id="customCmd" type="text" placeholder="Befehl an Lead-Session senden (z. B. /role lead oder /start-round 1)…" />
          <button type="submit">Send ↵</button>
        </form>
      </div>
    </div>

    <div class="grid-2">
      <!-- Left column: Board + Sessions + For You -->
      <div style="display:grid;gap:14px;align-content:start;">
        <div class="card">
          <div class="card-head">
            <span class="card-title">Board</span>
            <span id="boardMeta" class="card-meta"></span>
          </div>
          <div id="pipelineBox"></div>
          <div id="countsBox"></div>
          <div id="noticesBox" style="margin-top:6px;display:grid;gap:4px;"></div>
        </div>

        <div class="card">
          <div class="card-head">
            <span class="card-title">Sessions &amp; Workers</span>
            <span id="sessionsMeta" class="card-meta"></span>
          </div>
          <div id="sessionsBox"></div>
          <div id="agentPushPanel" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border);display:grid;gap:8px;">
            <div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;">
              <span class="muted" style="font-size:11.5px;font-weight:600;text-transform:uppercase;">Agent-Push:</span>
              <select id="pushTargetSelect" style="min-width:220px;"></select>
              <span id="pushRoleMatchBadge"></span>
              <button class="sm" type="button" onclick="pushQuick('watch')">Watch-Loop starten</button>
              <button class="sm" type="button" onclick="pushQuick('next')">Next prüfen</button>
            </div>
            <form class="quick-send" onsubmit="sendToAgent(event)">
              <input id="agentPushInput" type="text" oninput="renderPushMatchBadge()" placeholder="Auftrag / Start- oder Review-Befehl gezielt an den gewählten Agent senden…" />
              <button class="primary" type="submit">Push ↵</button>
            </form>
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <span class="card-title" id="wqTitle">Working Queue</span>
            <span id="wqMeta" class="card-meta"></span>
          </div>
          <div id="workingQueueBox"></div>
        </div>

        <div class="card">
          <div class="card-head">
            <span class="card-title">Change Requests</span>
            <span id="crMeta" class="card-meta"></span>
          </div>
          <div id="crsBox"></div>
        </div>
      </div>

      <!-- Right column: Round / Proposals + For You -->
      <div style="display:grid;gap:14px;align-content:start;">
        <div class="card">
          <div class="card-head">
            <span id="roundTitle" class="card-title">Round</span>
            <span id="roundMeta" class="card-meta"></span>
          </div>
          <div id="roundBox"></div>
        </div>

        <div class="card">
          <div class="card-head">
            <span class="card-title">For You (Gates &amp; Checks)</span>
            <button id="toggleForYou" class="sm" onclick="toggleForYou()">Show all</button>
          </div>
          <div id="forYouBox"></div>
        </div>
      </div>
    </div>
  </div>

  <!-- Board (Kanban) View -->
  <div id="view-board" class="board-wrap" style="display:none;">
    <div class="card">
      <div class="board-top-row">
        <div id="msFilterBar" class="ms-bar"></div>
        <div id="teamFilterBar" class="team-bar"></div>
      </div>
      <div class="filter-bar">
        <select id="boardTypeFilter" onchange="boardFilter.type=this.value;renderBoard()">
          <option value="top_cr_dec">CRs + Entscheidungen (Standard)</option>
          <option value="cr">Nur Change Requests</option>
          <option value="decision">Nur Entscheidungen</option>
          <option value="tasks">Tasks &amp; Gates</option>
          <option value="all">Alle Einzel-Items</option>
        </select>
        <select id="boardQueueFilter" onchange="boardFilter.queue=this.value;renderBoard()">
          <option value="">Alle Queues</option>
        </select>
        <select id="boardTopicFilter" onchange="boardFilter.topic=this.value;renderBoard()">
          <option value="">Alle Topics</option>
        </select>
        <input id="boardSearch" type="text" placeholder="Suche nach ID, Titel, Agent, Worker, Topic…" style="min-width:240px;flex:1;" oninput="boardFilter.q=this.value;renderBoard()" />
        <label class="pill" style="cursor:pointer;"><input id="toggleDeferredCol" type="checkbox" onchange="boardFilter.showDeferred=this.checked;renderBoard()" /> Zurückgestellt</label>
        <label class="pill" style="cursor:pointer;"><input id="toggleDoneCol" type="checkbox" onchange="boardFilter.showDone=this.checked;renderBoard()" /> Erledigt</label>
        <button id="clearHlBtn" class="sm warn" style="display:none;" onclick="clearHighlight()">Highlight lösen</button>
        <span id="boardCountMeta" class="muted" style="font-family:var(--mono);font-size:11.5px;"></span>
      </div>
    </div>
    <div id="boardErrorBox"></div>
    <div id="kanbanGrid" class="kanban"></div>
  </div>

  <!-- Entscheidungen (Decisions Context) View -->
  <div id="view-decisions" class="dec-wrap" style="display:none;">
    <section class="dec-sidebar">
      <div class="dec-sidebar-head">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <span id="decSidebarTitle" class="card-title">Entscheidungen</span>
          <div style="display:flex;align-items:center;gap:6px;">
            <span id="decCountMeta" class="muted" style="font-family:var(--mono);font-size:11px;"></span>
            <button id="decGroupWaveBtn" class="sm primary" title="Nach Welle gruppieren" onclick="decFilter.groupByWave=!decFilter.groupByWave;renderDecisions()">⊞ Wellen</button>
          </div>
        </div>
        <div id="decFilterBar" style="display:flex;flex-wrap:wrap;gap:5px;"></div>
        <div id="decWaveBar" class="dec-wave-bar"></div>
        <input id="decSearch" type="text" placeholder="Suche Frage, ID, Welle, CR, Datei…" oninput="decFilter.q=this.value;renderDecisions()" />
        <div id="decReleaseBanner"></div>
        <div id="decInForceBanner"></div>
        <div id="decBatchBanner"></div>
      </div>
      <div id="decList" class="dec-list"></div>
    </section>
    <section id="decDetailPane" class="dec-detail">
      <div class="muted">Wähle links eine Entscheidung, um den vollständigen Kontext, Code-Belege und Optionen zu sehen.</div>
    </section>
  </div>

  <!-- Konsolidierung (Live 4-Stufen-Prüfung & Freigabe) View -->
  <div id="view-consolidate" class="con-wrap" style="display:none;">
    <div id="conMainBox">
      <div class="card muted">Lade Konsolidierungs-Läufe…</div>
    </div>
  </div>
  <div id="conStickyFooter" class="con-footer" style="display:none;"></div>

  <!-- Visueller Workflow-Builder View -->
  <div id="view-workflows" class="wf-wrap" style="display:none;">
    <div id="wfToolbar" class="wf-toolbar"></div>
    <div class="wf-layout">
      <section id="wfCanvasCard" class="wf-canvas-card">
        <div class="muted">Lade Workflows…</div>
      </section>
      <aside id="wfEditorPane" class="wf-editor-col"></aside>
    </div>
  </div>

  <!-- Slide-over Detail Drawer for Board Cards -->
  <div id="drawerBackdrop" class="drawer-backdrop" onclick="closeDrawer()"></div>
  <aside id="detailDrawer" class="drawer" aria-label="Item-Details">
    <div class="drawer-head">
      <div style="flex:1;min-width:0;">
        <div id="drawerTopMeta" style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:5px;"></div>
        <div id="drawerTitle" style="font-weight:700;font-size:14px;"></div>
      </div>
      <button class="sm" onclick="closeDrawer()" title="Schließen (Esc)">✕</button>
    </div>
    <div id="drawerBody" class="drawer-body"></div>
  </aside>

  <!-- Proposed Round Decision Modal -->
  <div id="roundModalBackdrop" class="modal-backdrop" onclick="if(event.target===this) closeProposedRoundModal()">
    <div class="round-modal" role="dialog" aria-label="Fragerunde bearbeiten">
      <div id="roundModalHead" class="round-modal-head"></div>
      <div class="round-modal-body">
        <aside id="roundModalList" class="round-modal-sidebar"></aside>
        <section id="roundModalDetail" class="round-modal-detail"></section>
      </div>
      <div id="roundModalFoot" class="round-modal-foot"></div>
    </div>
  </div>

  <!-- Team & Board Consolidation Modal -->
  <div id="importModalBackdrop" class="modal-backdrop" onclick="if(event.target===this) closeImportModal()">
    <div class="modal" role="dialog" aria-label="Team-Onboarding und Board-Konsolidierung">
      <div class="modal-head">
        <span style="font-weight:700;font-size:14px;">⇪ Team-Onboarding, Export &amp; Board-Konsolidierung</span>
        <button class="sm" onclick="closeImportModal()">✕</button>
      </div>
      <div class="modal-body">
        <div class="dec-section" style="display:grid;gap:8px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <strong>1. Eigenes Board exportieren (1-Klick-Download vor Konsolidierung)</strong>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button class="sm primary" onclick="downloadBoardExport('open')">⤓ Offene Items (.jsonl)</button>
              <button class="sm" onclick="downloadBoardExport('open_deferred')">⤓ Offen + Zurückgestellt (.jsonl)</button>
            </div>
          </div>
          <div class="muted" style="font-size:12px;">
            Lädt alle offenen Items dieses Boards als saubere <code>.jsonl</code>-Datei herunter — direkt zum Weitergeben für den geprüften Konsolidierungs-Abgleich.
          </div>
        </div>

        <div class="dec-section" style="display:grid;gap:8px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <strong>2. Auf gemeinsames GitHub-Board wechseln (nach Konsolidierung / neues Teammitglied)</strong>
            <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
              <input id="joinPersonInput" type="text" value="" placeholder="Dein Name" style="width:120px;" oninput="renderJoinSnippet()" />
              <button id="switchSharedBtn" class="sm warn" onclick="doSwitchToShared()">⇅ Altes Board sichern &amp; beitreten</button>
              <button class="sm" onclick="copyJoinSnippet()">CLI kopieren</button>
            </div>
          </div>
          <div id="switchSharedStatus" class="muted" style="font-size:12px;"></div>
          <div id="joinSnippetBox" class="detail-box" style="margin-top:0;"></div>
        </div>

        <div class="dec-section" style="display:grid;gap:10px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <strong>3. Getrenntes Board konsolidieren (Dry-Run + Code/Daten/Codex-Prüfung)</strong>
            <div style="display:flex;gap:6px;align-items:center;">
              <span class="muted" style="font-size:11.5px;">Quelle / Queue:</span>
              <input id="importPersonInput" type="text" value="" placeholder="Name / Queue" style="width:130px;" />
            </div>
          </div>
          <div class="muted" style="font-size:12px;">
            Ziehe die exportierte <code>.jsonl</code>-Datei des anderen Entwicklers hier rein (rein lesender Trockenlauf; es wird nichts ungeprüft ins Board geschrieben).
          </div>
          <div id="importDropzone" class="dropzone" onclick="document.getElementById('importFileInput').click()"
            ondragover="event.preventDefault();this.classList.add('drag')"
            ondragleave="this.classList.remove('drag')"
            ondrop="handleImportDrop(event)">
            <div style="font-weight:600;margin-bottom:4px;">📄 JSONL-Exportdatei hier ablegen oder klicken zum Auswählen</div>
            <div id="importFileMeta" class="muted" style="font-size:11.5px;">Unterstützt Board-Export JSONL (max. 50 MB)</div>
            <input id="importFileInput" type="file" accept=".jsonl,.json,.txt" style="display:none;" onchange="handleImportFileInput(event)" />
          </div>
          <div id="importPreviewBox"></div>
        </div>
      </div>
    </div>
  </div>

  <!-- Full-Viewport CR Review Overlay Modal -->
  <div id="crReviewModalBackdrop" class="modal-backdrop" style="z-index:70;padding:10px;" onclick="if(event.target===this) closeCrReviewModal()">
    <div class="cr-modal" role="dialog" aria-modal="true" aria-label="Change Request Review">
      <div id="crModalHead" class="cr-head"></div>
      <div class="cr-body">
        <aside class="cr-side">
          <div class="cr-side-sec files">
            <div class="cr-side-head">
              <span>Dateien</span>
              <span id="crReviewedCounter" style="font-family:var(--mono);color:var(--lime);">0/0</span>
            </div>
            <div style="padding:6px 6px 2px;">
              <input id="crFileSearch" type="text" placeholder="Datei filtern…" style="width:100%;font-size:11.5px;padding:4px 7px;" oninput="crRev.fileFilter=this.value;renderCrSidebar()" />
            </div>
            <div id="crFileTree" class="cr-side-list"></div>
          </div>
          <div class="cr-side-sec commits">
            <div class="cr-side-head">
              <span>Git-Verlauf</span>
              <span id="crCommitCounter" style="font-family:var(--mono);">0</span>
            </div>
            <div id="crCommitList" class="cr-side-list"></div>
          </div>
        </aside>
        <section class="cr-main">
          <div id="crSummaryBox" class="cr-summary"></div>
          <div id="crDiffBar" class="cr-diff-bar"></div>
          <div id="crDiffScroll" class="cr-diff-scroll"></div>
        </section>
      </div>
    </div>
  </div>

  <!-- In-App Confirm Dialog (no native browser alert/confirm popups) -->
  <div id="confirmModalBackdrop" class="modal-backdrop" style="z-index:80;" onclick="if(event.target===this) resolveConfirmDialog(false)">
    <div class="modal" style="width:min(520px,94vw);" role="alertdialog" aria-modal="true" aria-labelledby="confirmModalTitle">
      <div class="modal-head">
        <span id="confirmModalTitle" style="font-weight:700;font-size:14px;">Bestätigung</span>
        <button class="sm" onclick="resolveConfirmDialog(false)" title="Abbrechen (Esc)">✕</button>
      </div>
      <div id="confirmModalBody" class="modal-body" style="font-size:12.5px;line-height:1.5;gap:10px;"></div>
      <div style="padding:10px 16px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;gap:8px;background:#10151f;border-radius:0 0 12px 12px;">
        <button id="confirmModalCancelBtn" onclick="resolveConfirmDialog(false)">Abbrechen</button>
        <button id="confirmModalOkBtn" class="primary" onclick="resolveConfirmDialog(true)">Bestätigen</button>
      </div>
    </div>
  </div>

  <div id="toast" class="toast"></div>

<script>
let state = null;
let boardState = null;
let decisionsState = null;
let conState = null; // { runs: [...], activeRun: ConsolidationRunState | null }
let selectedConRunId = null;
const conFilter = { action: 'all', topic: '', type: '', status: '', q: '' };
const collapsedConClusters = new Set();
let showConLog = true;
let showCodexPanel = true;
let conPollTimer = null;
let activeTab = (location.hash === '#board') ? 'board'
  : (location.hash === '#decisions') ? 'decisions'
  : (location.hash === '#consolidate') ? 'consolidate'
  : (location.hash === '#workflows') ? 'workflows'
  : 'dashboard';
let wfResp = null;
let wfDoc = null;
let wfDirty = false;
let selectedWfId = null;
let selectedWfStepId = null;
let selectedSession = null;
let selectedPushTarget = null;
let pendingPushContext = null;
const dispatchedReturns = new Map();
let showAllForYou = false;
const boardFilter = {
  milestone: 'all',
  team: 'all',
  type: 'top_cr_dec',
  queue: '',
  topic: '',
  q: '',
  showDeferred: false,
  showDone: false,
  onlyConflicts: false,
};
const decFilter = { scope: 'open', wave: 'all', groupByWave: true, q: '' };
let selectedDecisionId = null;
const pickedOptionByDec = new Map(); // decId -> { key, label }
const noteByDec = new Map(); // decId -> string
const stagedAnswers = new Map(); // decId -> { id, displayId, title, optionKey, optionLabel, note }
const lastSentByDec = new Map(); // decId -> { ok, mode, label, text, at, error }
const openSourceSnippets = new Set(); // key: containerId::path:start-end
const sourceCache = new Map(); // key: path:start-end -> SourceSnippetResult
let highlightedCardId = null;
let hoveredCardId = null;
let drawerCardId = null;
const detailCache = new Map();
const openDetails = new Set();
let toastTimer = null;
let refreshInFlight = false;
let refreshQueued = false;

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

/* ==================== Language Switch (DE | EN) & Cached Auto-Translation ==================== */

let uiLang = 'de';
let autoTranslate = true;
try {
  const savedLang = localStorage.getItem('agentsConsole.lang');
  if (savedLang === 'en' || savedLang === 'de') uiLang = savedLang;
  const savedAuto = localStorage.getItem('agentsConsole.autoTranslate');
  if (savedAuto === '0') autoTranslate = false;
} catch {}

const showOriginalIds = new Set();
const txCache = { de: new Map(), en: new Map() };
const txPending = { de: new Set(), en: new Set() };
const txHighQueue = new Set();
const txLowQueue = new Set();
let txFlushTimer = null;
let txInFlight = 0;
let txDisabledWarningShown = false;

function L(de, en) {
  return uiLang === 'en' ? en : de;
}

function waveLabelLoc(key, fallback) {
  if (!key || key === 'none') return L('Ohne Welle', 'No Wave');
  return L('Welle ', 'Wave ') + key;
}

function waveChipLoc(key) {
  if (!key || key === 'none') return L('Ohne Welle', 'No Wave');
  return L('Welle ', 'Wave ') + key;
}

function updateTxSpinner() {
  const el = document.getElementById('txSpinBadge');
  if (!el) return;
  const busy = txInFlight > 0 || txHighQueue.size > 0 || txLowQueue.size > 0;
  el.classList.toggle('busy', busy);
  if (busy) el.textContent = L('🌐 Übersetze…', '🌐 Translating…');
}

function rerenderActiveForTx() {
  if (activeTab === 'dashboard' && state) render();
  if (activeTab === 'board' && boardState) renderBoard();
  if (activeTab === 'decisions' && decisionsState) renderDecisions();
  if (activeTab === 'consolidate' && conState) renderConsolidation();
  if (activeTab === 'workflows' && wfDoc) renderWorkflows(true);
  if (drawerCardId && boardState) renderDrawer();
  if (crRev.open && crRev.overview) {
    renderCrHeader();
    renderCrSummary();
  }
}

function scheduleTxFlush() {
  updateTxSpinner();
  if (txFlushTimer) return;
  txFlushTimer = setTimeout(() => {
    txFlushTimer = null;
    void flushTxQueue();
  }, 75);
}

async function flushTxQueue() {
  if (!autoTranslate) {
    txHighQueue.clear();
    txLowQueue.clear();
    updateTxSpinner();
    return;
  }
  const lang = uiLang;
  const batch = [];
  let charBudget = 0;
  const takeFrom = (q) => {
    for (const txt of [...q]) {
      if (batch.length >= 24 || (batch.length > 0 && charBudget + txt.length > 11000)) break;
      q.delete(txt);
      if (txCache[lang].has(txt) || txPending[lang].has(txt)) continue;
      txPending[lang].add(txt);
      batch.push(txt);
      charBudget += txt.length;
    }
  };
  takeFrom(txHighQueue);
  takeFrom(txLowQueue);

  if (batch.length === 0) {
    updateTxSpinner();
    return;
  }

  txInFlight++;
  updateTxSpinner();
  try {
    const res = await api('/api/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetLang: lang, texts: batch }),
    });
    if (res && res.translations && typeof res.translations === 'object') {
      let changed = false;
      for (const [orig, translated] of Object.entries(res.translations)) {
        if (typeof translated === 'string') {
          if (txCache[lang].get(orig) !== translated) changed = true;
          txCache[lang].set(orig, translated);
        }
      }
      if (changed && uiLang === lang) rerenderActiveForTx();
    }
    if (res && res.configured === false && !txDisabledWarningShown) {
      txDisabledWarningShown = true;
      showToast(L('Übersetzung: kein lokaler Agent (agy / claude / codex) gefunden — zeige Originaltexte.', 'Translation: no local agent CLI (agy / claude / codex) found — showing originals.'));
    }
  } catch {
    // Keep originals silently on transient network error
  } finally {
    for (const txt of batch) txPending[lang].delete(txt);
    txInFlight = Math.max(0, txInFlight - 1);
    updateTxSpinner();
    if (txHighQueue.size > 0 || txLowQueue.size > 0) {
      scheduleTxFlush();
    }
  }
}

/**
 * Return text translated into the viewer's chosen uiLang (or original if autoTranslate is off
 * or showOriginalIds contains itemId). Uncached strings are queued in batches automatically.
 */
function tx(raw, itemId = null, highPrio = false) {
  if (raw === null || raw === undefined) return '';
  const str = String(raw);
  if (!str.trim()) return str;
  if (!autoTranslate) return str;
  if (itemId && showOriginalIds.has(itemId)) return str;
  const cache = txCache[uiLang];
  if (cache.has(str)) return cache.get(str);
  const trimmed = str.trim();
  if (trimmed.length >= 4 && !/^[a-z0-9_./:#-]+$/i.test(trimmed) && !txPending[uiLang].has(str)) {
    if (highPrio) txHighQueue.add(str);
    else txLowQueue.add(str);
    scheduleTxFlush();
  }
  return str;
}

function toggleShowOriginal(itemId) {
  if (!itemId) return;
  if (showOriginalIds.has(itemId)) showOriginalIds.delete(itemId);
  else showOriginalIds.add(itemId);
  rerenderActiveForTx();
}

function origToggleBtnHtml(itemId) {
  if (!autoTranslate || !itemId) return '';
  const isOrig = showOriginalIds.has(itemId);
  return '<button class="sm' + (isOrig ? ' warn' : '') + '" onclick="toggleShowOriginal(\\'' + esc(itemId) + '\\')" title="' +
    esc(L('Zwischen Übersetzung und Originaltext wechseln', 'Toggle between translation and original text')) + '">' +
    (isOrig ? L('🌐 Übersetzt', '🌐 Translated') : '🌐 Original') +
  '</button>';
}

function applyUiChrome() {
  document.documentElement.lang = uiLang;
  const bDe = document.getElementById('langBtn-de');
  const bEn = document.getElementById('langBtn-en');
  const bAuto = document.getElementById('autoTxBtn');
  if (bDe) bDe.classList.toggle('active', uiLang === 'de');
  if (bEn) bEn.classList.toggle('active', uiLang === 'en');
  if (bAuto) {
    bAuto.classList.toggle('active', autoTranslate);
    bAuto.title = autoTranslate
      ? L('Auto-Übersetzung aktiv (Klick zum Ausschalten)', 'Auto-translation ON (click to disable)')
      : L('Auto-Übersetzung aus (Klick zum Einschalten)', 'Auto-translation OFF (click to enable)');
  }
  const tabDec = document.getElementById('tabDecLbl');
  if (tabDec) tabDec.textContent = L('Entscheidungen', 'Decisions');
  const tabCon = document.getElementById('tabConLbl');
  if (tabCon) tabCon.textContent = L('Konsolidierung', 'Consolidation');
  const decTitle = document.getElementById('decSidebarTitle');
  if (decTitle) decTitle.textContent = L('Entscheidungen', 'Decisions');
  const decGrp = document.getElementById('decGroupWaveBtn');
  if (decGrp) decGrp.textContent = L('⊞ Wellen', '⊞ Waves');
  const decSearch = document.getElementById('decSearch');
  if (decSearch) decSearch.placeholder = L('Suche Frage, ID, Welle, CR, Datei…', 'Search question, ID, wave, CR, file…');
  const boardSearch = document.getElementById('boardSearch');
  if (boardSearch) boardSearch.placeholder = L('Suche Titel, ID, Topic…', 'Search title, ID, topic…');
}

function setUiLang(lang) {
  if (lang !== 'de' && lang !== 'en') return;
  uiLang = lang;
  try { localStorage.setItem('agentsConsole.lang', lang); } catch {}
  txHighQueue.clear();
  txLowQueue.clear();
  applyUiChrome();
  rerenderActiveForTx();
  showToast(lang === 'en'
    ? '🌐 Switched to English (auto-translating non-English items)'
    : '🌐 Auf Deutsch umgestellt (fremdsprachige Items werden automatisch übersetzt)');
}

function toggleAutoTranslate() {
  autoTranslate = !autoTranslate;
  try { localStorage.setItem('agentsConsole.autoTranslate', autoTranslate ? '1' : '0'); } catch {}
  if (!autoTranslate) {
    txHighQueue.clear();
    txLowQueue.clear();
  }
  applyUiChrome();
  rerenderActiveForTx();
  showToast(autoTranslate
    ? L('🌐 Automatische Übersetzung eingeschaltet', '🌐 Auto-translation enabled')
    : L('Originaltexte ohne Übersetzung aktiv', 'Showing original texts without translation'));
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 4500);
}

async function api(path, opts) {
  const res = await fetch(path, opts);
  return res.json();
}

async function loadState(silent = false) {
  const btn = document.getElementById('refreshBtn');
  if (!silent) { btn.disabled = true; btn.textContent = '↻ Loading…'; }
  try {
    const q = selectedSession ? '?session=' + encodeURIComponent(selectedSession) : '';
    state = await api('/api/state' + q);
    render();
    if (activeTab === 'workflows' && wfDoc) renderWorkflows(true);
  } catch (err) {
    if (!silent) showToast('Refresh error: ' + err.message);
  } finally {
    if (!silent) { btn.disabled = false; btn.textContent = '↻ Refresh'; }
  }
}

async function loadBoard(silent = false) {
  const btn = document.getElementById('refreshBtn');
  if (!silent) { btn.disabled = true; btn.textContent = '↻ Board…'; }
  try {
    boardState = await api('/api/board');
    pruneDispatchedReturns();
    renderBoard();
    updateBoardBadge();
    renderWorkingQueue();
    if (state) renderCrsOnly();
    if (drawerCardId) {
      renderDrawer();
      const cached = detailCache.get(drawerCardId);
      if (cached && !cached.loading && (!cached._fetchedAt || (Date.now() - cached._fetchedAt) > 8_000)) {
        const refreshId = drawerCardId;
        void api('/api/item/' + encodeURIComponent(refreshId) + (selectedSession ? '?session=' + encodeURIComponent(selectedSession) : ''))
          .then(res => {
            res._fetchedAt = Date.now();
            detailCache.set(refreshId, res);
            if (drawerCardId === refreshId) renderDrawer();
          })
          .catch(() => {});
      }
    }
  } catch (err) {
    if (!silent) showToast('Board-Fehler: ' + err.message);
  } finally {
    if (!silent) { btn.disabled = false; btn.textContent = '↻ Refresh'; }
  }
}

async function loadDecisions(silent = false) {
  const btn = document.getElementById('refreshBtn');
  if (!silent) { btn.disabled = true; btn.textContent = '↻ Fragen…'; }
  try {
    decisionsState = await api('/api/decisions');
    updateDecisionsBadge();
    if (activeTab === 'dashboard' && state) render();
    if (activeTab === 'decisions') renderDecisions({ force: !silent });
    if (roundModalState.open) renderRoundModal(false);
    if (drawerCardId) renderDrawer();
  } catch (err) {
    if (!silent) showToast('Entscheidungen-Fehler: ' + err.message);
  } finally {
    if (!silent) { btn.disabled = false; btn.textContent = '↻ Refresh'; }
  }
}

async function loadConsolidation(silent = false) {
  const btn = document.getElementById('refreshBtn');
  if (!silent && btn) { btn.disabled = true; btn.textContent = '↻ Konsolidierung…'; }
  try {
    const q = selectedConRunId ? '?runId=' + encodeURIComponent(selectedConRunId) : '';
    conState = await api('/api/consolidate/runs' + q);
    if (conState?.activeRun?.runId && !selectedConRunId) {
      selectedConRunId = conState.activeRun.runId;
    }
    updateConBadge();
    if (activeTab === 'consolidate') renderConsolidation();
    const ph = conState?.activeRun?.phase;
    if (ph === 'analyzing' || ph === 'codex_review') {
      if (!conPollTimer) conPollTimer = setInterval(() => void loadConsolidation(true), 2500);
    } else if (conPollTimer) {
      clearInterval(conPollTimer);
      conPollTimer = null;
    }
  } catch (err) {
    if (!silent) showToast('Konsolidierung-Fehler: ' + err.message);
  } finally {
    if (!silent && btn) { btn.disabled = false; btn.textContent = '↻ Refresh'; }
  }
}

async function refreshActive(silent = false) {
  if (refreshInFlight) {
    refreshQueued = true;
    return;
  }
  refreshInFlight = true;
  try {
    await loadState(silent);
    if (activeTab === 'board') await loadBoard(silent);
    else if (activeTab === 'decisions') await loadDecisions(silent);
    else if (activeTab === 'consolidate') await loadConsolidation(silent);
    else if (activeTab === 'workflows') {
      // Workflows tab only needs state for local session badges.
    } else {
      await loadBoard(true);
      await loadDecisions(true);
      await loadConsolidation(true);
    }
  } finally {
    refreshInFlight = false;
    if (refreshQueued) {
      refreshQueued = false;
      void refreshActive(true);
    }
  }
}

function setTab(tab, skipLoad = false) {
  activeTab = (tab === 'board' || tab === 'decisions' || tab === 'consolidate' || tab === 'workflows') ? tab : 'dashboard';
  if (location.hash !== '#' + activeTab) history.replaceState(null, '', '#' + activeTab);
  document.getElementById('view-dashboard').style.display = activeTab === 'dashboard' ? 'grid' : 'none';
  document.getElementById('view-board').style.display = activeTab === 'board' ? 'grid' : 'none';
  document.getElementById('view-decisions').style.display = activeTab === 'decisions' ? 'grid' : 'none';
  document.getElementById('view-consolidate').style.display = activeTab === 'consolidate' ? 'grid' : 'none';
  document.getElementById('view-workflows').style.display = activeTab === 'workflows' ? 'grid' : 'none';
  document.getElementById('conStickyFooter').style.display = (activeTab === 'consolidate' && conState?.activeRun) ? 'flex' : 'none';
  document.getElementById('tab-dashboard').classList.toggle('active', activeTab === 'dashboard');
  document.getElementById('tab-board').classList.toggle('active', activeTab === 'board');
  document.getElementById('tab-decisions').classList.toggle('active', activeTab === 'decisions');
  document.getElementById('tab-consolidate').classList.toggle('active', activeTab === 'consolidate');
  document.getElementById('tab-workflows').classList.toggle('active', activeTab === 'workflows');
  if (skipLoad) return;
  if (activeTab === 'board') {
    if (!boardState) void loadBoard();
    else renderBoard();
  } else if (activeTab === 'decisions') {
    if (!decisionsState) void loadDecisions();
    else renderDecisions();
  } else if (activeTab === 'consolidate') {
    void loadConsolidation();
  } else if (activeTab === 'workflows') {
    if (!wfDoc) void loadWorkflowsView();
    else renderWorkflows();
  }
}

function openDecisionInTab(id) {
  selectedDecisionId = id;
  closeDrawer();
  setTab('decisions');
  if (decisionsState) renderDecisions();
}

function openCardInBoard(id) {
  setTab('board');
  if (boardState) {
    void openDrawer(id);
  } else {
    void loadBoard().then(() => openDrawer(id));
  }
}

function updateBoardBadge() {
  const el = document.getElementById('boardTabBadge');
  if (!el) return;
  if (boardState?.counts) {
    const active = (boardState.counts.in_progress || 0) + (boardState.counts.review || 0) + (boardState.counts.accept || 0);
    el.textContent = String(active);
  } else if (state?.board?.crs) {
    el.textContent = String(state.board.crs.length);
  }
}

function getAwaitingReleaseCount() {
  const decidedItem = (state?.board?.counts || []).flatMap(g => g.items || []).find(i => i.key === 'decided');
  const fromBoard = decidedItem ? ((decidedItem.ready || 0) + (decidedItem.held || 0) + (decidedItem.waiting || 0)) : 0;
  const fromDec = typeof decisionsState?.counts?.awaitingRelease === 'number' ? decisionsState.counts.awaitingRelease : 0;
  return Math.max(fromBoard, fromDec);
}

function updateReleaseRoundControls() {
  const n = getAwaitingReleaseCount();
  const spfx = state?.skillPrefix || '/';
  const btn = document.getElementById('releaseRoundBtn');
  if (btn) {
    btn.textContent = n > 0 ? ('Release Round (' + n + ')') : 'Release Round';
    btn.classList.toggle('release-hot', n > 0);
    btn.title = n > 0
      ? L(n + ' beschlossene Entscheidungen warten auf Freigabe (' + spfx + 'release-round)', n + ' decided records awaiting release (' + spfx + 'release-round)')
      : L('Offene beschlossene Runde freigeben (' + spfx + 'release-round)', 'Release decided round (' + spfx + 'release-round)');
  }
}

function openDecisionsScope(scope) {
  decFilter.scope = scope;
  decFilter.wave = 'all';
  setTab('decisions');
  if (decisionsState) renderDecisions({ force: true });
}

function sendPlanRuling(id, title) {
  const cleanTitle = title ? (' (' + title + ')') : '';
  void sendCmd('Plane die freigegebene Entscheidung ' + id + cleanTitle + ' auf dem Board (Change Request + Tasks nach Plan-Protokoll).', true);
}

function triggerPlanNext() {
  const inForce = (decisionsState?.decisions || []).filter(d => d.status === 'in_force');
  const sample = inForce.slice(0, 3).map(d => d.id).join(', ');
  const hint = sample ? (' (u. a. ' + sample + (inForce.length > 3 ? ', …' : '') + ')') : '';
  void sendCmd('Plane die nächsten freigegebenen Entscheidungen (in_force) aus agents board next' + hint + ' als ausführbare Change Requests + Tasks nach dem Plan-Protokoll.', true);
}

function triggerImplementerStart(mode = 'next') {
  const targets = getPushTargets();
  const { target } = pickWorkflowPushTarget('implement', targets);
  const text = mode === 'watch'
    ? 'Bleibe per agents board watch im Hintergrund im Loop und übernimm frei werdende Implementierungs-CRs deiner Rolle automatisch.'
    : 'Prüfe agents board next, übernimm den nächsten freien Implementierungs-CR deiner Rolle und setze ihn nach dem Plan auf dem Board um.';
  if (target) {
    void sendCmd(text, true, target);
    return;
  }
  showToast('⚠ Kein Implementer-Agent mit [implement] aktiv — starte eine Implementer-Session (z. B. claude) oder wähle unten unter Agent-Push.');
  const panel = document.getElementById('agentPushPanel');
  if (panel) {
    panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
    panel.style.boxShadow = '0 0 0 2px rgba(251,191,36,0.65)';
    setTimeout(() => { panel.style.boxShadow = ''; }, 1600);
  }
}

function triggerReviewerStart() {
  const targets = getPushTargets();
  const { target } = pickWorkflowPushTarget('review', targets);
  const text = 'Prüfe agents board next und führe das nächste offene Review nach dem Review-Protokoll durch.';
  if (target) {
    void sendCmd(text, true, target);
    return;
  }
  showToast('⚠ Kein Reviewer-Agent mit [review] aktiv — bitte Ziel unter Agent-Push prüfen.');
}

function getVisibleProposalLeads(sug) {
  const leads = Array.isArray(sug?.leads) ? sug.leads : [];
  if (leads.length === 0) return { openLeads: [], doneCount: 0, totalCount: 0 };
  const allDecs = decisionsState?.decisions || [];
  const hasDecSnapshot = Boolean(decisionsState && Array.isArray(decisionsState.decisions));
  const decById = hasDecSnapshot ? new Map(allDecs.map(d => [d.id, d])) : null;
  const openLeads = [];
  let doneCount = 0;
  for (const l of leads) {
    const sentOk = Boolean(lastSentByDec.get(l.id)?.ok);
    if (sentOk) { doneCount++; continue; }
    if (decById) {
      const dec = decById.get(l.id);
      if (!dec || dec.status !== 'open') { doneCount++; continue; }
    }
    openLeads.push(l);
  }
  return { openLeads, doneCount, totalCount: leads.length };
}

function updateDecisionsBadge() {
  const el = document.getElementById('decTabBadge');
  if (!el) return;
  const awaiting = getAwaitingReleaseCount();
  if (decisionsState?.counts) {
    const openCnt = typeof decisionsState.counts.open === 'number' ? decisionsState.counts.open : decisionsState.counts.total;
    const inForceCnt = typeof decisionsState.counts.inForce === 'number' ? decisionsState.counts.inForce : 0;
    el.textContent = awaiting > 0 ? (openCnt + ' · ⏳' + awaiting) : String(openCnt);
    el.title = openCnt + ' offen · ' + awaiting + ' warten auf Release · ' + inForceCnt + ' in Kraft · ' + decisionsState.counts.blocking + ' blockieren Arbeit';
  } else {
    const qGroup = (state?.board?.counts || []).flatMap(g => g.items || []).find(i => i.key === 'questions');
    if (qGroup) el.textContent = awaiting > 0 ? ((qGroup.ready || 0) + ' · ⏳' + awaiting) : String(qGroup.ready || 0);
  }
  updateReleaseRoundControls();
}

let confirmDialogResolve = null;
function openConfirmDialog({ title, bodyHtml, confirmLabel = 'Bestätigen', cancelLabel = 'Abbrechen', tone = 'primary' }) {
  if (confirmDialogResolve) confirmDialogResolve(false);
  document.getElementById('confirmModalTitle').textContent = title || 'Bestätigung';
  document.getElementById('confirmModalBody').innerHTML = bodyHtml || '';
  const cancelBtn = document.getElementById('confirmModalCancelBtn');
  const okBtn = document.getElementById('confirmModalOkBtn');
  cancelBtn.textContent = cancelLabel;
  okBtn.textContent = confirmLabel;
  okBtn.className = tone === 'warn' ? 'warn' : 'primary';
  document.getElementById('confirmModalBackdrop').classList.add('open');
  setTimeout(() => okBtn.focus(), 10);
  return new Promise(resolve => {
    confirmDialogResolve = resolve;
  });
}

function resolveConfirmDialog(accepted) {
  document.getElementById('confirmModalBackdrop')?.classList.remove('open');
  const fn = confirmDialogResolve;
  confirmDialogResolve = null;
  if (fn) fn(Boolean(accepted));
}

function knownPeople() {
  const set = new Set();
  if (state?.syncStatus?.person) set.add(state.syncStatus.person);
  for (const q of boardState?.queues || []) set.add(q);
  for (const q of decisionsState?.queues || []) set.add(q);
  return [...set].sort();
}

function sendSkill(name, confirmFirst = false) {
  const pfx = state?.skillPrefix || '/';
  return sendCmd(pfx + name, confirmFirst);
}

async function sendCmd(text, confirmFirst = false, targetOpts = null, extraOpts = null) {
  const isCustomTarget = targetOpts !== null;
  const targetPty = isCustomTarget ? targetOpts.pty : state?.targetPty;
  if (confirmFirst && targetPty) {
    const label = isCustomTarget ? targetOpts.label : 'Lead-Session';
    const ok = await openConfirmDialog({
      title: 'Befehl an laufende Session senden?',
      bodyHtml:
        '<div>Ziel-Session: <strong>' + esc(label) + '</strong></div>' +
        '<pre style="margin:0;padding:8px 10px;border-radius:8px;background:#0d1118;border:1px solid var(--border);white-space:pre-wrap;font-size:11.5px;">' + esc(text) + '</pre>',
      confirmLabel: 'Jetzt senden',
    });
    if (!ok) return;
  }
  const payload = { text };
  if (extraOpts?.paste) payload.paste = true;
  if (extraOpts?.submit === false) payload.submit = false;
  if (isCustomTarget) {
    if (targetOpts.ptyPid) payload.ptyPid = targetOpts.ptyPid;
    if (targetOpts.session) payload.session = targetOpts.session;
  } else {
    payload.session = state?.selectedSessionId ?? null;
  }
  try {
    const res = await api('/api/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.mode === 'pty') {
      const label = res.name || res.tool || 'PTY';
      showToast('✓ An ' + label + ' (PID ' + res.pid + ') gesendet: ' + text);
      void loadBoard(true);
      return { ok: true, mode: 'pty', label: label + ' (PID ' + res.pid + ')', text };
    }
    if (res.mode === 'clipboard') {
      const preview = text.length > 140 ? (text.slice(0, 140) + '…') : text;
      showToast('📋 Kopiert (⌘V ins Terminal — Ziel nicht via agents wrap gestartet): ' + preview);
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          void navigator.clipboard.writeText(text).catch(() => {});
        }
      } catch {}
      return { ok: true, mode: 'clipboard', label: 'Zwischenablage', text };
    }
    const errMsg = res.error || 'unbekannt';
    showToast('Fehler beim Senden: ' + errMsg);
    return { ok: false, mode: 'error', error: errMsg, text };
  } catch (err) {
    const errMsg = err?.message || String(err);
    showToast('Fehler beim Senden: ' + errMsg);
    return { ok: false, mode: 'error', error: errMsg, text };
  }
}

function getPushTargets() {
  const sessions = state?.board?.sessions ?? [];
  const allPtys = state?.allPtys ?? [];
  const usedSockets = new Set();
  const list = [];
  for (const s of sessions) {
    if (s.pty?.socket) usedSockets.add(s.pty.socket);
    const ptyTag = s.pty ? (' ●PTY' + (s.pty.name ? ':' + s.pty.name : '')) : ' (kein PTY)';
    list.push({
      key: 'session:' + s.session,
      label: s.actor + ' · ' + s.roleShort + ' · ' + (s.tool || '?') + ' [' + s.pullsShort + ']' + ptyTag,
      session: s.session,
      ptyPid: s.pty?.pid ?? null,
      pty: s.pty ?? null,
      role: s.role,
      tool: s.tool || null,
      holds: Number(s.holds || 0),
      pulls: s.pulls ?? [],
      hasPty: Boolean(s.pty),
    });
  }
  for (const p of allPtys) {
    if (usedSockets.has(p.socket)) continue;
    list.push({
      key: 'pty:' + p.pid,
      label: (p.name || p.tool || 'pty') + ' · PID ' + p.pid + ' ●PTY (unregistriert)',
      session: null,
      ptyPid: p.pid,
      pty: p,
      role: null,
      tool: p.tool || null,
      holds: 0,
      pulls: [],
      hasPty: true,
    });
  }
  return list;
}

function getWorkflowStepForPush(kind) {
  const workflows = wfDoc?.workflows || [];
  const std = workflows.find(w => w.id === 'cr-review-standard') || workflows[0];
  const steps = std?.steps || [];
  if (kind === 'lead-review') {
    const step = steps.find(s => s.role === 'lead' && /review|gegenprüfung|verify/i.test((s.id || '') + ' ' + (s.title || '')))
      || steps.find(s => s.role === 'lead');
    return step
      ? { title: step.title || 'Lead-Gegenprüfung', role: 'lead', engine: step.engine || 'any', access: step.access || 'read-write', pull: 'review' }
      : { title: 'Lead-Gegenprüfung', role: 'lead', engine: 'any', access: 'read-write', pull: 'review' };
  }
  if (kind === 'review') {
    const step = steps.find(s => s.role === 'reviewer') || steps.find(s => s.role === 'lead');
    return step
      ? { title: step.title || '1. Review (Codex)', role: step.role, engine: step.engine || 'any', access: step.access || 'read-only', pull: 'review' }
      : { title: '1. Review (Codex)', role: 'reviewer', engine: 'any', access: 'read-only', pull: 'review' };
  }
  const step = steps.find(s => s.role === 'implementer');
  return step
    ? { title: step.title || 'Implementierung', role: step.role, engine: step.engine || 'any', access: step.access || 'read-write', pull: 'implement' }
    : { title: 'Implementierung', role: 'implementer', engine: 'any', access: 'read-write', pull: 'implement' };
}

function pickWorkflowPushTarget(kind, targets) {
  const step = getWorkflowStepForPush(kind);
  const wantPull = step.pull;
  const wantEngine = step.engine && step.engine !== 'any' ? String(step.engine).toLowerCase() : null;
  const matching = kind === 'lead-review'
    ? targets.filter(t => t.role === 'lead')
    : targets.filter(t => Array.isArray(t.pulls) && t.pulls.includes(wantPull));
  if (matching.length === 0) return { target: null, step };

  const score = (t) => {
    let s = 0;
    if (t.hasPty) s += 100;
    if (kind === 'lead-review') {
      if (t.role === 'lead') s += 60;
      if (Array.isArray(t.pulls) && t.pulls.includes('review')) s += 20;
    } else if (wantPull === 'review') {
      if (step.role === 'reviewer' && t.role !== 'lead') s += 40;
      if (step.role === 'lead' && t.role === 'lead') s += 40;
    } else if (t.role !== 'lead') {
      s += 20;
    }
    if (wantEngine && String(t.tool || '').toLowerCase() === wantEngine) s += 30;
    s -= Math.min(15, Number(t.holds || 0) * 3);
    return s;
  };
  const ranked = [...matching].sort((a, b) => score(b) - score(a));
  return { target: ranked[0], step };
}

function inferExpectedPushKind() {
  const inp = document.getElementById('agentPushInput');
  const text = (inp?.value || '').trim();
  if (!text) return pendingPushContext?.kind || null;
  if (pendingPushContext?.kind && (!pendingPushContext.crId || text.includes(pendingPushContext.crId))) {
    return pendingPushContext.kind;
  }
  if (/\b(?:lead-gegenprüfung|lead-review|anhand codex-review\.md)\b/i.test(text)) {
    return 'lead-review';
  }
  if (/^(?:prüfe|review|reviewe)\b/i.test(text) || /\b(?:review-protokoll|read-only-review|gegenprüfung)\b/i.test(text)) {
    return 'review';
  }
  if (/^(?:claim und implementiere|implementiere)\b/i.test(text)) {
    return 'implement';
  }
  return null;
}

function targetFitsPushKind(target, kind) {
  if (!target) return false;
  if (kind === 'lead-review') return target.role === 'lead';
  if (kind === 'review') return Array.isArray(target.pulls) && target.pulls.includes('review');
  if (kind === 'implement') return Array.isArray(target.pulls) && target.pulls.includes('implement');
  return true;
}

function renderPushMatchBadge() {
  const badgeEl = document.getElementById('pushRoleMatchBadge');
  const sel = document.getElementById('pushTargetSelect');
  if (!badgeEl) return;
  const expectedKind = inferExpectedPushKind();
  if (!expectedKind) {
    badgeEl.innerHTML = '';
    if (sel) sel.style.borderColor = '';
    return;
  }
  const targets = getPushTargets();
  const target = targets.find(t => t.key === selectedPushTarget) || null;
  const step = getWorkflowStepForPush(expectedKind);
  const needLabel = expectedKind === 'lead-review' ? 'lead' : step.pull;
  const fits = targetFitsPushKind(target, expectedKind);
  if (!target) {
    badgeEl.innerHTML = '<span class="badge err">⚠ Kein registrierter [' + esc(needLabel) + ']-Agent aktiv</span>';
    if (sel) sel.style.borderColor = 'var(--red)';
    return;
  }
  if (fits) {
    const wfLabel = step.title + (step.engine && step.engine !== 'any' ? ' · ' + step.engine : '');
    badgeEl.innerHTML = '<span class="badge ok">✓ Workflow: ' + esc(wfLabel) + '</span>';
    if (sel) sel.style.borderColor = 'rgba(74,222,128,0.55)';
  } else {
    const have = target.role
      ? (target.role + (target.pulls && target.pulls.length ? (' · ' + target.pulls.join(', ')) : ''))
      : 'unregistriert';
    badgeEl.innerHTML = '<span class="badge err">⚠ Rolle passt nicht: braucht [' + esc(needLabel) + '], Agent ist [' + esc(have) + ']</span>';
    if (sel) sel.style.borderColor = 'var(--red)';
  }
}

function selectPushTarget(key, focusInput = true) {
  selectedPushTarget = key || null;
  const sel = document.getElementById('pushTargetSelect');
  if (sel) sel.value = key || '';
  renderPushMatchBadge();
  if (focusInput) {
    const inp = document.getElementById('agentPushInput');
    if (inp) inp.focus();
  }
}

function prefillPushForCr(crId, kind) {
  const targets = getPushTargets();
  const { target: match, step } = pickWorkflowPushTarget(kind, targets);
  pendingPushContext = { kind, crId, pull: step.pull, stepTitle: step.title };
  if (match) {
    selectPushTarget(match.key, false);
  } else {
    selectPushTarget('', false);
  }
  const inp = document.getElementById('agentPushInput');
  const prompt = kind === 'lead-review'
    ? 'Führe die Lead-Gegenprüfung für ' + crId + ' anhand codex-review.md durch (Befunde gegen Quellcode verifizieren, entscheidenden Test reproduzieren, dann handover oder return).'
    : kind === 'review'
      ? 'Prüfe ' + crId + ' read-only nach dem Review-Protokoll (Diff gegen Plan, Gate, Befunde; KEIN claim/unclaim/handover/return, keine Worktree-Änderungen) und schreibe deinen Bericht nach $(agents scratch dir --for ' + crId + ')/codex-review.md.'
      : 'Claim und implementiere ' + crId + ' exakt nach dem aktuellen Design-Feld auf dem Board.';
  if (inp) {
    inp.value = prompt;
    inp.focus();
  }
  renderPushMatchBadge();
  const panel = document.getElementById('agentPushPanel');
  if (panel) {
    panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
    panel.style.boxShadow = '0 0 0 2px rgba(212,255,58,0.55)';
    setTimeout(() => { panel.style.boxShadow = ''; }, 1400);
  }
  if (match) {
    showToast('✓ Ziel für ' + step.title + ' vorausgewählt: ' + match.label);
  } else {
    showToast('⚠ Kein registrierter [' + step.pull + ']-Agent für ' + crId + ' gefunden — bitte Ziel prüfen!');
  }
}

function pushQuick(kind) {
  const targets = getPushTargets();
  const target = targets.find(t => t.key === selectedPushTarget) || targets[0];
  if (!target) { showToast('Kein Ziel-Agent gefunden.'); return; }
  const text = kind === 'watch'
    ? 'Bleibe nach dem aktuellen Stand per agents board watch im Hintergrund im Loop und übernimm frei werdende Aufgaben deiner Rolle automatisch.'
    : 'Prüfe agents board next und starte den nächsten freien Schritt deiner Rolle.';
  void sendCmd(text, false, target);
}

async function sendToAgent(ev) {
  ev.preventDefault();
  const inp = document.getElementById('agentPushInput');
  const text = inp.value.trim();
  if (!text) return;
  const targets = getPushTargets();
  const target = targets.find(t => t.key === selectedPushTarget) || null;
  if (!target) { showToast('Kein passender Ziel-Agent ausgewählt.'); return; }
  const expectedKind = inferExpectedPushKind();
  if (expectedKind && !targetFitsPushKind(target, expectedKind)) {
    const { target: suggested, step } = pickWorkflowPushTarget(expectedKind, targets);
    const needLabel = expectedKind === 'lead-review' ? 'lead' : step.pull;
    const have = target.role
      ? (target.role + (target.pulls && target.pulls.length ? (' · ' + target.pulls.join(', ')) : ''))
      : 'unregistriert';
    const ok = await openConfirmDialog({
      title: 'Rollen-Konflikt beim Agent-Push',
      bodyHtml:
        '<div class="err-banner">⚠ Dieser Auftrag benötigt <strong>[' + esc(needLabel) + ']</strong> (' + esc(step.title) + '), aber der gewählte Agent <code>' + esc(target.label) + '</code> ist <strong>[' + esc(have) + ']</strong>.</div>' +
        (suggested ? '<div style="font-size:12px;">Passender registrierter Agent laut Workflow: <strong>' + esc(suggested.label) + '</strong></div>' : '') +
        '<div class="muted" style="font-size:11.5px;">Trotzdem an den aktuell gewählten Agent senden?</div>',
      confirmLabel: 'Trotzdem senden',
      tone: 'warn',
    });
    if (!ok) {
      if (suggested) selectPushTarget(suggested.key, true);
      return;
    }
  }
  inp.value = '';
  pendingPushContext = null;
  renderPushMatchBadge();
  void sendCmd(text, false, target);
}

function sendCustom(ev) {
  ev.preventDefault();
  const input = document.getElementById('customCmd');
  const val = input.value.trim();
  if (!val) return;
  input.value = '';
  void sendCmd(val, false);
}

async function openCr(id) {
  await openCrReviewModal(id);
}

async function openCrWorktree(id) {
  showToast('Öffne Review-Worktree für ' + id + '…');
  const res = await api('/api/cr/open', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, session: state?.selectedSessionId ?? null }),
  });
  if (res.ok) showToast('✓ Worktree geöffnet (Pfad kopiert): ' + res.path);
  else showToast('Open fehlgeschlagen: ' + res.error);
}

let workingQueue = { active: null, pending: [], recent: [] };

function elapsedSecText(isoStart, isoEnd) {
  if (!isoStart) return '';
  const start = Date.parse(isoStart);
  const end = isoEnd ? Date.parse(isoEnd) : Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return '';
  const sec = Math.max(0, Math.round((end - start) / 1000));
  if (sec < 60) return sec + 's';
  return Math.floor(sec / 60) + 'm ' + (sec % 60) + 's';
}

function queueJobForItem(itemId, kind) {
  if (!itemId || !workingQueue) return null;
  if (workingQueue.active && workingQueue.active.itemId === itemId && (!kind || workingQueue.active.kind === kind)) {
    return workingQueue.active;
  }
  const pend = (workingQueue.pending || []).find(j => j.itemId === itemId && (!kind || j.kind === kind));
  if (pend) return pend;
  const now = Date.now();
  const rec = (workingQueue.recent || []).find(j =>
    j.itemId === itemId
    && (!kind || j.kind === kind)
    && j.finishedAt
    && (now - Date.parse(j.finishedAt)) < 180_000,
  );
  return rec || null;
}

function queueKindLabel(kind) {
  if (kind === 'refresh') return 'Refresh';
  if (kind === 'sync') return 'Sync';
  if (kind === 'open') return 'Open';
  if (kind === 'assign') return L('Zuweisung', 'Assign');
  return kind || 'Job';
}

function pruneDispatchedReturns() {
  if (dispatchedReturns.size === 0) return;
  const cards = boardState?.cards || [];
  const crs = state?.board?.crs || [];
  const now = Date.now();
  for (const [id, info] of dispatchedReturns.entries()) {
    const card = cards.find(x => x.id === id);
    const cr = crs.find(x => x.id === id);
    const curStatus = card?.status || cr?.stage || null;
    if (card?.returnState) {
      dispatchedReturns.delete(id);
      continue;
    }
    if (curStatus && info.statusAtSend && curStatus !== info.statusAtSend) {
      dispatchedReturns.delete(id);
      continue;
    }
    if ((now - Date.parse(info.at)) > 900_000) {
      dispatchedReturns.delete(id);
    }
  }
}

async function sendReturnCmd(crId, cmdText, currentStatus, reasonText, extraOpts = null) {
  dispatchedReturns.set(crId, {
    at: new Date().toISOString(),
    statusAtSend: currentStatus || 'passed',
    reason: String(reasonText || '').trim().slice(0, 140),
  });
  renderWorkingQueue();
  if (state) renderCrsOnly();
  if (boardState && activeTab === 'board') renderBoard();
  if (drawerCardId === crId && boardState) renderDrawer();
  await sendCmd(cmdText, false, null, extraOpts);
}

function returnStatusBoxHtml(cardOrId, opts = {}) {
  const id = typeof cardOrId === 'string' ? cardOrId : cardOrId?.id;
  if (!id) return '';
  const card = typeof cardOrId === 'string'
    ? (boardState?.cards || []).find(x => x.id === id)
    : cardOrId;
  const rs = card?.returnState || null;
  const detailed = Boolean(opts.detailed);

  if (rs) {
    const openCnt = rs.openFindings?.length ?? 0;
    const totalCnt = rs.totalFindings ?? openCnt;
    const doneCnt = rs.resolvedFindings ?? 0;
    const findingsSummary = openCnt > 0
      ? (openCnt + ' ' + L('offener Befund', 'open finding') + (openCnt === 1 ? '' : L('e', 's')) + (doneCnt > 0 ? (' · ' + doneCnt + '/' + totalCnt + ' ' + L('erledigt', 'done')) : ''))
      : (totalCnt + '/' + totalCnt + ' ' + L('Befunde erledigt', 'findings resolved'));

    const findingsListHtml = detailed && openCnt > 0
      ? '<div style="width:100%;margin-top:6px;display:grid;gap:4px;">' +
          rs.openFindings.map(f =>
            '<div style="display:flex;align-items:center;gap:6px;padding:4px 7px;border-radius:5px;background:rgba(11,14,20,0.65);border:1px solid var(--border);cursor:pointer;font-size:11.5px;" onclick="event.stopPropagation();openDrawer(\\'' + esc(f.id) + '\\')">' +
              '<span class="id-tag">' + esc(f.displayId) + '</span>' +
              '<span style="color:var(--text);">' + esc(tx(f.title, id)) + '</span>' +
            '</div>'
          ).join('') +
        '</div>'
      : '';

    const metaLine = detailed && (rs.returnedBy || rs.returnedAt)
      ? '<div class="muted" style="width:100%;font-size:11px;margin-top:3px;">' +
          (rs.returnedBy ? (L('Zurückgegeben von ', 'Returned by ') + esc(rs.returnedBy)) : L('Zurückgegeben', 'Returned')) +
          (rs.returnedAt ? (' · ' + esc(relTime(rs.returnedAt))) : '') +
        '</div>'
      : '';

    if (rs.phase === 'in_progress') {
      const holderTxt = card?.holder ? (card.holder.tool + ' · ' + card.holder.actor) : L('Agent aktiv', 'agent active');
      return '<div class="k-agent-box kind-implement" style="flex-wrap:wrap;">' +
        '<span class="badge ok">↩ Return</span>' +
        '<span><strong style="color:var(--text)">' + L('Nachbesserung läuft', 'Repair in progress') + '</strong> · ' + esc(holderTxt) + '</span>' +
        '<span class="badge ok">' + L('in Bearbeitung', 'active') + '</span>' +
        '<span class="muted" style="margin-left:auto;">' + esc(findingsSummary) + '</span>' +
        metaLine +
        findingsListHtml +
      '</div>';
    }
    if (rs.phase === 'blocked') {
      return '<div class="k-agent-box kind-refresh error" style="flex-wrap:wrap;">' +
        '<span class="badge err">↩ Return</span>' +
        '<span><strong style="color:var(--text)">' + L('Nachbesserung blockiert', 'Repair blocked') + '</strong></span>' +
        '<span class="badge err">' + L('blockiert', 'blocked') + '</span>' +
        '<span class="muted" style="margin-left:auto;">' + esc(findingsSummary) + '</span>' +
        metaLine +
        findingsListHtml +
      '</div>';
    }
    return '<div class="k-agent-box kind-refresh pending" style="flex-wrap:wrap;">' +
      '<span class="badge warn">↩ Return</span>' +
      '<span><strong style="color:var(--text)">' + L('Wartet auf Übernahme', 'Waiting for pickup') + '</strong></span>' +
      '<span class="badge warn">pending</span>' +
      '<span class="muted" style="margin-left:auto;">' + esc(findingsSummary) + '</span>' +
      metaLine +
      findingsListHtml +
    '</div>';
  }

  const disp = dispatchedReturns.get(id);
  if (disp) {
    return '<div class="k-agent-box kind-refresh pending" style="flex-wrap:wrap;">' +
      '<span class="badge warn">↩ Return</span>' +
      '<span><strong style="color:var(--text)">' + L('An Lead gesendet · wartet auf Rückgabe', 'Sent to Lead · awaiting return') + '</strong></span>' +
      '<span class="badge warn">pending</span>' +
      '<span class="muted" style="margin-left:auto;">' + esc(elapsedSecText(disp.at)) + '</span>' +
      (detailed && disp.reason ? '<div class="muted" style="width:100%;font-size:11px;margin-top:3px;">' + esc(disp.reason) + '</div>' : '') +
    '</div>';
  }
  return '';
}

function reviewActivityBoxHtml(cardOrId, opts = {}) {
  const id = typeof cardOrId === 'string' ? cardOrId : cardOrId?.id;
  if (!id) return '';
  const card = typeof cardOrId === 'string'
    ? (boardState?.cards || []).find(x => x.id === id)
    : cardOrId;
  const ra = card?.reviewActivity || null;
  if (!ra) return '';
  const detailed = Boolean(opts.detailed);
  const who = (ra.tool || 'codex') + (ra.actor ? (' · ' + ra.actor) : '');

  if (ra.phase === 'running') {
    const dur = elapsedSecText(ra.startedAt);
    return '<div class="k-agent-box kind-review" style="flex-wrap:wrap;">' +
      '<span class="badge warn"><span class="wq-spin">⟳</span> ' + L('1. Review (Codex)', '1st Review (Codex)') + '</span>' +
      '<span><strong style="color:var(--text)">' + esc(who) + '</strong> · ' + L('prüft gerade (read-only)', 'reviewing (read-only)') + '</span>' +
      '<span class="badge warn">' + L('läuft', 'running') + '</span>' +
      '<span class="muted" style="margin-left:auto;">' + (dur ? L('seit ', 'for ') + esc(dur) : L('gestartet', 'started')) + '</span>' +
    '</div>';
  }

  if (ra.phase === 'ready_for_lead') {
    const when = ra.finishedAt ? relTime(ra.finishedAt) : '';
    const leadActive = Boolean(ra.leadReview?.active);
    const leadWho = ra.leadReview?.active
      ? ((ra.leadReview.tool || 'agy') + (ra.leadReview.actor ? (' · ' + ra.leadReview.actor) : ''))
      : 'lead';
    const leadStarted = ra.leadReview?.startedAt || null;
    const leadDur = leadStarted ? elapsedSecText(leadStarted) : '';
    const nextBadge = leadActive
      ? '<span class="badge cyan"><span class="wq-spin">⟳</span> ' + L('Lead-Review läuft', 'Lead reviewing') + '</span>'
      : '<span class="badge cyan">' + L('bereit für Lead-Review', 'ready for Lead review') + '</span>';
    return '<div class="k-agent-box kind-refresh done" style="flex-wrap:wrap;border-color:' + (leadActive ? 'rgba(56,189,248,0.65)' : 'rgba(56,189,248,0.45)') + ';">' +
      '<span class="badge ok">✓ ' + L('1. Review erledigt', '1st review done') + '</span>' +
      '<span><strong style="color:var(--text)">' + esc(who) + '</strong>' + (when ? (' · ' + esc(when)) : '') + '</span>' +
      nextBadge +
      (leadActive ? ('<span class="muted" style="margin-left:auto;font-family:var(--mono);font-size:11px;">' + esc(leadWho) + (leadDur ? (' · ' + L('seit ', 'for ') + esc(leadDur)) : '') + '</span>') : '') +
      (detailed && ra.verdictSnippet ? '<div style="width:100%;margin-top:4px;font-size:11.5px;color:#dbe4f0;line-height:1.45;">' + esc(ra.verdictSnippet) + '</div>' : '') +
      (detailed ? '<div style="width:100%;margin-top:5px;display:flex;gap:6px;align-items:center;flex-wrap:wrap;">' +
        (ra.reportPath ? '<button class="sm" type="button" onclick="event.stopPropagation();openReviewReportModal(\\'' + esc(id) + '\\')">📄 ' + L('1. Review-Bericht lesen', 'Read 1st review report') + '</button>' : '') +
        (!leadActive ? '<button class="sm primary" type="button" onclick="event.stopPropagation();pushFromBoard(\\'' + esc(id) + '\\', \\'lead-review\\')">Push → Lead-Review</button>' : '') +
      '</div>' : '') +
    '</div>';
  }

  if (ra.phase === 'stale') {
    const when = ra.finishedAt ? relTime(ra.finishedAt) : '';
    return '<div class="k-agent-box kind-refresh pending" style="flex-wrap:wrap;">' +
      '<span class="badge warn">↺ ' + L('1. Review veraltet', '1st review stale') + '</span>' +
      '<span><strong style="color:var(--text)">' + L('Vor letztem Handover', 'Before last handover') + '</strong>' + (when ? (' · ' + esc(when)) : '') + '</span>' +
      '<span class="badge warn">' + L('neues 1. Review nötig', 'needs new 1st review') + '</span>' +
      (detailed && ra.reportPath ? '<div style="width:100%;margin-top:5px;display:flex;gap:6px;align-items:center;"><button class="sm" type="button" onclick="event.stopPropagation();openReviewReportModal(\\'' + esc(id) + '\\')">📄 ' + L('Vorherigen Bericht ansehen', 'View previous report') + '</button></div>' : '') +
    '</div>';
  }
  if (ra.phase === 'abandoned') {
    const when = ra.startedAt ? relTime(ra.startedAt) : '';
    return '<div class="k-agent-box kind-refresh error" style="flex-wrap:wrap;">' +
      '<span class="badge err">⚠ ' + L('1. Review ohne Bericht', '1st review incomplete') + '</span>' +
      '<span><strong style="color:var(--text)">' + esc(who) + '</strong>' + (when ? (' · ' + L('gestartet ', 'started ') + esc(when)) : '') + '</span>' +
      '<span class="badge warn">' + L('neu anstoßen', 'retry review') + '</span>' +
    '</div>';
  }
  return '';
}

async function openReviewReportModal(crId) {
  try {
    const res = await api('/api/review-report?id=' + encodeURIComponent(crId));
    if (!res.ok) { showToast(res.error || 'Bericht nicht gefunden'); return; }
    await openConfirmDialog({
      title: 'Codex Read-Only-Review · ' + crId,
      bodyHtml:
        '<div class="muted" style="font-family:var(--mono);font-size:11px;">' + esc(res.path || '') + '</div>' +
        '<pre style="margin:0;max-height:60vh;overflow:auto;padding:10px;border-radius:8px;background:#0b0e14;border:1px solid var(--border);color:#dbe4f0;font-family:var(--mono);font-size:11.5px;white-space:pre-wrap;">' + esc(res.content || '') + '</pre>',
      confirmLabel: 'Schließen',
    });
  } catch (err) {
    showToast('Fehler beim Laden des Berichts: ' + err.message);
  }
}

function queueBoxHtml(itemId) {
  const job = queueJobForItem(itemId);
  if (!job) return '';
  const kindLbl = queueKindLabel(job.kind);
  if (job.status === 'running') {
    const dur = elapsedSecText(job.startedAt);
    return '<div class="k-agent-box kind-refresh">' +
      '<span class="badge cyan"><span class="wq-spin">⟳</span> ' + esc(kindLbl) + '</span>' +
      '<span><strong style="color:var(--text)">' + L('Läuft gerade', 'Running') + '</strong> · ' + esc(job.actor || 'console') + '</span>' +
      '<span class="badge cyan">' + L('in Arbeit', 'running') + '</span>' +
      '<span class="muted" style="margin-left:auto;">' + (dur ? L('seit ', 'for ') + esc(dur) : L('gestartet', 'started')) + '</span>' +
    '</div>';
  }
  if (job.status === 'pending') {
    const behind = job.waitingBehind ? (' · ' + L('hinter: ', 'behind: ') + job.waitingBehind) : '';
    return '<div class="k-agent-box kind-refresh pending">' +
      '<span class="badge warn">⏳ ' + esc(kindLbl) + '</span>' +
      '<span><strong style="color:var(--text)">' + L('Wartet in Queue', 'Queued') + ' (#' + esc(job.position) + ')</strong>' + esc(behind) + '</span>' +
      '<span class="badge warn">pending</span>' +
      '<span class="muted" style="margin-left:auto;">' + esc(elapsedSecText(job.queuedAt)) + '</span>' +
    '</div>';
  }
  if (job.status === 'done') {
    const dur = elapsedSecText(job.startedAt || job.queuedAt, job.finishedAt);
    return '<div class="k-agent-box kind-refresh done">' +
      '<span class="badge ok">✓ ' + esc(kindLbl) + '</span>' +
      '<span>' + esc(job.output || L('Abgeschlossen', 'Completed')) + '</span>' +
      '<span class="muted" style="margin-left:auto;">' + esc(dur) + '</span>' +
    '</div>';
  }
  if (job.status === 'error') {
    const dur = elapsedSecText(job.startedAt || job.queuedAt, job.finishedAt);
    return '<div class="k-agent-box kind-refresh error">' +
      '<span class="badge err">✕ ' + esc(kindLbl) + '</span>' +
      '<span style="color:var(--red)">' + esc(job.error || L('Fehlgeschlagen', 'Failed')) + '</span>' +
      '<span class="muted" style="margin-left:auto;">' + esc(dur) + '</span>' +
    '</div>';
  }
  return '';
}

function refreshBtnHtml(id, opts = {}) {
  const job = queueJobForItem(id, 'refresh');
  const stop = opts.stopProp ? 'event.stopPropagation();' : '';
  const extraCls = opts.cls ? (' ' + opts.cls) : '';
  if (job && job.status === 'running') {
    return '<button class="sm' + extraCls + '" disabled title="' + esc(L('Refresh läuft gerade', 'Refresh running')) + '"><span class="wq-spin">⟳</span> ' + L('Läuft…', 'Running…') + '</button>';
  }
  if (job && job.status === 'pending') {
    return '<button class="sm warn" disabled title="' + esc(L('Wartet in der Working Queue', 'Waiting in Working Queue')) + '">⏳ #' + esc(job.position) + '</button>';
  }
  return '<button class="sm' + extraCls + '" onclick="' + stop + 'doRefreshCr(' + esc(JSON.stringify(id)) + ')">' + (opts.icon ? '↻ ' : '') + 'Refresh</button>';
}

function renderWorkingQueue() {
  const box = document.getElementById('workingQueueBox');
  const meta = document.getElementById('wqMeta');
  if (!box) return;
  const held = state?.board?.allHeld ?? [];
  const activeJob = workingQueue?.active ?? null;
  const pendingJobs = workingQueue?.pending ?? [];
  const recentJobs = (workingQueue?.recent ?? []).slice(0, 5);

  const activeCount = held.length + (activeJob ? 1 : 0);
  pruneDispatchedReturns();
  const returnCards = (boardState?.cards || []).filter(c => c.returnState);
  const runningReviews = (boardState?.cards || []).filter(c => c.reviewActivity?.phase === 'running');
  const readyReviews = (boardState?.cards || []).filter(c => c.reviewActivity?.phase === 'ready_for_lead');
  const totalActiveCount = activeCount + runningReviews.length;
  const pendingReturnsCount = returnCards.filter(c => c.returnState?.phase !== 'in_progress').length + dispatchedReturns.size;
  if (meta) {
    meta.textContent = totalActiveCount + ' ' + L('aktiv', 'active') + ' · ' + pendingJobs.length + ' ' + L('wartend', 'pending') +
      (readyReviews.length > 0 ? (' · ' + readyReviews.length + ' bereit für Lead') : '') +
      (returnCards.length + dispatchedReturns.size > 0 ? (' · ' + (returnCards.length + dispatchedReturns.size) + ' Return') : '');
  }

  const parts = [];
  if (activeJob || held.length > 0 || runningReviews.length > 0) {
    const rows = [];
    if (activeJob) {
      const clickAttr = activeJob.itemId ? (' style="cursor:pointer" onclick="openCardInBoard(\\'' + esc(activeJob.itemId) + '\\')"') : '';
      rows.push(
        '<div class="wq-row running"' + clickAttr + '>' +
          '<span class="badge cyan"><span class="wq-spin">⟳</span> ' + esc(queueKindLabel(activeJob.kind)) + '</span>' +
          (activeJob.itemId ? '<span class="id-tag">' + esc(activeJob.itemId) + '</span>' : '') +
          '<strong>' + esc(activeJob.label) + '</strong>' +
          '<span class="badge cyan">' + L('läuft', 'running') + '</span>' +
          '<span class="muted" style="margin-left:auto;font-family:var(--mono);font-size:11px;">' + esc(activeJob.actor || 'console') + ' · ' + esc(elapsedSecText(activeJob.startedAt)) + '</span>' +
        '</div>'
      );
    }
    for (const c of runningReviews) {
      const ra = c.reviewActivity;
      rows.push(
        '<div class="wq-row running" style="cursor:pointer" onclick="openCardInBoard(\\'' + esc(c.id) + '\\')">' +
          '<span class="badge warn"><span class="wq-spin">⟳</span> Review (read-only)</span>' +
          '<span class="id-tag">' + esc(c.displayId) + '</span>' +
          '<span style="flex:1;min-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(tx(c.title)) + '</span>' +
          '<span style="font-family:var(--mono);font-size:11px;color:var(--cyan);">' + esc(ra.tool || 'codex') + (ra.actor ? (' · ' + esc(ra.actor)) : '') + '</span>' +
          '<span class="badge warn">' + L('prüft', 'reviewing') + '</span>' +
          '<span class="muted" style="font-family:var(--mono);font-size:11px;">' + esc(elapsedSecText(ra.startedAt)) + '</span>' +
        '</div>'
      );
    }
    for (const h of held) {
      const cardMatch = (boardState?.cards || []).find(x => x.id === h.id) || null;
      const ra = cardMatch?.reviewActivity || null;
      const isPassiveLeadHold = Boolean(cardMatch?.column === 'review' && h.role === 'lead' && !ra?.leadReview?.active);
      const kindCls = h.workKind === 'review' ? 'warn' : h.workKind === 'plan' ? 'purple' : h.workKind === 'refresh' ? 'cyan' : 'ok';
      const stale = h.sessionState === 'gone' || h.sessionState === 'stopped';
      const statusBadgeCls = stale ? 'err' : isPassiveLeadHold ? 'cyan' : 'ok';
      const statusBadgeTxt = stale
        ? ('⚠ ' + h.sessionState)
        : isPassiveLeadHold
          ? (ra?.phase === 'running' ? L('Claim (1. Review läuft)', 'Claim (1st review running)') : ra?.phase === 'ready_for_lead' ? L('Claim · wartet auf Lead', 'Claim · awaiting Lead') : L('Claim gehalten', 'Claim held'))
          : L('in Arbeit', 'active');
      rows.push(
        '<div class="wq-row agent' + (stale ? ' error' : '') + '" style="cursor:pointer" onclick="openCardInBoard(\\'' + esc(h.id) + '\\')">' +
          '<span class="badge ' + kindCls + '">' + esc(isPassiveLeadHold ? L('Claim', 'Claim') : h.workKindLabel) + '</span>' +
          '<span class="id-tag">' + esc(h.displayId) + '</span>' +
          '<span style="flex:1;min-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(tx(h.title || h.id)) + '</span>' +
          '<span style="font-family:var(--mono);font-size:11px;color:var(--cyan);">' + esc(h.tool) + ' · ' + esc(h.actor) + '</span>' +
          '<span class="badge ' + (h.executorMode === 'worker' ? 'cyan' : '') + '">' + esc(h.executorLabel) + '</span>' +
          '<span class="badge ' + statusBadgeCls + '">' + esc(statusBadgeTxt) + '</span>' +
        '</div>'
      );
    }
    parts.push('<div class="wq-group"><div class="wq-label">' + L('Gerade in Arbeit', 'In progress') + ' (' + totalActiveCount + ')</div>' + rows.join('') + '</div>');
  }

  if (readyReviews.length > 0) {
    parts.push(
      '<div class="wq-group"><div class="wq-label">' + L('1. Review (Codex) erledigt · bereit für Lead-Review', '1st review (Codex) done · ready for Lead review') + ' (' + readyReviews.length + ')</div>' +
      readyReviews.map(c => {
        const ra = c.reviewActivity;
        const leadActive = Boolean(ra.leadReview?.active);
        return '<div class="wq-row done" style="cursor:pointer" onclick="openCardInBoard(\\'' + esc(c.id) + '\\')">' +
          '<span class="badge ok">✓ 1. Review</span>' +
          '<span class="id-tag">' + esc(c.displayId) + '</span>' +
          '<span style="flex:1;min-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(tx(c.title)) + '</span>' +
          '<span class="badge ' + (leadActive ? 'ok' : 'cyan') + '">' + (leadActive ? L('Lead prüft', 'Lead reviewing') : L('bereit für Lead', 'ready for Lead')) + '</span>' +
          '<span class="muted" style="font-family:var(--mono);font-size:11px;">' + esc(ra.finishedAt ? relTime(ra.finishedAt) : '') + '</span>' +
        '</div>';
      }).join('') +
      '</div>'
    );
  }

  if (pendingJobs.length > 0) {
    parts.push(
      '<div class="wq-group"><div class="wq-label">' + L('Wartend in Queue', 'Pending in queue') + ' (' + pendingJobs.length + ')</div>' +
      pendingJobs.map(j => {
        const clickAttr = j.itemId ? (' style="cursor:pointer" onclick="openCardInBoard(\\'' + esc(j.itemId) + '\\')"') : '';
        return '<div class="wq-row pending"' + clickAttr + '>' +
          '<span class="badge warn">⏳ #' + esc(j.position) + '</span>' +
          '<span class="badge">' + esc(queueKindLabel(j.kind)) + '</span>' +
          (j.itemId ? '<span class="id-tag">' + esc(j.itemId) + '</span>' : '') +
          '<strong>' + esc(j.label) + '</strong>' +
          (j.waitingBehind ? '<span class="muted" style="font-size:11px;">' + L('wartet hinter: ', 'waiting behind: ') + esc(j.waitingBehind) + '</span>' : '') +
          '<span class="muted" style="margin-left:auto;font-family:var(--mono);font-size:11px;">' + esc(elapsedSecText(j.queuedAt)) + '</span>' +
        '</div>';
      }).join('') +
      '</div>'
    );
  }

  if (returnCards.length > 0 || dispatchedReturns.size > 0) {
    const rRows = [];
    for (const [id, disp] of dispatchedReturns.entries()) {
      if (returnCards.some(c => c.id === id)) continue;
      rRows.push(
        '<div class="wq-row pending" style="cursor:pointer" onclick="openCardInBoard(\\'' + esc(id) + '\\')">' +
          '<span class="badge warn">↩ Return</span>' +
          '<span class="id-tag">' + esc(id) + '</span>' +
          '<span style="flex:1;min-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(disp.reason || L('Rückgabe an Lead gesendet', 'Return sent to Lead')) + '</span>' +
          '<span class="badge warn">pending</span>' +
          '<span class="muted" style="margin-left:auto;font-family:var(--mono);font-size:11px;">' + esc(elapsedSecText(disp.at)) + '</span>' +
        '</div>'
      );
    }
    for (const c of returnCards) {
      const rs = c.returnState;
      const isActive = rs.phase === 'in_progress';
      const isBlocked = rs.phase === 'blocked';
      const rowCls = isActive ? 'agent' : isBlocked ? 'error' : 'pending';
      const statusBadge = isActive
        ? '<span class="badge ok">' + L('in Bearbeitung', 'active') + '</span>'
        : isBlocked
          ? '<span class="badge err">' + L('blockiert', 'blocked') + '</span>'
          : '<span class="badge warn">pending</span>';
      const who = isActive && c.holder
        ? (c.holder.tool + ' · ' + c.holder.actor)
        : (rs.openFindings.length + ' ' + L('Befund(e)', 'finding(s)'));
      rRows.push(
        '<div class="wq-row ' + rowCls + '" style="cursor:pointer" onclick="openCardInBoard(\\'' + esc(c.id) + '\\')">' +
          '<span class="badge ' + (isActive ? 'ok' : isBlocked ? 'err' : 'warn') + '">↩ Return</span>' +
          '<span class="id-tag">' + esc(c.displayId) + '</span>' +
          '<span style="flex:1;min-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(tx(c.title)) + '</span>' +
          '<span style="font-family:var(--mono);font-size:11px;color:' + (isActive ? 'var(--cyan)' : 'var(--muted)') + ';">' + esc(who) + '</span>' +
          statusBadge +
        '</div>'
      );
    }
    if (rRows.length > 0) {
      parts.push('<div class="wq-group"><div class="wq-label">' + L('Rückgaben / Nachbesserungen (Returns)', 'Returns / Repairs') + ' (' + rRows.length + (pendingReturnsCount > 0 ? (', ' + pendingReturnsCount + ' pending') : '') + ')</div>' + rRows.join('') + '</div>');
    }
  }

  if (recentJobs.length > 0) {
    parts.push(
      '<div class="wq-group"><div class="wq-label">' + L('Kürzlich abgeschlossen', 'Recently finished') + '</div>' +
      recentJobs.map(j => {
        const isErr = j.status === 'error';
        const dur = elapsedSecText(j.startedAt || j.queuedAt, j.finishedAt);
        const clickAttr = j.itemId ? (' style="cursor:pointer" onclick="openCardInBoard(\\'' + esc(j.itemId) + '\\')"') : '';
        return '<div class="wq-row' + (isErr ? ' error' : '') + '"' + clickAttr + '>' +
          '<span class="badge ' + (isErr ? 'err' : 'ok') + '">' + (isErr ? '✕' : '✓') + ' ' + esc(queueKindLabel(j.kind)) + '</span>' +
          (j.itemId ? '<span class="id-tag">' + esc(j.itemId) + '</span>' : '') +
          '<span style="flex:1;min-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' + (isErr ? 'color:var(--red);' : '') + '">' + esc(isErr ? (j.error || j.label) : (j.output || j.label)) + '</span>' +
          '<span class="muted" style="font-family:var(--mono);font-size:11px;">' + esc(dur) + '</span>' +
        '</div>';
      }).join('') +
      '</div>'
    );
  }

  setHtmlIfChanged(box, parts.length > 0
    ? parts.join('')
    : '<div class="muted">' + L('Keine laufenden Jobs oder gehaltenen Items in der Queue.', 'No active jobs or held items in the queue.') + '</div>',
    { keepScroll: true }
  );
}

function applyWorkingQueueUpdate(nextQueue) {
  if (!nextQueue) return;
  workingQueue = nextQueue;
  renderWorkingQueue();
  if (state) renderCrsOnly();
  if (boardState && activeTab === 'board') renderBoard();
  if (drawerCardId && boardState) renderDrawer();
  if (crRev.open && crRev.overview) {
    renderCrHeader();
    renderCrSummary();
    const doneJob = (nextQueue.recent || []).find(j =>
      j.itemId === crRev.overview.id && j.kind === 'refresh' && j.finishedAt && j.id !== crRev._lastReloadedRefreshId
    );
    if (doneJob) {
      crRev._lastReloadedRefreshId = doneJob.id;
      void loadCrOverview(crRev.overview.id, crRev.activeCommit || null);
    }
  }
}

async function doRefreshCr(id) {
  const res = await api('/api/cr/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, session: state?.selectedSessionId ?? null }),
  });
  if (res.queue) applyWorkingQueueUpdate(res.queue);
  if (res.ok) {
    const job = res.job;
    if (job && job.status === 'pending') {
      showToast('⏳ Refresh eingereiht (#' + job.position + '): ' + id);
    } else if (res.deduplicated) {
      showToast('⟳ Refresh für ' + id + ' läuft bereits');
    } else {
      showToast('⟳ Refresh gestartet für ' + id);
    }
  } else {
    showToast('Refresh fehlgeschlagen: ' + (res.error || 'unbekannt'));
  }
}

async function doBoardSync() {
  const btn = document.getElementById('syncNowBtn');
  if (btn) { btn.disabled = true; btn.textContent = '⇅ Sync…'; }
  const remoteName = state?.syncStatus?.remote || 'origin';
  const targetBranch = state?.syncStatus?.targetBranch || 'main';
  showToast('Synchronisiere Board + prüfe ' + remoteName + '/' + targetBranch + '…');
  try {
    const res = await api('/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: state?.selectedSessionId ?? null }),
    });
    if (res.ok) {
      const s = res.syncStatus;
      const drift = s ? (' · ' + (s.targetBranch || targetBranch) + ' ↑' + s.gitAhead + ' ↓' + s.gitBehind) : '';
      showToast('✓ Board-Sync abgeschlossen' + drift);
      await refreshActive(true);
    } else {
      showToast('Sync-Fehler: ' + (res.error || 'unbekannt'));
    }
  } catch (err) {
    showToast('Sync-Fehler: ' + err.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '⇅ Sync'; }
  }
}

async function assignItem(id, mode, person) {
  const verb = mode === 'send' ? ('in Inbox von ' + person + ' senden') : ('in Queue ' + person + ' verschieben');
  showToast(id + ' ' + verb + '…');
  const res = await api('/api/assign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, mode, person, session: state?.selectedSessionId ?? null }),
  });
  if (res.ok) {
    showToast('✓ ' + id + ' → ' + (mode === 'send' ? 'Inbox ' : 'Queue ') + person);
    detailCache.delete(id);
    await refreshActive(true);
  } else {
    showToast('Zuweisung fehlgeschlagen: ' + (res.error || 'unbekannt'));
  }
}

async function toggleDetail(id) {
  if (openDetails.has(id)) {
    openDetails.delete(id);
    render();
    return;
  }
  openDetails.add(id);
  if (!detailCache.has(id)) {
    detailCache.set(id, { loading: true });
    render();
    const res = await api('/api/item/' + encodeURIComponent(id) + (selectedSession ? '?session=' + encodeURIComponent(selectedSession) : ''));
    detailCache.set(id, res);
  }
  render();
}

function toggleForYou() {
  showAllForYou = !showAllForYou;
  render();
}

function reviewReportsSectionHtml(d, card) {
  const rr = d?.reviewReports;
  if (!rr) return '';
  const hasCodex = Boolean(rr.codex);
  const hasLead = Array.isArray(rr.lead) && rr.lead.length > 0;
  const isInReview = card?.status === 'in_review';
  if (!hasCodex && !hasLead && !isInReview) return '';

  const blocks = [];
  if (rr.codex) {
    const cx = rr.codex;
    const when = cx.finishedAt ? relTime(cx.finishedAt) : '';
    const statusPill = cx.stale
      ? '<span class="badge warn">↺ ' + L('Veraltet (vor letztem Handover)', 'Stale (before last handover)') + '</span>'
      : '<span class="badge ok">✓ ' + L('1. Review (Codex) abgeschlossen', '1st review (Codex) completed') + '</span>';
    blocks.push(
      '<div class="dec-section" style="border-color:' + (cx.stale ? 'rgba(251,191,36,0.45)' : 'rgba(56,189,248,0.45)') + ';display:grid;gap:7px;">' +
        '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
          statusPill +
          (when ? '<span class="muted" style="font-family:var(--mono);font-size:11px;">' + esc(when) + '</span>' : '') +
          '<span class="muted" style="margin-left:auto;font-family:var(--mono);font-size:10.5px;">codex-review.md</span>' +
        '</div>' +
        '<div style="font-size:12px;line-height:1.5;color:#e2e8f0;white-space:pre-wrap;">' + formatProse(tx(cx.summary || '', card?.id || d.id, true)) + '</div>' +
        '<details style="margin-top:2px;">' +
          '<summary style="cursor:pointer;font-size:11.5px;color:var(--cyan);user-select:none;">📄 ' + L('Vollständigen Codex-Bericht aufklappen', 'Expand full Codex report') + '</summary>' +
          '<pre style="margin:6px 0 0;max-height:360px;overflow:auto;padding:9px;border-radius:6px;background:#0b0e14;border:1px solid var(--border);color:#dbe4f0;font-family:var(--mono);font-size:11px;white-space:pre-wrap;">' + esc(cx.fullText || '') + '</pre>' +
        '</details>' +
      '</div>'
    );
  }

  if (hasLead) {
    for (const lv of rr.lead) {
      const isPass = lv.kind === 'pass';
      const when = lv.createdAt ? relTime(lv.createdAt) : '';
      blocks.push(
        '<div class="dec-section" style="border-color:' + (isPass ? 'rgba(74,222,128,0.45)' : 'rgba(251,191,36,0.5)') + ';display:grid;gap:6px;">' +
          '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
            '<span class="badge ' + (isPass ? 'ok' : 'warn') + '">' + (isPass ? '✓ Lead-Review: PASS' : '↩ Lead-Review: RETURN') + '</span>' +
            '<span class="muted" style="font-family:var(--mono);font-size:11px;">' + esc(lv.author) + (when ? (' · ' + esc(when)) : '') + '</span>' +
          '</div>' +
          '<div style="font-size:12px;line-height:1.5;color:#e2e8f0;white-space:pre-wrap;">' + formatProse(tx(lv.text || '', card?.id || d.id, true)) + '</div>' +
        '</div>'
      );
    }
  } else if (isInReview && rr.codex && !rr.codex.stale) {
    const leadActive = Boolean(card?.reviewActivity?.leadReview?.active);
    const leadStarted = card?.reviewActivity?.leadReview?.startedAt || null;
    const leadDur = leadStarted ? elapsedSecText(leadStarted) : '';
    blocks.push(
      '<div class="dec-section" style="border-color:' + (leadActive ? 'rgba(56,189,248,0.65)' : 'rgba(56,189,248,0.35)') + ';display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
        '<span class="badge cyan">' + (leadActive ? ('<span class="wq-spin">⟳</span> ' + L('Lead-Review läuft', 'Lead review active')) : L('⏳ Bereit für Lead-Review', '⏳ Ready for Lead review')) + '</span>' +
        '<span class="muted" style="font-size:11.5px;">' + (leadActive ? (L('Lead führt die Gegenprüfung durch', 'Lead is verifying the 1st review') + (leadDur ? (' · ' + L('seit ', 'for ') + esc(leadDur)) : '')) : L('1. Review liegt vor — Lead-Gegenprüfung steht noch aus.', '1st review complete — awaiting Lead verification.')) + '</span>' +
        (!leadActive && card?.id ? '<button class="sm primary" style="margin-left:auto;" onclick="pushFromBoard(\\'' + esc(card.id) + '\\', \\'lead-review\\')">Push → Lead-Review</button>' : '') +
      '</div>'
    );
  }

  if (blocks.length === 0) return '';
  return '<div style="display:grid;gap:8px;">' + blocks.join('') + '</div>';
}

function detailHtml(id) {
  if (!openDetails.has(id)) return '';
  const d = detailCache.get(id);
  if (!d || d.loading) return '<div class="detail-box">' + L('Lade Details…', 'Loading details…') + '</div>';
  if (d.error && !d.slot) return '<div class="detail-box" style="color:var(--red)">' + esc(d.error) + '</div>';
  const card = (boardState?.cards || []).find(x => x.id === id) || null;
  const revHtml = reviewReportsSectionHtml(d, card);
  const lines = d.slot ? [...d.slot.lines, '', d.slot.facts, d.slot.linked].filter(Boolean).join('\\n') : (d.plain || '');
  return (revHtml ? '<div style="margin-top:8px;">' + revHtml + '</div>' : '') +
    '<div class="detail-box">' + esc(tx(lines, id, true)) + '</div>';
}

function render() {
  if (!state) return;

  // Topbar
  const dot = document.getElementById('ptyDot');
  const badge = document.getElementById('ptyBadge');
  if (state.targetPty) {
    dot.className = 'dot ok';
    badge.className = 'pill linked';
    badge.textContent = 'PTY verbunden · ' + (state.targetPty.name || state.targetPty.tool || 'pty') + ' · PID ' + state.targetPty.pid;
  } else {
    const ptyCount = (state.allPtys || []).length;
    dot.className = ptyCount > 0 ? 'dot ok' : 'dot off';
    badge.className = ptyCount > 0 ? 'pill linked' : 'pill';
    badge.textContent = ptyCount > 0
      ? (ptyCount + ' Agent-PTY(s) verbunden · Lead ohne Wrapper')
      : 'Copy-Fallback · starte Sessions mit agents wrap <tool> für Direkt-Push';
  }
  document.getElementById('updatedAt').textContent = 'Stand ' + new Date(state.updatedAt).toLocaleTimeString('de-DE');

  // Sync & Git target-branch drift badges
  const ss = state.syncStatus;
  const syncEl = document.getElementById('syncBadge');
  const syncBtn = document.getElementById('syncNowBtn');
  const driftEl = document.getElementById('gitDriftBadge');
  const targetBranch = ss?.targetBranch || 'main';
  const remoteName = ss?.remote || 'origin';
  if (syncBtn) {
    syncBtn.style.display = ss?.shared ? 'inline-block' : 'none';
  }
  if (ss && syncEl) {
    syncEl.style.display = 'inline-flex';
    if (ss.shared) {
      const pullTxt = ss.lastPullAt ? relTime(ss.lastPullAt) : 'unbekannt';
      const mbWarn = ss.storeMb && ss.storeMb >= 800 ? (' · ' + ss.storeMb + ' MB') : '';
      syncEl.className = 'pill ' + (ss.storeMb && ss.storeMb >= 950 ? 'warn' : 'linked');
      syncEl.textContent = '⇅ Shared (' + remoteName + ') · ' + pullTxt + mbWarn;
      syncEl.title = 'Person: ' + (ss.person || '?') + ' · Store: ' + (ss.storeMb ?? '?') + ' MB · Letzter Pull: ' + (ss.lastPullAt || '-');
    } else {
      syncEl.className = 'pill';
      syncEl.textContent = 'Lokal (nicht geteilt)';
    }
  }
  if (ss && driftEl) {
    driftEl.style.display = 'inline-flex';
    if (ss.gitAhead === 0 && ss.gitBehind === 0) {
      driftEl.className = 'pill';
      driftEl.textContent = targetBranch + ' = ' + remoteName;
    } else {
      const parts = [];
      if (ss.gitAhead > 0) parts.push('↑' + ss.gitAhead + ' lokal');
      if (ss.gitBehind > 0) parts.push('↓' + ss.gitBehind + ' auf ' + remoteName);
      driftEl.className = 'pill ' + (ss.gitBehind > 0 ? 'err' : 'warn');
      driftEl.textContent = targetBranch + ' ' + parts.join(' · ');
      driftEl.title = ss.gitBehind > 0
        ? remoteName + '/' + targetBranch + ' hat neue Commits — vor neuen Claims git pull --ff-only ' + remoteName + ' ' + targetBranch + ' ausführen'
        : 'Lokale Commits auf ' + targetBranch + ' noch nicht gepusht — git push ' + remoteName + ' ' + targetBranch + ' teilen';
    }
  }

  const sel = document.getElementById('sessionSelect');
  const sessions = state.board?.sessions ?? [];
  sel.innerHTML = sessions.map(s =>
    '<option value="' + esc(s.session) + '"' + (s.selected ? ' selected' : '') + '>' +
    esc(s.role + ' · ' + s.tool + ' · ' + s.actor + (s.pty ? ' ●PTY' : '')) + '</option>'
  ).join('');
  sel.onchange = () => { selectedSession = sel.value; void loadState(); };

  // Errors
  const errs = [...(state.errors || []), ...(state.roundError ? [state.roundError] : [])];
  document.getElementById('errorsBox').innerHTML = errs.map(e => '<div class="err-banner">' + esc(e) + '</div>').join('');

  // Board counts & pipeline
  const b = state.board;
  document.getElementById('boardMeta').textContent = b?.prefix ? (b.prefix + ' · ' + state.repoRoot) : state.cwd;
  const pipeEl = document.getElementById('pipelineBox');
  if (!b || b.isMissing) {
    if (pipeEl) pipeEl.innerHTML = '';
    document.getElementById('countsBox').innerHTML = '<div class="muted">Kein .beads-Board gefunden.</div>';
  } else {
    const allCountItems = b.counts.flatMap(g => g.items || []);
    const byKey = Object.fromEntries(allCountItems.map(it => [it.key, it]));
    const qCnt = byKey.questions?.ready || 0;
    const relCnt = getAwaitingReleaseCount();
    const planReady = byKey.toPlan?.ready || 0;
    const planInForce = typeof decisionsState?.counts?.inForce === 'number' ? decisionsState.counts.inForce : 0;
    const implReady = byKey.toImplement?.ready || 0;
    const implHeld = byKey.toImplement?.held || 0;
    const implWait = byKey.toImplement?.waiting || 0;
    const revCnt = byKey.toReview?.ready || 0;
    const accCnt = byKey.toAccept?.ready || 0;
    if (pipeEl) {
      const implSub = implHeld > 0
        ? (implHeld + ' ' + L('aktiv', 'active') + (implWait > 0 ? (' · ' + implWait + 'w') : ''))
        : (implWait > 0 ? (implWait + ' ' + L('wartend', 'waiting')) : L('Im Board öffnen', 'Open in Board'));
      pipeEl.innerHTML =
        '<div class="pipeline-bar">' +
          '<div class="pipe-step' + (qCnt > 0 ? ' hot-cyan' : '') + '" role="button" tabindex="0" onclick="openDecisionsScope(\\'open\\')">' +
            '<span class="pk">' + L('Offene Fragen', 'Open Questions') + '</span>' +
            '<span class="pv">' + qCnt + '</span>' +
            '<span class="ps">' + L('Entscheidungen', 'Decisions') + '</span>' +
          '</div>' +
          '<span class="pipe-arrow">→</span>' +
          '<div class="pipe-step' + (relCnt > 0 ? ' hot-warn' : '') + '" role="button" tabindex="0" onclick="openDecisionsScope(\\'awaiting_release\\')">' +
            '<span class="pk">' + L('Wartet auf Release', 'Awaiting Release') + '</span>' +
            '<span class="pv" style="' + (relCnt > 0 ? 'color:var(--warn);' : '') + '">' + relCnt + '</span>' +
            '<span class="ps">' + (relCnt > 0 ? L('Bereit für Freigabe', 'Ready to release') : L('nichts offen', 'none pending')) + '</span>' +
            (relCnt > 0 ? '<button type="button" class="pipe-act primary" onclick="event.stopPropagation();sendSkill(\\'release-round\\', true)">Release ↵</button>' : '') +
          '</div>' +
          '<span class="pipe-arrow">→</span>' +
          '<div class="pipe-step' + (planReady > 0 || planInForce > 0 ? ' hot-cyan' : '') + '" role="button" tabindex="0" onclick="openDecisionsScope(\\'in_force\\')">' +
            '<span class="pk">' + L('Zu planen', 'To Plan') + '</span>' +
            '<span class="pv">' + (planReady > 0 ? planReady : planInForce) + '</span>' +
            '<span class="ps">' + (planInForce > 0 ? (planInForce + ' ' + L('in Kraft', 'in force')) : L('Rulings → CRs', 'Rulings → CRs')) + '</span>' +
            ((planReady > 0 || planInForce > 0) ? '<button type="button" class="pipe-act" onclick="event.stopPropagation();triggerPlanNext()">Planen ↵</button>' : '') +
          '</div>' +
          '<span class="pipe-arrow">→</span>' +
          '<div class="pipe-step' + (implReady > 0 ? ' hot-lime' : (implHeld > 0 ? ' hot-cyan' : '')) + '" role="button" tabindex="0" onclick="setTab(\\'board\\')">' +
            '<span class="pk">' + L('Implementieren', 'Implement') + '</span>' +
            '<span class="pv" style="' + (implReady > 0 ? 'color:var(--lime);' : '') + '">' + implReady + '</span>' +
            '<span class="ps">' + implSub + '</span>' +
            (implReady > 0
              ? '<button type="button" class="pipe-act primary" onclick="event.stopPropagation();triggerImplementerStart(\\'next\\')">Impl starten ↵</button>'
              : (implWait > 0 ? '<button type="button" class="pipe-act" onclick="event.stopPropagation();triggerImplementerStart(\\'watch\\')">Watch ↵</button>' : '')) +
          '</div>' +
          '<span class="pipe-arrow">→</span>' +
          '<div class="pipe-step' + (revCnt > 0 ? ' hot-lime' : '') + '" role="button" tabindex="0" onclick="setTab(\\'board\\')">' +
            '<span class="pk">Review</span>' +
            '<span class="pv" style="' + (revCnt > 0 ? 'color:var(--lime);' : '') + '">' + revCnt + '</span>' +
            '<span class="ps">' + L('Im Board öffnen', 'Open in Board') + '</span>' +
            (revCnt > 0 ? '<button type="button" class="pipe-act" onclick="event.stopPropagation();triggerReviewerStart()">Review ↵</button>' : '') +
          '</div>' +
          '<span class="pipe-arrow">→</span>' +
          '<div class="pipe-step' + (accCnt > 0 ? ' hot-lime' : '') + '" role="button" tabindex="0" onclick="setTab(\\'board\\')">' +
            '<span class="pk">Accept</span>' +
            '<span class="pv" style="' + (accCnt > 0 ? 'color:var(--lime);' : '') + '">' + accCnt + '</span>' +
            '<span class="ps">' + L('Bereit zum Landen', 'Ready to land') + '</span>' +
          '</div>' +
        '</div>';
    }
    document.getElementById('countsBox').innerHTML = b.counts.map(g =>
      '<div class="count-row"><div class="count-group-label">' + esc(g.group) + '</div>' +
      g.items.map(it => {
        const totalDec = it.key === 'decided' ? ((it.ready || 0) + (it.held || 0) + (it.waiting || 0)) : it.ready;
        const hi = (totalDec > 0 && ['toAccept','toReview','decided'].includes(it.key));
        return '<div class="stat' + (hi ? ' hi' : '') + '"><div class="k">' + esc(it.label) + '</div><div class="v">' + esc(it.text) + '</div></div>';
      }).join('') + '</div>'
    ).join('');
    updateReleaseRoundControls();
    const notes = [];
    if (b.sync) notes.push('<span class="badge warn">sync: ' + esc(b.sync) + '</span>');
    if (b.queues) notes.push('<span class="badge">' + esc(b.queues) + '</span>');
    if (b.scratch) notes.push('<span class="badge">' + esc(b.scratch.startsWith('scratch:') ? b.scratch : 'scratch: ' + b.scratch) + '</span>');
    if (b.staleHolds.length > 0) {
      notes.push('<span class="badge warn">stale holds: ' + esc(b.staleHolds.map(h => h.displayId + ' (' + h.actor + ')').join(', ')) + '</span>');
    }
    document.getElementById('noticesBox').innerHTML = notes.join('');
  }

  // Sessions
  const ptyCount = (state.allPtys || []).length;
  document.getElementById('sessionsMeta').textContent = sessions.length + ' live · ' + ptyCount + ' PTY';
  document.getElementById('sessionsBox').innerHTML = sessions.length === 0
    ? '<div class="muted">Keine aktiven Sessions registriert.</div>'
    : '<table><thead><tr><th>Role</th><th>Tool</th><th>Actor</th><th>Pulls</th><th>Holds</th><th>Workers</th><th>State</th><th>PTY</th><th></th></tr></thead><tbody>' +
      sessions.map(s =>
        '<tr class="' + (s.selected ? 'selected' : '') + '" style="cursor:pointer" onclick="selectedSession=\\'' + esc(s.session) + '\\';loadState()">' +
        '<td>' + esc(s.roleShort) + '</td>' +
        '<td>' + esc(s.tool || '?') + '</td>' +
        '<td style="color:var(--cyan)">' + esc(s.actor) + '</td>' +
        '<td>' + esc(s.pullsShort) + '</td>' +
        '<td>' + esc(s.holds) + '</td>' +
        '<td>' + esc(s.workers ? (s.workers.active + '/' + s.workers.cap) : '-') + '</td>' +
        '<td class="st-' + esc(s.state || 'gone') + '">' + esc(s.state || 'unknown') + '</td>' +
        '<td>' + (s.pty ? '<span style="color:var(--lime)" title="PID ' + esc(s.pty.pid) + '">●' + (s.pty.name ? ' ' + esc(s.pty.name) : '') + '</span>' : '<span class="muted">·</span>') + '</td>' +
        '<td><button class="sm" onclick="event.stopPropagation();selectPushTarget(\\'session:' + esc(s.session) + '\\', true)">Push</button></td>' +
        '</tr>'
      ).join('') + '</tbody></table>';

  // Agent Push target dropdown
  const pushTargets = getPushTargets();
  const pushSel = document.getElementById('pushTargetSelect');
  if (pushSel) {
    if (!selectedPushTarget || !pushTargets.some(t => t.key === selectedPushTarget)) {
      if (pendingPushContext?.kind) {
        const { target: wfMatch } = pickWorkflowPushTarget(pendingPushContext.kind, pushTargets);
        selectedPushTarget = wfMatch ? wfMatch.key : null;
      } else {
        const def = pushTargets.find(t => t.hasPty && t.role !== 'lead')
          || pushTargets.find(t => t.hasPty)
          || pushTargets.find(t => t.role !== 'lead')
          || pushTargets[0];
        selectedPushTarget = def ? def.key : null;
      }
    }
    pushSel.innerHTML = pushTargets.length === 0
      ? '<option value="">Keine Agents verbunden</option>'
      : '<option value=""' + (!selectedPushTarget ? ' selected' : '') + '>— Agent wählen —</option>' +
        pushTargets.map(t =>
          '<option value="' + esc(t.key) + '"' + (t.key === selectedPushTarget ? ' selected' : '') + '>' + esc(t.label) + '</option>'
        ).join('');
    pushSel.onchange = () => { selectedPushTarget = pushSel.value || null; renderPushMatchBadge(); };
    renderPushMatchBadge();
  }

  // Sync working queue snapshot from /api/state
  if (state.workingQueue) workingQueue = state.workingQueue;
  renderWorkingQueue();

  // Change Requests
  renderCrsOnly();

  // Round / Proposals
  const r = state.round;
  if (r.open) {
    document.getElementById('roundTitle').textContent = r.noun + ' ' + (r.round || '');
    document.getElementById('roundMeta').textContent = r.words || '';
    const parts = [];
    if (r.title) parts.push('<div style="font-weight:700;margin-bottom:4px;">' + esc(r.title) + '</div>');
    if (r.summary) parts.push('<div class="muted" style="margin-bottom:8px;">' + esc(r.summary) + '</div>');
    if (r.waitingOnAnswer) parts.push('<div class="badge warn" style="margin-bottom:8px;display:inline-block;">● Wartet auf deine Antwort (Batch ' + esc(r.batchMarker) + ')</div>');
    for (const rec of r.records) {
      parts.push('<div class="item-row"><span class="badge cyan">' + esc(rec.state) + '</span><span class="id-tag">' + esc(rec.displayId) + '</span><span>' + esc(rec.title) + '</span></div>');
    }
    for (const q of r.questions) {
      const click = q.board ? ' onclick="toggleDetail(\\'' + esc(q.board) + '\\')"' : '';
      const cls = q.status === 'answered' ? 'ok' : q.status === 'asked' ? 'lime' : q.status === 'ready' ? 'cyan' : 'warn';
      parts.push('<div class="item-row"' + click + '>' +
        '<span class="badge ' + cls + '">' + esc(q.status) + '</span>' +
        '<span class="id-tag">' + esc(q.id) + '</span>' +
        '<span style="flex:1">' + esc(q.title) + '</span>' +
        (q.mark ? '<span class="badge">' + esc(q.mark.text) + '</span>' : '') +
        (q.board ? '<button class="sm" onclick="event.stopPropagation();openDecisionInTab(\\'' + esc(q.board) + '\\')">Kontext →</button>' : '') +
      '</div>' + (q.board ? detailHtml(q.board) : ''));
    }
    if (r.log.length > 0) {
      parts.push('<div style="margin-top:10px;font-family:var(--mono);font-size:11.5px;color:var(--muted);">' +
        r.log.map(l => '<div>' + esc(l.at) + ' ' + esc(l.text) + '</div>').join('') + '</div>');
    }
    setHtmlIfChanged(document.getElementById('roundBox'), parts.join(''), { keepScroll: true, keepDetails: true });
  } else {
    document.getElementById('roundTitle').textContent = 'Vorgeschlagene Runden';
    const rawSuggestions = r.suggestions || [];
    const visibleItems = [];
    for (const s of rawSuggestions) {
      if (s.kind === 'round') {
        const { openLeads, doneCount, totalCount } = getVisibleProposalLeads(s);
        if (totalCount > 0 && openLeads.length === 0) continue;
        visibleItems.push({ s, openLeads, doneCount, totalCount });
      } else {
        visibleItems.push({ s, openLeads: [], doneCount: 0, totalCount: 0 });
      }
    }
    const hiddenDoneCount = rawSuggestions.length - visibleItems.length;
    document.getElementById('roundMeta').textContent = visibleItems.length + ' Vorschläge' + (hiddenDoneCount > 0 ? (' · ' + hiddenDoneCount + ' erledigt') : '');
    if (visibleItems.length === 0) {
      const emptyMsg = hiddenDoneCount > 0
        ? '✓ Alle vorgeschlagenen Runden wurden bereits beantwortet / an den Lead gesendet.'
        : 'Keine offene Runde und kein gespeicherter Vorschlag.';
      setHtmlIfChanged(document.getElementById('roundBox'), '<div class="muted">' + emptyMsg + '</div>');
    } else {
      const nextRoundHtml = visibleItems.map(({ s, openLeads, doneCount, totalCount }) => {
        if (s.kind === 'round') {
          return '<div class="proposal' + (s.isRecommended ? ' rec' : '') + '">' +
            '<div class="proposal-top">' +
              '<div class="proposal-title">' +
                (s.isRecommended ? '<span class="badge lime" style="margin-right:6px;">Empfohlen</span>' : '') +
                (doneCount > 0 ? '<span class="badge ok" style="margin-right:6px;">✓ ' + doneCount + '/' + totalCount + ' erledigt</span>' : '') +
                esc(s.headline) +
              '</div>' +
              '<div style="display:flex;gap:5px;flex-shrink:0;">' +
                '<button class="' + (s.isRecommended ? 'primary' : '') + ' sm" onclick="openProposedRoundModal(' + Number(s.number) + ')">Start ' + esc(s.number) + '</button>' +
                '<button class="sm" title="' + esc(s.command) + ' direkt im Lead-Terminal starten" onclick="sendCmd(' + esc(JSON.stringify(s.command)) + ', true)">Terminal</button>' +
              '</div>' +
            '</div>' +
            (s.summary ? '<div class="proposal-summary">' + esc(s.summary) + '</div>' : '') +
            (s.why ? '<div class="proposal-why">' + esc(s.why) + '</div>' : '') +
            (openLeads.length ? '<div class="leads">' + openLeads.map(l =>
              '<div style="cursor:pointer" onclick="openProposedRoundModal(' + Number(s.number) + ', \\'' + esc(l.id) + '\\')"><span class="id-tag">' + esc(l.displayId) + '</span> ' + esc(l.title) + '</div>'
            ).join('') + '</div>' : '') +
          '</div>';
        }
        return '<div class="proposal"><div class="proposal-top"><div class="proposal-title">' + esc(s.command) + '</div><button class="primary sm" onclick="sendCmd(' + esc(JSON.stringify(s.command)) + ', true)">Ausführen</button></div></div>';
      }).join('');
      setHtmlIfChanged(document.getElementById('roundBox'), nextRoundHtml, { keepScroll: true, keepDetails: true });
    }
  }

  // For You
  const fy = b?.forYou ?? [];
  const cap = showAllForYou ? fy.length : Math.min(fy.length, 8);
  document.getElementById('toggleForYou').textContent = showAllForYou ? 'Show less' : ('Show all (' + fy.length + ')');
  document.getElementById('forYouBox').innerHTML = fy.length === 0
    ? '<div class="muted">Nichts offen.</div>'
    : fy.slice(0, cap).map(item =>
      '<div class="item-row" onclick="toggleDetail(\\'' + esc(item.id) + '\\')">' +
        '<span class="id-tag">' + esc(item.displayId) + '</span>' +
        '<span class="badge">' + esc(typeLabel(item.type)) + '</span>' +
        '<span style="flex:1">' + esc(tx(item.title)) + '</span>' +
      '</div>' + detailHtml(item.id)
    ).join('');

  updateBoardBadge();
  updateDecisionsBadge();
}

/* ==================== Board (Kanban) View ==================== */

const KANBAN_COLUMNS = [
  { key: 'ready', labelDe: 'Bereit', labelEn: 'Ready', color: 'var(--cyan)' },
  { key: 'in_progress', labelDe: 'In Arbeit', labelEn: 'In Progress', color: 'var(--green)' },
  { key: 'review', labelDe: 'In Review', labelEn: 'In Review', color: 'var(--yellow)' },
  { key: 'accept', labelDe: 'Abnahme', labelEn: 'Accept', color: 'var(--lime)' },
  { key: 'blocked', labelDe: 'Blockiert', labelEn: 'Blocked', color: 'var(--red)' },
  { key: 'deferred', labelDe: 'Zurückgestellt', labelEn: 'Deferred', color: 'var(--muted)', optional: 'showDeferred' },
  { key: 'done', labelDe: 'Erledigt', labelEn: 'Done', color: '#64748b', optional: 'showDone' },
];

function relTime(iso) {
  if (!iso) return '';
  const diffMin = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (diffMin < 1) return L('gerade eben', 'just now');
  if (diffMin < 60) return L('vor ' + diffMin + ' Min.', diffMin + 'm ago');
  const h = Math.round(diffMin / 60);
  if (h < 48) return L('vor ' + h + ' Std.', h + 'h ago');
  return L('vor ' + Math.round(h / 24) + ' T.', Math.round(h / 24) + 'd ago');
}

function typeLabel(t) {
  if (t === 'change-request') return 'CR';
  if (t === 'decision') return L('Entscheidung', 'Decision');
  if (t === 'gate') return 'Gate';
  return t;
}

function applyCardHighlights() {
  const allCards = boardState?.cards || [];
  const activeId = (!drawerCardId && hoveredCardId) ? hoveredCardId : highlightedCardId;
  const hlCard = activeId ? allCards.find(c => c.id === activeId) : null;
  const blockerSet = new Set((hlCard?.openBlockers || []).map(b => b.id));
  const unblocksSet = new Set((hlCard?.unblocks || []).map(u => u.id));
  const conflictSet = new Set((hlCard?.zoneConflicts || []).map(z => z.id));

  const clearBtn = document.getElementById('clearHlBtn');
  if (clearBtn) clearBtn.style.display = highlightedCardId ? 'inline-block' : 'none';

  document.querySelectorAll('#kanbanGrid .k-card[data-card-id]').forEach(el => {
    const id = el.getAttribute('data-card-id');
    el.classList.remove('hl-selected', 'hl-blocker', 'hl-unblocks', 'hl-conflict', 'hl-dim');
    if (!hlCard) return;
    if (id === hlCard.id) el.classList.add('hl-selected');
    else if (conflictSet.has(id)) el.classList.add('hl-conflict');
    else if (blockerSet.has(id)) el.classList.add('hl-blocker');
    else if (unblocksSet.has(id)) el.classList.add('hl-unblocks');
    else el.classList.add('hl-dim');
  });
}

function onCardHover(id) {
  if (drawerCardId) return;
  const card = (boardState?.cards || []).find(c => c.id === id);
  const hasRelations = Boolean(
    card && (
      (card.openBlockers && card.openBlockers.length > 0) ||
      (card.unblocks && card.unblocks.length > 0) ||
      (card.zoneConflicts && card.zoneConflicts.length > 0)
    )
  );
  if (hasRelations) {
    if (hoveredCardId !== id) {
      hoveredCardId = id;
      applyCardHighlights();
    }
  } else if (hoveredCardId !== null) {
    hoveredCardId = null;
    applyCardHighlights();
  }
}

function onCardHoverEnd(id) {
  if (hoveredCardId === id) {
    hoveredCardId = null;
    applyCardHighlights();
  }
}

function clearHighlight() {
  highlightedCardId = null;
  hoveredCardId = null;
  applyCardHighlights();
}

function pushFromBoard(crId, kind) {
  closeDrawer();
  setTab('dashboard');
  prefillPushForCr(crId, kind);
}

function checkFailBoxHtml(item) {
  if (!item || item.checkResult !== 'fail') return '';
  const at = item.checkAt ? String(item.checkAt).slice(0, 19).replace('T', ' ') + ' UTC' : '';
  const detail = item.checkOutput || item.checkNew || 'Gate-Check fehlgeschlagen (keine Detail-Ausgabe im Item gespeichert).';
  return '<div class="dec-section" style="border-color:rgba(248,113,113,0.55);background:rgba(127,29,29,0.16);">' +
    '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:6px;">' +
      '<strong style="color:var(--red);font-size:12px;">✕ ' + L('Letzter Gate-Check fehlgeschlagen', 'Last gate check failed') + '</strong>' +
      (at ? '<span class="muted" style="font-family:var(--mono);font-size:11px;">' + esc(at) + '</span>' : '') +
    '</div>' +
    (item.checkNew ? '<div style="font-family:var(--mono);font-size:11.5px;color:#fca5a5;margin-bottom:4px;">' + esc(item.checkNew) + '</div>' : '') +
    '<pre style="margin:0;padding:8px;border-radius:6px;background:#0b0e14;border:1px solid rgba(248,113,113,0.3);color:#fecaca;font-family:var(--mono);font-size:11px;white-space:pre-wrap;overflow-x:auto;">' + esc(detail) + '</pre>' +
  '</div>';
}

function setHtmlIfChanged(el, nextHtml, opts = {}) {
  if (!el) return false;
  const active = document.activeElement;
  const activeInside = !!(active && el.contains(active) && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA'));
  if (opts.skipWhileFocused && activeInside) return false;
  if (el._lastHtml === nextHtml) return false;
  const keepScroll = Boolean(opts.keepScroll);
  const keepDetails = Boolean(opts.keepDetails);
  const preserveFocus = Boolean(opts.preserveFocus) && activeInside;
  const focusKey = preserveFocus ? (active.getAttribute('data-focus-key') || active.id || null) : null;
  const selStart = preserveFocus && typeof active.selectionStart === 'number' ? active.selectionStart : null;
  const selEnd = preserveFocus && typeof active.selectionEnd === 'number' ? active.selectionEnd : null;
  const prevTop = keepScroll ? el.scrollTop : 0;
  const prevLeft = keepScroll ? el.scrollLeft : 0;
  const openDetailsIdx = [];
  if (keepDetails) {
    el.querySelectorAll('details').forEach((d, idx) => {
      if (d.open) openDetailsIdx.push(idx);
    });
  }
  el.innerHTML = nextHtml;
  el._lastHtml = nextHtml;
  if (keepDetails && openDetailsIdx.length > 0) {
    const nextDetails = el.querySelectorAll('details');
    for (const idx of openDetailsIdx) {
      if (nextDetails[idx]) nextDetails[idx].open = true;
    }
  }
  if (keepScroll) {
    el.scrollTop = prevTop;
    el.scrollLeft = prevLeft;
  }
  if (focusKey) {
    const target = el.querySelector('[data-focus-key="' + CSS.escape(focusKey) + '"]') || (document.getElementById(focusKey) && el.contains(document.getElementById(focusKey)) ? document.getElementById(focusKey) : null);
    if (target) {
      target.focus({ preventScroll: true });
      if (selStart !== null && typeof target.setSelectionRange === 'function') {
        try { target.setSelectionRange(selStart, selEnd ?? selStart); } catch {}
      }
    }
  }
  return true;
}

function renderCrsOnly() {
  const b = state?.board;
  const metaEl = document.getElementById('crMeta');
  const boxEl = document.getElementById('crsBox');
  if (!boxEl) return;
  if (metaEl) metaEl.textContent = b?.crSummary || '';
  const crs = b?.crs ?? [];
  const nextHtml = crs.length === 0
    ? '<div class="muted">Keine aktiven Change Requests in Arbeit oder Review.</div>'
    : crs.map(cr => {
      const kindCls = 'kind-' + String(cr.kind).replace(/\\s+/g, '-');
      const btns = [];
      if (cr.open) btns.push('<button class="sm" onclick="openCr(\\'' + esc(cr.id) + '\\')">Open</button>');
      if (cr.canUpdate) btns.push(refreshBtnHtml(cr.id));
      if (cr.stage === 'open') btns.push('<button class="sm" onclick="prefillPushForCr(\\'' + esc(cr.id) + '\\', \\'implement\\')">Push → Impl</button>');
      if (cr.stage === 'in_review') btns.push('<button class="sm" onclick="prefillPushForCr(\\'' + esc(cr.id) + '\\', \\'review\\')">Push → Review</button>');
      if (cr.canAccept) btns.push('<button class="sm primary" onclick="sendCmd(' + esc(JSON.stringify(cr.commands.accept)) + ', true)">Accept</button>');
      if (cr.accepting) btns.push('<button class="sm warn" onclick="sendReturnCmd(' + esc(JSON.stringify(cr.id)) + ', ' + esc(JSON.stringify(cr.commands.return)) + ', ' + esc(JSON.stringify(cr.stage || 'passed')) + ', \\'\\')">Return</button>');
      const qBox = queueBoxHtml(cr.id);
      const revBox = reviewActivityBoxHtml(cr.id);
      const rBox = returnStatusBoxHtml(cr.id);
      return '<div class="cr-row ' + kindCls + '" style="margin-left:' + (cr.depth * 14) + 'px">' +
        '<div class="cr-top">' +
          '<span class="id-tag" onclick="toggleDetail(\\'' + esc(cr.id) + '\\')" style="cursor:pointer">' + esc(cr.displayId) + '</span>' +
          '<span class="cr-title" onclick="toggleDetail(\\'' + esc(cr.id) + '\\')">' + esc(tx(cr.title)) + '</span>' +
          '<div style="display:flex;gap:5px;">' + btns.join('') + '</div>' +
        '</div>' +
        '<div class="cr-meta">' +
          '<span class="badge ' + (cr.accepting ? 'lime' : 'warn') + '">' + esc(cr.stageText) + '</span>' +
          '<span class="badge">' + esc(cr.priorityText) + '</span>' +
          (cr.unblocksText ? '<span class="badge cyan">' + esc(cr.unblocksText) + '</span>' : '') +
          (cr.milestone ? '<span class="badge">' + esc(cr.milestone) + '</span>' : '') +
          (cr.checkText ? '<span class="badge ' + (cr.checkText.includes('fail') || cr.checkText.includes('conflict') ? 'err' : 'ok') + '">' + esc(cr.checkText) + '</span>' : '') +
          (cr.holder ? '<span class="badge">held:' + esc(cr.holder) + '</span>' : '') +
          cr.marks.map(m => '<span class="badge ' + (m.isProblem ? 'err' : 'warn') + '">' + esc(m.text) + '</span>').join('') +
        '</div>' +
        (qBox ? '<div style="margin-top:6px;">' + qBox + '</div>' : '') +
        (revBox ? '<div style="margin-top:6px;">' + revBox + '</div>' : '') +
        (rBox ? '<div style="margin-top:6px;">' + rBox + '</div>' : '') +
        detailHtml(cr.id) +
      '</div>';
    }).join('');
  setHtmlIfChanged(boxEl, nextHtml, { keepScroll: true, keepDetails: true });
}

function holderHtml(holder, card) {
  if (!holder) return '';
  const stale = holder.sessionState === 'gone' || holder.sessionState === 'stopped';
  const ra = card?.reviewActivity || null;
  const isPassiveLeadHold = Boolean(card?.column === 'review' && holder.role === 'lead' && !ra?.leadReview?.active);
  const kindBadgeCls = isPassiveLeadHold ? 'cyan'
    : holder.workKind === 'review' ? 'warn'
    : holder.workKind === 'plan' ? 'purple'
    : holder.workKind === 'refresh' ? 'cyan' : 'ok';
  const label = isPassiveLeadHold
    ? (ra?.phase === 'running' ? L('Claim · wartet auf 1. Review', 'Claim · awaiting 1st review') : ra?.phase === 'ready_for_lead' ? L('Claim · wartet auf Lead-Review', 'Claim · awaiting Lead review') : L('Claim (Review)', 'Claim (review)'))
    : holder.workKindLabel;
  const stateTxt = stale ? ('⚠ ' + holder.sessionState) : isPassiveLeadHold ? L('gehalten', 'held') : (holder.activeAt ? relTime(holder.activeAt) : holder.sessionState);
  return '<div class="k-agent-box kind-' + esc(holder.workKind) + (stale ? ' stale' : '') + '">' +
    '<span class="badge ' + kindBadgeCls + '">' + esc(label) + '</span>' +
    '<span>' + esc(holder.tool) + ' · <strong style="color:var(--text)">' + esc(holder.actor) + '</strong></span>' +
    (!isPassiveLeadHold ? ('<span class="badge ' + (holder.executorMode === 'worker' ? 'cyan' : '') + '">' + esc(holder.executorLabel) + '</span>') : '') +
    '<span class="muted" style="margin-left:auto;">' + esc(stateTxt) + '</span>' +
  '</div>';
}

function filterCards(cards) {
  const q = boardFilter.q.trim().toLowerCase();
  const me = state?.syncStatus?.person || null;
  return cards.filter(c => {
    if (boardFilter.milestone === 'none' && c.milestoneId !== null) return false;
    if (boardFilter.milestone !== 'all' && boardFilter.milestone !== 'none' && c.milestoneId !== boardFilter.milestone) return false;

    if (boardFilter.team === 'mine' && me && c.queue !== me && c.forPerson !== me) return false;
    if (boardFilter.team === 'inbox' && !c.forPerson) return false;
    if (boardFilter.team.startsWith('person:')) {
      const target = boardFilter.team.slice('person:'.length);
      if (c.queue !== target && c.forPerson !== target) return false;
    }
    if (boardFilter.onlyConflicts && !(c.zoneConflicts && c.zoneConflicts.length > 0)) return false;

    if (boardFilter.type === 'top_cr_dec') {
      if (c.level !== 'top') return false;
      if (c.type !== 'change-request' && c.type !== 'decision') return false;
    } else if (boardFilter.type === 'cr') {
      if (c.type !== 'change-request') return false;
    } else if (boardFilter.type === 'decision') {
      if (c.type !== 'decision') return false;
    } else if (boardFilter.type === 'tasks') {
      if (c.type !== 'task' && c.type !== 'gate') return false;
    }

    if (boardFilter.queue && c.queue !== boardFilter.queue && c.forPerson !== boardFilter.queue) return false;
    if (boardFilter.topic && !c.topics.includes(boardFilter.topic)) return false;

    if (q) {
      const hay = [
        c.id, c.displayId, c.title, c.type, c.queue || '', c.forPerson || '',
        ...(c.topics || []),
        ...(c.zonePaths || []),
        c.holder ? (c.holder.rawActor + ' ' + c.holder.tool + ' ' + c.holder.workKindLabel + ' ' + c.holder.executorLabel) : '',
      ].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderBoard() {
  const errBox = document.getElementById('boardErrorBox');
  if (!boardState) {
    document.getElementById('kanbanGrid').innerHTML = '<div class="muted" style="padding:16px;">Lade Kanban-Board…</div>';
    return;
  }
  errBox.innerHTML = boardState.error ? '<div class="err-banner">' + esc(boardState.error) + '</div>' : '';

  // Populate Queue and Topic filters (only touch DOM when options actually changed)
  const qSel = document.getElementById('boardQueueFilter');
  const queues = boardState.queues || [];
  setHtmlIfChanged(qSel, '<option value="">Alle Queues</option>' + queues.map(q =>
    '<option value="' + esc(q) + '"' + (boardFilter.queue === q ? ' selected' : '') + '>' + esc(q) + '</option>'
  ).join(''));
  if (qSel && qSel.value !== boardFilter.queue) qSel.value = boardFilter.queue;

  const tSel = document.getElementById('boardTopicFilter');
  const topics = boardState.topics || [];
  setHtmlIfChanged(tSel, '<option value="">Alle Topics (' + topics.length + ')</option>' + topics.map(t =>
    '<option value="' + esc(t) + '"' + (boardFilter.topic === t ? ' selected' : '') + '>#' + esc(t) + '</option>'
  ).join(''));
  if (tSel && tSel.value !== boardFilter.topic) tSel.value = boardFilter.topic;

  // Milestone bar
  const msBar = document.getElementById('msFilterBar');
  const msList = boardState.milestones || [];
  const msChips = [
    '<button class="ms-chip' + (boardFilter.milestone === 'all' ? ' active' : '') + '" onclick="boardFilter.milestone=\\'all\\';renderBoard()">Alle Meilensteine</button>',
    ...msList.map(m => {
      const pct = m.total > 0 ? Math.round(((m.done + m.accept) / m.total) * 100) : 0;
      const openCount = m.total - m.done;
      return '<button class="ms-chip' + (boardFilter.milestone === m.id ? ' active' : '') + '" onclick="boardFilter.milestone=\\'' + esc(m.id) + '\\';renderBoard()" title="' + esc(m.title) + '">' +
        '<span>' + esc(m.title.split(':')[0]) + ' <span class="muted">(' + esc(m.displayId) + ')</span></span>' +
        '<span class="ms-prog"><i style="width:' + pct + '%"></i></span>' +
        '<span style="font-family:var(--mono);font-size:11px;">' + openCount + ' offen</span>' +
      '</button>';
    }),
    '<button class="ms-chip' + (boardFilter.milestone === 'none' ? ' active' : '') + '" onclick="boardFilter.milestone=\\'none\\';renderBoard()">Ohne Meilenstein</button>',
  ];
  setHtmlIfChanged(msBar, msChips.join(''), { keepScroll: true });

  // Team quick-filter bar + Zone-conflict summary
  const me = state?.syncStatus?.person || null;
  const people = knownPeople();
  const others = people.filter(p => p !== me);
  const allCards = boardState.cards || [];
  const inboxCount = allCards.filter(c => c.forPerson && c.column !== 'done' && c.column !== 'deferred').length;
  const conflictsCount = boardState.conflictPairs || 0;
  const uncheckedZones = boardState.uncheckedZoneCount || 0;
  setHtmlIfChanged(document.getElementById('teamFilterBar'),
    '<span class="muted" style="font-size:11px;font-weight:700;text-transform:uppercase;">Team:</span>' +
    '<button class="sm' + (boardFilter.team === 'all' ? ' primary' : '') + '" onclick="boardFilter.team=\\'all\\';renderBoard()">' + L('Alle', 'All') + '</button>' +
    (me ? '<button class="sm' + (boardFilter.team === 'mine' ? ' primary' : '') + '" onclick="boardFilter.team=\\'mine\\';renderBoard()">' + L('Meine Queue', 'My Queue') + ' (' + esc(me) + ')</button>' : '') +
    others.map(p => '<button class="sm' + (boardFilter.team === ('person:' + p) ? ' primary' : '') + '" onclick="boardFilter.team=' + esc(JSON.stringify('person:' + p)) + ';renderBoard()">' + esc(p) + '</button>').join('') +
    '<button class="sm' + (boardFilter.team === 'inbox' ? ' primary' : '') + '" onclick="boardFilter.team=\\'inbox\\';renderBoard()">' + L('Inbox / Übergaben', 'Inbox / Handovers') + ' (' + inboxCount + ')</button>' +
    (conflictsCount > 0
      ? '<button class="sm ' + (boardFilter.onlyConflicts ? 'primary' : 'warn') + '" onclick="boardFilter.onlyConflicts=!boardFilter.onlyConflicts;renderBoard()">⚠ ' + conflictsCount + ' ' + L('Zonen-Überschneidung' + (conflictsCount === 1 ? '' : 'en'), 'zone overlap' + (conflictsCount === 1 ? '' : 's')) + '</button>'
      : '<span class="badge ok">' + (uncheckedZones > 0 ? L('✓ 0 erkannte Überschneidungen', '✓ 0 detected overlaps') : L('✓ 0 Zonen-Überschneidungen', '✓ 0 zone overlaps')) + '</span>') +
    (uncheckedZones > 0
      ? '<span class="badge" title="' + esc(L('Aktive CRs ohne cr/<id>-Branch-Diff und ohne Zone:-Angabe im Text', 'Active CRs without a cr/<id> branch diff or Zone: declaration')) + '">? ' + uncheckedZones + ' ' + L('Zonen ungeprüft', 'zones unchecked') + '</span>'
      : '') +
    '<button class="sm" onclick="openImportModal()" title="' + esc(L('Neues Teammitglied einbinden oder getrenntes Board per JSONL abgleichen', 'Onboard a teammate or sync boards via JSONL')) + '">⇪ Team &amp; Import</button>'
  );

  const visibleCols = KANBAN_COLUMNS.filter(col => !col.optional || boardFilter[col.optional]);
  const filtered = filterCards(allCards);
  const shownCards = filtered.filter(c => visibleCols.some(col => col.key === c.column));
  document.getElementById('boardCountMeta').textContent = shownCards.length + L(' Karten · Stand ', ' cards · updated ') + new Date(boardState.updatedAt).toLocaleTimeString(uiLang === 'en' ? 'en-GB' : 'de-DE');
  document.getElementById('clearHlBtn').style.display = highlightedCardId ? 'inline-block' : 'none';

  // Dependency & conflict highlight sets
  const activeHlId = (!drawerCardId && hoveredCardId) ? hoveredCardId : highlightedCardId;
  const hlCard = activeHlId ? allCards.find(c => c.id === activeHlId) : null;
  const blockerSet = new Set((hlCard?.openBlockers || []).map(b => b.id));
  const unblocksSet = new Set((hlCard?.unblocks || []).map(u => u.id));
  const conflictSet = new Set((hlCard?.zoneConflicts || []).map(z => z.id));

  const byCol = new Map(visibleCols.map(c => [c.key, []]));
  for (const card of shownCards) {
    const arr = byCol.get(card.column);
    if (arr) arr.push(card);
  }

  // Incremental DOM reconciliation: keep .k-col, .k-col-body (and their scrollTop!), and unchanged .k-card nodes alive.
  const gridEl = document.getElementById('kanbanGrid');
  const prevGridScrollLeft = gridEl.scrollLeft;

  const existingCols = new Map();
  for (const ch of Array.from(gridEl.children)) {
    const k = ch.getAttribute('data-col');
    if (k) existingCols.set(k, ch);
    else ch.remove();
  }
  const wantedColKeys = new Set(visibleCols.map(c => c.key));
  for (const [k, colEl] of existingCols.entries()) {
    if (!wantedColKeys.has(k)) {
      colEl.remove();
      existingCols.delete(k);
    }
  }

  const buildCardInnerHtml = (c) => {
    const prioCls = c.priority <= 1 ? 'err' : (c.priority === 2 ? 'warn' : '');
    const acts = [];
    if (c.type === 'change-request') {
      if (c.column === 'ready') acts.push('<button class="sm" onclick="event.stopPropagation();pushFromBoard(\\'' + esc(c.id) + '\\', \\'implement\\')">Push → Impl</button>');
      if (c.column === 'review') {
        const leadBusy = Boolean(c.reviewActivity?.leadReview?.active);
        if (c.reviewActivity?.phase === 'ready_for_lead' && !leadBusy) {
          acts.push('<button class="sm primary" onclick="event.stopPropagation();pushFromBoard(\\'' + esc(c.id) + '\\', \\'lead-review\\')">Push → Lead-Review</button>');
        }
        acts.push('<button class="sm" onclick="event.stopPropagation();pushFromBoard(\\'' + esc(c.id) + '\\', \\'review\\')">Push → 1. Review</button>');
      }
      if (c.crActions?.open) acts.push('<button class="sm" onclick="event.stopPropagation();openCr(\\'' + esc(c.id) + '\\')">Open</button>');
      if (c.crActions?.canUpdate) acts.push(refreshBtnHtml(c.id, { stopProp: true }));
      if (c.crActions?.canAccept && c.crActions.acceptCmd) acts.push('<button class="sm primary" onclick="event.stopPropagation();sendCmd(' + esc(JSON.stringify(c.crActions.acceptCmd)) + ', true)">Accept</button>');
      if (c.crActions?.accepting && c.crActions.returnCmd) acts.push('<button class="sm warn" onclick="event.stopPropagation();sendReturnCmd(' + esc(JSON.stringify(c.id)) + ', ' + esc(JSON.stringify(c.crActions.returnCmd)) + ', ' + esc(JSON.stringify(c.status)) + ', \\'\\')">Return</button>');
    }
    return '<div class="k-card-top">' +
      '<span class="id-tag">' + esc(c.displayId) + '</span>' +
      '<span class="badge ' + prioCls + '">P' + esc(c.priority) + '</span>' +
      '<span class="badge">' + esc(typeLabel(c.type)) + '</span>' +
      (c.queue ? '<span class="person-tag' + (c.queue !== me ? ' other' : '') + '"' + (c.queueInherited ? ' title="' + esc(L('Vom übergeordneten Epic/Meilenstein geerbt', 'Inherited from parent epic/milestone')) + '"' : '') + '>' + esc(c.queue) + '</span>' : '') +
      (c.planFirst ? '<span class="badge purple">plan_first</span>' : '') +
      (c.choiceAwaiting ? '<span class="badge warn">ratify</span>' : '') +
      (c.after ? '<span class="badge warn">after:' + esc(c.after) + '</span>' : '') +
      (c.landingPending ? '<span class="badge cyan">landing</span>' : '') +
      (c.forPerson ? '<span class="person-tag inbox">Inbox:' + esc(c.forPerson) + '</span>' : '') +
      (c.openBlockers.length || c.unblocks.length || (c.zoneConflicts && c.zoneConflicts.length)
        ? '<button class="sm" style="margin-left:auto;padding:1px 6px;" title="' + esc(L('Abhängigkeiten & Zonen-Konflikte fixieren', 'Pin dependencies & zone overlaps')) + '" onclick="event.stopPropagation();highlightedCardId=(highlightedCardId===\\'' + esc(c.id) + '\\'?null:\\'' + esc(c.id) + '\\');hoveredCardId=null;applyCardHighlights()">⛓</button>'
        : '') +
    '</div>' +
    '<div class="k-card-title">' + esc(tx(c.title)) + '</div>' +
    holderHtml(c.holder, c) +
    reviewActivityBoxHtml(c) +
    queueBoxHtml(c.id) +
    returnStatusBoxHtml(c) +
    '<div class="k-card-meta">' +
      (c.childrenTotal > 0 ? '<span class="badge">' + c.childrenDone + '/' + c.childrenTotal + ' Items</span>' : '') +
      (c.zoneConflicts && c.zoneConflicts.length > 0 ? '<span class="badge warn" title="' + esc(c.zoneConflicts.map(z => z.displayId + ': ' + z.sharedPaths.join(', ')).join(' | ')) + '">⚠ ' + L('Zone mit ', 'Zone with ') + esc(c.zoneConflicts.map(z => z.displayId).join(', ')) + '</span>' : '') +
      (c.type === 'change-request' && c.column !== 'done' && c.column !== 'deferred' && c.zoneSource === 'none' ? '<span class="badge" style="opacity:0.7;" title="' + esc(L('Kein Branch-Diff und keine Zone:-Angabe erkannt', 'No branch diff or Zone: declaration detected')) + '">? ' + L('Zonen ungeprüft', 'zones unchecked') + '</span>' : '') +
      (c.openBlockers.length > 0 ? '<span class="badge err">' + L('wartet: ', 'waits: ') + esc(c.openBlockers.slice(0, 2).map(b => b.displayId).join(', ')) + (c.openBlockers.length > 2 ? ' +' + (c.openBlockers.length - 2) : '') + '</span>' : '') +
      (c.unblocks.length > 0 ? '<span class="badge cyan">' + L('entsperrt ', 'unblocks ') + c.unblocks.length + '</span>' : '') +
      (c.checkResult ? '<span class="badge ' + (c.checkResult === 'pass' ? 'ok' : 'err') + '">check:' + esc(c.checkResult) + '</span>' : '') +
      c.topics.slice(0, 2).map(t => '<span class="badge">#' + esc(t) + '</span>').join('') +
    '</div>' +
    (acts.length ? '<div class="k-actions">' + acts.join('') + '</div>' : '');
  };

  visibleCols.forEach((col, colIdx) => {
    const list = byCol.get(col.key) || [];
    const colLabel = L(col.labelDe, col.labelEn);
    const footerText = col.key === 'deferred' && boardState.totals.deferredTotal > boardState.totals.deferredShown
      ? L('Zeige Top ', 'Showing top ') + boardState.totals.deferredShown + L(' von ', ' of ') + boardState.totals.deferredTotal
      : col.key === 'done' && boardState.totals.doneTotal > boardState.totals.doneShown
      ? L('Zeige neueste ', 'Showing latest ') + boardState.totals.doneShown + L(' von ', ' of ') + boardState.totals.doneTotal
      : '';
    let colEl = existingCols.get(col.key);
    if (!colEl) {
      colEl = document.createElement('div');
      colEl.className = 'k-col';
      colEl.setAttribute('data-col', col.key);
      colEl.innerHTML = '<div class="k-col-head"></div><div class="k-col-body"></div>';
      existingCols.set(col.key, colEl);
    }
    if (gridEl.children[colIdx] !== colEl) {
      gridEl.insertBefore(colEl, gridEl.children[colIdx] || null);
    }

    const headEl = colEl.querySelector('.k-col-head');
    setHtmlIfChanged(headEl,
      '<span class="k-col-title"><span class="k-dot" style="background:' + col.color + '"></span>' + esc(colLabel) + '</span>' +
      '<span class="badge">' + list.length + '</span>'
    );

    const bodyEl = colEl.querySelector('.k-col-body');
    const prevScrollTop = bodyEl.scrollTop;

    const existingCards = new Map();
    let emptyEl = null;
    let footerEl = null;
    for (const child of Array.from(bodyEl.children)) {
      const cid = child.getAttribute('data-card-id');
      if (cid) existingCards.set(cid, child);
      else if (child.hasAttribute('data-k-empty')) emptyEl = child;
      else if (child.hasAttribute('data-k-footer')) footerEl = child;
      else child.remove();
    }

    const wantedIds = new Set(list.map(c => c.id));
    for (const [cid, cardEl] of existingCards.entries()) {
      if (!wantedIds.has(cid)) {
        cardEl.remove();
        existingCards.delete(cid);
      }
    }

    if (list.length === 0) {
      if (!emptyEl) {
        emptyEl = document.createElement('div');
        emptyEl.setAttribute('data-k-empty', '1');
        emptyEl.className = 'muted';
        emptyEl.style.cssText = 'padding:8px 4px;font-size:12px;';
        bodyEl.insertBefore(emptyEl, bodyEl.firstChild);
      }
      const emptyTxt = L('Leer', 'Empty');
      if (emptyEl.textContent !== emptyTxt) emptyEl.textContent = emptyTxt;
    } else {
      if (emptyEl) emptyEl.remove();
      list.forEach((c, idx) => {
        let hlCls = '';
        if (hlCard) {
          if (c.id === hlCard.id) hlCls = ' hl-selected';
          else if (conflictSet.has(c.id)) hlCls = ' hl-conflict';
          else if (blockerSet.has(c.id)) hlCls = ' hl-blocker';
          else if (unblocksSet.has(c.id)) hlCls = ' hl-unblocks';
          else hlCls = ' hl-dim';
        }
        const cls = 'k-card' + hlCls;
        const innerHtml = buildCardInnerHtml(c);
        let cardEl = existingCards.get(c.id);
        if (!cardEl) {
          cardEl = document.createElement('div');
          cardEl.className = cls;
          cardEl.setAttribute('data-card-id', c.id);
          cardEl.onmouseenter = () => onCardHover(c.id);
          cardEl.onmouseleave = () => onCardHoverEnd(c.id);
          cardEl.onclick = () => openDrawer(c.id);
          cardEl.innerHTML = innerHtml;
          cardEl._lastHtml = innerHtml;
          existingCards.set(c.id, cardEl);
        } else {
          if (cardEl.className !== cls) cardEl.className = cls;
          setHtmlIfChanged(cardEl, innerHtml);
        }
        if (bodyEl.children[idx] !== cardEl) {
          bodyEl.insertBefore(cardEl, bodyEl.children[idx] || null);
        }
      });
    }

    if (footerText) {
      if (!footerEl) {
        footerEl = document.createElement('div');
        footerEl.setAttribute('data-k-footer', '1');
        footerEl.className = 'muted';
        footerEl.style.cssText = 'font-size:11px;padding:4px 6px;';
        bodyEl.appendChild(footerEl);
      }
      if (footerEl.textContent !== footerText) footerEl.textContent = footerText;
      if (bodyEl.lastElementChild !== footerEl) bodyEl.appendChild(footerEl);
    } else if (footerEl) {
      footerEl.remove();
    }

    if (bodyEl.scrollTop !== prevScrollTop) bodyEl.scrollTop = prevScrollTop;
  });

  if (gridEl.scrollLeft !== prevGridScrollLeft) gridEl.scrollLeft = prevGridScrollLeft;
}

async function openDrawer(id) {
  const switchedCard = drawerCardId !== id;
  drawerCardId = id;
  hoveredCardId = null;
  highlightedCardId = id;
  applyCardHighlights();
  document.getElementById('drawerBackdrop').classList.add('open');
  document.getElementById('detailDrawer').classList.add('open');
  if (switchedCard) {
    const body = document.getElementById('drawerBody');
    if (body) { body.scrollTop = 0; body._lastHtml = null; }
  }
  const card = (boardState?.cards || []).find(x => x.id === id);
  if (card?.type === 'decision' && !decisionsState) {
    void loadDecisions(true);
  }
  renderDrawer();
  const existing = detailCache.get(id);
  const staleCache = !existing || (!existing.loading && (!existing._fetchedAt || (Date.now() - existing._fetchedAt) > 15_000));
  if (staleCache) {
    if (!existing) detailCache.set(id, { loading: true });
    renderDrawer();
    try {
      const res = await api('/api/item/' + encodeURIComponent(id) + (selectedSession ? '?session=' + encodeURIComponent(selectedSession) : ''));
      res._fetchedAt = Date.now();
      detailCache.set(id, res);
    } catch (err) {
      if (!existing) detailCache.set(id, { error: err.message });
    }
    if (drawerCardId === id) renderDrawer();
  }
}

function closeDrawer() {
  if (highlightedCardId === drawerCardId) highlightedCardId = null;
  hoveredCardId = null;
  drawerCardId = null;
  document.getElementById('drawerBackdrop').classList.remove('open');
  document.getElementById('detailDrawer').classList.remove('open');
  if (boardState) applyCardHighlights();
}

function renderDrawer() {
  if (!drawerCardId || !boardState) return;
  const c = (boardState.cards || []).find(x => x.id === drawerCardId);
  if (!c) {
    document.getElementById('drawerTitle').textContent = drawerCardId;
    document.getElementById('drawerTopMeta').innerHTML = '';
    const d = detailCache.get(drawerCardId);
    document.getElementById('drawerBody').innerHTML = d?.plain
      ? '<div class="detail-box">' + esc(d.plain) + '</div>'
      : '<div class="muted">Lade Details…</div>';
    return;
  }
  document.getElementById('drawerTitle').textContent = tx(c.title, c.id, true);
  document.getElementById('drawerTopMeta').innerHTML =
    '<span class="id-tag">' + esc(c.id) + '</span>' +
    '<span class="badge">P' + esc(c.priority) + '</span>' +
    '<span class="badge">' + esc(typeLabel(c.type)) + '</span>' +
    '<span class="badge cyan">' + esc(c.status) + '</span>' +
    (c.queue ? '<span class="badge">queue:' + esc(c.queue) + '</span>' : '') +
    (c.milestoneTitle ? '<span class="badge lime">' + esc(tx(c.milestoneTitle.split(':')[0], c.id)) + '</span>' : '') +
    c.topics.map(t => '<span class="badge">#' + esc(t) + '</span>').join('') +
    origToggleBtnHtml(c.id);

  // For decisions, reuse the rich structured decision context renderer + link to full Entscheidungen tab.
  if (c.type === 'decision') {
    const dec = (decisionsState?.decisions || []).find(x => x.id === c.id);
    if (dec) {
      document.getElementById('drawerBody').innerHTML =
        '<div class="k-actions"><button class="primary sm" onclick="openDecisionInTab(\\'' + esc(c.id) + '\\')">' + L('Im Tab „Entscheidungen“ öffnen →', 'Open in Decisions tab →') + '</button></div>' +
        renderDecisionBodyHtml(dec, 'drawer');
      return;
    }
  }

  const sections = [];
  if (c.holder) {
    const isPassiveLeadHold = Boolean(c.column === 'review' && c.holder.role === 'lead' && !c.reviewActivity?.leadReview?.active);
    const secTitle = isPassiveLeadHold
      ? L('Board-Claim (Review-Lifecycle)', 'Board claim (review lifecycle)')
      : L('Aktive Bearbeitung', 'Active work');
    sections.push('<div><div class="drawer-sec-title">' + secTitle + '</div>' + holderHtml(c.holder, c) + '</div>');
  }
  const drawerRevBox = reviewActivityBoxHtml(c, { detailed: true });
  if (drawerRevBox) {
    sections.push('<div><div class="drawer-sec-title">' + L('Read-Only-Review (Codex)', 'Read-only review (Codex)') + '</div>' + drawerRevBox + '</div>');
  }
  const drawerQBox = queueBoxHtml(c.id);
  if (drawerQBox) {
    sections.push('<div><div class="drawer-sec-title">' + L('Working Queue / Refresh-Status', 'Working Queue / Refresh status') + '</div>' + drawerQBox + '</div>');
  }
  const drawerReturnBox = returnStatusBoxHtml(c, { detailed: true });
  if (drawerReturnBox) {
    sections.push('<div><div class="drawer-sec-title">' + L('Return- / Nachbesserungs-Status', 'Return / Repair status') + '</div>' + drawerReturnBox + '</div>');
  }
  const drawerCheckFail = checkFailBoxHtml(c);
  if (drawerCheckFail) {
    sections.push('<div><div class="drawer-sec-title" style="color:var(--red);">' + L('Check-Fehler (checks:fail)', 'Check failure (checks:fail)') + '</div>' + drawerCheckFail + '</div>');
  }
  // 1-click Team assignment (route / send) for top-level open items on shared boards
  if (c.level === 'top' && c.column !== 'done' && c.column !== 'deferred') {
    const me = state?.syncStatus?.person || null;
    const people = knownPeople();
    const btns = [];
    for (const p of people) {
      if (c.queue !== p) btns.push('<button class="sm" onclick="assignItem(\\'' + esc(c.id) + '\\', \\'route\\', ' + esc(JSON.stringify(p)) + ')">→ Queue ' + esc(p) + '</button>');
    }
    for (const p of people.filter(x => x !== me)) {
      btns.push('<button class="sm warn" onclick="assignItem(\\'' + esc(c.id) + '\\', \\'send\\', ' + esc(JSON.stringify(p)) + ')">✉ ' + L('In Inbox ', 'Send to Inbox ') + esc(p) + '</button>');
    }
    if (btns.length) {
      sections.push('<div><div class="drawer-sec-title">' + L('Team-Zuweisung (Shared Board)', 'Team Assignment (Shared Board)') + '</div><div class="k-actions">' + btns.join('') + '</div></div>');
    }
  }
  if (c.zoneConflicts && c.zoneConflicts.length > 0) {
    const me = state?.syncStatus?.person || null;
    sections.push('<div><div class="drawer-sec-title" style="color:var(--yellow);">⚠ ' + L('Zonen-Überschneidungen ohne Wartekante', 'Zone overlaps without wait edge') + ' (' + c.zoneConflicts.length + ')</div>' +
      c.zoneConflicts.map(z =>
        '<div class="dec-section" style="border-color:rgba(251,191,36,0.45);margin-bottom:6px;cursor:pointer;" onclick="openDrawer(\\'' + esc(z.id) + '\\')">' +
          '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:4px;">' +
            '<span class="id-tag">' + esc(z.displayId) + '</span>' +
            (z.queue ? '<span class="person-tag' + (z.queue !== me ? ' other' : '') + '">' + esc(z.queue) + '</span>' : '') +
            '<strong>' + esc(tx(z.title, c.id)) + '</strong>' +
          '</div>' +
          '<div style="font-family:var(--mono);font-size:11px;color:var(--yellow);">' + L('Geteilte Dateien: ', 'Shared files: ') + esc(z.sharedPaths.join(', ')) + '</div>' +
        '</div>'
      ).join('') +
    '</div>');
  }
  if (c.type === 'change-request') {
    const btns = [];
    if (c.column === 'ready') btns.push('<button class="sm" onclick="pushFromBoard(\\'' + esc(c.id) + '\\', \\'implement\\')">Push → Impl</button>');
    if (c.column === 'review') {
      const leadBusy = Boolean(c.reviewActivity?.leadReview?.active);
      if (c.reviewActivity?.phase === 'ready_for_lead' && !leadBusy) {
        btns.push('<button class="sm primary" onclick="pushFromBoard(\\'' + esc(c.id) + '\\', \\'lead-review\\')">Push → Lead-Review</button>');
      }
      btns.push('<button class="sm" onclick="pushFromBoard(\\'' + esc(c.id) + '\\', \\'review\\')">Push → 1. Review</button>');
    }
    if (c.crActions?.open) btns.push('<button class="sm" onclick="openCr(\\'' + esc(c.id) + '\\')">Open Review</button>');
    if (c.crActions?.canUpdate) btns.push(refreshBtnHtml(c.id));
    if (c.crActions?.canAccept && c.crActions.acceptCmd) btns.push('<button class="sm primary" onclick="sendCmd(' + esc(JSON.stringify(c.crActions.acceptCmd)) + ', true)">Accept</button>');
    if (c.crActions?.accepting && c.crActions.returnCmd) btns.push('<button class="sm warn" onclick="sendReturnCmd(' + esc(JSON.stringify(c.id)) + ', ' + esc(JSON.stringify(c.crActions.returnCmd)) + ', ' + esc(JSON.stringify(c.status)) + ', \\'\\')">Return</button>');
    if (btns.length) sections.push('<div class="k-actions">' + btns.join('') + '</div>');
  }
  if (c.openBlockers.length > 0) {
    sections.push('<div><div class="drawer-sec-title">' + L('Wartet auf', 'Waits on') + ' (' + c.openBlockers.length + ')</div>' +
      c.openBlockers.map(b => '<span class="dep-chip" onclick="openDrawer(\\'' + esc(b.id) + '\\')"><span class="id-tag">' + esc(b.displayId) + '</span><span>' + esc(tx(b.title, c.id)) + '</span></span>').join('') +
    '</div>');
  }
  if (c.unblocks.length > 0) {
    sections.push('<div><div class="drawer-sec-title">' + L('Entsperrt', 'Unblocks') + ' (' + c.unblocks.length + ')</div>' +
      c.unblocks.map(u => '<span class="dep-chip" onclick="openDrawer(\\'' + esc(u.id) + '\\')"><span class="id-tag">' + esc(u.displayId) + '</span><span>' + esc(tx(u.title, c.id)) + '</span></span>').join('') +
    '</div>');
  }
  if (c.children.length > 0) {
    sections.push('<div><div class="drawer-sec-title">' + L('Unter-Items', 'Child Items') + ' (' + c.childrenDone + '/' + c.childrenTotal + ' ' + L('erledigt', 'done') + ')</div>' +
      c.children.map(ch =>
        '<div class="item-row" onclick="openDrawer(\\'' + esc(ch.id) + '\\')">' +
          '<span class="badge ' + (ch.status === 'closed' ? 'ok' : 'warn') + '">' + esc(ch.status) + '</span>' +
          '<span class="id-tag">' + esc(ch.displayId) + '</span>' +
          '<span style="flex:1">' + esc(tx(ch.title, c.id)) + '</span>' +
          (ch.assignee ? '<span class="badge cyan">' + esc(ch.assignee) + '</span>' : '') +
        '</div>'
      ).join('') +
    '</div>');
  }

  const d = detailCache.get(c.id);
  if (d && !d.loading && d.reviewReports) {
    const revReportsHtml = reviewReportsSectionHtml(d, c);
    if (revReportsHtml) {
      sections.push('<div><div class="drawer-sec-title">' + L('Review-Berichte & Ergebnisse (Codex & Lead)', 'Review reports & verdicts (Codex & Lead)') + '</div>' + revReportsHtml + '</div>');
    }
  }
  if (!d || d.loading) {
    sections.push('<div><div class="drawer-sec-title">' + L('Board-Details', 'Board Details') + '</div><div class="detail-box">' + L('Lade Beschreibung, Design & Kommentare…', 'Loading description, design & comments…') + '</div></div>');
  } else if (d.error && !d.plain) {
    sections.push('<div><div class="drawer-sec-title">' + L('Board-Details', 'Board Details') + '</div><div class="detail-box" style="color:var(--red)">' + esc(d.error) + '</div></div>');
  } else {
    sections.push('<div><div class="drawer-sec-title">' + L('Board-Details (Beschreibung, Design, Kommentare)', 'Board Details (Description, Design, Comments)') + '</div><div class="detail-box">' + esc(tx(d.plain || '', c.id, true)) + '</div></div>');
  }

  setHtmlIfChanged(document.getElementById('drawerBody'), sections.join(''), { keepScroll: true, keepDetails: true });
}

/* ==================== Entscheidungen (Structured Context + Inline Code) ==================== */

function formatProse(text) {
  const escaped = esc(text || '');
  return escaped
    .replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>')
    .replace(/\`([^\`]+)\`/g, '<code style="font-family:var(--mono);font-size:11.5px;padding:1px 4px;border-radius:4px;background:rgba(255,255,255,0.06);color:#e2e8f0;">$1</code>')
    .replace(/\\n/g, '<br/>');
}

function sourceKey(ref) {
  return ref.path + ':' + (ref.startLine || '') + '-' + (ref.endLine || '');
}

async function toggleSourceSnippet(scopeId, path, startLine, endLine) {
  const sKey = path + ':' + (startLine || '') + '-' + (endLine || '');
  const fullKey = scopeId + '::' + sKey;
  if (openSourceSnippets.has(fullKey)) {
    openSourceSnippets.delete(fullKey);
    if (activeTab === 'decisions') renderDecisions({ force: true });
    if (roundModalState.open) renderRoundModal(true);
    if (drawerCardId) renderDrawer();
    return;
  }
  openSourceSnippets.add(fullKey);
  if (!sourceCache.has(sKey)) {
    sourceCache.set(sKey, { loading: true });
    if (activeTab === 'decisions') renderDecisions({ force: true });
    if (roundModalState.open) renderRoundModal(true);
    if (drawerCardId) renderDrawer();
    try {
      const qs = new URLSearchParams({ path });
      if (startLine) qs.set('line', String(startLine));
      if (endLine) qs.set('end', String(endLine));
      const res = await api('/api/source?' + qs.toString());
      sourceCache.set(sKey, res);
    } catch (err) {
      sourceCache.set(sKey, { ok: false, error: err.message });
    }
  }
  if (activeTab === 'decisions') renderDecisions({ force: true });
  if (roundModalState.open) renderRoundModal(true);
  if (drawerCardId) renderDrawer();
}

function renderSourceViewerHtml(scopeId, ref) {
  const sKey = sourceKey(ref);
  const fullKey = scopeId + '::' + sKey;
  if (!openSourceSnippets.has(fullKey)) return '';
  const data = sourceCache.get(sKey);
  if (!data || data.loading) {
    return '<div class="code-viewer"><div class="code-viewer-head"><span>' + esc(ref.raw) + '</span><span>Lade Quelltext…</span></div></div>';
  }
  if (!data.ok) {
    return '<div class="code-viewer"><div class="code-viewer-head"><span>' + esc(ref.raw) + '</span><span style="color:var(--red)">' + esc(data.error || 'Fehler') + '</span></div></div>';
  }
  return '<div class="code-viewer">' +
    '<div class="code-viewer-head">' +
      '<span>' + esc(data.path) + ' (Zeilen ' + data.startLine + '–' + data.endLine + ' von ' + data.totalLines + ')</span>' +
      '<button class="sm" onclick="toggleSourceSnippet(\\'' + esc(scopeId) + '\\', \\'' + esc(ref.path) + '\\', ' + (ref.startLine || 'null') + ', ' + (ref.endLine || 'null') + ')">Schließen</button>' +
    '</div>' +
    '<div class="code-lines">' +
      (data.lines || []).map(l =>
        '<div class="code-line' + (l.highlight ? ' hl' : '') + '"><span class="code-ln">' + l.num + '</span><span>' + esc(l.text) + '</span></div>'
      ).join('') +
    '</div>' +
  '</div>';
}

function pickDecisionOption(decId, key, label) {
  const dec = (decisionsState?.decisions || []).find(x => x.id === decId);
  if (dec && !dec.canReply) return;
  pickedOptionByDec.set(decId, { key, label });
  if (activeTab === 'decisions') renderDecisions({ force: true });
  if (roundModalState.open) renderRoundModal(true);
  if (drawerCardId) renderDrawer();
}

function buildDecisionAnswerText(dec) {
  const picked = pickedOptionByDec.get(dec.id) || null;
  const note = (noteByDec.get(dec.id) || '').trim();
  if (picked) {
    return dec.id + ' (' + dec.title + '): Option ' + picked.key + ' (' + picked.label + ')' + (note ? ' — ' + note : '');
  }
  if (note) {
    return dec.id + ' (' + dec.title + '): ' + note;
  }
  return '';
}

function stageDecisionAnswer(decId) {
  const dec = (decisionsState?.decisions || []).find(x => x.id === decId);
  if (!dec) return;
  const picked = pickedOptionByDec.get(dec.id) || null;
  const note = (noteByDec.get(dec.id) || '').trim();
  if (!picked && !note) {
    showToast('Bitte zuerst eine Option wählen oder eine kurze Antwort eingeben.');
    return;
  }
  stagedAnswers.set(dec.id, {
    id: dec.id,
    displayId: dec.displayId,
    title: dec.title,
    optionKey: picked?.key ?? null,
    optionLabel: picked?.label ?? null,
    note,
  });
  showToast('✓ Antwort für ' + dec.displayId + ' vorgemerkt (' + stagedAnswers.size + ' im Paket)');
  if (roundModalState.open) {
    const ids = roundModalState.ids || [];
    const rIdx = ids.indexOf(decId);
    const nextId = ids.slice(rIdx + 1).find(id => !stagedAnswers.has(id)) || ids.find(id => !stagedAnswers.has(id));
    if (nextId) roundModalState.selectedId = nextId;
    renderRoundModal(true);
  }
  // Auto-advance to the next un-staged decision in the current filtered list.
  const visible = filterDecisions(decisionsState?.decisions || []);
  const idx = visible.findIndex(x => x.id === decId);
  const next = visible.slice(idx + 1).find(x => !stagedAnswers.has(x.id)) || visible.find(x => !stagedAnswers.has(x.id));
  if (next) selectedDecisionId = next.id;
  if (activeTab === 'decisions') renderDecisions({ force: true });
}

async function sendSingleDecision(decId) {
  const dec = (decisionsState?.decisions || []).find(x => x.id === decId);
  if (!dec) return;
  const txt = buildDecisionAnswerText(dec);
  if (!txt) {
    showToast('Bitte zuerst eine Option wählen oder eine Antwort eingeben.');
    return;
  }
  const fullText = 'Meine Entscheidung zu ' + txt;
  const res = await sendCmd(fullText, false);
  if (res) {
    lastSentByDec.set(decId, { ...res, at: new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) });
    if (res.ok) stagedAnswers.delete(decId);
    if (activeTab === 'decisions') renderDecisions({ force: true });
    if (state) render();
    if (roundModalState.open) {
      const remaining = (roundModalState.ids || []).filter(id => !lastSentByDec.get(id)?.ok);
      if (res.ok && remaining.length === 0) {
        const num = roundModalState.proposalNumber;
        closeProposedRoundModal();
        showToast('✓ Fragerunde #' + num + ' abgeschlossen & an Lead gesendet');
      } else {
        if (res.ok && remaining.length > 0 && !remaining.includes(roundModalState.selectedId)) {
          roundModalState.selectedId = remaining[0];
        }
        renderRoundModal(true);
      }
    }
  }
}

async function sendStagedDecisions(onlyIds = null) {
  const entries = onlyIds
    ? onlyIds.map(id => stagedAnswers.get(id)).filter(Boolean)
    : [...stagedAnswers.values()];
  if (entries.length === 0) return false;
  const lines = entries.map((a, i) => {
    const choice = a.optionKey ? ('Option ' + a.optionKey + ' (' + a.optionLabel + ')') : '';
    const extra = a.note ? (choice ? ' — ' + a.note : a.note) : '';
    return (i + 1) + '. ' + a.id + ': ' + choice + extra;
  });
  const payload = 'Meine Entscheidungen: ' + lines.join(' | ');
  const res = await sendCmd(payload, true);
  if (res && res.ok) {
    for (const a of entries) {
      lastSentByDec.set(a.id, { ...res, at: new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) });
      stagedAnswers.delete(a.id);
    }
    if (activeTab === 'decisions') renderDecisions({ force: true });
    if (state) render();
    if (roundModalState.open) renderRoundModal(true);
    return true;
  }
  return false;
}

function renderDecisionBodyHtml(d, mode) {
  const scopeId = mode + '-' + d.id;
  const picked = pickedOptionByDec.get(d.id) || null;
  const parts = [];

  // 1. Impact / Tragweite
  if (d.blocks.length > 0 || d.waitsOn.length > 0 || d.foundIn) {
    const chips = [];
    for (const b of d.blocks) {
      chips.push('<span class="dep-chip" style="border-color:rgba(248,113,113,0.45)" onclick="openCardInBoard(\\'' + esc(b.id) + '\\')">' +
        '<span class="badge err">' + L('blockiert', 'blocks') + '</span>' +
        '<span class="id-tag">' + esc(b.displayId) + '</span>' +
        '<span class="badge">P' + esc(b.priority) + '</span>' +
        '<span>' + esc(tx(b.title, d.id, true)) + '</span>' +
      '</span>');
    }
    if (d.foundIn) {
      chips.push('<span class="dep-chip" onclick="openCardInBoard(\\'' + esc(d.foundIn.id) + '\\')">' +
        '<span class="badge cyan">' + L('gefunden in', 'found in') + '</span>' +
        '<span class="id-tag">' + esc(d.foundIn.displayId) + '</span>' +
        '<span>' + esc(tx(d.foundIn.title, d.id, true)) + '</span>' +
      '</span>');
    }
    for (const w of d.waitsOn) {
      chips.push('<span class="dep-chip" onclick="openDecisionInTab(\\'' + esc(w.id) + '\\')">' +
        '<span class="badge warn">' + L('wartet auf', 'waits on') + '</span>' +
        '<span class="id-tag">' + esc(w.displayId) + '</span>' +
        '<span>' + esc(tx(w.title, d.id, true)) + '</span>' +
      '</span>');
    }
    parts.push('<div><div class="drawer-sec-title">' + L('Tragweite & betroffene Arbeit', 'Impact & Affected Work') + '</div><div>' + chips.join('') + '</div></div>');
  }

  // 2. Question
  parts.push('<div><div class="drawer-sec-title">' + L('Frage', 'Question') + '</div><div class="dec-question-box">' + formatProse(tx(d.question, d.id, true)) + '</div></div>');

  // 2b. Recorded Decision + Lifecycle action bar (decided -> release-round, in_force -> plan)
  const spfx = state?.skillPrefix || '/';
  if (d.status === 'decided') {
    const awaitingTotal = getAwaitingReleaseCount();
    parts.push('<div class="dec-lifecycle-bar awaiting">' +
      '<div><strong>⏳ ' + L('Beschlossen — wartet auf Freigabe', 'Decided — awaiting release') + '</strong>' +
      '<div class="muted" style="font-size:11.5px;margin-top:2px;">' + L('Geht erst nach ' + spfx + 'release-round in Kraft (in_force) und in die Planung.', 'Enters force and planning only after ' + spfx + 'release-round.') + '</div></div>' +
      '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
        '<button type="button" class="sm primary" onclick="sendSkill(\\'release-round\\', true)">' + L('Alle freigeben (' + spfx + 'release-round' + (awaitingTotal > 0 ? (' · ' + awaitingTotal) : '') + ')', 'Release all (' + spfx + 'release-round' + (awaitingTotal > 0 ? (' · ' + awaitingTotal) : '') + ')') + '</button>' +
        '<button type="button" class="sm" onclick="sendSkill(\\'release-round ' + esc(d.id) + '\\', true)">' + L('Nur diese freigeben', 'Release only this') + '</button>' +
      '</div>' +
    '</div>');
  } else if (d.status === 'in_force') {
    parts.push('<div class="dec-lifecycle-bar in-force">' +
      '<div><strong>✓ ' + L('Freigegeben (in_force) — bereit für Planung', 'Released (in_force) — ready to plan') + '</strong>' +
      '<div class="muted" style="font-size:11.5px;margin-top:2px;">' + L('Entscheidung gilt verbindlich; kann jetzt als Change Request + Tasks geplant werden.', 'Ruling is in force; ready to be planned into a Change Request and tasks.') + '</div></div>' +
      '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
        '<button type="button" class="sm primary" onclick="sendPlanRuling(' + esc(JSON.stringify(d.id)) + ', ' + esc(JSON.stringify(d.title || '')) + ')">' + L('Planung anstoßen ↵', 'Start planning ↵') + '</button>' +
      '</div>' +
    '</div>');
  }
  if (d.decisionText) {
    const isAwaiting = d.status === 'decided';
    const isInForce = d.status === 'in_force';
    const boxCls = isAwaiting ? 'dec-section awaiting-release-box' : 'dec-section decided-box';
    const heading = isAwaiting
      ? L('⏳ Beschlossene Entscheidung (wartet auf ' + spfx + 'release-round)', '⏳ Decided Ruling (awaiting ' + spfx + 'release-round)')
      : (isInForce ? L('✓ Freigegebene Entscheidung (in_force)', '✓ Released Ruling (in_force)') : L('Zwischenstand / Freigabe', 'Interim Status / Approval'));
    parts.push('<div><div class="drawer-sec-title">' + heading + '</div><div class="' + boxCls + '">' + formatProse(tx(d.decisionText, d.id, true)) + '</div></div>');
  }

  // 3. Recommendation (highlighted early if present)
  if (d.recommendation) {
    parts.push('<div><div class="drawer-sec-title">' + L('Empfehlung', 'Recommendation') + '</div><div class="dec-section rec-box">' + formatProse(tx(d.recommendation, d.id, true)) + '</div></div>');
  }

  // 4. Options grid
  if (d.options && d.options.length > 0) {
    const gridStyle = mode === 'drawer' ? 'grid-template-columns:1fr;' : '';
    const optHeading = d.canReply
      ? L('Optionen im Vergleich (klicken zum Auswählen)', 'Options Compared (click to pick)')
      : L('Optionen im Vergleich', 'Options Compared');
    parts.push('<div><div class="drawer-sec-title">' + optHeading + '</div>' +
      '<div class="dec-options-grid" style="' + gridStyle + '">' +
        d.options.map(o => {
          const isPicked = d.canReply && picked?.key === o.key;
          const optLabel = tx(o.label, d.id, true);
          const optBody = o.body ? tx(o.body, d.id, true) : '';
          const clickAttr = d.canReply
            ? ' onclick="pickDecisionOption(\\'' + esc(d.id) + '\\', \\'' + esc(o.key) + '\\', ' + esc(JSON.stringify(o.label)) + ')"'
            : ' style="cursor:default;"';
          return '<div class="dec-opt-card' + (o.recommended ? ' rec' : '') + (isPicked ? ' picked' : '') + '"' + clickAttr + '>' +
            '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
              '<span class="badge ' + (isPicked ? 'lime' : 'cyan') + '">' + esc(o.key) + '</span>' +
              '<strong style="flex:1">' + esc(optLabel) + '</strong>' +
              (o.recommended ? '<span class="badge lime">' + L('Empfohlen', 'Recommended') + '</span>' : '') +
              (isPicked ? '<span class="badge ok">' + L('✓ Gewählt', '✓ Selected') + '</span>' : '') +
            '</div>' +
            (optBody ? '<div style="font-size:12px;color:#cbd5e1;line-height:1.48;">' + formatProse(optBody) + '</div>' : '') +
          '</div>';
        }).join('') +
      '</div></div>');
  }

  // 5. Scenarios, Root Cause, Premises, Prior Rulings
  if (d.scenarios) {
    parts.push('<div><div class="drawer-sec-title">' + L('Nutzer- & Anwendungsfälle', 'User & Consumer Scenarios') + '</div><div class="dec-section">' + formatProse(tx(d.scenarios, d.id, true)) + '</div></div>');
  }
  if (d.rootCause) {
    parts.push('<div><div class="drawer-sec-title">' + L('Ursache & Zielzustand', 'Root Cause & End State') + '</div><div class="dec-section">' + formatProse(tx(d.rootCause, d.id, true)) + '</div></div>');
  }
  if (d.premises) {
    parts.push('<div><div class="drawer-sec-title">' + L('Ist-Stand & Belege', 'Premises & Evidence') + '</div><div class="dec-section">' + formatProse(tx(d.premises, d.id, true)) + '</div></div>');
  }
  if (d.priorRulings) {
    parts.push('<div><div class="drawer-sec-title">' + L('Geltende Regeln & vorherige Rulings', 'Prior Rulings & Current Authority') + '</div><div class="dec-section">' + formatProse(tx(d.priorRulings, d.id, true)) + '</div></div>');
  }
  for (const sec of d.otherSections || []) {
    parts.push('<div><div class="drawer-sec-title">' + esc(tx(sec.heading, d.id, true)) + '</div><div class="dec-section">' + formatProse(tx(sec.body, d.id, true)) + '</div></div>');
  }

  // 6. Clickable inline code & doc references
  const liveRefs = (d.sourceRefs || []).filter(r => r.exists);
  if (liveRefs.length > 0) {
    parts.push('<div><div class="drawer-sec-title">Quellcode &amp; Doku-Belege (Klick öffnet Ausschnitt inline)</div>' +
      '<div>' + liveRefs.map(r => {
        const open = openSourceSnippets.has(scopeId + '::' + sourceKey(r));
        const shortName = r.path.split('/').pop() + (r.startLine ? (':' + r.startLine + (r.endLine ? '-' + r.endLine : '')) : '');
        return '<button class="src-chip' + (open ? ' open' : '') + '" title="' + esc(r.raw) + '" onclick="toggleSourceSnippet(\\'' + esc(scopeId) + '\\', \\'' + esc(r.path) + '\\', ' + (r.startLine || 'null') + ', ' + (r.endLine || 'null') + ')">📄 ' + esc(shortName) + '</button>';
      }).join('') + '</div>' +
      liveRefs.map(r => renderSourceViewerHtml(scopeId, r)).join('') +
    '</div>');
  }

  // 7. Reply bar (in full Entscheidungen tab and proposed-round modal, only for open unanswered questions)
  if (mode === 'tab' || mode === 'round-modal') {
    if (d.canReply) {
      const curNote = noteByDec.get(d.id) || '';
      const hasPty = !!state?.targetPty;
      const sent = lastSentByDec.get(d.id) || null;
      const pickedHint = picked
        ? '<span class="badge lime">' + L('Gewählt: Option ', 'Selected: Option ') + esc(picked.key) + ' (' + esc(picked.label) + ')</span>'
        : '<span class="muted" style="font-size:12px;">' + L('Klicke oben eine Option an oder schreibe deine Entscheidung direkt ins Feld:', 'Click an option above or type your decision below:') + '</span>';
      const sendBtnLabel = hasPty ? L('An Lead senden ↵', 'Send to Lead ↵') : L('📋 Für Lead kopieren (⌘V)', '📋 Copy for Lead (⌘V)');
      let sentBox = '';
      if (sent) {
        if (sent.mode === 'pty') {
          sentBox = '<div class="dec-section decided-box" style="font-size:12px;">' +
            '<strong>✓ ' + L('Direkt an ', 'Sent directly to ') + esc(sent.label) + L(' gesendet', '') + ' (' + esc(sent.at) + ')</strong>' +
            '<div style="margin-top:4px;font-family:var(--mono);font-size:11px;color:#cbd5e1;white-space:pre-wrap;">' + esc(sent.text) + '</div>' +
          '</div>';
        } else if (sent.mode === 'clipboard') {
          sentBox = '<div class="dec-section rec-box" style="font-size:12px;">' +
            '<strong>📋 ' + L('In Zwischenablage kopiert', 'Copied to clipboard') + ' (' + esc(sent.at) + ') — ' + L('jetzt im Lead-Terminal mit ⌘V einfügen &amp; Enter drücken', 'paste into Lead terminal and press Enter') + '</strong>' +
            '<div class="muted" style="margin-top:3px;font-size:11px;">' + L('Direktversand braucht eine über <code>agents wrap</code> gestartete Lead-Session.', 'Direct send requires a Lead session started via <code>agents wrap</code>.') + '</div>' +
            '<div style="margin-top:5px;font-family:var(--mono);font-size:11px;color:#e2e8f0;background:#0d1118;padding:6px 8px;border-radius:6px;white-space:pre-wrap;">' + esc(sent.text) + '</div>' +
          '</div>';
        } else {
          sentBox = '<div class="err-banner" style="font-size:12px;">' + L('Fehler beim Senden: ', 'Send failed: ') + esc(sent.error || 'unbekannt') + '</div>';
        }
      }
      parts.push('<div class="dec-reply-bar">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">' + pickedHint +
          '<span class="muted" style="font-family:var(--mono);font-size:11px;">' + (hasPty ? L('● PTY aktiv · ', '● PTY active · ') : L('○ kein PTY (Zwischenablage) · ', '○ no PTY (clipboard) · ')) + esc(d.id) + '</span>' +
        '</div>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
          '<input type="text" data-focus-key="dec-note-' + esc(mode) + '-' + esc(d.id) + '" style="flex:1;min-width:220px;" value="' + esc(curNote) + '" placeholder="' + esc(L('Zusatz, Bedingung oder eigene Antwort…', 'Additional note, constraint, or custom answer…')) + '" oninput="noteByDec.set(\\'' + esc(d.id) + '\\', this.value)" />' +
          '<button type="button" onclick="stageDecisionAnswer(\\'' + esc(d.id) + '\\')">' + L('Vormerken', 'Stage') + '</button>' +
          '<button type="button" class="primary" onclick="sendSingleDecision(\\'' + esc(d.id) + '\\')">' + sendBtnLabel + '</button>' +
        '</div>' +
        sentBox +
      '</div>');
    } else {
      const statusMsg = d.status === 'decided'
        ? L('Bereits entschieden — wartet auf Release-Runde (' + spfx + 'release-round).', 'Already decided — awaiting ' + spfx + 'release-round.')
        : d.status === 'in_force'
          ? L('Geltendes Ruling (in_force) — wird in Planung/CRs umgesetzt.', 'Ruling in force — applied in planning/CRs.')
          : ('Status: ' + d.status + ' (' + L('nicht offen zur Beantwortung', 'not open for reply') + ').');
      parts.push('<div class="dec-section" style="border-color:rgba(56,189,248,0.35);font-size:12px;color:var(--muted);">' +
        '<span class="badge cyan" style="margin-right:6px;">' + esc(d.status) + '</span>' +
        (d.choiceAwaiting ? '<span class="badge warn" style="margin-right:6px;">' + L('ratify ausstehend', 'ratify awaiting') + '</span>' : '') +
        esc(statusMsg) +
      '</div>');
    }
  }

  // 8. Raw board comments / details on demand
  const rawDet = detailCache.get(d.id);
  parts.push('<details style="margin-top:4px;" ontoggle="if(this.open && !detailCache.has(\\'' + esc(d.id) + '\\')) loadDecisionRaw(\\'' + esc(d.id) + '\\')">' +
    '<summary class="muted" style="cursor:pointer;font-size:12px;">Kommentare (' + esc(d.commentCount) + ') &amp; Roh-Eintrag anzeigen</summary>' +
    '<div class="detail-box">' + esc(rawDet?.plain || (rawDet?.loading ? 'Lade…' : 'Aufklappen zum Laden…')) + '</div>' +
  '</details>');

  return parts.join('');
}

async function loadDecisionRaw(id) {
  detailCache.set(id, { loading: true });
  if (activeTab === 'decisions') renderDecisions({ force: true });
  if (roundModalState.open) renderRoundModal(true);
  try {
    const res = await api('/api/item/' + encodeURIComponent(id) + (selectedSession ? '?session=' + encodeURIComponent(selectedSession) : ''));
    detailCache.set(id, res);
  } catch (err) {
    detailCache.set(id, { error: err.message });
  }
  if (activeTab === 'decisions') renderDecisions({ force: true });
  if (roundModalState.open) renderRoundModal(true);
  if (drawerCardId) renderDrawer();
}

function compareWaveKeys(a, b) {
  if (a === 'none') return 1;
  if (b === 'none') return -1;
  return String(a).localeCompare(String(b), undefined, { numeric: true });
}

function filterDecisionsByScope(list) {
  const q = decFilter.q.trim().toLowerCase();
  return list.filter(d => {
    const isDecided = d.status === 'in_force' || d.status === 'decided';
    if (decFilter.scope === 'open' && isDecided) return false;
    if (decFilter.scope === 'awaiting_release' && d.status !== 'decided') return false;
    if (decFilter.scope === 'in_force' && d.status !== 'in_force') return false;
    if (decFilter.scope === 'decided' && !isDecided) return false;
    if (decFilter.scope === 'blocking' && (isDecided || d.blocks.length === 0)) return false;
    if (decFilter.scope.startsWith('queue:')) {
      const target = decFilter.scope.slice('queue:'.length);
      if (isDecided || (d.queue !== target && d.forPerson !== target)) return false;
    }
    if (q) {
      const hay = [
        d.id, d.displayId, d.title, txCache[uiLang].get(d.title) || '', d.question, txCache[uiLang].get(d.question) || '', d.premises || '', d.waveLabel || '', d.wave ? ('welle ' + d.wave + ' wave ' + d.wave) : '',
        ...(d.topics || []),
        ...(d.blocks || []).map(b => b.id + ' ' + b.title),
        ...(d.sourceRefs || []).map(r => r.path),
      ].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function filterDecisions(list) {
  const scoped = filterDecisionsByScope(list);
  if (decFilter.wave === 'all') return scoped;
  if (decFilter.wave === 'none') return scoped.filter(d => !d.wave);
  return scoped.filter(d => d.wave === decFilter.wave);
}

function renderDecisionRowHtml(d) {
  const isActive = d.id === selectedDecisionId;
  const isStaged = stagedAnswers.has(d.id);
  const statusBadge = d.status === 'decided'
    ? '<span class="badge warn">⏳ ' + L('Wartet auf Release', 'Awaiting Release') + '</span>'
    : (d.status === 'in_force' ? '<span class="badge ok">✓ ' + L('In Kraft', 'In Force') + '</span>' : '');
  const prioCls = d.priority <= 1 ? 'err' : (d.priority === 2 ? 'warn' : '');
  const liveRefCount = (d.sourceRefs || []).filter(r => r.exists).length;
  return '<div class="dec-row' + (isActive ? ' active' : '') + '" onclick="selectedDecisionId=\\'' + esc(d.id) + '\\';renderDecisions({force:true})">' +
    '<div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">' +
      '<span class="id-tag">' + esc(d.displayId) + '</span>' +
      '<span class="badge ' + prioCls + '">P' + esc(d.priority) + '</span>' +
      statusBadge +
      (d.choiceAwaiting ? '<span class="badge warn">ratify</span>' : '') +
      (d.wave && !decFilter.groupByWave ? '<span class="badge cyan">' + esc(waveChipLoc(d.wave)) + '</span>' : '') +
      (d.inActiveRound ? '<span class="badge lime">' + L('Aktive Runde', 'Active Round') + '</span>' : '') +
      (d.blocks.length > 0 ? '<span class="badge err">' + L('blockiert ', 'blocks ') + d.blocks.length + '</span>' : '') +
      (d.queue ? '<span class="badge">' + esc(d.queue) + '</span>' : '') +
      (d.forPerson ? '<span class="badge warn">for:' + esc(d.forPerson) + '</span>' : '') +
      (isStaged ? '<span class="badge ok" style="margin-left:auto;">' + L('✓ vorgemerkt', '✓ staged') + '</span>' : '') +
    '</div>' +
    '<div style="font-weight:600;font-size:12.5px;line-height:1.35;">' + esc(tx(d.title)) + '</div>' +
    '<div style="display:flex;gap:5px;flex-wrap:wrap;font-size:11px;color:var(--muted);">' +
      (d.options.length > 0 ? '<span>' + d.options.length + ' ' + L('Optionen', 'options') + '</span>' : '') +
      (liveRefCount > 0 ? '<span>· 📄 ' + liveRefCount + ' ' + L('Code-Belege', 'code refs') + '</span>' : '') +
      (d.milestoneTitle ? '<span>· ' + esc(d.milestoneTitle.split(':')[0]) + '</span>' : '') +
    '</div>' +
  '</div>';
}

function renderDecisions(opts = {}) {
  const forcePane = Boolean(opts.force);
  const awaitingCnt = getAwaitingReleaseCount();
  const inForceCnt = typeof decisionsState?.counts?.inForce === 'number' ? decisionsState.counts.inForce : 0;
  const spfx = state?.skillPrefix || '/';
  const filterBar = document.getElementById('decFilterBar');
  if (filterBar) {
    const queues = decisionsState?.queues || [];
    const btns = [
      { key: 'open', label: L('Offen', 'Open') + (decisionsState ? ' (' + decisionsState.counts.open + ')' : '') },
      { key: 'blocking', label: L('Blockiert', 'Blocking') },
      ...queues.map(q => ({ key: 'queue:' + q, label: q })),
      { key: 'awaiting_release', label: L('Wartet auf Release', 'Awaiting Release') + (awaitingCnt > 0 ? (' (' + awaitingCnt + ')') : ''), cls: (awaitingCnt > 0 && decFilter.scope !== 'awaiting_release') ? ' warn' : '' },
      { key: 'in_force', label: L('In Kraft', 'In Force') + (inForceCnt > 0 ? (' (' + inForceCnt + ')') : '') },
      { key: 'all', label: L('Alle', 'All') },
    ];
    setHtmlIfChanged(filterBar, btns.map(b =>
      '<button class="sm' + (decFilter.scope === b.key ? ' primary' : (b.cls || '')) + '" onclick="decFilter.scope=' + esc(JSON.stringify(b.key)) + ';renderDecisions({force:true})">' + esc(b.label) + '</button>'
    ).join(''));
  }
  const grpBtn = document.getElementById('decGroupWaveBtn');
  if (grpBtn) grpBtn.classList.toggle('primary', !!decFilter.groupByWave);

  const relBannerEl = document.getElementById('decReleaseBanner');
  if (relBannerEl) {
    const nextRelHtml = awaitingCnt > 0
      ? '<div class="release-banner">' +
          '<span><strong>⏳ ' + awaitingCnt + ' ' + L(awaitingCnt === 1 ? 'Entscheidung wartet auf Freigabe' : 'Entscheidungen warten auf Freigabe', awaitingCnt === 1 ? 'decision awaits release' : 'decisions await release') + '</strong></span>' +
          '<div style="display:flex;gap:5px;flex-wrap:wrap;">' +
            '<button type="button" class="sm primary" onclick="sendSkill(\\'release-round\\', true)">' + L('Alle ' + awaitingCnt + ' freigeben (' + spfx + 'release-round)', 'Release all ' + awaitingCnt + ' (' + spfx + 'release-round)') + '</button>' +
            (decFilter.scope !== 'awaiting_release' ? '<button type="button" class="sm" onclick="decFilter.scope=\\'awaiting_release\\';renderDecisions({force:true})">' + L('Anzeigen', 'Show') + '</button>' : '') +
          '</div>' +
        '</div>'
      : '';
    setHtmlIfChanged(relBannerEl, nextRelHtml);
  }
  const inForceBannerEl = document.getElementById('decInForceBanner');
  if (inForceBannerEl) {
    const showInForceBanner = inForceCnt > 0 && (decFilter.scope === 'in_force' || awaitingCnt === 0);
    const nextInForceHtml = showInForceBanner
      ? '<div class="inforce-banner">' +
          '<span><strong>✓ ' + inForceCnt + ' ' + L(inForceCnt === 1 ? 'freigegebene Entscheidung (in_force) bereit zur Planung' : 'freigegebene Entscheidungen (in_force) bereit zur Planung', inForceCnt === 1 ? 'released ruling ready to plan' : 'released rulings ready to plan') + '</strong></span>' +
          '<div style="display:flex;gap:5px;flex-wrap:wrap;">' +
            '<button type="button" class="sm primary" onclick="triggerPlanNext()">' + L('Nächste planen ↵', 'Plan next ↵') + '</button>' +
            (decFilter.scope !== 'in_force' ? '<button type="button" class="sm" onclick="decFilter.scope=\\'in_force\\';renderDecisions({force:true})">' + L('Anzeigen', 'Show') + '</button>' : '') +
          '</div>' +
        '</div>'
      : '';
    setHtmlIfChanged(inForceBannerEl, nextInForceHtml);
  }
  updateReleaseRoundControls();

  const batchEl = document.getElementById('decBatchBanner');
  const nextBatchHtml = stagedAnswers.size > 0
    ? '<div class="batch-banner">' +
        '<strong>' + stagedAnswers.size + ' vorgemerkt</strong>' +
        '<button class="sm primary" onclick="sendStagedDecisions()">Alle an Lead senden ↵</button>' +
        '<button class="sm" onclick="stagedAnswers.clear();renderDecisions({force:true})">Leeren</button>' +
      '</div>'
    : '';
  setHtmlIfChanged(batchEl, nextBatchHtml);

  if (!decisionsState) {
    setHtmlIfChanged(document.getElementById('decList'), '<div class="muted" style="padding:8px;">Lade Entscheidungen…</div>');
    return;
  }
  if (decisionsState.error) {
    setHtmlIfChanged(document.getElementById('decList'), '<div class="err-banner">' + esc(decisionsState.error) + '</div>');
    return;
  }

  const allDecisions = decisionsState.decisions || [];
  const scoped = filterDecisionsByScope(allDecisions);

  // Build live wave counts for the active scope (only show wave bar/grouping when any decision carries a wave label).
  const hasWaves = scoped.some(d => Boolean(d.wave));
  const waveCounts = new Map();
  for (const d of scoped) {
    const k = d.wave || 'none';
    waveCounts.set(k, (waveCounts.get(k) || 0) + 1);
  }
  const waveKeys = [...waveCounts.keys()].sort(compareWaveKeys);
  if (decFilter.wave !== 'all' && (!hasWaves || !waveCounts.has(decFilter.wave))) {
    decFilter.wave = 'all';
  }
  const waveBarEl = document.getElementById('decWaveBar');
  if (waveBarEl) {
    if (!hasWaves) {
      setHtmlIfChanged(waveBarEl, '');
      waveBarEl.style.display = 'none';
    } else {
      waveBarEl.style.display = 'flex';
      const chips = [
        '<button class="dec-wave-chip' + (decFilter.wave === 'all' ? ' active' : '') + '" onclick="decFilter.wave=\\'all\\';renderDecisions({force:true})">' + L('Alle Wellen', 'All Waves') + ' <span>(' + scoped.length + ')</span></button>',
        ...waveKeys.map(k => {
          const lbl = waveChipLoc(k);
          return '<button class="dec-wave-chip' + (decFilter.wave === k ? ' active' : '') + '" onclick="decFilter.wave=\\'' + esc(k) + '\\';renderDecisions({force:true})">' + esc(lbl) + ' <span>(' + (waveCounts.get(k) || 0) + ')</span></button>';
        }),
      ];
      setHtmlIfChanged(waveBarEl, chips.join(''));
    }
  }
  if (grpBtn) grpBtn.style.display = hasWaves ? '' : 'none';

  const filtered = filterDecisions(allDecisions);
  const openTotal = typeof decisionsState.counts.open === 'number' ? decisionsState.counts.open : decisionsState.counts.total;
  document.getElementById('decCountMeta').textContent = filtered.length + ' / ' + openTotal + ' ' + L('offen', 'open');

  if (filtered.length > 0 && (!selectedDecisionId || !filtered.some(d => d.id === selectedDecisionId))) {
    // Keep currently selected if it exists in full list, else pick first filtered.
    if (!selectedDecisionId || !allDecisions.some(d => d.id === selectedDecisionId)) {
      selectedDecisionId = filtered[0].id;
    }
  }

  const listEl = document.getElementById('decList');
  let nextListHtml = '';
  if (filtered.length === 0) {
    nextListHtml = '<div class="muted" style="padding:10px;">' + L('Keine Entscheidungen für diesen Filter.', 'No decisions match this filter.') + '</div>';
  } else if (hasWaves && decFilter.groupByWave && decFilter.wave === 'all') {
    const groups = new Map();
    for (const d of filtered) {
      const k = d.wave || 'none';
      if (!groups.has(k)) {
        groups.set(k, { key: k, label: waveLabelLoc(d.wave, d.waveLabel), items: [] });
      }
      groups.get(k).items.push(d);
    }
    const sortedGroups = [...groups.values()].sort((a, b) => compareWaveKeys(a.key, b.key));
    nextListHtml = sortedGroups.map(g =>
      '<div class="dec-wave-group-head">' +
        '<span>' + esc(g.label) + '</span>' +
        '<span class="badge">' + g.items.length + '</span>' +
      '</div>' +
      g.items.map(renderDecisionRowHtml).join('')
    ).join('');
  } else {
    nextListHtml = filtered.map(renderDecisionRowHtml).join('');
  }
  setHtmlIfChanged(listEl, nextListHtml, { keepScroll: true });

  const cur = allDecisions.find(d => d.id === selectedDecisionId) || filtered[0] || null;
  const pane = document.getElementById('decDetailPane');
  if (!cur) {
    setHtmlIfChanged(pane, '<div class="muted">' + L('Keine Entscheidung ausgewählt.', 'No decision selected.') + '</div>');
    pane.dataset.renderedId = '';
    return;
  }

  const sameItem = pane.dataset.renderedId === cur.id;
  pane.dataset.renderedId = cur.id;

  const nextPaneHtml = renderDecisionHeaderHtml(cur, 'tab') + renderDecisionBodyHtml(cur, 'tab');
  setHtmlIfChanged(pane, nextPaneHtml, {
    keepScroll: sameItem,
    keepDetails: sameItem,
    preserveFocus: true,
    skipWhileFocused: sameItem && !forcePane,
  });
}

function renderDecisionHeaderHtml(cur, mode) {
  return '<div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;border-bottom:1px solid var(--border);padding-bottom:10px;">' +
    '<div style="display:grid;gap:6px;">' +
      '<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">' +
        '<span class="id-tag">' + esc(cur.id) + '</span>' +
        '<span class="badge">P' + esc(cur.priority) + '</span>' +
        '<span class="badge ' + (cur.status === 'decided' ? 'warn' : (cur.status === 'in_force' ? 'ok' : 'cyan')) + '">' + esc(cur.status === 'decided' ? L('⏳ Wartet auf Release', '⏳ Awaiting Release') : (cur.status === 'in_force' ? L('✓ In Kraft', '✓ In Force') : cur.status)) + '</span>' +
        (cur.wave ? '<span class="badge lime">' + esc(waveLabelLoc(cur.wave, cur.waveLabel)) + '</span>' : '') +
        (cur.queue ? '<span class="badge">queue:' + esc(cur.queue) + '</span>' : '') +
        (cur.forPerson ? '<span class="badge warn">for:' + esc(cur.forPerson) + '</span>' : '') +
        (cur.milestoneTitle ? '<span class="badge">' + esc(cur.milestoneTitle.split(':')[0]) + '</span>' : '') +
        (cur.topics || []).filter(t => !/^(?:welle|wave)-/i.test(t)).map(t => '<span class="badge">#' + esc(t) + '</span>').join('') +
      '</div>' +
      '<div style="font-size:16px;font-weight:700;line-height:1.3;">' + esc(tx(cur.title, cur.id, true)) + '</div>' +
    '</div>' +
    '<div style="display:flex;gap:6px;flex-wrap:wrap;flex-shrink:0;">' +
      origToggleBtnHtml(cur.id) +
      knownPeople().map(p =>
        '<button class="sm" onclick="assignItem(\\'' + esc(cur.id) + '\\', \\'route\\', ' + esc(JSON.stringify(p)) + ')">→ ' + esc(p) + '</button>'
      ).join('') +
      (mode === 'tab' ? '<button class="sm" onclick="openCardInBoard(\\'' + esc(cur.id) + '\\')">' + L('Im Board', 'In Board') + '</button>' : '') +
    '</div>' +
  '</div>';
}

/* ==================== Proposed Round Modal ==================== */

const roundModalState = {
  open: false,
  proposalNumber: null,
  headline: '',
  summary: '',
  why: '',
  command: '',
  isRecommended: false,
  ids: [],
  leadFallbacks: {},
  selectedId: null,
};

async function openProposedRoundModal(proposalNumber, focusId = null) {
  const sug = (state?.round?.suggestions || []).find(s => s.kind === 'round' && Number(s.number) === Number(proposalNumber));
  if (!sug) {
    showToast('Vorgeschlagene Runde #' + proposalNumber + ' nicht gefunden.');
    return;
  }
  const { openLeads } = getVisibleProposalLeads(sug);
  const leads = openLeads.length > 0 ? openLeads : (sug.leads || []);
  roundModalState.open = true;
  roundModalState.proposalNumber = Number(sug.number);
  roundModalState.headline = sug.headline || ('Runde ' + sug.number);
  roundModalState.summary = sug.summary || '';
  roundModalState.why = sug.why || '';
  roundModalState.command = sug.command || ((state?.skillPrefix || '/') + 'start-round ' + sug.number);
  roundModalState.isRecommended = Boolean(sug.isRecommended);
  roundModalState.ids = leads.map(l => l.id);
  roundModalState.leadFallbacks = Object.fromEntries(leads.map(l => [l.id, l]));
  roundModalState.selectedId = (focusId && roundModalState.ids.includes(focusId)) ? focusId : (roundModalState.ids[0] || null);
  document.getElementById('roundModalBackdrop')?.classList.add('open');
  renderRoundModal(true);
  if (!decisionsState) {
    await loadDecisions(true);
  }
  renderRoundModal(true);
}

function closeProposedRoundModal() {
  roundModalState.open = false;
  document.getElementById('roundModalBackdrop')?.classList.remove('open');
}

function selectRoundModalQuestion(id) {
  roundModalState.selectedId = id;
  renderRoundModal(true);
}

function stepRoundModal(delta) {
  const ids = roundModalState.ids || [];
  if (ids.length === 0) return;
  const idx = Math.max(0, ids.indexOf(roundModalState.selectedId));
  const nextIdx = Math.min(ids.length - 1, Math.max(0, idx + delta));
  roundModalState.selectedId = ids[nextIdx];
  renderRoundModal(true);
}

async function sendRoundModalAnswers() {
  const ids = roundModalState.ids || [];
  // Auto-stage any picked/noted items in this round that weren't explicitly staged yet
  const allDecs = decisionsState?.decisions || [];
  const decById = new Map(allDecs.map(d => [d.id, d]));
  for (const id of ids) {
    if (!stagedAnswers.has(id)) {
      const dec = decById.get(id);
      const picked = pickedOptionByDec.get(id) || null;
      const note = (noteByDec.get(id) || '').trim();
      if (dec && dec.canReply && (picked || note)) {
        stagedAnswers.set(id, {
          id: dec.id,
          displayId: dec.displayId,
          title: dec.title,
          optionKey: picked?.key ?? null,
          optionLabel: picked?.label ?? null,
          note,
        });
      }
    }
  }
  const readyIds = ids.filter(id => stagedAnswers.has(id) && decById.get(id)?.canReply);
  if (readyIds.length === 0) {
    showToast('Bitte zuerst mindestens eine Option wählen oder eine Antwort eingeben.');
    return;
  }
  const ok = await sendStagedDecisions(readyIds);
  if (ok) {
    const remaining = ids.filter(id => !lastSentByDec.get(id)?.ok);
    if (remaining.length === 0) {
      const num = roundModalState.proposalNumber;
      closeProposedRoundModal();
      if (state) render();
      showToast('✓ Fragerunde #' + num + ' abgeschlossen & an Lead gesendet');
    } else {
      roundModalState.selectedId = remaining[0];
      renderRoundModal(true);
    }
  }
}

function renderRoundModal(forcePane = false) {
  if (!roundModalState.open) return;
  const ids = roundModalState.ids || [];
  const allDecs = decisionsState?.decisions || [];
  const decById = new Map(allDecs.map(d => [d.id, d]));
  const stagedInRound = ids.filter(id => {
    const dec = decById.get(id);
    return Boolean(dec?.canReply) && (stagedAnswers.has(id) || pickedOptionByDec.has(id) || (noteByDec.get(id) || '').trim().length > 0);
  }).length;

  const headEl = document.getElementById('roundModalHead');
  const nextHeadHtml =
    '<div style="display:grid;gap:4px;min-width:0;flex:1;">' +
      '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
        '<span class="badge lime">' + L('Fragerunde #', 'Round #') + esc(roundModalState.proposalNumber) + '</span>' +
        (roundModalState.isRecommended ? '<span class="badge cyan">' + L('Empfohlen', 'Recommended') + '</span>' : '') +
        '<span class="badge">' + stagedInRound + ' / ' + ids.length + ' ' + L('beantwortet / gewählt', 'answered / picked') + '</span>' +
      '</div>' +
      '<div style="font-size:15.5px;font-weight:700;line-height:1.3;">' + esc(roundModalState.headline) + '</div>' +
      (roundModalState.summary ? '<div class="muted" style="font-size:12px;">' + esc(roundModalState.summary) + '</div>' : '') +
    '</div>' +
    '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;flex-shrink:0;">' +
      '<button type="button" class="sm" onclick="sendCmd(' + esc(JSON.stringify(roundModalState.command)) + ', true);closeProposedRoundModal()">' + L('Im Lead starten (', 'Start in Lead (') + esc(roundModalState.command) + ')</button>' +
      '<button type="button" class="sm" onclick="closeProposedRoundModal()" title="Schließen (Esc)">✕</button>' +
    '</div>';
  setHtmlIfChanged(headEl, nextHeadHtml);

  const listEl = document.getElementById('roundModalList');
  let nextListHtml = '';
  if (ids.length === 0) {
    nextListHtml = '<div class="muted" style="padding:8px;">' + L('Diese Runde enthält keine konkreten Frage-IDs — nutze „Im Lead starten“.', 'No specific question IDs in this proposal — use "Start in Lead".') + '</div>';
  } else {
    nextListHtml = ids.map((id, idx) => {
      const d = decById.get(id);
      const fb = roundModalState.leadFallbacks[id] || { id, displayId: id, title: id };
      const isActive = roundModalState.selectedId === id;
      const isStaged = stagedAnswers.has(id);
      const picked = pickedOptionByDec.get(id);
      const sent = lastSentByDec.get(id);
      const prioCls = d && d.priority <= 1 ? 'err' : (d && d.priority === 2 ? 'warn' : '');
      const stateChip = sent?.ok
        ? '<span class="badge ok" style="margin-left:auto;">✓ ' + L('gesendet', 'sent') + '</span>'
        : (isStaged
          ? '<span class="badge ok" style="margin-left:auto;">✓ ' + L('vorgemerkt', 'staged') + '</span>'
          : (picked ? '<span class="badge lime" style="margin-left:auto;">Opt. ' + esc(picked.key) + '</span>' : ''));
      return '<div class="dec-row' + (isActive ? ' active' : '') + '" onclick="selectRoundModalQuestion(\\'' + esc(id) + '\\')">' +
        '<div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">' +
          '<span class="badge">' + (idx + 1) + '</span>' +
          '<span class="id-tag">' + esc(d?.displayId || fb.displayId || id) + '</span>' +
          (d ? '<span class="badge ' + prioCls + '">P' + esc(d.priority) + '</span>' : '') +
          (d && d.blocks.length > 0 ? '<span class="badge err">' + L('blockiert ', 'blocks ') + d.blocks.length + '</span>' : '') +
          stateChip +
        '</div>' +
        '<div style="font-weight:600;font-size:12.5px;line-height:1.35;">' + esc(tx(d?.title || fb.title || id)) + '</div>' +
        (d && d.options.length > 0 ? '<div class="muted" style="font-size:11px;">' + d.options.length + ' ' + L('Optionen', 'options') + '</div>' : '') +
      '</div>';
    }).join('');
  }
  setHtmlIfChanged(listEl, nextListHtml, { keepScroll: true });

  const curId = roundModalState.selectedId || ids[0] || null;
  const cur = curId ? decById.get(curId) : null;
  const detailEl = document.getElementById('roundModalDetail');
  if (!curId) {
    setHtmlIfChanged(detailEl, '<div class="muted">' + L('Keine Frage in dieser Runde ausgewählt.', 'No question selected in this round.') + '</div>');
  } else if (!decisionsState) {
    setHtmlIfChanged(detailEl, '<div class="muted">' + L('Lade Entscheidungs-Kontext…', 'Loading decision context…') + '</div>');
  } else if (!cur) {
    const fb = roundModalState.leadFallbacks[curId] || { id: curId, title: curId };
    setHtmlIfChanged(detailEl,
      '<div class="dec-section"><strong>' + esc(fb.title) + '</strong>' +
      '<div class="muted" style="margin-top:6px;">' + L('Diese Frage ist nicht mehr offen im Entscheidungs-Snapshot (evtl. bereits beschlossen/geschlossen).', 'This item is no longer open in the decisions snapshot.') + '</div>' +
      '<div style="margin-top:8px;"><button class="sm" onclick="closeProposedRoundModal();openCardInBoard(\\'' + esc(curId) + '\\')">' + L('Im Board öffnen', 'Open in Board') + '</button></div></div>');
  } else {
    const sameItem = detailEl.dataset.renderedId === cur.id;
    detailEl.dataset.renderedId = cur.id;
    const nextDetailHtml = renderDecisionHeaderHtml(cur, 'round-modal') + renderDecisionBodyHtml(cur, 'round-modal');
    setHtmlIfChanged(detailEl, nextDetailHtml, {
      keepScroll: sameItem,
      keepDetails: sameItem,
      preserveFocus: true,
      skipWhileFocused: sameItem && !forcePane,
    });
  }

  const curIdx = curId ? ids.indexOf(curId) : -1;
  const footEl = document.getElementById('roundModalFoot');
  const nextFootHtml =
    '<div style="display:flex;align-items:center;gap:6px;">' +
      '<button type="button" class="sm" ' + (curIdx <= 0 ? 'disabled' : '') + ' onclick="stepRoundModal(-1)">← ' + L('Vorherige', 'Previous') + '</button>' +
      '<span class="muted" style="font-family:var(--mono);font-size:11.5px;">' + (curIdx >= 0 ? (L('Frage ', 'Question ') + (curIdx + 1) + ' / ' + ids.length) : '') + '</span>' +
      '<button type="button" class="sm" ' + (curIdx < 0 || curIdx >= ids.length - 1 ? 'disabled' : '') + ' onclick="stepRoundModal(1)">' + L('Nächste', 'Next') + ' →</button>' +
    '</div>' +
    '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
      (curId ? '<button type="button" class="sm" onclick="closeProposedRoundModal();openDecisionInTab(\\'' + esc(curId) + '\\')">' + L('Im Entscheidungs-Tab öffnen', 'Open in Decisions tab') + '</button>' : '') +
      '<button type="button" class="primary" ' + (stagedInRound === 0 ? 'disabled' : '') + ' onclick="sendRoundModalAnswers()">' + L('Alle ' + stagedInRound + ' Antworten dieser Runde an Lead senden ↵', 'Send all ' + stagedInRound + ' answers to Lead ↵') + '</button>' +
    '</div>';
  setHtmlIfChanged(footEl, nextFootHtml);
}

/* ==================== Live SSE Auto-Refresh ==================== */

let serverBootId = null;

function connectLiveEvents() {
  const badge = document.getElementById('liveBadge');
  try {
    const es = new EventSource('/api/events');
    es.onopen = () => {
      if (badge) { badge.className = 'live-pill'; badge.textContent = '● Live'; }
    };
    es.addEventListener('ready', ev => {
      const isReconnect = serverBootId !== null;
      try {
        const d = JSON.parse(ev.data);
        if (d.bootId) {
          if (serverBootId && serverBootId !== d.bootId) {
            showToast('↻ Console-Server aktualisiert — bitte kurz neu laden (⌘R) für neue UI');
          }
          serverBootId = d.bootId;
        }
      } catch {}
      if (isReconnect) void refreshActive(true);
    });
    es.addEventListener('change', () => {
      void refreshActive(true);
    });
    es.addEventListener('queue', ev => {
      try {
        const nextQueue = JSON.parse(ev.data);
        applyWorkingQueueUpdate(nextQueue);
      } catch {}
    });
    es.onerror = () => {
      if (badge) { badge.className = 'live-pill off'; badge.textContent = '○ Reconnect…'; }
    };
  } catch {
    if (badge) { badge.className = 'live-pill off'; badge.textContent = '○ Poll'; }
  }
}

/* ==================== Team & Board Consolidation Modal ==================== */

let importRawText = '';
let importFilename = '';
let importPreview = null;
const importSelectedIdx = new Set();

function renderJoinSnippet() {
  const inputEl = document.getElementById('joinPersonInput');
  if (inputEl && !inputEl.value && state?.syncStatus?.person) inputEl.value = state.syncStatus.person;
  const name = (inputEl?.value || state?.syncStatus?.person || 'Name').trim() || 'Name';
  const box = document.getElementById('joinSnippetBox');
  if (box) {
    box.textContent = 'bd dolt stop 2>/dev/null || true\\nmv .beads .beads.backup-vor-join-$(date +%Y%m%d)\\ngit config agents.person ' + name + '\\nagents board join\\nagents board setup';
  }
  const btn = document.getElementById('switchSharedBtn');
  const statusEl = document.getElementById('switchSharedStatus');
  const isShared = Boolean(state?.syncStatus?.shared);
  if (btn && statusEl) {
    if (isShared) {
      btn.disabled = true;
      btn.title = 'Dieses Board ist bereits mit dem gemeinsamen GitHub-Board verbunden.';
      statusEl.innerHTML = '<span class="badge ok">✓ Dieses Board ist bereits mit dem gemeinsamen Board (' + esc(state.syncStatus.remote || 'origin') + ') verbunden</span> — kein Wechsel nötig.';
    } else {
      btn.disabled = false;
      btn.title = 'Sichert .beads nach .beads.backup-vor-join-… und tritt dem konsolidierten GitHub-Board bei (mit Rollback bei Fehler)';
      statusEl.textContent = 'Prüft vorab laufende Holds und refs/dolt/data auf origin, sichert das lokale .beads (nichts wird gelöscht) und tritt dem konsolidierten Board bei.';
    }
  }
}

function downloadBoardExport(scope) {
  showToast('Erzeuge Board-Export (' + (scope === 'open_deferred' ? 'offen + zurückgestellt' : 'offen') + ')…');
  window.location.href = '/api/consolidate/export?scope=' + encodeURIComponent(scope);
}

async function doSwitchToShared() {
  const person = (document.getElementById('joinPersonInput')?.value || '').trim();
  if (!person) { showToast('Bitte zuerst deinen Namen eingeben.'); return; }
  const ok = await openConfirmDialog({
    title: 'Auf das gemeinsame GitHub-Board wechseln?',
    bodyHtml:
      '<ol style="margin:0;padding-left:18px;display:grid;gap:4px;">' +
        '<li>Lokaler Dolt-Server wird gestoppt (falls aktiv)</li>' +
        '<li>Altes <code>.beads</code> wird nach <code>.beads.backup-vor-join-…</code> gesichert (nichts gelöscht)</li>' +
        '<li><code>git config agents.person ' + esc(person) + '</code></li>' +
        '<li><code>agents board join</code> &amp; <code>agents board setup</code></li>' +
      '</ol>' +
      '<div class="muted" style="font-size:11.5px;">Bei jedem Fehler wird das alte <code>.beads</code> automatisch wiederhergestellt.</div>',
    confirmLabel: 'Jetzt sicher wechseln',
    tone: 'warn',
  });
  if (!ok) return;

  const btn = document.getElementById('switchSharedBtn');
  if (btn) { btn.disabled = true; btn.textContent = '⇅ Wechsle…'; }
  showToast('Sichere lokales .beads & trete gemeinsamem Board bei…');
  try {
    const res = await api('/api/consolidate/switch-to-shared', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ person, confirm: true }),
    });
    if (res.ok) {
      showToast('✓ Erfolgreich auf gemeinsames Board gewechselt!' + (res.backupPath ? (' Backup: ' + res.backupPath) : ''));
      await refreshActive(true);
      renderJoinSnippet();
    } else {
      showToast('Wechsel abgebrochen: ' + (res.error || 'unbekannt'));
      if (btn) btn.disabled = false;
    }
  } catch (err) {
    showToast('Wechsel-Fehler: ' + err.message);
    if (btn) btn.disabled = false;
  } finally {
    if (btn) btn.textContent = '⇅ Altes Board sichern & beitreten';
  }
}

async function copyJoinSnippet() {
  const txt = document.getElementById('joinSnippetBox')?.textContent || '';
  if (!txt) return;
  try {
    await navigator.clipboard.writeText(txt);
    showToast('✓ Onboarding-Befehle in Zwischenablage kopiert');
  } catch {
    showToast('Befehle bitte aus dem Feld kopieren');
  }
}

function openImportModal() {
  renderJoinSnippet();
  document.getElementById('importModalBackdrop').classList.add('open');
}

function closeImportModal() {
  document.getElementById('importModalBackdrop').classList.remove('open');
}

function handleImportDrop(ev) {
  ev.preventDefault();
  document.getElementById('importDropzone').classList.remove('drag');
  const file = ev.dataTransfer?.files?.[0];
  if (file) void processImportFile(file);
}

function handleImportFileInput(ev) {
  const file = ev.target?.files?.[0];
  if (ev.target) ev.target.value = '';
  if (file) void processImportFile(file);
}

function renderImportProgress(pct, label, stateCls = '') {
  return '<div class="imp-progress">' +
    '<div style="display:flex;justify-content:space-between;gap:8px;">' +
      '<span>' + esc(label) + '</span>' +
      '<span style="font-family:var(--mono);color:var(--muted);">' + pct + ' %</span>' +
    '</div>' +
    '<div class="imp-progress-track"><div class="imp-progress-fill ' + stateCls + '" style="width:' + pct + '%;"></div></div>' +
  '</div>';
}

async function processImportFile(file) {
  const person = (document.getElementById('importPersonInput')?.value || state?.syncStatus?.person || '').trim();
  if (!person) { showToast('Bitte zuerst Quelle / Queue-Namen eingeben.'); return; }
  const metaEl = document.getElementById('importFileMeta');
  const boxEl = document.getElementById('importPreviewBox');
  const kb = Math.round(file.size / 1024);
  const t0 = performance.now();

  importPreview = null;
  importRawText = '';
  importSelectedIdx.clear();

  metaEl.style.color = 'var(--muted)';
  metaEl.textContent = '1/3 Lese ' + file.name + ' (' + kb + ' KB)…';
  boxEl.innerHTML = renderImportProgress(20, 'Schritt 1/3: Lese Exportdatei im Browser (' + kb + ' KB)…', 'pulse');

  try {
    const text = await file.text();
    const approxLines = text ? text.split(/\\r?\\n/).filter(Boolean).length : 0;

    metaEl.textContent = '2/3 Analysiere ' + file.name + ' (' + approxLines + ' Zeilen)…';
    boxEl.innerHTML = renderImportProgress(65, 'Schritt 2/3: Prüfe ' + approxLines + ' Zeilen gegen Live-Board, Duplikate & Dateizonen…', 'pulse');

    const res = await api('/api/consolidate/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ person, filename: file.name, jsonlText: text }),
    });
    if (!res.ok) {
      metaEl.style.color = 'var(--red)';
      metaEl.textContent = '✕ Abgebrochen: ' + file.name + ' (' + kb + ' KB) — keine Verarbeitung aktiv';
      boxEl.innerHTML =
        renderImportProgress(100, 'Abgebrochen — es wurde nichts gespeichert oder verarbeitet', 'err') +
        '<div class="err-banner" style="margin-top:8px;">' + esc(res.error || 'Vorschau fehlgeschlagen') + '</div>';
      return;
    }

    importRawText = text;
    importFilename = file.name;
    importPreview = res;
    for (const it of res.items || []) {
      if (it.defaultSelected) importSelectedIdx.add(it.index);
    }
    const ms = Math.round(performance.now() - t0);
    metaEl.style.color = 'var(--green)';
    metaEl.textContent = '✓ Fertig: ' + file.name + ' (' + res.totalLines + ' Zeilen in ' + ms + ' ms' + (res.parseErrors ? ', ' + res.parseErrors + ' ungültig' : '') + ')';
    renderImportPreview();
  } catch (err) {
    metaEl.style.color = 'var(--red)';
    metaEl.textContent = '✕ Fehler bei ' + file.name + ' — abgebrochen';
    boxEl.innerHTML =
      renderImportProgress(100, 'Fehler beim Einlesen/Analysieren — abgebrochen', 'err') +
      '<div class="err-banner" style="margin-top:8px;">' + esc(err.message) + '</div>';
  }
}

function toggleImportSel(idx, checked) {
  if (checked) importSelectedIdx.add(idx);
  else importSelectedIdx.delete(idx);
  renderImportPreview();
}

function renderImportPreview() {
  const box = document.getElementById('importPreviewBox');
  if (!importPreview) { box.innerHTML = ''; return; }
  const c = importPreview.counts;
  const selCount = importSelectedIdx.size;
  const header =
    '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:10px;">' +
      '<span class="badge ok">Neu: ' + c.new + '</span>' +
      '<span class="badge warn">⚠ Zonen-Überlappung: ' + c.overlap + '</span>' +
      '<span class="badge">Duplikat: ' + c.duplicate + '</span>' +
      '<span class="badge">Ignoriert: ' + c.ignored + '</span>' +
      '<span class="spacer"></span>' +
      '<button class="primary sm" ' + (selCount === 0 ? 'disabled' : '') + ' onclick="stageImportToLead()">Geprüfte Konsolidierung starten (Code + Daten + Codex · ' + selCount + ') ↵</button>' +
    '</div>' +
    '<div class="muted" style="font-size:11.5px;margin-bottom:8px;">Qualitäts-Gate aktiv: Es wird nichts ungeprüft ins Board geschrieben — zuerst Prüfung gegen main-Code, Board-Daten &amp; docs/, dann unabhängiges Codex-Review &amp; Gegenprüfung, danach deine Freigabe.</div>';

  const rows = (importPreview.items || []).map(it => {
    const checked = importSelectedIdx.has(it.index);
    const catBadge = it.category === 'new' ? '<span class="badge ok">Neu</span>'
      : it.category === 'overlap' ? '<span class="badge warn">⚠ Überlappung</span>'
      : it.category === 'duplicate' ? '<span class="badge">Duplikat</span>'
      : '<span class="badge">Ignoriert</span>';
    return '<div class="imp-row cat-' + esc(it.category) + '">' +
      '<input type="checkbox" style="margin-top:3px;" ' + (checked ? 'checked' : '') + ' onchange="toggleImportSel(' + it.index + ', this.checked)" />' +
      '<div style="flex:1;min-width:0;display:grid;gap:3px;">' +
        '<div style="display:flex;flex-wrap:wrap;gap:5px;align-items:center;">' +
          catBadge +
          '<span class="id-tag">' + esc(it.sourceId) + '</span>' +
          '<span class="badge">P' + esc(it.priority) + '</span>' +
          '<span class="badge">' + esc(typeLabel(it.type)) + '</span>' +
          '<strong>' + esc(it.title) + '</strong>' +
        '</div>' +
        (it.duplicateOf ? '<div class="muted" style="font-size:11.5px;">Bereits im Live-Board: <span class="id-tag">' + esc(it.duplicateOf.displayId) + '</span> (' + esc(it.duplicateOf.status) + ') — ' + esc(it.duplicateOf.title) + '</div>' : '') +
        (it.zoneOverlaps.length ? '<div style="font-size:11.5px;color:var(--yellow);">⚠ Geteilte Dateizone mit: ' + it.zoneOverlaps.map(z => esc(z.displayId) + ' (' + esc(z.sharedPaths.join(', ')) + ')').join(' · ') + '</div>' : '') +
      '</div>' +
    '</div>';
  }).join('');

  box.innerHTML = header + (rows || '<div class="muted">Keine Einträge in der Datei gefunden.</div>');
}

async function stageImportToLead() {
  if (!importPreview || !importRawText || importSelectedIdx.size === 0) return;
  showToast('Erstelle 4-Stufen-Prüfbrief (Code + Daten + Codex) im Scratch-Ordner…');
  const res = await api('/api/consolidate/stage', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      person: importPreview.person,
      filename: importFilename,
      jsonlText: importRawText,
      preview: importPreview,
      selectedIndices: [...importSelectedIdx],
    }),
  });
  if (!res.ok) {
    showToast('Fehler beim Bereitstellen: ' + (res.error || 'unbekannt'));
    return;
  }
  selectedConRunId = res.runId || null;
  await sendCmd(res.leadPrompt, false);
  closeImportModal();
  setTab('consolidate');
  await loadConsolidation(true);
}

function updateConBadge() {
  const el = document.getElementById('conTabBadge');
  if (!el) return;
  const run = conState?.activeRun || conState?.runs?.[0];
  if (!run) {
    el.textContent = '·';
    return;
  }
  const ph = run.phase;
  if (ph === 'analyzing' || ph === 'codex_review') el.textContent = '● ' + (run.progressPct || 0) + '%';
  else if (ph === 'ready_for_approval') el.textContent = 'Freigabe';
  else if (ph === 'approved') el.textContent = 'Freigegeben';
  else if (ph === 'applied') el.textContent = '✓';
  else el.textContent = String(run.stagedCount ?? run.summary?.stagedCount ?? '·');
}

function phaseBadgeHtml(phase) {
  if (phase === 'analyzing') return '<span class="badge warn">● Analyse läuft…</span>';
  if (phase === 'codex_review') return '<span class="badge warn">● Codex-Review &amp; Gegenprüfung…</span>';
  if (phase === 'ready_for_approval') return '<span class="badge ok">✓ Bereit für deine Freigabe</span>';
  if (phase === 'approved') return '<span class="badge ok">✓ Freigegeben — bereit zur Übernahme</span>';
  if (phase === 'applied') return '<span class="badge ok">✓ Ins Board übernommen</span>';
  if (phase === 'error') return '<span class="badge err">✕ Fehler</span>';
  return '<span class="badge">○ Vorgemerkt (wartet auf Lead-Start)</span>';
}

function selectConRun(runId) {
  selectedConRunId = runId;
  collapsedConClusters.clear();
  void loadConsolidation();
}

function toggleConCluster(topic) {
  if (collapsedConClusters.has(topic)) collapsedConClusters.delete(topic);
  else collapsedConClusters.add(topic);
  renderConsolidation();
}

async function copyConPrompt(text, btnEl = null, label = 'Befehl') {
  let ok = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      ok = true;
    }
  } catch {}
  if (!ok) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand('copy');
      document.body.removeChild(ta);
    } catch {}
  }
  if (ok) {
    if (btnEl) {
      const prev = btnEl.textContent;
      btnEl.textContent = '✓ Kopiert!';
      setTimeout(() => { if (btnEl) btnEl.textContent = prev; }, 2200);
    }
    showToast('✓ ' + label + ' in Zwischenablage kopiert — einfach im Lead-Chat einfügen');
  } else {
    showToast('Kopieren fehlgeschlagen — bitte manuell aus dem Banner kopieren');
  }
}

async function updateConDecision(sourceIds, patch) {
  const run = conState?.activeRun;
  if (!run || !sourceIds.length) return;
  const res = await api('/api/consolidate/decision', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ runId: run.runId, sourceIds, ...patch }),
  });
  if (!res.ok) {
    showToast('Fehler: ' + (res.error || 'unbekannt'));
    return;
  }
  conState.activeRun = res.state;
  updateConBadge();
  renderConsolidation();
}

async function approveActiveConsolidation() {
  const run = conState?.activeRun;
  if (!run) return;
  const s = run.summary;
  const note = (document.getElementById('conApproveNote')?.value || '').trim();
  const ok = await openConfirmDialog({
    title: 'Konsolidierungs-Auswahl verbindlich freigeben?',
    bodyHtml:
      '<div>Du gibst folgende doppelt geprüfte Auswahl aus <strong>' + esc(run.filename) + '</strong> (' + esc(run.person) + ') frei:</div>' +
      '<div style="display:grid;gap:6px;padding:10px 12px;border-radius:8px;background:#10151f;border:1px solid var(--border);">' +
        '<div style="display:flex;justify-content:space-between;"><span>＋ Neu ins Shared Board übernehmen</span><strong style="color:var(--green);">' + s.adoptCount + '</strong></div>' +
        '<div style="display:flex;justify-content:space-between;"><span>⇄ Mit Live-Board zusammenführen / verknüpfen</span><strong style="color:var(--amber);">' + s.mergeCount + '</strong></div>' +
        '<div style="display:flex;justify-content:space-between;"><span>✗ Nicht übernehmen (erledigt / Duplikat / überholt)</span><strong style="color:var(--red);">' + s.rejectCount + '</strong></div>' +
      '</div>' +
      (note ? '<div style="font-size:12px;"><span class="muted">Notiz:</span> ' + esc(note) + '</div>' : '') +
      '<div class="muted" style="font-size:11.5px;">Die Freigabe wird im Konsolidierungs-Lauf gespeichert. Erst danach schreibt der Lead genau diese Auswahl über <code>agents board</code> ins Shared Board.</div>',
    confirmLabel: '✓ Verbindlich freigeben',
  });
  if (!ok) return;
  const res = await api('/api/consolidate/approve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ runId: run.runId, confirm: true, note }),
  });
  if (!res.ok) {
    showToast('Freigabe abgelehnt: ' + (res.error || 'unbekannt'));
    return;
  }
  conState.activeRun = res.state;
  updateConBadge();
  renderConsolidation();
  if (res.ptySent) {
    showToast('✓ Freigabe gespeichert und direkt an Lead-Session gesendet!');
  } else {
    showToast('✓ Freigabe gespeichert! Befehl liegt bereit (kein PTY verbunden).');
  }
}

function renderConsolidation() {
  const box = document.getElementById('conMainBox');
  const footer = document.getElementById('conStickyFooter');
  if (!box || !footer) return;
  const runs = conState?.runs || [];
  const run = conState?.activeRun || null;

  if (!run) {
    footer.style.display = 'none';
    box.innerHTML =
      '<div class="card" style="display:grid;gap:10px;max-width:760px;">' +
        '<div style="font-weight:700;font-size:15px;">Board-Konsolidierung</div>' +
        '<div class="muted" style="font-size:12.5px;">Noch kein Konsolidierungs-Lauf vorhanden. Lade einen Board-Export (<code>.jsonl</code>) hoch, um die 4-Stufen-Prüfung (Code auf <code>main</code>, Live-Board/Docs, Zonen &amp; Abhängigkeiten, Codex-Review &amp; Gegenprüfung) mit Live-Fortschritt und Freigabe-Ansicht zu starten.</div>' +
        '<div><button class="primary" onclick="openImportModal()">⇪ Export laden &amp; Konsolidierung starten</button></div>' +
      '</div>';
    return;
  }

  const s = run.summary || {};
  const runOpts = runs.map(r =>
    '<option value="' + esc(r.runId) + '" ' + (r.runId === run.runId ? 'selected' : '') + '>' +
      esc(r.person + ' · ' + r.filename + ' (' + r.stagedCount + ' Einträge · ' + r.phase + ')') +
    '</option>'
  ).join('');

  const isWorking = run.phase === 'analyzing' || run.phase === 'codex_review';
  const progCls = run.phase === 'error' ? 'err' : (isWorking ? 'pulse' : '');
  const stepsHtml = (run.steps || []).map(st => {
    const icon = st.status === 'done' ? '✓' : st.status === 'running' ? '●' : st.status === 'error' ? '✕' : '○';
    const color = st.status === 'done' ? 'var(--green)' : st.status === 'running' ? 'var(--lime)' : st.status === 'error' ? 'var(--red)' : 'var(--muted)';
    return '<div class="con-step ' + esc(st.status) + '">' +
      '<div class="con-step-head"><span>' + esc(st.label) + '</span><span style="color:' + color + ';">' + icon + '</span></div>' +
      '<div class="con-step-detail">' + esc(st.detail || '') + '</div>' +
    '</div>';
  }).join('');

  const logItems = (run.log || []).slice(-18).reverse().map(l => {
    const ts = (l.at || '').slice(11, 19);
    return '<div><span style="color:var(--muted);">[' + esc(ts) + ']</span> ' + esc(l.text) + '</div>';
  }).join('');

  // Prompt banner when staged without PTY or approved without PTY
  let bannerHtml = '';
  if (run.phase === 'staged' && run.leadPrompt) {
    bannerHtml =
      '<div class="card" style="border-color:rgba(251,191,36,0.45);background:rgba(251,191,36,0.06);display:grid;gap:6px;">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">' +
          '<strong style="font-size:12.5px;color:var(--amber);">Wartet auf Start durch Lead-Session (kein PTY gekoppelt)</strong>' +
          '<button class="sm primary" onclick="copyConPrompt(conState.activeRun.leadPrompt, this, \\'Start-Prompt\\')">📋 Start-Prompt kopieren</button>' +
        '</div>' +
        '<div class="muted" style="font-size:11.5px;">Falls deine Lead-Session nicht über <code>agents wrap &lt;tool&gt;</code> gestartet wurde, füge den kopierten Prompt im Lead-Chat ein — der Fortschritt erscheint hier danach automatisch live.</div>' +
      '</div>';
  } else if (run.approval?.status === 'approved' && run.approval?.applyPrompt) {
    const apSummary = 'Übernahme-Befehl (' + (run.approval.counts?.adopt || 0) + ' übernehmen · ' + (run.approval.counts?.merge || 0) + ' verknüpfen · ' + (run.approval.counts?.reject || 0) + ' ablehnen)';
    bannerHtml =
      '<div class="card" style="border-color:rgba(52,211,153,0.55);background:rgba(52,211,153,0.08);display:grid;gap:6px;">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">' +
          '<strong style="font-size:12.5px;color:var(--green);">✓ Freigabe gespeichert (' + (run.approval.counts?.adopt || 0) + ' übernehmen · ' + (run.approval.counts?.merge || 0) + ' verknüpfen · ' + (run.approval.counts?.reject || 0) + ' ablehnen)</strong>' +
          '<button class="sm primary" onclick="copyConPrompt(conState.activeRun.approval.applyPrompt, this, ' + esc(JSON.stringify(apSummary)) + ')">📋 Übernahme-Befehl kopieren</button>' +
        '</div>' +
        '<div class="muted" style="font-size:11.5px;">Sage im Lead-Chat einfach „Übernahme ausführen“ (oder füge den Befehl ein) — Änderungen an der Auswahl unten öffnen die Freigabe automatisch erneut.</div>' +
      '</div>';
  }

  // Codex review & Lead counter-review panel
  let codexHtml = '';
  const cr = run.codexReview || { status: 'pending', findings: [] };
  if (cr.status === 'running' || cr.status === 'done' || (cr.findings && cr.findings.length > 0)) {
    const fRows = (cr.findings || []).map(f => {
      const vBadge = f.leadVerdict === 'confirmed' ? '<span class="badge ok">✓ Bestätigt &amp; eingearbeitet</span>'
        : f.leadVerdict === 'corrected' ? '<span class="badge warn">⇄ Präzisiert</span>'
        : '<span class="badge">✗ Am Code widerlegt</span>';
      const sBadge = f.severity === 'high' ? '<span class="badge err">Hoch</span>'
        : f.severity === 'medium' ? '<span class="badge warn">Mittel</span>'
        : '<span class="badge">Hinweis</span>';
      return '<div class="codex-finding">' +
        '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;">' + sBadge + vBadge + '<strong>' + esc(f.title) + '</strong></div>' +
        '<div><span class="muted">Codex:</span> ' + esc(f.codexClaim) + '</div>' +
        '<div><span style="color:var(--lime);">Lead-Gegenprüfung:</span> ' + esc(f.leadEvidence) + '</div>' +
      '</div>';
    }).join('');
    codexHtml =
      '<div class="card" style="display:grid;gap:8px;">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;cursor:pointer;" onclick="showCodexPanel=!showCodexPanel;renderConsolidation()">' +
          '<div style="display:flex;align-items:center;gap:8px;">' +
            '<span class="card-title">Unabhängiges Codex-Review &amp; Lead-Gegenprüfung</span>' +
            (cr.status === 'done' ? '<span class="badge ok">' + (cr.findings || []).length + ' Prüfpunkte</span>' : '<span class="badge warn">● Läuft…</span>') +
          '</div>' +
          '<span class="muted" style="font-size:11.5px;">' + (showCodexPanel ? '▾ Ausblenden' : '▸ Einblenden') + '</span>' +
        '</div>' +
        (showCodexPanel ? (
          (cr.summary ? '<div style="font-size:12px;">' + esc(cr.summary) + '</div>' : '') +
          (fRows ? '<div style="display:grid;gap:6px;">' + fRows + '</div>' : '<div class="muted" style="font-size:12px;">Codex prüft aktuell read-only gegen Repository &amp; Live-Board…</div>')
        ) : '') +
      '</div>';
  }

  // Filter items
  const allItems = run.items || [];
  const topics = [...new Set(allItems.map(i => i.topic || 'sonstiges'))].sort();
  const qLower = (conFilter.q || '').trim().toLowerCase();
  const filtered = allItems.filter(it => {
    if (conFilter.action !== 'all' && it.userAction !== conFilter.action) return false;
    if (conFilter.topic && (it.topic || 'sonstiges') !== conFilter.topic) return false;
    if (conFilter.type && it.type !== conFilter.type) return false;
    if (conFilter.status && it.status !== conFilter.status) return false;
    if (qLower) {
      const hay = (it.sourceId + ' ' + it.title + ' ' + it.topic + ' ' + (it.reason || '') + ' ' + (it.targetLiveId || '') + ' ' + (it.evidence || []).join(' ')).toLowerCase();
      if (!hay.includes(qLower)) return false;
    }
    return true;
  });

  // Group by topic
  const groups = new Map();
  for (const it of filtered) {
    const t = it.topic || 'sonstiges';
    if (!groups.has(t)) groups.set(t, []);
    groups.get(t).push(it);
  }
  const sortedGroups = [...groups.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));

  const readOnly = run.approval?.status === 'applied';
  const clustersHtml = sortedGroups.map(([topic, items]) => {
    const collapsed = collapsedConClusters.has(topic);
    const idsJson = esc(JSON.stringify(items.map(x => x.sourceId)));
    const cAdopt = items.filter(x => x.userAction === 'adopt').length;
    const cMerge = items.filter(x => x.userAction === 'merge').length;
    const cReject = items.filter(x => x.userAction === 'reject').length;

    const rowsHtml = collapsed ? '' : items.map(it => {
      const idArg = esc(JSON.stringify([it.sourceId]));
      const act = it.userAction;
      const changed = it.userAction !== it.recommendation;
      const recLbl = it.recommendation === 'adopt' ? 'Empf: Übernehmen' : it.recommendation === 'merge' ? 'Empf: Verknüpfen' : 'Empf: Ablehnen';
      const evHtml = (it.evidence || []).length
        ? '<div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:3px;">' + it.evidence.map(e => '<code style="font-size:10.5px;background:#0d1118;padding:1px 5px;border-radius:4px;">' + esc(e) + '</code>').join('') + '</div>'
        : '';
      return '<div class="con-row act-' + esc(act) + '">' +
        '<div style="display:grid;gap:3px;min-width:0;">' +
          '<div style="display:flex;flex-wrap:wrap;gap:5px;align-items:center;">' +
            '<span class="id-tag">' + esc(it.sourceId) + '</span>' +
            '<span class="badge">P' + esc(it.priority) + '</span>' +
            '<span class="badge">' + esc(typeLabel(it.type)) + '</span>' +
            (it.status === 'deferred' ? '<span class="badge">zurückgestellt</span>' : '<span class="badge ok">offen</span>') +
            (it.parentCrId ? '<span class="badge">↳ Child von ' + esc(it.parentCrId) + '</span>' : '') +
            (it.childCount ? '<span class="badge">' + it.childCount + ' Sub-Tasks</span>' : '') +
            (it.targetLiveId ? '<span class="badge warn">→ Live: ' + esc(it.targetLiveId) + (it.mergeMode ? ' (' + esc(it.mergeMode) + ')' : '') + '</span>' : '') +
            (changed ? '<span class="badge warn">Geändert (' + recLbl + ')</span>' : '') +
            '<strong style="font-size:12.5px;">' + esc(it.title) + '</strong>' +
          '</div>' +
          '<div style="font-size:12px;color:#cbd5e1;">' + esc(it.reason || '') + '</div>' +
          (it.codexNote ? '<div style="font-size:11.5px;color:var(--lime);">Codex/Gegenprüfung: ' + esc(it.codexNote) + '</div>' : '') +
          evHtml +
        '</div>' +
        '<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;justify-content:flex-end;">' +
          '<div class="seg-group">' +
            '<button class="seg-btn ' + (act === 'adopt' ? 'active-adopt' : '') + '" ' + (readOnly ? 'disabled' : '') + ' onclick="updateConDecision(' + idArg + ', {userAction:\\'adopt\\'})" title="Neu ins Shared Board übernehmen">＋ Übernehmen</button>' +
            '<button class="seg-btn ' + (act === 'merge' ? 'active-merge' : '') + '" ' + (readOnly ? 'disabled' : '') + ' onclick="updateConDecision(' + idArg + ', {userAction:\\'merge\\'})" title="Mit bestehendem Live-CR zusammenführen / waits-on">⇄ Verknüpfen</button>' +
            '<button class="seg-btn ' + (act === 'reject' ? 'active-reject' : '') + '" ' + (readOnly ? 'disabled' : '') + ' onclick="updateConDecision(' + idArg + ', {userAction:\\'reject\\'})" title="Nicht übernehmen (erledigt / Duplikat / verworfen)">✗ Nicht</button>' +
          '</div>' +
          (act !== 'reject' ? (
            '<select style="font-size:11.5px;padding:3px 6px;" ' + (readOnly ? 'disabled' : '') + ' onchange="updateConDecision(' + idArg + ', {targetQueue:this.value})" title="Ziel-Queue im Shared Board">' +
              [...new Set([run.person, it.targetQueue, ...knownPeople()].filter(Boolean))].map(q =>
                '<option value="' + esc(q) + '" ' + (it.targetQueue === q ? 'selected' : '') + '>queue:' + esc(q) + '</option>'
              ).join('') +
            '</select>'
          ) : '') +
        '</div>' +
      '</div>';
    }).join('');

    return '<div class="con-cluster">' +
      '<div class="con-cluster-head" onclick="toggleConCluster(' + esc(JSON.stringify(topic)) + ')">' +
        '<span style="font-weight:700;font-size:12.5px;">' + (collapsed ? '▸ ' : '▾ ') + esc(topic) + '</span>' +
        '<span class="badge">' + items.length + '</span>' +
        (cAdopt ? '<span class="badge ok">＋ ' + cAdopt + '</span>' : '') +
        (cMerge ? '<span class="badge warn">⇄ ' + cMerge + '</span>' : '') +
        (cReject ? '<span class="badge err">✗ ' + cReject + '</span>' : '') +
        '<span class="spacer"></span>' +
        (!readOnly ? (
          '<span onclick="event.stopPropagation()" style="display:inline-flex;gap:4px;">' +
            '<button class="sm" onclick="updateConDecision(' + idsJson + ', {userAction:\\'adopt\\'})" title="Alle sichtbaren Items dieses Clusters übernehmen">Cluster ＋</button>' +
            '<button class="sm" onclick="updateConDecision(' + idsJson + ', {userAction:\\'reject\\'})" title="Alle sichtbaren Items dieses Clusters ablehnen">Cluster ✗</button>' +
          '</span>'
        ) : '') +
      '</div>' +
      (collapsed ? '' : '<div class="con-cluster-body">' + rowsHtml + '</div>') +
    '</div>';
  }).join('');

  box.innerHTML =
    '<div class="card" style="display:grid;gap:10px;">' +
      '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">' +
        '<span class="card-title">Board-Konsolidierung</span>' +
        phaseBadgeHtml(run.phase) +
        '<select style="max-width:440px;" onchange="selectConRun(this.value)">' + runOpts + '</select>' +
        '<span class="spacer"></span>' +
        '<span class="muted" style="font-size:11.5px;">Export gesamt: ' + (s.totalInExport || 0) + ' · Ignoriert (closed/Milestones): ' + (s.ignoredCount || 0) + ' · Geprüft: ' + (s.stagedCount || 0) + '</span>' +
        '<button class="sm" onclick="openImportModal()">⇪ Neuen Export laden</button>' +
      '</div>' +
      renderImportProgress(run.progressPct || 0, run.currentAction || 'Bereit', progCls) +
      '<div class="con-steps">' + stepsHtml + '</div>' +
      '<div style="display:grid;gap:4px;">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;cursor:pointer;" onclick="showConLog=!showConLog;renderConsolidation()">' +
          '<span class="muted" style="font-size:11.5px;font-weight:600;">Live-Aktivitätsprotokoll (' + (run.log || []).length + ' Einträge)</span>' +
          '<span class="muted" style="font-size:11px;">' + (showConLog ? '▾ Ausblenden' : '▸ Einblenden') + '</span>' +
        '</div>' +
        (showConLog ? '<div class="con-log">' + (logItems || '<span class="muted">Noch keine Einträge</span>') + '</div>' : '') +
      '</div>' +
    '</div>' +
    bannerHtml +
    codexHtml +
    '<div class="card" style="display:grid;gap:9px;">' +
      '<div class="con-kpi-row">' +
        '<button class="con-kpi ' + (conFilter.action === 'all' ? 'active' : '') + '" onclick="conFilter.action=\\'all\\';renderConsolidation()">Alle <span>' + (s.stagedCount || 0) + '</span></button>' +
        '<button class="con-kpi adopt ' + (conFilter.action === 'adopt' ? 'active' : '') + '" onclick="conFilter.action=\\'adopt\\';renderConsolidation()">＋ Übernehmen <span>' + (s.adoptCount || 0) + '</span></button>' +
        '<button class="con-kpi merge ' + (conFilter.action === 'merge' ? 'active' : '') + '" onclick="conFilter.action=\\'merge\\';renderConsolidation()">⇄ Zusammenführen / Verknüpfen <span>' + (s.mergeCount || 0) + '</span></button>' +
        '<button class="con-kpi reject ' + (conFilter.action === 'reject' ? 'active' : '') + '" onclick="conFilter.action=\\'reject\\';renderConsolidation()">✗ Nicht übernehmen <span>' + (s.rejectCount || 0) + '</span></button>' +
        '<span class="spacer"></span>' +
        '<span class="muted" style="font-size:11.5px;">' + filtered.length + ' von ' + allItems.length + ' sichtbar</span>' +
      '</div>' +
      '<div class="filter-bar">' +
        '<select onchange="conFilter.topic=this.value;renderConsolidation()">' +
          '<option value="">Alle Themen-Cluster (' + topics.length + ')</option>' +
          topics.map(t => '<option value="' + esc(t) + '" ' + (conFilter.topic === t ? 'selected' : '') + '>' + esc(t) + '</option>').join('') +
        '</select>' +
        '<select onchange="conFilter.type=this.value;renderConsolidation()">' +
          '<option value="">Alle Typen</option>' +
          '<option value="change-request" ' + (conFilter.type === 'change-request' ? 'selected' : '') + '>Change Requests (' + (s.crCount || 0) + ')</option>' +
          '<option value="task" ' + (conFilter.type === 'task' ? 'selected' : '') + '>Tasks (' + (s.taskCount || 0) + ')</option>' +
          '<option value="decision" ' + (conFilter.type === 'decision' ? 'selected' : '') + '>Entscheidungen (' + (s.decisionCount || 0) + ')</option>' +
          '<option value="gate" ' + (conFilter.type === 'gate' ? 'selected' : '') + '>Gates (' + (s.gateCount || 0) + ')</option>' +
        '</select>' +
        '<select onchange="conFilter.status=this.value;renderConsolidation()">' +
          '<option value="">Offen &amp; Zurückgestellt</option>' +
          '<option value="open" ' + (conFilter.status === 'open' ? 'selected' : '') + '>Nur Offen (' + (s.openCount || 0) + ')</option>' +
          '<option value="deferred" ' + (conFilter.status === 'deferred' ? 'selected' : '') + '>Nur Zurückgestellt (' + (s.deferredCount || 0) + ')</option>' +
        '</select>' +
        '<input type="text" value="' + esc(conFilter.q) + '" placeholder="Suche ID, Titel, Beleg, Datei, Ziel-CR…" style="min-width:220px;flex:1;" oninput="conFilter.q=this.value;renderConsolidation()" />' +
      '</div>' +
    '</div>' +
    (clustersHtml || '<div class="card muted">Keine Einträge für diesen Filter.</div>');

  // Sticky approval footer
  const canApprove = run.phase === 'ready_for_approval';
  const isApproved = run.approval?.status === 'approved';
  const isApplied = run.approval?.status === 'applied';
  footer.style.display = activeTab === 'consolidate' ? 'flex' : 'none';
  footer.innerHTML =
    '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:12.5px;">' +
      '<strong>Deine Auswahl:</strong>' +
      '<span class="badge ok">＋ ' + (s.adoptCount || 0) + ' neu übernehmen</span>' +
      '<span class="badge warn">⇄ ' + (s.mergeCount || 0) + ' verknüpfen/mergen</span>' +
      '<span class="badge err">✗ ' + (s.rejectCount || 0) + ' nicht übernehmen</span>' +
    '</div>' +
    '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">' +
      (canApprove ? '<input id="conApproveNote" type="text" placeholder="Optionale Freigabe-Notiz…" style="width:220px;" />' : '') +
      (isApplied
        ? '<span class="badge ok">✓ Übernahme abgeschlossen</span>'
        : isApproved
          ? '<span class="badge ok">✓ Freigegeben — wartet auf Ausführung durch Lead</span>'
          : '<button class="primary" ' + (canApprove ? '' : 'disabled title="Freigabe wird automatisch aktiv, sobald Stufe 4 (Codex-Review &amp; Gegenprüfung) abgeschlossen ist"') + ' onclick="approveActiveConsolidation()">' + (canApprove ? '✓ Auswahl jetzt freigeben' : '⏳ Warte auf Abschluss der 4-Stufen-Prüfung…') + '</button>'
      ) +
    '</div>';
}

// --- Full-Viewport CR Review Overlay (VS-Code Explorer + A|B Syntax Diff) ---
const crRev = {
  open: false,
  id: null,
  overview: null,
  activeCommit: null,
  activeFile: null, // { path, oldPath }
  diff: null,
  diffCache: new Map(),
  viewMode: 'split', // 'split' | 'unified'
  fullFile: false,
  showSummary: true,
  fileFilter: '',
  collapsedFolders: new Set(),
  reviewedFiles: new Set(), // key: crId::path
  lineNotes: new Map(), // key: crId::path::side::line -> { path, side, line, text }
  activeCommentTarget: null, // { path, side, line }
  currentHunk: 0,
};

const SYNTAX_KW_TS = new Set(['import','export','from','default','const','let','var','function','async','await','return','if','else','for','while','do','switch','case','break','continue','try','catch','finally','throw','new','class','extends','implements','interface','type','enum','private','public','protected','readonly','static','as','in','of','typeof','instanceof','void','null','undefined','true','false','this','super','yield','delete']);
const SYNTAX_KW_SQL = new Set(['SELECT','FROM','WHERE','INSERT','INTO','VALUES','UPDATE','SET','DELETE','CREATE','ALTER','DROP','TABLE','COLUMN','INDEX','UNIQUE','PRIMARY','KEY','REFERENCES','NOT','NULL','DEFAULT','AND','OR','IN','IS','AS','ON','JOIN','LEFT','RIGHT','INNER','OUTER','GROUP','BY','ORDER','LIMIT','OFFSET','BEGIN','COMMIT','ROLLBACK','CONSTRAINT','CHECK','CASE','WHEN','THEN','ELSE','END','IF','EXISTS','CASCADE','RESTRICT','RAISE','EXCEPTION']);
const SYNTAX_KW_PY = new Set(['def','class','return','if','elif','else','for','while','try','except','finally','raise','import','from','as','with','pass','break','continue','yield','lambda','and','or','not','in','is','None','True','False','async','await']);
const SYNTAX_KW_SH = new Set(['if','then','else','elif','fi','for','do','done','while','case','esac','in','function','return','export','local','set','exit','echo','true','false']);
const SYNTAX_KW_NIX = new Set(['let','in','with','rec','inherit','if','then','else','import','builtins','true','false','null','assert','or']);

function highlightCode(rawText, lang) {
  if (!rawText) return '';
  if (!lang || lang === 'plain') return esc(rawText);
  if (lang === 'md') {
    if (/^#{1,6}\\s/.test(rawText)) return '<span class="tok-kw">' + esc(rawText) + '</span>';
    if (/^\\s*[-*+]\\s/.test(rawText)) {
      const m = /^(\\s*[-*+]\\s)(.*)$/.exec(rawText);
      if (m) return '<span class="tok-num">' + esc(m[1]) + '</span>' + esc(m[2]);
    }
    return esc(rawText);
  }
  if (lang === 'html') {
    const re = /(<!--.*?-->|<\\/?[A-Za-z0-9_:-]+|\\/?\\>|\\b[A-Za-z0-9_:@\\[\\]()-]+(?==)|"[^"]*"|'[^']*')/g;
    let out = '', last = 0, m;
    while ((m = re.exec(rawText)) !== null) {
      if (m.index > last) out += esc(rawText.slice(last, m.index));
      const tok = m[0];
      let cls = '';
      if (tok.startsWith('<!--')) cls = 'tok-cm';
      else if (tok.startsWith('<') || tok === '>' || tok === '/>') cls = 'tok-tag';
      else if (tok.startsWith('"') || tok.startsWith("'")) cls = 'tok-str';
      else cls = 'tok-attr';
      out += '<span class="' + cls + '">' + esc(tok) + '</span>';
      last = m.index + tok.length;
    }
    if (last < rawText.length) out += esc(rawText.slice(last));
    return out;
  }
  if (lang === 'json') {
    const re = /("(?:\\\\.|[^"\\\\])*"\\s*:|"(?:\\\\.|[^"\\\\])*"|\\b(?:true|false|null)\\b|-?\\d+(?:\\.\\d+)?)/g;
    let out = '', last = 0, m;
    while ((m = re.exec(rawText)) !== null) {
      if (m.index > last) out += esc(rawText.slice(last, m.index));
      const tok = m[0];
      let cls = 'tok-num';
      if (tok.endsWith(':')) cls = 'tok-attr';
      else if (tok.startsWith('"')) cls = 'tok-str';
      else if (tok === 'true' || tok === 'false' || tok === 'null') cls = 'tok-kw';
      out += '<span class="' + cls + '">' + esc(tok) + '</span>';
      last = m.index + tok.length;
    }
    if (last < rawText.length) out += esc(rawText.slice(last));
    return out;
  }
  if (lang === 'css') {
    const re = /(\\/\\*.*?\\*\\/|@[a-z-]+|#[0-9a-fA-F]{3,8}\\b|\\b\\d+(?:\\.\\d+)?(?:px|rem|em|vh|vw|%|ms|s)?\\b|[a-z-]+(?=\\s*:)|"[^"]*"|'[^']*')/g;
    let out = '', last = 0, m;
    while ((m = re.exec(rawText)) !== null) {
      if (m.index > last) out += esc(rawText.slice(last, m.index));
      const tok = m[0];
      let cls = 'tok-attr';
      if (tok.startsWith('/*')) cls = 'tok-cm';
      else if (tok.startsWith('@')) cls = 'tok-kw';
      else if (tok.startsWith('"') || tok.startsWith("'")) cls = 'tok-str';
      else if (tok.startsWith('#') || /^\\d/.test(tok)) cls = 'tok-num';
      out += '<span class="' + cls + '">' + esc(tok) + '</span>';
      last = m.index + tok.length;
    }
    if (last < rawText.length) out += esc(rawText.slice(last));
    return out;
  }

  // Generic code tokenizer: TS/JS, SQL, PY, SH, NIX, YAML
  const isHashComment = lang === 'py' || lang === 'shell' || lang === 'nix' || lang === 'yaml';
  const isSql = lang === 'sql';
  const re = isSql
    ? /(--.*$|\\/\\*.*?\\*\\/|'(?:''|[^'])*'|"[^"]*"|\\b\\d+(?:\\.\\d+)?\\b|\\b[A-Za-z_][A-Za-z0-9_]*\\b)/g
    : isHashComment
      ? /(#.*$|"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|\\b\\d+(?:\\.\\d+)?\\b|\\b[A-Za-z_][A-Za-z0-9_-]*\\b)/g
      : /(\\/\\/.*$|\\/\\*.*?\\*\\/|"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|\\b0x[0-9a-fA-F]+\\b|\\b\\d+(?:_?\\d)*(?:\\.\\d+)?\\b|\\b[A-Za-z_$][A-Za-z0-9_$]*\\b)/g;

  const kwSet = lang === 'py' ? SYNTAX_KW_PY : lang === 'shell' ? SYNTAX_KW_SH : lang === 'nix' ? SYNTAX_KW_NIX : lang === 'sql' ? SYNTAX_KW_SQL : SYNTAX_KW_TS;
  let out = '', last = 0, m;
  while ((m = re.exec(rawText)) !== null) {
    if (m.index > last) out += esc(rawText.slice(last, m.index));
    const tok = m[0];
    let cls = '';
    if (tok.startsWith('//') || tok.startsWith('/*') || (isHashComment && tok.startsWith('#')) || (isSql && tok.startsWith('--'))) {
      cls = 'tok-cm';
    } else if (tok.startsWith('"') || tok.startsWith("'")) {
      cls = 'tok-str';
    } else if (/^\\d/.test(tok)) {
      cls = 'tok-num';
    } else if (kwSet.has(isSql ? tok.toUpperCase() : tok)) {
      cls = 'tok-kw';
    } else if (!isSql && /^[A-Z][A-Za-z0-9_]*$/.test(tok)) {
      cls = 'tok-type';
    } else if (!isSql && rawText[m.index + tok.length] === '(') {
      cls = 'tok-fn';
    }
    out += cls ? ('<span class="' + cls + '">' + esc(tok) + '</span>') : esc(tok);
    last = m.index + tok.length;
  }
  if (last < rawText.length) out += esc(rawText.slice(last));
  return out;
}

function renderDiffLineHtml(text, segs, lang, markCls) {
  if (!segs || !segs.length) return highlightCode(text || '', lang);
  return segs.map(s => {
    const inner = highlightCode(s.text, lang);
    return s.changed ? ('<mark class="' + markCls + '">' + inner + '</mark>') : inner;
  }).join('');
}

function crNotesForCurrentCr() {
  if (!crRev.id) return [];
  const prefix = crRev.id + '::';
  const out = [];
  for (const [k, v] of crRev.lineNotes.entries()) {
    if (k.startsWith(prefix)) out.push({ key: k, ...v });
  }
  out.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  return out;
}

async function openCrReviewModal(id) {
  crRev.open = true;
  crRev.id = id;
  crRev.activeCommit = null;
  crRev.activeFile = null;
  crRev.diff = null;
  crRev.diffCache.clear();
  crRev.fileFilter = '';
  crRev.activeCommentTarget = null;
  crRev.currentHunk = 0;
  const searchEl = document.getElementById('crFileSearch');
  if (searchEl) searchEl.value = '';

  document.getElementById('crReviewModalBackdrop').classList.add('open');
  document.getElementById('crModalHead').innerHTML = '<span class="id-tag">' + esc(id) + '</span> <span class="muted">Lade Git-Diff, Commits &amp; CR-Kontext…</span><span class="spacer"></span><button class="sm" onclick="closeCrReviewModal()">✕</button>';
  document.getElementById('crFileTree').innerHTML = '<div class="muted" style="padding:8px;font-size:12px;">Lade Dateien…</div>';
  document.getElementById('crCommitList').innerHTML = '';
  document.getElementById('crSummaryBox').innerHTML = '';
  document.getElementById('crDiffBar').innerHTML = '';
  document.getElementById('crDiffScroll').innerHTML = '<div class="muted" style="padding:20px;">Lade Change Request…</div>';

  const prevDone = (workingQueue?.recent || []).find(j => j.itemId === id && j.kind === 'refresh' && j.finishedAt);
  crRev._lastReloadedRefreshId = prevDone ? prevDone.id : null;
  await loadCrOverview(id, null);
}

function closeCrReviewModal() {
  crRev.open = false;
  crRev.activeCommentTarget = null;
  document.getElementById('crReviewModalBackdrop')?.classList.remove('open');
}

async function loadCrOverview(id, commitSha) {
  const q = '?id=' + encodeURIComponent(id) + (commitSha ? '&commit=' + encodeURIComponent(commitSha) : '');
  const ov = await api('/api/cr/review-view' + q);
  if (!ov.ok) {
    document.getElementById('crModalHead').innerHTML = '<span class="id-tag">' + esc(id) + '</span> <span class="badge err">Fehler</span><span class="spacer"></span><button class="sm" onclick="closeCrReviewModal()">✕</button>';
    document.getElementById('crDiffScroll').innerHTML = '<div class="err-banner" style="margin:16px;">' + esc(ov.error || 'CR konnte nicht geladen werden') + '</div>';
    return;
  }
  crRev.overview = ov;
  crRev.activeCommit = ov.branch?.activeCommit || null;
  renderCrHeader();
  renderCrSummary();
  renderCrSidebar();

  // Auto-select first changed file (or keep current if still in list)
  const files = ov.files || [];
  if (files.length === 0) {
    crRev.activeFile = null;
    crRev.diff = null;
    renderCrDiff();
    return;
  }
  const stillThere = crRev.activeFile && files.find(f => f.path === crRev.activeFile.path);
  const pick = stillThere || files[0];
  await selectCrFile(pick.path, pick.oldPath || null);
}

async function selectCrCommit(sha) {
  if (!crRev.id) return;
  crRev.activeCommit = sha || null;
  await loadCrOverview(crRev.id, crRev.activeCommit);
}

async function selectCrFile(path, oldPath = null) {
  if (!crRev.id) return;
  crRev.activeFile = { path, oldPath };
  crRev.activeCommentTarget = null;
  crRev.currentHunk = 0;
  renderCrSidebar();

  const cacheKey = (crRev.activeCommit || 'ALL') + '::' + (crRev.fullFile ? '1' : '0') + '::' + path;
  if (crRev.diffCache.has(cacheKey)) {
    crRev.diff = crRev.diffCache.get(cacheKey);
    renderCrDiff();
    return;
  }
  document.getElementById('crDiffBar').innerHTML = '<span style="font-family:var(--mono);">' + esc(path) + '</span> <span class="muted">Lade Diff…</span>';
  document.getElementById('crDiffScroll').innerHTML = '<div class="muted" style="padding:18px;">Lade A|B Vergleich für ' + esc(path) + '…</div>';

  const q = '?id=' + encodeURIComponent(crRev.id) +
    '&path=' + encodeURIComponent(path) +
    (oldPath ? '&oldPath=' + encodeURIComponent(oldPath) : '') +
    (crRev.activeCommit ? '&commit=' + encodeURIComponent(crRev.activeCommit) : '') +
    '&full=' + (crRev.fullFile ? '1' : '0');
  const diff = await api('/api/cr/file-diff' + q);
  if (diff.ok) crRev.diffCache.set(cacheKey, diff);
  crRev.diff = diff;
  renderCrDiff();
}

function toggleCrFileReviewed(path, ev) {
  if (ev) ev.stopPropagation();
  if (!crRev.id) return;
  const key = crRev.id + '::' + path;
  if (crRev.reviewedFiles.has(key)) crRev.reviewedFiles.delete(key);
  else crRev.reviewedFiles.add(key);
  renderCrHeader();
  renderCrSidebar();
  renderCrDiffBar();
}

function toggleCrFolder(folder) {
  if (crRev.collapsedFolders.has(folder)) crRev.collapsedFolders.delete(folder);
  else crRev.collapsedFolders.add(folder);
  renderCrSidebar();
}

async function setCrViewMode(mode) {
  crRev.viewMode = mode;
  renderCrHeader();
  renderCrDiff();
}

async function toggleCrFullFile() {
  crRev.fullFile = !crRev.fullFile;
  renderCrHeader();
  if (crRev.activeFile) {
    await selectCrFile(crRev.activeFile.path, crRev.activeFile.oldPath);
  }
}

function jumpCrHunk(delta) {
  const scroll = document.getElementById('crDiffScroll');
  if (!scroll) return;
  const targets = [...scroll.querySelectorAll('[data-hunk-idx]')];
  if (!targets.length) return;
  let next = crRev.currentHunk + delta;
  if (next < 1) next = targets.length;
  if (next > targets.length) next = 1;
  crRev.currentHunk = next;
  const el = targets[next - 1];
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  renderCrDiffBar();
}

function openCrLineNoteComposer(side, line) {
  if (!crRev.activeFile || !line) return;
  const cur = crRev.activeCommentTarget;
  if (cur && cur.path === crRev.activeFile.path && cur.side === side && cur.line === line) {
    crRev.activeCommentTarget = null;
  } else {
    crRev.activeCommentTarget = { path: crRev.activeFile.path, side, line };
  }
  renderCrDiff();
  setTimeout(() => document.getElementById('crLineNoteInput')?.focus(), 10);
}

function saveCrLineNote() {
  const t = crRev.activeCommentTarget;
  const val = (document.getElementById('crLineNoteInput')?.value || '').trim();
  if (!t || !crRev.id) return;
  const key = crRev.id + '::' + t.path + '::' + t.side + '::' + t.line;
  if (val) {
    crRev.lineNotes.set(key, { path: t.path, side: t.side, line: t.line, text: val });
    showToast('✓ Review-Notiz gespeichert (' + t.path.split('/').pop() + ':' + t.line + ')');
  } else {
    crRev.lineNotes.delete(key);
  }
  crRev.activeCommentTarget = null;
  renderCrHeader();
  renderCrDiff();
}

function deleteCrLineNote(key) {
  crRev.lineNotes.delete(key);
  renderCrHeader();
  renderCrDiff();
}

async function acceptCurrentCr() {
  const ov = crRev.overview;
  if (!ov) return;
  const files = ov.files || [];
  const reviewed = files.filter(f => crRev.reviewedFiles.has(ov.id + '::' + f.path)).length;
  const staleWarn = ov.branch?.staleAgainstMain
    ? '<div class="err-banner">⚠ Branch <code>' + esc(ov.branch.headRef || ('cr/' + ov.id)) + '</code> liegt ' + ov.branch.behindMainCount + ' Commit(s) hinter <code>' + esc(ov.branch.baseRef) + '</code> — vorher ggf. Refresh ausführen.</div>'
    : '<div style="color:var(--green);font-size:12px;">✓ Branch ist aktuell auf <code>' + esc(ov.branch?.baseRef || 'main') + '</code> (Check: ' + esc(ov.checkResult || ov.status) + ')</div>';
  const ok = await openConfirmDialog({
    title: 'Change Request akzeptieren & landen?',
    bodyHtml:
      '<div><strong>' + esc(ov.displayId) + '</strong> — ' + esc(ov.title) + '</div>' +
      staleWarn +
      '<div style="display:grid;gap:4px;padding:8px 10px;border-radius:8px;background:#10151f;border:1px solid var(--border);font-size:12px;">' +
        '<div>Dateien geändert: <strong>' + ov.stats.fileCount + '</strong> (als geprüft markiert: <strong>' + reviewed + '/' + ov.stats.fileCount + '</strong>)</div>' +
        '<div>Änderungen: <span style="color:var(--green);">+' + ov.stats.additions + '</span> / <span style="color:var(--red);">-' + ov.stats.deletions + '</span> in ' + ov.stats.commitCount + ' Commit(s)</div>' +
      '</div>' +
      '<div class="muted" style="font-size:11.5px;">Sendet (bzw. kopiert ohne PTY) den strukturierten Accept-Befehl an deine Lead-Session.</div>',
    confirmLabel: '✓ Accept an Lead senden',
  });
  if (!ok) return;
  const cr = (state?.board?.crs || []).find(x => x.id === ov.id);
  let cmd = cr?.commands?.accept || '';
  if (!cmd) {
    const tipFlag = ov.branch?.headSha ? (' --tip ' + ov.branch.headSha) : '';
    const baseFlag = ov.branch?.baseSha ? (' --base ' + ov.branch.baseSha) : '';
    cmd = 'Accept ' + ov.id + ' (' + ov.title + '): agents board cr land ' + ov.id + tipFlag + baseFlag;
  }
  await sendCmd(cmd, false);
  closeCrReviewModal();
}

async function returnCurrentCr() {
  const ov = crRev.overview;
  if (!ov) return;
  const notes = crNotesForCurrentCr();
  const notesPreview = notes.length
    ? '<div style="display:grid;gap:4px;max-height:180px;overflow-y:auto;">' + notes.map(n =>
        '<div style="padding:5px 8px;border-radius:6px;background:#191810;border:1px solid rgba(251,191,36,0.35);font-size:11.5px;">' +
          '<code style="color:var(--amber);">' + esc(n.path) + ':' + n.line + '</code> — ' + esc(n.text) +
        '</div>'
      ).join('') + '</div>'
    : '<div class="muted" style="font-size:11.5px;">Tipp: Du kannst auch direkt auf Zeilennummern im Diff klicken, um gezielte Datei:Zeile-Notizen anzuhängen.</div>';

  const ok = await openConfirmDialog({
    title: 'Änderungen für ' + ov.displayId + ' anfordern',
    bodyHtml:
      '<div><strong>' + esc(ov.title) + '</strong></div>' +
      notesPreview +
      '<textarea id="crReturnOverallNote" rows="3" placeholder="Zusammenfassendes Feedback / Änderungswunsch für den Lead…" style="width:100%;background:#0d1118;color:var(--text);border:1px solid var(--border);border-radius:7px;padding:7px 9px;font-family:var(--sans);font-size:12px;"></textarea>',
    confirmLabel: '↩ Rückgabe an Lead senden',
    tone: 'warn',
  });
  if (!ok) return;
  const overall = (document.getElementById('crReturnOverallNote')?.value || '').trim();
  if (!overall && notes.length === 0) {
    showToast('Bitte mindestens eine Zeilen-Notiz oder einen Kommentar eingeben.');
    return;
  }
  const cr = (state?.board?.crs || []).find(x => x.id === ov.id);
  const lines = [cr?.commands?.return || ('Rückgabe / Nachbesserung für CR ' + ov.id + ' (' + ov.title + '):')];
  if (overall) lines.push('Zusammenfassung: ' + overall);
  for (const n of notes) lines.push('- ' + n.path + ':' + n.line + ' (' + (n.side === 'left' ? 'Vorher' : 'Nachher') + '): ' + n.text);
  await sendReturnCmd(ov.id, lines.join('\\n'), ov.status, overall || (notes[0] ? (notes[0].path + ':' + notes[0].line + ' ' + notes[0].text) : ''), { paste: true });
  closeCrReviewModal();
}

function renderCrHeader() {
  const el = document.getElementById('crModalHead');
  const ov = crRev.overview;
  if (!el || !ov) return;
  const notesCount = crNotesForCurrentCr().length;
  const statusBadge = ov.status === 'passed'
    ? '<span class="badge ok">✓ passed</span>'
    : '<span class="badge warn">' + esc(ov.status) + '</span>';
  const branchBadge = !ov.branch?.hasBranch
    ? '<span class="badge err">kein lokaler Branch</span>'
    : ov.branch.staleAgainstMain
      ? '<span class="badge warn">⚠ ' + ov.branch.behindMainCount + ' hinter ' + esc(ov.branch.baseRef) + '</span>'
      : '<span class="badge ok">aktuell auf ' + esc(ov.branch.baseRef) + '</span>';

  const crRevBadge = ov.reviewActivity?.phase === 'ready_for_lead'
    ? '<span class="badge cyan">✓ 1. Review erledigt · bereit für Lead</span>'
    : ov.reviewActivity?.phase === 'running'
      ? '<span class="badge warn">⟳ 1. Review läuft</span>'
      : ov.reviewActivity?.phase === 'abandoned'
        ? '<span class="badge err">⚠ 1. Review ohne Bericht</span>'
        : ov.reviewActivity?.phase === 'stale'
          ? '<span class="badge warn">↺ 1. Review veraltet</span>'
          : '';

  el.innerHTML =
    '<span class="id-tag">' + esc(ov.displayId) + '</span>' +
    '<strong style="font-size:13.5px;max-width:520px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="' + esc(ov.title) + '">' + esc(tx(ov.title, ov.id, true)) + '</strong>' +
    statusBadge +
    crRevBadge +
    branchBadge +
    (ov.checkResult ? '<span class="badge ' + (ov.checkResult === 'pass' ? 'ok' : 'err') + '">Check: ' + esc(ov.checkResult) + '</span>' : '') +
    '<span class="badge" style="font-family:var(--mono);"><span style="color:var(--green);">+' + ov.stats.additions + '</span> <span style="color:var(--red);">-' + ov.stats.deletions + '</span> · ' + ov.stats.fileCount + ' ' + L('Dateien', 'files') + '</span>' +
    '<span class="spacer"></span>' +
    origToggleBtnHtml(ov.id) +
    '<div class="seg-group">' +
      '<button class="seg-btn ' + (crRev.viewMode === 'split' ? 'active-adopt' : '') + '" onclick="setCrViewMode(\\'split\\')" title="' + esc(L('Vorher (A) und Nachher (B) nebeneinander', 'Side-by-side Before (A) and After (B)')) + '">A | B</button>' +
      '<button class="seg-btn ' + (crRev.viewMode === 'unified' ? 'active-adopt' : '') + '" onclick="setCrViewMode(\\'unified\\')" title="' + esc(L('Kompakte Unified-Ansicht', 'Compact unified diff')) + '">Unified</button>' +
    '</div>' +
    '<button class="sm ' + (crRev.fullFile ? 'primary' : '') + '" onclick="toggleCrFullFile()" title="' + esc(L('Zwischen nur geänderten Abschnitten und ganzer Datei umschalten', 'Toggle between changed hunks and full file')) + '">' + (crRev.fullFile ? L('Ganze Datei', 'Full File') : L('Nur Änderungen', 'Hunks Only')) + '</button>' +
    ((ov.branch?.staleAgainstMain || ov.checkResult === 'fail') ? refreshBtnHtml(ov.id, { cls: 'warn', icon: true }) : '') +
    '<button class="sm" onclick="openCrWorktree(' + esc(JSON.stringify(ov.id)) + ')" title="' + esc(L('Worktree im Dateisystem öffnen & Pfad für VS Code kopieren', 'Open worktree folder & copy path for VS Code')) + '">💻 Worktree</button>' +
    '<button class="sm warn" onclick="returnCurrentCr()">' + L('↩ Rückgabe', '↩ Return') + (notesCount ? ' (' + notesCount + ')' : '') + '</button>' +
    '<button class="sm primary" onclick="acceptCurrentCr()">✓ Accept</button>' +
    '<button class="sm" onclick="closeCrReviewModal()" title="' + esc(L('Schließen (Esc)', 'Close (Esc)')) + '">✕</button>';
}

function renderCrSummary() {
  const el = document.getElementById('crSummaryBox');
  const ov = crRev.overview;
  if (!el || !ov) return;
  const bullets = ov.summary?.commitBullets || [];
  const comments = ov.summary?.reviewComments || [];
  const passCount = comments.filter(c => c.kind === 'review' || c.kind === 'verify').length;

  const leftHtml =
    '<div style="display:grid;gap:6px;align-content:start;">' +
      '<div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--lime);">' + L('Warum diese Änderung (Ziel & Kontext)', 'Why this change (Goal & Context)') + '</div>' +
      (ov.description ? '<div style="white-space:pre-wrap;color:#dbe4f0;">' + esc(tx(ov.description, ov.id, true)) + '</div>' : '<div class="muted">' + L('Keine Beschreibung im CR hinterlegt.', 'No description recorded on this CR.') + '</div>') +
      (ov.design ? '<div><strong style="font-size:11.5px;color:var(--muted);">Design:</strong><div style="white-space:pre-wrap;margin-top:2px;">' + esc(tx(ov.design, ov.id, true)) + '</div></div>' : '') +
      (ov.acceptance ? '<div><strong style="font-size:11.5px;color:var(--muted);">' + L('Akzeptanzkriterien:', 'Acceptance criteria:') + '</strong><div style="white-space:pre-wrap;margin-top:2px;">' + esc(tx(ov.acceptance, ov.id, true)) + '</div></div>' : '') +
    '</div>';

  const rightHtml =
    '<div style="display:grid;gap:8px;align-content:start;">' +
      '<div>' +
        '<div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--lime);margin-bottom:4px;">' + L('Was wurde im Code geändert', 'What changed in code') + ' (' + bullets.length + ' ' + L('Punkte', 'items') + ')</div>' +
        (bullets.length
          ? '<ul style="margin:0;padding-left:16px;display:grid;gap:3px;">' + bullets.map(b => '<li>' + esc(tx(b, ov.id, true)) + '</li>').join('') + '</ul>'
          : '<div class="muted">' + L('Keine Commit-Bullets gefunden.', 'No commit bullets found.') + '</div>') +
      '</div>' +
      '<div>' +
        '<div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--green);margin-bottom:4px;">' + L('Review- & Test-Nachweise', 'Review & Test Evidence') + ' (' + comments.length + ')</div>' +
        (comments.length
          ? '<div style="display:grid;gap:5px;">' + comments.slice(0, 4).map(c => {
              const tag = c.kind === 'review' ? '<span class="badge ok">Review</span>'
                : c.kind === 'verify' ? '<span class="badge ok">' + L('Verifiziert', 'Verified') + '</span>'
                : c.kind === 'check' ? '<span class="badge">Handover/Check</span>'
                : '<span class="badge">' + L('Notiz', 'Note') + '</span>';
              return '<div style="padding:6px 8px;border-radius:6px;background:#0d1118;border:1px solid var(--border);white-space:pre-wrap;font-size:11.5px;">' +
                '<div style="display:flex;align-items:center;gap:6px;margin-bottom:3px;">' + tag + '<span class="muted" style="font-family:var(--mono);font-size:10.5px;">' + esc(c.author) + ' · ' + esc((c.createdAt || '').slice(0, 16).replace('T', ' ')) + '</span></div>' +
                esc(tx(c.text, ov.id, true)) +
              '</div>';
            }).join('') + '</div>'
          : '<div class="muted">' + L('Noch keine Review-/Handover-Kommentare vorhanden.', 'No review/handover comments yet.') + '</div>') +
      '</div>' +
    '</div>';

  const qModalHtml = queueBoxHtml(ov.id);
  const checkFailHtml = checkFailBoxHtml(ov);
  const revModalHtml = ov.reviewActivity ? reviewActivityBoxHtml(ov, { detailed: true }) : '';
  const summaryHtml =
    '<div class="cr-summary-bar" onclick="crRev.showSummary=!crRev.showSummary;renderCrSummary()">' +
      '<div style="display:flex;align-items:center;gap:8px;">' +
        '<span>' + (crRev.showSummary ? '▾ ' : '▸ ') + L('Zusammenfassung: Was wurde geändert & warum?', 'Summary: What changed & why?') + '</span>' +
        '<span class="badge">' + bullets.length + ' ' + L('Punkte', 'items') + '</span>' +
        (passCount ? '<span class="badge ok">' + passCount + ' ' + L('Review-/Test-Belege', 'review/test proofs') + '</span>' : '') +
        (ov.checkResult === 'fail' ? '<span class="badge err">✕ checks:fail</span>' : '') +
      '</div>' +
      '<span class="muted" style="font-size:11px;">' + (crRev.showSummary ? L('Einklappen für mehr Code-Fläche', 'Collapse for more diff space') : L('Aufklappen', 'Expand')) + '</span>' +
    '</div>' +
    (qModalHtml ? '<div style="padding:8px 14px 0;">' + qModalHtml + '</div>' : '') +
    (revModalHtml ? '<div style="padding:8px 14px 0;">' + revModalHtml + '</div>' : '') +
    (checkFailHtml ? '<div style="padding:8px 14px 0;">' + checkFailHtml + '</div>' : '') +
    (crRev.showSummary ? '<div class="cr-summary-grid">' + leftHtml + rightHtml + '</div>' : '');
  setHtmlIfChanged(el, summaryHtml, { keepScroll: true, keepDetails: true });
}

function renderCrSidebar() {
  const treeEl = document.getElementById('crFileTree');
  const revEl = document.getElementById('crReviewedCounter');
  const comEl = document.getElementById('crCommitList');
  const comCntEl = document.getElementById('crCommitCounter');
  const ov = crRev.overview;
  if (!treeEl || !ov) return;

  const files = ov.files || [];
  const revCount = files.filter(f => crRev.reviewedFiles.has(ov.id + '::' + f.path)).length;
  if (revEl) revEl.textContent = revCount + '/' + files.length + ' ✓';

  const q = (crRev.fileFilter || '').trim().toLowerCase();
  const visible = q ? files.filter(f => f.path.toLowerCase().includes(q)) : files;

  // Group files by parent folder
  const byDir = new Map();
  for (const f of visible) {
    const idx = f.path.lastIndexOf('/');
    const dir = idx >= 0 ? f.path.slice(0, idx) : '(root)';
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir).push(f);
  }

  const noteCountByFile = new Map();
  for (const n of crNotesForCurrentCr()) {
    noteCountByFile.set(n.path, (noteCountByFile.get(n.path) || 0) + 1);
  }

  let html = '';
  for (const [dir, list] of [...byDir.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const collapsed = crRev.collapsedFolders.has(dir);
    html += '<div class="cr-folder" onclick="toggleCrFolder(' + esc(JSON.stringify(dir)) + ')">' +
      '<span>' + (collapsed ? '▸' : '▾') + '</span>' +
      '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="' + esc(dir) + '">📁 ' + esc(dir) + '</span>' +
    '</div>';
    if (!collapsed) {
      for (const f of list) {
        const base = f.path.split('/').pop() || f.path;
        const active = crRev.activeFile && crRev.activeFile.path === f.path;
        const rev = crRev.reviewedFiles.has(ov.id + '::' + f.path);
        const nCnt = noteCountByFile.get(f.path) || 0;
        html += '<div class="cr-file ' + (active ? 'active ' : '') + (rev ? 'reviewed' : '') + '" onclick="selectCrFile(' + esc(JSON.stringify(f.path)) + ', ' + esc(JSON.stringify(f.oldPath || null)) + ')" title="' + esc(f.path) + '">' +
          '<input type="checkbox" ' + (rev ? 'checked' : '') + ' onclick="toggleCrFileReviewed(' + esc(JSON.stringify(f.path)) + ', event)" title="Als geprüft abhaken" />' +
          '<span class="cr-fstat ' + esc(f.status) + '">' + esc(f.status) + '</span>' +
          '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(base) + (nCnt ? ' <span style="color:var(--amber);">💬' + nCnt + '</span>' : '') + '</span>' +
          '<span style="font-family:var(--mono);font-size:10.5px;white-space:nowrap;">' +
            (f.binary ? '<span class="muted">bin</span>' : '<span style="color:var(--green);">+' + f.additions + '</span> <span style="color:var(--red);">-' + f.deletions + '</span>') +
          '</span>' +
        '</div>';
      }
    }
  }
  treeEl.innerHTML = html || '<div class="muted" style="padding:8px;font-size:12px;">Keine geänderten Dateien.</div>';

  // Git commit history list
  const commits = ov.commits || [];
  if (comCntEl) comCntEl.textContent = String(commits.length);
  if (comEl) {
    let ch = '<div class="cr-commit ' + (!crRev.activeCommit ? 'active' : '') + '" onclick="selectCrCommit(null)">' +
      '<div style="display:flex;justify-content:space-between;gap:6px;"><strong>Alle Änderungen (gesamt)</strong><span class="muted" style="font-family:var(--mono);">' + commits.length + '</span></div>' +
      '<div class="muted" style="font-size:10.5px;">' + esc(ov.branch?.baseRef || 'main') + ' … ' + esc(ov.branch?.headRef || ov.id) + '</div>' +
    '</div>';
    for (const c of commits) {
      const act = crRev.activeCommit === c.hash;
      ch += '<div class="cr-commit ' + (act ? 'active' : '') + '" onclick="selectCrCommit(' + esc(JSON.stringify(c.hash)) + ')" title="' + esc(c.subject + (c.body ? '\\n\\n' + c.body : '')) + '">' +
        '<div style="display:flex;align-items:center;gap:5px;">' +
          '<span class="id-tag" style="font-size:10px;">' + esc(c.shortHash) + '</span>' +
          '<span class="muted" style="font-size:10.5px;margin-left:auto;">' + esc(c.relativeDate) + '</span>' +
        '</div>' +
        '<div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500;">' + esc(c.subject) + '</div>' +
      '</div>';
    }
    comEl.innerHTML = ch;
  }
}

function renderCrDiffBar() {
  const bar = document.getElementById('crDiffBar');
  const f = crRev.activeFile;
  const d = crRev.diff;
  if (!bar) return;
  if (!f || !d) {
    bar.innerHTML = '<span class="muted">Wähle links eine Datei für den A|B-Vergleich.</span>';
    return;
  }
  const rev = crRev.id && crRev.reviewedFiles.has(crRev.id + '::' + f.path);
  const pathLabel = d.oldPath && d.oldPath !== d.path ? (d.oldPath + ' → ' + d.path) : d.path;
  bar.innerHTML =
    '<span style="font-family:var(--mono);font-weight:600;word-break:break-all;">' + esc(pathLabel) + '</span>' +
    '<span class="badge">' + esc((d.language || 'plain').toUpperCase()) + '</span>' +
    '<span style="font-family:var(--mono);font-size:11.5px;"><span style="color:var(--green);">+' + (d.additions || 0) + '</span> <span style="color:var(--red);">-' + (d.deletions || 0) + '</span></span>' +
    (d.commit ? '<span class="badge warn">Commit ' + esc(d.commit.slice(0, 8)) + '</span>' : '') +
    (d.truncated ? '<span class="badge warn">Große Datei gekürzt</span>' : '') +
    '<span class="spacer"></span>' +
    (d.hunkCount > 0 ? (
      '<span style="display:inline-flex;align-items:center;gap:4px;">' +
        '<button class="sm" onclick="jumpCrHunk(-1)" title="Vorherige Änderung">↑</button>' +
        '<span class="muted" style="font-family:var(--mono);font-size:11px;">' + (crRev.currentHunk || 0) + '/' + d.hunkCount + '</span>' +
        '<button class="sm" onclick="jumpCrHunk(1)" title="Nächste Änderung">↓</button>' +
      '</span>'
    ) : '') +
    '<button class="sm ' + (rev ? 'primary' : '') + '" onclick="toggleCrFileReviewed(' + esc(JSON.stringify(f.path)) + ')">' + (rev ? '✓ Geprüft' : '○ Als geprüft markieren') + '</button>';
}

function renderCrDiff() {
  renderCrDiffBar();
  const scroll = document.getElementById('crDiffScroll');
  const d = crRev.diff;
  if (!scroll) return;
  if (!d) {
    scroll.innerHTML = '<div class="muted" style="padding:20px;">Keine Änderungen für diese Auswahl vorhanden.</div>';
    return;
  }
  if (!d.ok) {
    scroll.innerHTML = '<div class="err-banner" style="margin:14px;">' + esc(d.error || 'Diff konnte nicht geladen werden') + '</div>';
    return;
  }
  if (d.binary) {
    scroll.innerHTML = '<div class="muted" style="padding:20px;">Binärdatei geändert — kein Text-Diff verfügbar.</div>';
    return;
  }
  const rows = d.rows || [];
  if (rows.length === 0) {
    scroll.innerHTML = '<div class="muted" style="padding:20px;">Keine Textänderungen in dieser Datei (z. B. reine Modus-/Umbenennungsänderung).</div>';
    return;
  }

  const lang = d.language || 'plain';
  const curId = crRev.id;
  const fPath = d.path;
  const target = crRev.activeCommentTarget;

  const notesFor = (side, line) => {
    if (!curId || !line) return null;
    const key = curId + '::' + fPath + '::' + side + '::' + line;
    const n = crRev.lineNotes.get(key);
    return n ? { key, ...n } : null;
  };

  const renderNoteRows = (colSpan, leftNum, rightNum) => {
    let extra = '';
    for (const [side, num] of [['left', leftNum], ['right', rightNum]]) {
      const note = notesFor(side, num);
      if (note) {
        extra += '<tr class="diff-note-row"><td colspan="' + colSpan + '"><div class="diff-note-card">' +
          '<span>💬 <strong>' + (side === 'left' ? 'Vorher' : 'Nachher') + ' Z.' + num + ':</strong> ' + esc(note.text) + '</span>' +
          '<button class="sm" onclick="deleteCrLineNote(' + esc(JSON.stringify(note.key)) + ')">✕</button>' +
        '</div></td></tr>';
      }
      if (target && target.path === fPath && target.side === side && target.line === num) {
        const existing = note ? note.text : '';
        extra += '<tr class="diff-note-row"><td colspan="' + colSpan + '"><div style="display:flex;gap:6px;align-items:center;">' +
          '<span style="font-family:var(--sans);font-size:11.5px;color:var(--amber);white-space:nowrap;">Notiz (' + (side === 'left' ? 'Vorher' : 'Nachher') + ' Z.' + num + '):</span>' +
          '<input id="crLineNoteInput" type="text" value="' + esc(existing) + '" placeholder="Rückfrage oder Änderungswunsch für diese Zeile…" style="flex:1;font-size:12px;" onkeydown="if(event.key===\\'Enter\\') saveCrLineNote(); if(event.key===\\'Escape\\'){crRev.activeCommentTarget=null;renderCrDiff();}" />' +
          '<button class="sm primary" onclick="saveCrLineNote()">Speichern</button>' +
          '<button class="sm" onclick="crRev.activeCommentTarget=null;renderCrDiff()">Abbrechen</button>' +
        '</div></td></tr>';
      }
    }
    return extra;
  };

  let bodyHtml = '';
  if (crRev.viewMode === 'split') {
    bodyHtml += '<colgroup><col style="width:48px;"><col style="width:calc(50% - 48px);"><col style="width:48px;"><col style="width:calc(50% - 48px);"></colgroup>';
    bodyHtml += '<thead><tr style="background:#121825;color:var(--muted);font-family:var(--sans);font-size:11px;text-align:left;">' +
      '<th style="padding:4px 6px;border-bottom:1px solid var(--border);">A</th>' +
      '<th style="padding:4px 8px;border-bottom:1px solid var(--border);border-right:1px solid #263146;">Vorher (' + esc(d.commit ? (d.commit.slice(0, 8) + '^') : (crRev.overview?.branch?.baseRef || 'main')) + ')</th>' +
      '<th style="padding:4px 6px;border-bottom:1px solid var(--border);">B</th>' +
      '<th style="padding:4px 8px;border-bottom:1px solid var(--border);">Nachher (' + esc(d.commit ? d.commit.slice(0, 8) : (crRev.overview?.branch?.headRef || crRev.id)) + ')</th>' +
    '</tr></thead><tbody>';

    for (const r of rows) {
      if (r.kind === 'hunk') {
        bodyHtml += '<tr class="diff-hunk" data-hunk-idx="' + (r.hunkIdx || 0) + '"><td colspan="4">' + esc(r.hunkHeader || '@@') + '</td></tr>';
        continue;
      }
      const hunkAttr = r.hunkIdx ? (' data-hunk-idx="' + r.hunkIdx + '"') : '';
      const lCls = (r.kind === 'del' || r.kind === 'mod') ? 'diff-del' : (r.kind === 'add' ? 'diff-empty' : '');
      const rCls = (r.kind === 'add' || r.kind === 'mod') ? 'diff-add' : (r.kind === 'del' ? 'diff-empty' : '');
      const lCode = r.kind === 'add' ? '' : renderDiffLineHtml(r.leftText || '', r.leftSegs, lang, 'wd-del');
      const rCode = r.kind === 'del' ? '' : renderDiffLineHtml(r.rightText || '', r.rightSegs, lang, 'wd-add');

      bodyHtml += '<tr' + hunkAttr + '>' +
        '<td class="diff-ln ' + lCls + '" ' + (r.leftNum ? ('onclick="openCrLineNoteComposer(\\'left\\',' + r.leftNum + ')" title="Zeilen-Notiz hinzufügen"') : '') + '>' + (r.leftNum ?? '') + '</td>' +
        '<td class="diff-code diff-sep ' + lCls + '">' + lCode + '</td>' +
        '<td class="diff-ln ' + rCls + '" ' + (r.rightNum ? ('onclick="openCrLineNoteComposer(\\'right\\',' + r.rightNum + ')" title="Zeilen-Notiz hinzufügen"') : '') + '>' + (r.rightNum ?? '') + '</td>' +
        '<td class="diff-code ' + rCls + '">' + rCode + '</td>' +
      '</tr>';
      bodyHtml += renderNoteRows(4, r.leftNum, r.rightNum);
    }
    bodyHtml += '</tbody>';
  } else {
    bodyHtml += '<colgroup><col style="width:48px;"><col style="width:48px;"><col></colgroup><tbody>';
    for (const r of rows) {
      if (r.kind === 'hunk') {
        bodyHtml += '<tr class="diff-hunk" data-hunk-idx="' + (r.hunkIdx || 0) + '"><td colspan="3">' + esc(r.hunkHeader || '@@') + '</td></tr>';
        continue;
      }
      const hunkAttr = r.hunkIdx ? (' data-hunk-idx="' + r.hunkIdx + '"') : '';
      if (r.kind === 'ctx') {
        bodyHtml += '<tr><td class="diff-ln" onclick="openCrLineNoteComposer(\\'left\\',' + r.leftNum + ')">' + (r.leftNum ?? '') + '</td><td class="diff-ln" onclick="openCrLineNoteComposer(\\'right\\',' + r.rightNum + ')">' + (r.rightNum ?? '') + '</td><td class="diff-code">  ' + highlightCode(r.rightText || '', lang) + '</td></tr>';
        bodyHtml += renderNoteRows(3, r.leftNum, r.rightNum);
      } else if (r.kind === 'del') {
        bodyHtml += '<tr' + hunkAttr + '><td class="diff-ln diff-del" onclick="openCrLineNoteComposer(\\'left\\',' + r.leftNum + ')">' + (r.leftNum ?? '') + '</td><td class="diff-ln diff-del"></td><td class="diff-code diff-del">- ' + highlightCode(r.leftText || '', lang) + '</td></tr>';
        bodyHtml += renderNoteRows(3, r.leftNum, null);
      } else if (r.kind === 'add') {
        bodyHtml += '<tr' + hunkAttr + '><td class="diff-ln diff-add"></td><td class="diff-ln diff-add" onclick="openCrLineNoteComposer(\\'right\\',' + r.rightNum + ')">' + (r.rightNum ?? '') + '</td><td class="diff-code diff-add">+ ' + highlightCode(r.rightText || '', lang) + '</td></tr>';
        bodyHtml += renderNoteRows(3, null, r.rightNum);
      } else if (r.kind === 'mod') {
        bodyHtml += '<tr' + hunkAttr + '><td class="diff-ln diff-del" onclick="openCrLineNoteComposer(\\'left\\',' + r.leftNum + ')">' + (r.leftNum ?? '') + '</td><td class="diff-ln diff-del"></td><td class="diff-code diff-del">- ' + renderDiffLineHtml(r.leftText || '', r.leftSegs, lang, 'wd-del') + '</td></tr>';
        bodyHtml += renderNoteRows(3, r.leftNum, null);
        bodyHtml += '<tr><td class="diff-ln diff-add"></td><td class="diff-ln diff-add" onclick="openCrLineNoteComposer(\\'right\\',' + r.rightNum + ')">' + (r.rightNum ?? '') + '</td><td class="diff-code diff-add">+ ' + renderDiffLineHtml(r.rightText || '', r.rightSegs, lang, 'wd-add') + '</td></tr>';
        bodyHtml += renderNoteRows(3, null, r.rightNum);
      }
    }
    bodyHtml += '</tbody>';
  }
  scroll.innerHTML = '<table class="diff-tbl">' + bodyHtml + '</table>';
}

/* ==================== Visueller Workflow-Builder ==================== */

const WF_ROLES = [
  { id: 'lead', de: 'Lead', en: 'Lead' },
  { id: 'implementer', de: 'Implementer', en: 'Implementer' },
  { id: 'reviewer', de: 'Reviewer', en: 'Reviewer' },
  { id: 'verifier', de: 'Verifier', en: 'Verifier' },
  { id: 'planner', de: 'Planner', en: 'Planner' },
  { id: 'human', de: 'Mensch (Accept / Gate)', en: 'Human (Accept / Gate)' },
];

const WF_ENGINES = [
  { id: 'any', de: 'Beliebig', en: 'Any' },
  { id: 'agy', de: 'AGY', en: 'AGY' },
  { id: 'codex', de: 'Codex', en: 'Codex' },
  { id: 'claude', de: 'Claude', en: 'Claude' },
];

function wfRoleLabel(role) {
  const f = WF_ROLES.find(r => r.id === role);
  return f ? L(f.de, f.en) : role;
}

function wfEngineLabel(engine, policy) {
  const f = WF_ENGINES.find(e => e.id === engine);
  const name = f ? L(f.de, f.en) : engine;
  if (engine === 'any') return L('Engine: Beliebig', 'Engine: Any');
  return name + ' · ' + (policy === 'strict' ? L('strikt', 'strict') : L('bevorzugt', 'preferred'));
}

function wfAccessLabel(access) {
  if (access === 'read-only') return L('read-only (nur prüfen)', 'read-only (review only)');
  if (access === 'human-gate') return L('Human Gate', 'Human Gate');
  return L('read-write (Code/Board)', 'read-write (code/board)');
}

function wfAccessCls(access) {
  if (access === 'read-only') return 'wf-access-ro';
  if (access === 'human-gate') return 'wf-access-gate';
  return 'wf-access-rw';
}

function matchLocalSessionForStep(step) {
  if (step.role === 'human') return null;
  const sessions = state?.board?.sessions ?? [];
  if (!sessions.length) return null;
  const matchesRole = (s) => {
    const pulls = s.pulls || [];
    if (step.role === 'lead') return s.role === 'lead' || s.role === 'solo';
    if (step.role === 'implementer') return pulls.includes('implement') || s.role === 'implement' || s.role === 'build';
    if (step.role === 'reviewer' || step.role === 'verifier') return pulls.includes('review') || s.role === 'review';
    if (step.role === 'planner') return pulls.includes('plan') || s.role === 'lead';
    return false;
  };
  const candidates = sessions.filter(matchesRole);
  if (!candidates.length) return null;
  if (step.engine !== 'any') {
    const exact = candidates.find(s => String(s.tool || '').toLowerCase() === step.engine);
    if (exact) return exact;
    if (step.enginePolicy === 'strict') return null;
  }
  return candidates[0];
}

function currentWorkflow() {
  if (!wfDoc || !Array.isArray(wfDoc.workflows) || !wfDoc.workflows.length) return null;
  return wfDoc.workflows.find(w => w.id === selectedWfId) || wfDoc.workflows[0];
}

async function loadWorkflowsView(silent) {
  try {
    const res = await api('/api/workflows');
    wfResp = res;
    wfDoc = JSON.parse(JSON.stringify(res.doc));
    wfDirty = false;
    if (!selectedWfId || !wfDoc.workflows.some(w => w.id === selectedWfId)) {
      selectedWfId = wfDoc.workflows[0]?.id || null;
    }
    const wf = currentWorkflow();
    if (wf && (!selectedWfStepId || !wf.steps.some(s => s.id === selectedWfStepId))) {
      selectedWfStepId = wf.steps[0]?.id || null;
    }
    const badge = document.getElementById('wfTabBadge');
    if (badge) badge.textContent = String(wfDoc.workflows.length);
    if (res.error && !silent) {
      showToast(L('Warnung: ', 'Warning: ') + (res.relativePath || '.agents/workflows.json') + ': ' + res.error);
    }
    if (activeTab === 'workflows') renderWorkflows();
  } catch (err) {
    if (!silent) showToast(L('Workflows laden fehlgeschlagen: ', 'Failed to load workflows: ') + err.message);
  }
}

function selectWorkflow(id) {
  selectedWfId = id;
  const wf = currentWorkflow();
  selectedWfStepId = wf?.steps?.[0]?.id || null;
  renderWorkflows();
}

function selectWfStep(stepId) {
  selectedWfStepId = stepId;
  renderWorkflows();
}

function markWfDirty() {
  wfDirty = true;
  renderWfToolbar();
}

function updateWfMeta(field, value) {
  const wf = currentWorkflow();
  if (!wf) return;
  wf[field] = value;
  wfDirty = true;
  renderWfToolbar();
  const titleEl = document.getElementById('wfCanvasTitle');
  const subEl = document.getElementById('wfCanvasSub');
  const appliesEl = document.getElementById('wfCanvasApplies');
  if (titleEl) titleEl.textContent = wf.name || L('Unbenannter Workflow', 'Untitled workflow');
  if (subEl) subEl.textContent = wf.description || '';
  if (appliesEl) appliesEl.textContent = wf.appliesTo || '';
}

function updateWfStep(field, value) {
  const wf = currentWorkflow();
  if (!wf) return;
  const st = wf.steps.find(s => s.id === selectedWfStepId);
  if (!st) return;
  if (field === 'onReturnStepId') {
    st.onReturnStepId = value || null;
    if (!st.onReturnStepId) st.onReturnLabel = null;
    else if (!st.onReturnLabel) st.onReturnLabel = L('Return / Nachbesserung', 'Return / rework');
  } else if (field === 'role') {
    st.role = value;
    if (value === 'human') st.access = 'human-gate';
    else if (st.access === 'human-gate') st.access = (value === 'reviewer' || value === 'verifier') ? 'read-only' : 'read-write';
  } else {
    st[field] = value;
  }
  wfDirty = true;
  const reRenderEditor = field === 'role' || field === 'engine' || field === 'enginePolicy' || field === 'access' || field === 'onReturnStepId';
  renderWorkflows(!reRenderEditor);
}

function addWfStepAt(index) {
  const wf = currentWorkflow();
  if (!wf) return;
  const baseId = 'step-' + (wf.steps.length + 1);
  let id = baseId;
  let n = 2;
  while (wf.steps.some(s => s.id === id)) { id = baseId + '-' + (n++); }
  const step = {
    id,
    title: L('Neuer Schritt', 'New step'),
    role: 'reviewer',
    engine: 'any',
    enginePolicy: 'preferred',
    access: 'read-only',
    rule: '',
    onReturnStepId: null,
    onReturnLabel: null,
  };
  wf.steps.splice(index, 0, step);
  selectedWfStepId = step.id;
  wfDirty = true;
  renderWorkflows();
}

function moveWfStep(delta) {
  const wf = currentWorkflow();
  if (!wf) return;
  const idx = wf.steps.findIndex(s => s.id === selectedWfStepId);
  const target = idx + delta;
  if (idx < 0 || target < 0 || target >= wf.steps.length) return;
  const [item] = wf.steps.splice(idx, 1);
  wf.steps.splice(target, 0, item);
  wfDirty = true;
  renderWorkflows();
}

function deleteWfStep() {
  const wf = currentWorkflow();
  if (!wf || wf.steps.length <= 1) return;
  const idx = wf.steps.findIndex(s => s.id === selectedWfStepId);
  if (idx < 0) return;
  const removedId = wf.steps[idx].id;
  wf.steps.splice(idx, 1);
  for (const s of wf.steps) {
    if (s.onReturnStepId === removedId) {
      s.onReturnStepId = null;
      s.onReturnLabel = null;
    }
  }
  selectedWfStepId = wf.steps[Math.min(idx, wf.steps.length - 1)]?.id || null;
  wfDirty = true;
  renderWorkflows();
}

function addNewWorkflow() {
  if (!wfDoc) return;
  const id = 'workflow-' + (wfDoc.workflows.length + 1) + '-' + Math.floor(Math.random() * 900 + 100);
  const wf = {
    id,
    name: L('Neuer Workflow', 'New workflow'),
    description: L('Gemeinsamer Team-Ablauf für Rollen & Engines.', 'Shared team workflow for roles & engines.'),
    appliesTo: L('Benutzerdefiniert', 'Custom'),
    updatedAt: new Date().toISOString(),
    steps: [
      { id: 'start', title: L('Umsetzung', 'Implementation'), role: 'implementer', engine: 'any', enginePolicy: 'preferred', access: 'read-write', rule: '', onReturnStepId: null, onReturnLabel: null },
      { id: 'check', title: L('Prüfung', 'Review'), role: 'lead', engine: 'agy', enginePolicy: 'preferred', access: 'read-write', rule: '', onReturnStepId: 'start', onReturnLabel: L('Rückgabe', 'Return') },
    ],
  };
  wfDoc.workflows.push(wf);
  selectedWfId = wf.id;
  selectedWfStepId = wf.steps[0].id;
  wfDirty = true;
  renderWorkflows();
}

function deleteCurrentWorkflow() {
  if (!wfDoc || wfDoc.workflows.length <= 1) return;
  const idx = wfDoc.workflows.findIndex(w => w.id === selectedWfId);
  if (idx < 0) return;
  wfDoc.workflows.splice(idx, 1);
  selectedWfId = wfDoc.workflows[Math.min(idx, wfDoc.workflows.length - 1)]?.id || null;
  selectedWfStepId = currentWorkflow()?.steps?.[0]?.id || null;
  wfDirty = true;
  renderWorkflows();
}

async function saveWorkflowsDoc() {
  if (!wfDoc) return;
  try {
    const res = await api('/api/workflows', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(wfDoc),
    });
    if (!res || res.error || !res.doc) {
      throw new Error(res?.error || L('Ungültige Antwort vom Server', 'Invalid server response'));
    }
    wfResp = res;
    wfDoc = JSON.parse(JSON.stringify(res.doc));
    wfDirty = false;
    const badge = document.getElementById('wfTabBadge');
    if (badge) badge.textContent = String(wfDoc.workflows.length);
    renderWorkflows();
    showToast(L('Gespeichert in ', 'Saved to ') + (res.relativePath || '.agents/workflows.json'));
  } catch (err) {
    showToast(L('Speichern fehlgeschlagen: ', 'Save failed: ') + err.message);
  }
}

function copyWorkflowForLead() {
  const wf = currentWorkflow();
  if (!wf) return;
  const lines = [
    'Verbindlicher Workflow: ' + wf.name + (wf.appliesTo ? ' (' + wf.appliesTo + ')' : ''),
    'Quelle: ' + (wfResp?.relativePath || '.agents/workflows.json'),
    '',
  ];
  wf.steps.forEach((s, i) => {
    const eng = s.engine === 'any' ? 'beliebig' : (s.engine + ' (' + s.enginePolicy + ')');
    const ret = s.onReturnStepId ? (' | Return -> ' + (wf.steps.find(x => x.id === s.onReturnStepId)?.title || s.onReturnStepId)) : '';
    lines.push((i + 1) + '. ' + s.title + ' [' + s.role + ' · ' + eng + ' · ' + s.access + ret + ']');
    if (s.rule) lines.push('   Regel: ' + s.rule);
  });
  const txt = lines.join('\\n');
  showToast(L('Workflow für Lead kopiert (⌘V)', 'Workflow copied for Lead (⌘V)'));
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(txt).catch(() => {});
  }
}

function drawWorkflowReturnArrows() {
  const stage = document.getElementById('wfFlowStage');
  const svg = document.getElementById('wfReturnSvg');
  const wf = currentWorkflow();
  if (!stage || !svg || !wf) return;
  const stageRect = stage.getBoundingClientRect();
  if (stageRect.width === 0 || stageRect.height === 0) return;

  const returnSteps = wf.steps
    .map((s, idx) => ({ step: s, fromIdx: idx, toIdx: wf.steps.findIndex(t => t.id === s.onReturnStepId) }))
    .filter(x => x.toIdx >= 0 && x.toIdx !== x.fromIdx);

  svg.setAttribute('width', String(Math.ceil(stage.scrollWidth)));
  svg.setAttribute('height', String(Math.ceil(stage.scrollHeight)));

  let defs = '<defs><marker id="wfRetHead" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#f87171"/></marker></defs>';
  let paths = '';

  returnSteps.forEach((r, lane) => {
    const fromEl = stage.querySelector('[data-wf-step="' + r.step.id + '"]');
    const toEl = stage.querySelector('[data-wf-step="' + wf.steps[r.toIdx].id + '"]');
    if (!fromEl || !toEl) return;
    const fr = fromEl.getBoundingClientRect();
    const tr = toEl.getBoundingClientRect();
    const xStart = fr.right - stageRect.left + stage.scrollLeft + 2;
    const yStart = fr.top - stageRect.top + fr.height * 0.52;
    const xEnd = tr.right - stageRect.left + stage.scrollLeft + 6;
    const yEnd = tr.top - stageRect.top + tr.height * 0.48 + lane * 8;
    const laneX = Math.max(xStart, xEnd) + 42 + lane * 56;
    const d = 'M ' + xStart + ' ' + yStart +
      ' C ' + laneX + ' ' + yStart + ', ' + laneX + ' ' + yEnd + ', ' + xEnd + ' ' + yEnd;
    paths += '<path d="' + d + '" fill="none" stroke="rgba(248,113,113,0.85)" stroke-width="2" stroke-dasharray="6 4" marker-end="url(#wfRetHead)"/>';
    const midY = (yStart + yEnd) / 2;
    const label = r.step.onReturnLabel || L('Return', 'Return');
    paths += '<g transform="translate(' + (laneX - 18) + ',' + midY + ')">' +
      '<rect x="-4" y="-10" width="' + Math.min(180, Math.max(66, label.length * 6.5 + 16)) + '" height="20" rx="10" fill="#181f2b" stroke="rgba(248,113,113,0.6)"/>' +
      '<text x="6" y="4" fill="#fca5a5" font-size="10.5" font-family="ui-monospace,monospace">↩ ' + esc(label.slice(0, 26)) + '</text>' +
    '</g>';
  });

  svg.innerHTML = defs + paths;
}

function renderWfToolbar() {
  const bar = document.getElementById('wfToolbar');
  if (!bar || !wfDoc) return;
  const wf = currentWorkflow();
  bar.innerHTML =
    '<div class="wf-pills">' +
      wfDoc.workflows.map(w =>
        '<button class="sm' + (wf && w.id === wf.id ? ' primary' : '') + '" onclick="selectWorkflow(\\'' + esc(w.id) + '\\')">' + esc(w.name) + ' <span style="opacity:0.7">(' + w.steps.length + ')</span></button>'
      ).join('') +
      '<button class="sm" onclick="addNewWorkflow()">+ ' + L('Neuer Workflow', 'New workflow') + '</button>' +
    '</div>' +
    '<span class="spacer"></span>' +
    '<span class="badge ' + (wfDirty ? 'warn' : 'ok') + '">' +
      (wfDirty ? L('● Ungespeichert', '● Unsaved changes') : ('✓ ' + esc(wfResp?.relativePath || '.agents/workflows.json'))) +
    '</span>' +
    '<button class="sm" onclick="copyWorkflowForLead()" title="' + esc(L('Aktiven Workflow als Text für Lead-Session kopieren', 'Copy active workflow summary for Lead session')) + '">📋 ' + L('Für Lead kopieren', 'Copy for Lead') + '</button>' +
    (wfDirty ? '<button class="sm" onclick="loadWorkflowsView()">' + L('Verwerfen', 'Revert') + '</button>' : '') +
    '<button class="sm primary" onclick="saveWorkflowsDoc()">' + L('Speichern', 'Save') + '</button>';
}

function renderWorkflows(preserveFocus) {
  renderWfToolbar();
  const canvas = document.getElementById('wfCanvasCard');
  const editor = document.getElementById('wfEditorPane');
  const wf = currentWorkflow();
  if (!wf || !canvas || !editor) return;
  if (!selectedWfStepId || !wf.steps.some(s => s.id === selectedWfStepId)) {
    selectedWfStepId = wf.steps[0]?.id || null;
  }

  const nodesHtml = wf.steps.map((step, idx) => {
    const active = step.id === selectedWfStepId;
    const localMatch = matchLocalSessionForStep(step);
    const liveHtml = localMatch
      ? '<span class="wf-live-pill" title="' + esc(L('Nur lokale Anzeige auf deinem Rechner — wird nicht im Workflow gespeichert', 'Local display only on your machine — never saved into the workflow')) + '">● ' + L('lokal:', 'local:') + ' ' + esc(localMatch.tool || '?') + ' · ' + esc(localMatch.actor || localMatch.session) + '</span>'
      : '';
    const connHtml = idx < wf.steps.length - 1
      ? '<div class="wf-conn">' +
          '<div class="wf-conn-line"></div>' +
          '<button class="wf-insert-btn" onclick="addWfStepAt(' + (idx + 1) + ')" title="' + esc(L('Neuen Schritt hier einfügen', 'Insert a step here')) + '">+ ' + L('Schritt', 'Step') + '</button>' +
        '</div>'
      : '';
    return '<div class="wf-node' + (active ? ' active' : '') + '" data-wf-step="' + esc(step.id) + '" onclick="selectWfStep(\\'' + esc(step.id) + '\\')">' +
      '<div class="wf-node-head">' +
        '<span class="wf-step-num">' + (idx + 1) + '</span>' +
        '<span class="wf-node-title">' + esc(step.title) + '</span>' +
        '<span class="wf-role ' + esc(step.role) + '">' + esc(wfRoleLabel(step.role)) + '</span>' +
      '</div>' +
      '<div class="wf-node-badges">' +
        '<span class="badge">' + esc(wfEngineLabel(step.engine, step.enginePolicy)) + '</span>' +
        '<span class="badge ' + wfAccessCls(step.access) + '">' + esc(wfAccessLabel(step.access)) + '</span>' +
        liveHtml +
      '</div>' +
      (step.rule ? '<div class="wf-node-rule">' + esc(step.rule) + '</div>' : '') +
    '</div>' + connHtml;
  }).join('');

  canvas.innerHTML =
    (wfResp?.error
      ? '<div class="err-banner">⚠ ' + L('Fehler beim Laden von ', 'Failed to parse ') + '<code>' + esc(wfResp.relativePath || '.agents/workflows.json') + '</code>: ' + esc(wfResp.error) + ' — ' + L('zeige Standard-Vorlagen; Speichern überschreibt die Datei.', 'showing defaults; saving will overwrite the file.') + '</div>'
      : '') +
    '<div class="wf-canvas-head">' +
      '<div>' +
        '<div id="wfCanvasTitle" style="font-weight:700;font-size:15px;">' + esc(wf.name) + '</div>' +
        '<div id="wfCanvasSub" class="muted" style="font-size:12px;margin-top:2px;">' + esc(wf.description || '') + '</div>' +
      '</div>' +
      '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">' +
        (wf.appliesTo ? '<span id="wfCanvasApplies" class="badge cyan">' + esc(wf.appliesTo) + '</span>' : '<span id="wfCanvasApplies"></span>') +
        '<button class="sm" onclick="addWfStepAt(' + wf.steps.length + ')">+ ' + L('Schritt am Ende', 'Add step at end') + '</button>' +
      '</div>' +
    '</div>' +
    '<div id="wfFlowStage" class="wf-flow-stage">' +
      '<svg id="wfReturnSvg" class="wf-svg-overlay"></svg>' +
      '<div class="wf-nodes-col">' + nodesHtml + '</div>' +
    '</div>' +
    '<div class="muted" style="font-size:11.5px;border-top:1px solid var(--border);padding-top:8px;">' +
      L('Rollen-basiert & geteilt über ', 'Role-based & shared via ') + '<code>' + esc(wfResp?.relativePath || '.agents/workflows.json') + '</code> — ' +
      L('keine maschinengebundenen Session-IDs. Grüne Badges zeigen nur deine aktuell passenden lokalen Sessions.', 'no machine-bound session IDs. Green badges only preview matching local sessions.') +
    '</div>';

  if (!preserveFocus) {
    const st = wf.steps.find(s => s.id === selectedWfStepId);
    const stIdx = wf.steps.findIndex(s => s.id === selectedWfStepId);
    editor.innerHTML =
      '<div class="wf-form-card">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">' +
          '<strong style="font-size:13px;">' + L('Workflow-Einstellungen', 'Workflow settings') + '</strong>' +
          (wfDoc.workflows.length > 1 ? '<button class="sm err" onclick="deleteCurrentWorkflow()">' + L('Workflow löschen', 'Delete workflow') + '</button>' : '') +
        '</div>' +
        '<div class="wf-field"><label>' + L('Name', 'Name') + '</label><input type="text" value="' + esc(wf.name) + '" oninput="updateWfMeta(\\'name\\', this.value)"/></div>' +
        '<div class="wf-field"><label>' + L('Gilt für', 'Applies to') + '</label><input type="text" value="' + esc(wf.appliesTo || '') + '" oninput="updateWfMeta(\\'appliesTo\\', this.value)"/></div>' +
        '<div class="wf-field"><label>' + L('Beschreibung', 'Description') + '</label><textarea oninput="updateWfMeta(\\'description\\', this.value)">' + esc(wf.description || '') + '</textarea></div>' +
      '</div>' +
      (st ? '<div class="wf-form-card">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">' +
          '<strong style="font-size:13px;">' + L('Schritt ', 'Step ') + (stIdx + 1) + ': ' + esc(st.title) + '</strong>' +
          '<div style="display:flex;gap:4px;">' +
            '<button class="sm" ' + (stIdx <= 0 ? 'disabled' : '') + ' onclick="moveWfStep(-1)" title="' + esc(L('Nach oben', 'Move up')) + '">↑</button>' +
            '<button class="sm" ' + (stIdx >= wf.steps.length - 1 ? 'disabled' : '') + ' onclick="moveWfStep(1)" title="' + esc(L('Nach unten', 'Move down')) + '">↓</button>' +
            '<button class="sm err" ' + (wf.steps.length <= 1 ? 'disabled' : '') + ' onclick="deleteWfStep()">' + L('Entfernen', 'Remove') + '</button>' +
          '</div>' +
        '</div>' +
        '<div class="wf-field"><label>' + L('Schritt-Titel', 'Step title') + '</label><input type="text" value="' + esc(st.title) + '" oninput="updateWfStep(\\'title\\', this.value)"/></div>' +
        '<div class="wf-field-row">' +
          '<div class="wf-field"><label>' + L('Rolle', 'Role') + '</label><select onchange="updateWfStep(\\'role\\', this.value)">' +
            WF_ROLES.map(r => '<option value="' + r.id + '"' + (st.role === r.id ? ' selected' : '') + '>' + esc(L(r.de, r.en)) + '</option>').join('') +
          '</select></div>' +
          '<div class="wf-field"><label>' + L('Modus / Rechte', 'Access mode') + '</label><select onchange="updateWfStep(\\'access\\', this.value)">' +
            '<option value="read-write"' + (st.access === 'read-write' ? ' selected' : '') + '>read-write</option>' +
            '<option value="read-only"' + (st.access === 'read-only' ? ' selected' : '') + '>read-only</option>' +
            '<option value="human-gate"' + (st.access === 'human-gate' ? ' selected' : '') + '>human-gate</option>' +
          '</select></div>' +
        '</div>' +
        '<div class="wf-field-row">' +
          '<div class="wf-field"><label>' + L('Engine / Tool', 'Engine / tool') + '</label><select onchange="updateWfStep(\\'engine\\', this.value)">' +
            WF_ENGINES.map(e => '<option value="' + e.id + '"' + (st.engine === e.id ? ' selected' : '') + '>' + esc(L(e.de, e.en)) + '</option>').join('') +
          '</select></div>' +
          '<div class="wf-field"><label>' + L('Engine-Bindung', 'Engine policy') + '</label><select onchange="updateWfStep(\\'enginePolicy\\', this.value)"' + (st.engine === 'any' ? ' disabled' : '') + '>' +
            '<option value="preferred"' + (st.enginePolicy === 'preferred' ? ' selected' : '') + '>' + L('Bevorzugt (Fallback)', 'Preferred (fallback)') + '</option>' +
            '<option value="strict"' + (st.enginePolicy === 'strict' ? ' selected' : '') + '>' + L('Strikt (nur diese)', 'Strict (required)') + '</option>' +
          '</select></div>' +
        '</div>' +
        '<div class="wf-field"><label>' + L('Bei Return / Defekt zurück zu', 'On Return / defect jump to') + '</label><select onchange="updateWfStep(\\'onReturnStepId\\', this.value)">' +
          '<option value="">' + L('— Kein Rücksprung —', '— No return jump —') + '</option>' +
          wf.steps.filter(other => other.id !== st.id).map((other, oi) =>
            '<option value="' + esc(other.id) + '"' + (st.onReturnStepId === other.id ? ' selected' : '') + '>' + L('Zurück zu: ', 'Jump back to: ') + esc(other.title) + '</option>'
          ).join('') +
        '</select></div>' +
        (st.onReturnStepId ? '<div class="wf-field"><label>' + L('Pfeil-Beschriftung (Return)', 'Return arrow label') + '</label><input type="text" value="' + esc(st.onReturnLabel || '') + '" oninput="updateWfStep(\\'onReturnLabel\\', this.value)"/></div>' : '') +
        '<div class="wf-field"><label>' + L('Arbeitsregel / Übergabe-Vertrag', 'Step rule / handover contract') + '</label><textarea oninput="updateWfStep(\\'rule\\', this.value)">' + esc(st.rule || '') + '</textarea></div>' +
      '</div>' : '');
  }

  requestAnimationFrame(() => drawWorkflowReturnArrows());
}

window.addEventListener('resize', () => {
  if (activeTab === 'workflows' && wfDoc) drawWorkflowReturnArrows();
});

document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape') {
    if (document.getElementById('confirmModalBackdrop')?.classList.contains('open')) resolveConfirmDialog(false);
    else if (roundModalState.open) closeProposedRoundModal();
    else if (crRev.open) {
      if (crRev.activeCommentTarget) { crRev.activeCommentTarget = null; renderCrDiff(); }
      else closeCrReviewModal();
    }
    else if (document.getElementById('importModalBackdrop')?.classList.contains('open')) closeImportModal();
    else if (drawerCardId) closeDrawer();
  }
});

applyUiChrome();
setTab(activeTab, true);
void refreshActive(false);
void loadWorkflowsView(true);
connectLiveEvents();
setInterval(() => {
  if (!document.hidden) void refreshActive(true);
}, 30000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void refreshActive(true);
});
setInterval(() => {
  const hasRunningReview = (boardState?.cards || []).some(c =>
    c.reviewActivity?.phase === 'running' || c.reviewActivity?.leadReview?.active
  );
  if (workingQueue?.active || (workingQueue?.pending || []).length > 0 || dispatchedReturns.size > 0 || hasRunningReview) {
    renderWorkingQueue();
    if (state) renderCrsOnly();
    if (boardState && activeTab === 'board') renderBoard();
    if (drawerCardId && boardState) renderDrawer();
    if (crRev.open && crRev.overview) { renderCrHeader(); renderCrSummary(); }
  }
}, 2000);
</script>
</body>
</html>`

export function webStateDir(): string {
  const base = process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state')
  const dir = join(base, 'agents', 'console-web')
  mkdirSync(dir, { recursive: true })
  try { chmodSync(dir, 0o700) } catch {}
  return dir
}

export function webStatePathForRepo(repoRoot: string): string {
  const hash = createHash('sha256').update(repoRoot.toLowerCase()).digest('hex').slice(0, 12)
  return join(webStateDir(), `web-${hash}.json`)
}

export async function runWeb(opts: {
  cwd: string
  preferredSession?: string | null
  port: number
  openBrowser: boolean
  autoPort?: boolean
}): Promise<number> {
  let lastSnap: ConsoleSnapshot | null = null
  let lastSnapAt = 0
  let snapCacheGen = 0
  const SNAP_REUSE_TTL_MS = 10_000
  const invalidateBoardCache = () => {
    snapCacheGen++
    lastSnapAt = 0
    invalidateFullBoardCoalescing()
  }
  const reusableSnap = (forceFresh: boolean): ConsoleSnapshot | null => {
    if (forceFresh || !lastSnap?.full) return null
    return (Date.now() - lastSnapAt) < SNAP_REUSE_TTL_MS ? lastSnap : null
  }
  const repoRoot = await resolveRepoRoot(opts.cwd)
  const statePath = webStatePathForRepo(repoRoot)

  // SSE clients & debounced filesystem watchers for automatic live updates.
  const bootId = `${process.pid}-${Date.now()}`
  const sseClients = new Set<ReadableStreamDefaultController<Uint8Array>>()
  const encoder = new TextEncoder()
  const broadcast = (event: string, payload: Record<string, unknown>) => {
    const chunk = encoder.encode(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)
    for (const ctrl of [...sseClients]) {
      try {
        ctrl.enqueue(chunk)
      } catch {
        sseClients.delete(ctrl)
      }
    }
  }

  setWorkingQueueListener((q) => {
    broadcast('queue', q as unknown as Record<string, unknown>)
  })

  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let pendingReason = 'fs'
  const scheduleBroadcast = (reason: string) => {
    invalidateBoardCache()
    pendingReason = reason
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      broadcast('change', { reason: pendingReason, at: new Date().toISOString() })
    }, 650)
  }

  let watchers: FSWatcher[] = []
  const startWatchers = () => {
    for (const w of watchers) {
      try { w.close() } catch {}
    }
    watchers = []
    for (const watchPath of getWatchPaths(repoRoot)) {
      try {
        const w = watch(watchPath, { recursive: false }, () => scheduleBroadcast(watchPath))
        w.on('error', () => {})
        watchers.push(w)
      } catch {}
    }
    try {
      const conDir = consolidationRootDir()
      const cw = watch(conDir, { recursive: true }, () => scheduleBroadcast('consolidate'))
      cw.on('error', () => {})
      watchers.push(cw)
    } catch {}
    try {
      const scratchItemsDir = ensureScratchItemsRoot(repoRoot)
      const sw = watch(scratchItemsDir, { recursive: true }, () => scheduleBroadcast('scratch-items'))
      sw.on('error', () => {})
      watchers.push(sw)
    } catch {}
  }
  startWatchers()

  const heartbeat = setInterval(() => {
    const ping = encoder.encode(': ping\n\n')
    for (const ctrl of [...sseClients]) {
      try { ctrl.enqueue(ping) } catch { sseClients.delete(ctrl) }
    }
  }, 25_000)

  const fetchHandler = async (req: Request): Promise<Response> => {
      const url = new URL(req.url)
      if (req.method === 'GET' && url.pathname === '/api/health') {
        return Response.json({
          ok: true,
          pid: process.pid,
          port: server.port,
          repoRoot,
          url: `http://127.0.0.1:${server.port}`,
        })
      }
      if (req.method === 'GET' && url.pathname === '/') {
        return new Response(HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })
      }
      if (req.method === 'GET' && url.pathname === '/api/events') {
        let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controllerRef = controller
            sseClients.add(controller)
            controller.enqueue(encoder.encode(`event: ready\ndata: ${JSON.stringify({ at: new Date().toISOString(), bootId })}\n\n`))
            controller.enqueue(encoder.encode(`event: queue\ndata: ${JSON.stringify(getWorkingQueueSnapshot())}\n\n`))
          },
          cancel() {
            if (controllerRef) sseClients.delete(controllerRef)
          },
        })
        return new Response(stream, {
          headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            'Connection': 'keep-alive',
          },
        })
      }
      if (req.method === 'GET' && url.pathname === '/api/queue') {
        return Response.json(getWorkingQueueSnapshot())
      }
      if (req.method === 'GET' && url.pathname === '/api/state') {
        const sessionParam = url.searchParams.get('session') || opts.preferredSession || null
        const gen = snapCacheGen
        const snap = await fetchSnapshot({ cwd: opts.cwd, preferredSession: sessionParam })
        lastSnap = snap
        lastSnapAt = snapCacheGen === gen ? Date.now() : 0
        return Response.json(enrichSnapshot(snap))
      }
      if (req.method === 'GET' && url.pathname === '/api/board') {
        const cached = reusableSnap(url.searchParams.get('fresh') === '1')
        const selectedPulls = lastSnap?.board?.sessions?.find(s => s.session === lastSnap?.selectedSessionId)?.pulls ?? []
        const kanban = await fetchKanbanSnapshot({
          cwd: opts.cwd,
          consoleBoard: cached?.board ?? lastSnap?.board ?? null,
          fullBoard: cached?.full ?? null,
          regSessions: cached?.regSessions ?? null,
          isRoundRole: lastSnap?.isRoundRole ?? false,
          selectedSessionPulls: selectedPulls,
        })
        return Response.json(kanban)
      }
      if (req.method === 'GET' && url.pathname === '/api/decisions') {
        const cached = reusableSnap(url.searchParams.get('fresh') === '1')
        const decs = await fetchDecisionsSnapshot({
          cwd: opts.cwd,
          repoRoot,
          consoleBoard: cached?.board ?? lastSnap?.board ?? null,
          fullBoard: cached?.full ?? null,
          round: lastSnap?.round ?? null,
        })
        return Response.json(decs)
      }
      if (req.method === 'GET' && url.pathname === '/api/workflows') {
        const wfs = await loadWorkflows(repoRoot)
        return Response.json(wfs)
      }
      if (req.method === 'POST' && url.pathname === '/api/workflows') {
        try {
          const body = await req.json()
          const saved = await saveWorkflows(repoRoot, body)
          return Response.json(saved)
        } catch (err) {
          return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 })
        }
      }
      if (req.method === 'GET' && url.pathname === '/api/translate/status') {
        const leadTool = lastSnap?.role?.tool ?? null
        return Response.json(getTranslationStatus(leadTool))
      }
      if (req.method === 'POST' && url.pathname === '/api/translate') {
        const body = (await req.json().catch(() => ({}))) as { targetLang?: string; texts?: unknown; force?: boolean }
        const targetLang: TargetLang = body.targetLang === 'en' ? 'en' : 'de'
        const texts = Array.isArray(body.texts) ? body.texts.filter((t): t is string => typeof t === 'string') : []
        const leadTool = lastSnap?.role?.tool ?? null
        const res = await translateBatch({ targetLang, texts, preferredTool: leadTool, force: body.force === true })
        return Response.json(res)
      }
      if (req.method === 'GET' && url.pathname === '/api/source') {
        const relPath = url.searchParams.get('path') || ''
        const lineParam = url.searchParams.get('line')
        const endParam = url.searchParams.get('end')
        const startLine = lineParam ? Number(lineParam) : null
        const endLine = endParam ? Number(endParam) : null
        const snippet = readSourceSnippet(repoRoot, relPath, Number.isInteger(startLine) ? startLine : null, Number.isInteger(endLine) ? endLine : null)
        return Response.json(snippet, { status: snippet.ok ? 200 : 400 })
      }
      if (req.method === 'GET' && url.pathname.startsWith('/api/item/')) {
        const id = decodeURIComponent(url.pathname.slice('/api/item/'.length))
        const sessionParam = url.searchParams.get('session') || opts.preferredSession || null
        const detail = await fetchItemDetails(opts.cwd, id, sessionParam)
        return Response.json(detail)
      }
      if (req.method === 'POST' && url.pathname === '/api/send') {
        const body = (await req.json()) as { text?: string; session?: string | null; ptyPid?: number | null; submit?: boolean; paste?: boolean }
        const text = typeof body.text === 'string' ? body.text.trim() : ''
        if (!text) return Response.json({ ok: false, error: 'empty command' }, { status: 400 })

        // Resolve live PTY strictly for the requested target (never silently misroute to another session's PTY).
        const livePtys = discoverPtys()
        let pty = null as ReturnType<typeof discoverPtys>[number] | null

        if (typeof body.ptyPid === 'number' && Number.isInteger(body.ptyPid)) {
          pty = livePtys.find(p => p.pid === body.ptyPid || p.childPid === body.ptyPid) ?? null
          if (!pty) {
            return Response.json({ ok: false, mode: 'pty-error', error: `PTY PID ${body.ptyPid} is no longer running` }, { status: 410 })
          }
        } else {
          const sessionId = body.session ?? lastSnap?.selectedSessionId ?? opts.preferredSession ?? null
          if (sessionId) {
            const matched = lastSnap?.ptyBySession[sessionId] ?? null
            if (matched && livePtys.some(p => p.socket === matched.socket)) {
              pty = livePtys.find(p => p.socket === matched.socket) ?? null
            }
          } else if (lastSnap?.targetPty && livePtys.some(p => p.socket === lastSnap!.targetPty!.socket)) {
            pty = livePtys.find(p => p.socket === lastSnap!.targetPty!.socket) ?? null
          }
        }

        if (pty) {
          const sent = await sendToPty(pty.socket, text, body.submit !== false, body.paste === true)
          if (sent.ok) {
            const matchedSess = lastSnap?.board?.sessions.find(s => lastSnap?.ptyBySession[s.session]?.socket === pty!.socket) ?? null
            if (body.submit !== false) {
              const recorded = maybeRecordReviewDispatch(repoRoot, {
                text,
                prefix: lastSnap?.board?.prefix ?? null,
                tool: matchedSess?.tool || pty.tool || '',
                role: matchedSess?.role,
                pulls: matchedSess?.pulls,
                actor: matchedSess?.actor ?? null,
                pid: pty.pid,
              })
              if (recorded) {
                invalidateBoardCache()
                broadcast('change', { reason: recorded.kind, itemId: recorded.itemId, at: new Date().toISOString() })
              }
            }
            return Response.json({
              ok: true,
              mode: 'pty',
              pid: pty.pid,
              tool: pty.tool ?? null,
              name: pty.name ?? null,
              text,
            })
          }
          return Response.json({ ok: false, mode: 'pty-error', error: sent.error })
        }
        const copied = await copyToClipboard(text)
        return Response.json({ ok: copied.ok, mode: 'clipboard', text, error: copied.error })
      }
      if (req.method === 'GET' && url.pathname === '/api/review-report') {
        const id = (url.searchParams.get('id') || '').trim()
        if (!id || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) || id.includes('..')) {
          return Response.json({ ok: false, error: 'invalid item id' }, { status: 400 })
        }
        const reportPath = join(resolveItemScratchDir(repoRoot, id), 'codex-review.md')
        if (!existsSync(reportPath)) {
          return Response.json({ ok: false, error: 'Kein codex-review.md vorhanden.' }, { status: 404 })
        }
        const content = await Bun.file(reportPath).text()
        return Response.json({ ok: true, id, path: reportPath, content })
      }
      if (req.method === 'GET' && url.pathname === '/api/cr/review-view') {
        const id = url.searchParams.get('id') || ''
        const commit = url.searchParams.get('commit') || null
        if (!id) return Response.json({ ok: false, error: 'missing id' }, { status: 400 })
        const res = await fetchCrReviewOverview({
          cwd: opts.cwd,
          repoRoot,
          id,
          prefix: lastSnap?.board?.prefix ?? null,
          commit,
          targetBranch: lastSnap?.syncStatus?.targetBranch ?? 'main',
        })
        return Response.json(res, { status: res.ok ? 200 : 400 })
      }
      if (req.method === 'GET' && url.pathname === '/api/cr/file-diff') {
        const id = url.searchParams.get('id') || ''
        const filePath = url.searchParams.get('path') || ''
        const oldPath = url.searchParams.get('oldPath') || null
        const commit = url.searchParams.get('commit') || null
        const full = url.searchParams.get('full') === '1'
        if (!id || !filePath) return Response.json({ ok: false, error: 'missing id or path' }, { status: 400 })
        const res = await fetchCrFileDiff({
          cwd: opts.cwd,
          repoRoot,
          id,
          filePath,
          oldPath,
          commit,
          full,
          targetBranch: lastSnap?.syncStatus?.targetBranch ?? 'main',
        })
        return Response.json(res, { status: res.ok ? 200 : 400 })
      }
      if (req.method === 'POST' && url.pathname === '/api/cr/open') {
        const body = (await req.json()) as { id?: string; session?: string | null }
        if (!body.id) return Response.json({ ok: false, error: 'missing id' }, { status: 400 })
        const res = await openCrReview(opts.cwd, body.id, body.session ?? opts.preferredSession ?? null)
        if (res.ok) {
          invalidateBoardCache()
          if (res.path) await copyToClipboard(res.path)
        }
        return Response.json(res)
      }
      if (req.method === 'POST' && url.pathname === '/api/cr/refresh') {
        const body = (await req.json()) as { id?: string; session?: string | null }
        if (!body.id) return Response.json({ ok: false, error: 'missing id' }, { status: 400 })
        const { job, deduplicated } = enqueueRefreshCr(
          opts.cwd,
          body.id,
          body.session ?? opts.preferredSession ?? null,
          () => {
            invalidateBoardCache()
            broadcast('change', { reason: `refresh:${body.id}`, at: new Date().toISOString() })
          },
        )
        return Response.json({ ok: true, queued: true, deduplicated, job, queue: getWorkingQueueSnapshot() })
      }
      if (req.method === 'POST' && url.pathname === '/api/sync') {
        const body = (await req.json().catch(() => ({}))) as { session?: string | null }
        const res = await triggerBoardSync(opts.cwd, body.session ?? opts.preferredSession ?? null)
        invalidateBoardCache()
        broadcast('change', { reason: 'sync', at: new Date().toISOString() })
        return Response.json(res, { status: res.ok ? 200 : 400 })
      }
      if (req.method === 'POST' && url.pathname === '/api/assign') {
        const body = (await req.json()) as { id?: string; mode?: 'route' | 'send'; person?: string; session?: string | null }
        if (!body.id || !body.person || (body.mode !== 'route' && body.mode !== 'send')) {
          return Response.json({ ok: false, error: 'missing id, mode (route|send), or person' }, { status: 400 })
        }
        const res = await assignBoardItem(opts.cwd, body.mode, body.person, body.id, body.session ?? opts.preferredSession ?? null)
        if (res.ok) {
          invalidateBoardCache()
          broadcast('change', { reason: 'assign', at: new Date().toISOString() })
        }
        return Response.json(res, { status: res.ok ? 200 : 400 })
      }
      if (req.method === 'GET' && url.pathname === '/api/consolidate/export') {
        const scopeParam = url.searchParams.get('scope') === 'open_deferred' ? 'open_deferred' : 'open'
        const res = await exportBoardJsonl({
          cwd: opts.cwd,
          scope: scopeParam,
          person: lastSnap?.syncStatus?.person ?? null,
        })
        if (!res.ok) {
          return Response.json(res, { status: 500 })
        }
        return new Response(res.content ?? '', {
          headers: {
            'Content-Type': 'application/x-ndjson; charset=utf-8',
            'Content-Disposition': `attachment; filename="${res.filename}"`,
            'X-Export-Count': String(res.count ?? 0),
          },
        })
      }
      if (req.method === 'POST' && url.pathname === '/api/consolidate/switch-to-shared') {
        const body = (await req.json()) as { person?: string; remote?: string; confirm?: boolean }
        if (body.confirm !== true || !body.person) {
          return Response.json({ ok: false, error: 'Bestätigung (confirm: true) und Personenname erforderlich.' }, { status: 400 })
        }
        const res = await switchToSharedBoard({
          cwd: opts.cwd,
          repoRoot,
          person: body.person,
          remote: body.remote,
        })
        if (res.ok) {
          invalidateBoardCache()
          startWatchers()
          broadcast('change', { reason: 'switch-to-shared', at: new Date().toISOString() })
        }
        return Response.json(res, { status: res.ok ? 200 : 400 })
      }
      if (req.method === 'POST' && url.pathname === '/api/consolidate/preview') {
        const body = (await req.json()) as { person?: string; filename?: string; jsonlText?: string }
        if (!body.person || typeof body.jsonlText !== 'string') {
          return Response.json({ ok: false, error: 'missing person or jsonlText' }, { status: 400 })
        }
        const res = await previewConsolidation({
          cwd: opts.cwd,
          person: body.person,
          filename: body.filename || 'export.jsonl',
          jsonlText: body.jsonlText,
          prefix: lastSnap?.board?.prefix ?? null,
        })
        return Response.json(res, { status: res.ok ? 200 : 400 })
      }
      if (req.method === 'POST' && url.pathname === '/api/consolidate/stage') {
        const body = (await req.json()) as {
          person?: string
          filename?: string
          jsonlText?: string
          preview?: ConsolidatePreviewResult
          selectedIndices?: number[]
        }
        if (!body.person || typeof body.jsonlText !== 'string' || !body.preview) {
          return Response.json({ ok: false, error: 'missing person, jsonlText, or preview' }, { status: 400 })
        }
        const res = stageConsolidationForLead({
          person: body.person,
          filename: body.filename || 'export.jsonl',
          jsonlText: body.jsonlText,
          preview: body.preview,
          selectedIndices: body.selectedIndices,
        })
        if (res.ok) broadcast('change', { reason: 'consolidate', at: new Date().toISOString() })
        return Response.json(res, { status: res.ok ? 200 : 400 })
      }
      if (req.method === 'GET' && url.pathname === '/api/consolidate/runs') {
        const runs = listConsolidationRuns()
        const reqId = url.searchParams.get('runId') || runs[0]?.runId || ''
        const activeRun = reqId ? readConsolidationRun(reqId) : null
        return Response.json({ ok: true, runs, activeRun })
      }
      if (req.method === 'POST' && url.pathname === '/api/consolidate/decision') {
        const body = (await req.json()) as {
          runId?: string
          sourceIds?: string[]
          userAction?: ConsolidationAction
          targetQueue?: string
          userNote?: string | null
        }
        if (!body.runId || !Array.isArray(body.sourceIds) || body.sourceIds.length === 0) {
          return Response.json({ ok: false, error: 'missing runId or sourceIds' }, { status: 400 })
        }
        const res = updateConsolidationDecisions({
          runId: body.runId,
          sourceIds: body.sourceIds,
          userAction: body.userAction,
          targetQueue: body.targetQueue,
          userNote: body.userNote,
        })
        if (res.ok) broadcast('change', { reason: 'consolidate', at: new Date().toISOString() })
        return Response.json(res, { status: res.ok ? 200 : 400 })
      }
      if (req.method === 'POST' && url.pathname === '/api/consolidate/approve') {
        const body = (await req.json()) as { runId?: string; confirm?: boolean; note?: string }
        if (!body.runId || body.confirm !== true) {
          return Response.json({ ok: false, error: 'runId und confirm: true erforderlich' }, { status: 400 })
        }
        const res = approveConsolidationRun({
          runId: body.runId,
          approvedBy: lastSnap?.syncStatus?.person || 'user',
          note: body.note,
        })
        if (!res.ok) return Response.json(res, { status: 400 })
        broadcast('change', { reason: 'consolidate', at: new Date().toISOString() })
        let ptySent = false
        if (res.applyPrompt) {
          const livePtys = discoverPtys()
          const target = lastSnap?.targetPty && livePtys.find(p => p.socket === lastSnap!.targetPty!.socket)
          if (target) {
            const sent = await sendToPty(target.socket, res.applyPrompt, true, false)
            ptySent = sent.ok
          }
        }
        return Response.json({ ...res, ptySent })
      }
      return new Response('Not found', { status: 404 })
  }

  let server: ReturnType<typeof Bun.serve> | null = null
  const maxAttempts = opts.autoPort === false ? 1 : 20
  let lastBindError: unknown = null
  for (let offset = 0; offset < maxAttempts; offset++) {
    const candidatePort = opts.port + offset
    try {
      server = Bun.serve({
        hostname: '127.0.0.1',
        port: candidatePort,
        idleTimeout: 120,
        maxRequestBodySize: 64 * 1024 * 1024,
        fetch: fetchHandler,
      })
      break
    } catch (err) {
      lastBindError = err
    }
  }
  if (!server) {
    throw lastBindError instanceof Error ? lastBindError : new Error(`Could not bind port ${opts.port}`)
  }

  const url = `http://127.0.0.1:${server.port}`
  try {
    writeFileSync(statePath, JSON.stringify({
      pid: process.pid,
      port: server.port,
      url,
      repoRoot,
      startedAt: new Date().toISOString(),
    }, null, 2) + '\n', 'utf8')
    chmodSync(statePath, 0o600)
  } catch {}

  console.log(`Agents Console Web running at ${url} (cwd: ${opts.cwd})`)
  console.log('Press Ctrl+C to stop.')

  if (opts.openBrowser) {
    try {
      const opener = process.platform === 'darwin' ? 'open' : 'xdg-open'
      Bun.spawn([opener, url], { stdout: 'ignore', stderr: 'ignore' })
    } catch {}
  }

  return new Promise<number>(resolveExit => {
    const stop = () => {
      clearInterval(heartbeat)
      if (debounceTimer) clearTimeout(debounceTimer)
      for (const w of watchers) {
        try { w.close() } catch {}
      }
      for (const ctrl of sseClients) {
        try { ctrl.close() } catch {}
      }
      sseClients.clear()
      try { if (existsSync(statePath)) unlinkSync(statePath) } catch {}
      server!.stop()
      resolveExit(0)
    }
    process.on('SIGINT', stop)
    process.on('SIGTERM', stop)
  })
}
