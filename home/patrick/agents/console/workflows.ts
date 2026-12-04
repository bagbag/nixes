import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export type WorkflowRole =
  | 'lead'
  | 'implementer'
  | 'reviewer'
  | 'verifier'
  | 'planner'
  | 'human'

export type WorkflowEngine = 'any' | 'agy' | 'codex' | 'claude'
export type WorkflowEnginePolicy = 'preferred' | 'strict'
export type WorkflowAccessMode = 'read-write' | 'read-only' | 'human-gate'

export type WorkflowStep = {
  id: string
  title: string
  role: WorkflowRole
  engine: WorkflowEngine
  enginePolicy: WorkflowEnginePolicy
  access: WorkflowAccessMode
  rule: string
  onReturnStepId: string | null
  onReturnLabel: string | null
}

export type WorkflowDefinition = {
  id: string
  name: string
  description: string
  appliesTo: string
  updatedAt: string
  steps: WorkflowStep[]
}

export type WorkflowsDocument = {
  schemaVersion: 1
  updatedAt: string
  workflows: WorkflowDefinition[]
}

export type WorkflowsResponse = {
  path: string
  relativePath: string
  exists: boolean
  doc: WorkflowsDocument
  error: string | null
}

const VALID_ROLES = new Set<WorkflowRole>(['lead', 'implementer', 'reviewer', 'verifier', 'planner', 'human'])
const VALID_ENGINES = new Set<WorkflowEngine>(['any', 'agy', 'codex', 'claude'])
const VALID_POLICIES = new Set<WorkflowEnginePolicy>(['preferred', 'strict'])
const VALID_ACCESS = new Set<WorkflowAccessMode>(['read-write', 'read-only', 'human-gate'])

export const WORKFLOWS_REL_PATH = '.agents/workflows.json'

export function workflowsFilePath(cwd: string): string {
  return join(cwd, WORKFLOWS_REL_PATH)
}

export function defaultWorkflowsDocument(): WorkflowsDocument {
  const now = new Date().toISOString()
  return {
    schemaVersion: 1,
    updatedAt: now,
    workflows: [
      {
        id: 'cr-review-standard',
        name: 'CR-Review (Standard)',
        description: 'Verbindlicher 4-Schritte-Prüfablauf für Change Requests: Implementierung, unabhängiges read-only Review, Lead-Gegenprüfung und menschliche Abnahme.',
        appliesTo: 'Change Requests (Standard)',
        updatedAt: now,
        steps: [
          {
            id: 'impl',
            title: 'Implementierung',
            role: 'implementer',
            engine: 'any',
            enginePolicy: 'preferred',
            access: 'read-write',
            rule: 'CR auf Branch cr/<id> umsetzen, relevante Tests und Pre-Commit-Gate ausführen und per `agents board handover` zur Prüfung übergeben.',
            onReturnStepId: null,
            onReturnLabel: null,
          },
          {
            id: 'codex-review',
            title: 'Unabhängiges Review',
            role: 'reviewer',
            engine: 'codex',
            enginePolicy: 'preferred',
            access: 'read-only',
            rule: 'Diff, Randfälle und Cleanliness unabhängig & adversarial prüfen; Befunde mit Datei:Zeile berichten. Kein direkter `board return` oder `handover`.',
            onReturnStepId: null,
            onReturnLabel: null,
          },
          {
            id: 'lead-verify',
            title: 'Lead-Gegenprüfung & Entscheidung',
            role: 'lead',
            engine: 'agy',
            enginePolicy: 'preferred',
            access: 'read-write',
            rule: 'Jeden Review-Befund am aktuellen Quellcode prüfen (bestätigt / Fehlalarm / nicht-blockierend), entscheidenden Test selbst reproduzieren und allein `handover` (Pass) oder `return` ausführen.',
            onReturnStepId: 'impl',
            onReturnLabel: 'Bestätigter Defekt → Return',
          },
          {
            id: 'human-accept',
            title: 'Abnahme & Landen',
            role: 'human',
            engine: 'any',
            enginePolicy: 'preferred',
            access: 'human-gate',
            rule: 'Menschliche Abnahme (`Accept` / `cr land` auf `main`); Push bleibt beim Nutzer.',
            onReturnStepId: 'impl',
            onReturnLabel: 'Änderungswunsch',
          },
        ],
      },
      {
        id: 'planning-architecture',
        name: 'Planung & Architektur',
        description: 'Doppelt geprüfter Planungs- und Entscheidungsablauf für komplexe Features, Refactorings oder Board-Konsolidierungen.',
        appliesTo: 'Planung, Architektur & Audits',
        updatedAt: now,
        steps: [
          {
            id: 'goal-draft',
            title: 'Ist-Stand & Erstentwurf',
            role: 'lead',
            engine: 'agy',
            enginePolicy: 'preferred',
            access: 'read-write',
            rule: 'Ist-Stand am aktuellen Code verifizieren, Optionen und Architektur-Entwurf ausarbeiten und offene Entscheidungen klar isolieren.',
            onReturnStepId: null,
            onReturnLabel: null,
          },
          {
            id: 'second-opinion',
            title: 'Unabhängige Gegenprüfung',
            role: 'reviewer',
            engine: 'codex',
            enginePolicy: 'preferred',
            access: 'read-only',
            rule: 'Entwurf unabhängig auf Risiken, Lücken, Kollisionen und Über-Engineering prüfen; konkrete Befunde mit Quellen zurückmelden.',
            onReturnStepId: null,
            onReturnLabel: null,
          },
          {
            id: 'consolidate',
            title: 'Konsolidierung & Vorlage',
            role: 'lead',
            engine: 'agy',
            enginePolicy: 'preferred',
            access: 'read-write',
            rule: 'Alle Gegenprüfungs-Punkte am Code verifizieren, bereinigten Plan konsolidieren und Entscheidungsoptionen mit klarer Empfehlung vorlegen.',
            onReturnStepId: 'goal-draft',
            onReturnLabel: 'Prämisse korrigieren',
          },
          {
            id: 'human-go',
            title: 'Nutzer-Freigabe (Go)',
            role: 'human',
            engine: 'any',
            enginePolicy: 'preferred',
            access: 'human-gate',
            rule: 'Der Nutzer entscheidet über offene Punkte und erteilt das Go; erst danach starten Board-Änderungen oder Implementierung.',
            onReturnStepId: 'goal-draft',
            onReturnLabel: 'Nachschärfen',
          },
        ],
      },
      {
        id: 'quick-fix-docs',
        name: 'Schnellpfad (Doku / Trivial)',
        description: 'Schlanker Ablauf für kleine, umkehrbare Änderungen wie Doku-Korrekturen, Typos oder eindeutige Kleinst-Fixes.',
        appliesTo: 'Doku, Typos & triviale Fixes',
        updatedAt: now,
        steps: [
          {
            id: 'impl-quick',
            title: 'Umsetzung & Checks',
            role: 'implementer',
            engine: 'any',
            enginePolicy: 'preferred',
            access: 'read-write',
            rule: 'Begrenzte, umkehrbare Änderung umsetzen und passende Prüfungen (Tests, Linter, Gate) ausführen.',
            onReturnStepId: null,
            onReturnLabel: null,
          },
          {
            id: 'lead-check',
            title: 'Lead-Direktprüfung',
            role: 'lead',
            engine: 'agy',
            enginePolicy: 'preferred',
            access: 'read-write',
            rule: 'Diff und Prüfergebnisse direkt verifizieren und per `handover` freigeben oder mit konkretem Befund zurückgeben.',
            onReturnStepId: 'impl-quick',
            onReturnLabel: 'Nachbesserung',
          },
          {
            id: 'human-accept-quick',
            title: 'Abnahme',
            role: 'human',
            engine: 'any',
            enginePolicy: 'preferred',
            access: 'human-gate',
            rule: 'Kurze Abnahme und Landung auf `main`.',
            onReturnStepId: null,
            onReturnLabel: null,
          },
        ],
      },
    ],
  }
}

function slugId(raw: string, fallback: string): string {
  const s = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return s || fallback
}

export function validateAndNormalizeWorkflowsDoc(input: unknown): WorkflowsDocument {
  if (!input || typeof input !== 'object') {
    throw new Error('Workflows payload must be an object')
  }
  const raw = input as Record<string, unknown>
  const rawList = Array.isArray(raw.workflows) ? raw.workflows : null
  if (!rawList || rawList.length === 0) {
    throw new Error('Mindestens ein Workflow ist erforderlich.')
  }

  const now = new Date().toISOString()
  const usedWfIds = new Set<string>()
  const workflows: WorkflowDefinition[] = []

  for (let wi = 0; wi < rawList.length; wi++) {
    const wfRaw = rawList[wi] as Record<string, unknown> | null
    if (!wfRaw || typeof wfRaw !== 'object') throw new Error(`Workflow #${wi + 1} ist ungültig.`)

    let wfId = slugId(String(wfRaw.id ?? wfRaw.name ?? ''), `workflow-${wi + 1}`)
    while (usedWfIds.has(wfId)) wfId = `${wfId}-${wi + 1}`
    usedWfIds.add(wfId)

    const name = String(wfRaw.name ?? '').trim() || `Workflow ${wi + 1}`
    const description = String(wfRaw.description ?? '').trim()
    const appliesTo = String(wfRaw.appliesTo ?? '').trim()
    const rawSteps = Array.isArray(wfRaw.steps) ? wfRaw.steps : []
    if (rawSteps.length === 0) {
      throw new Error(`Workflow "${name}" braucht mindestens einen Schritt.`)
    }

    const usedStepIds = new Set<string>()
    const tempSteps: WorkflowStep[] = []
    for (let si = 0; si < rawSteps.length; si++) {
      const sRaw = rawSteps[si] as Record<string, unknown> | null
      if (!sRaw || typeof sRaw !== 'object') throw new Error(`Schritt #${si + 1} in "${name}" ist ungültig.`)

      let stepId = slugId(String(sRaw.id ?? sRaw.title ?? ''), `step-${si + 1}`)
      while (usedStepIds.has(stepId)) stepId = `${stepId}-${si + 1}`
      usedStepIds.add(stepId)

      const role = String(sRaw.role ?? 'implementer') as WorkflowRole
      const engine = String(sRaw.engine ?? 'any') as WorkflowEngine
      const enginePolicy = String(sRaw.enginePolicy ?? 'preferred') as WorkflowEnginePolicy
      const access = String(sRaw.access ?? (role === 'human' ? 'human-gate' : 'read-write')) as WorkflowAccessMode

      if (!VALID_ROLES.has(role)) throw new Error(`Ungültige Rolle "${role}" in "${name}".`)
      if (!VALID_ENGINES.has(engine)) throw new Error(`Ungültige Engine "${engine}" in "${name}".`)
      if (!VALID_POLICIES.has(enginePolicy)) throw new Error(`Ungültige Engine-Policy "${enginePolicy}" in "${name}".`)
      if (!VALID_ACCESS.has(access)) throw new Error(`Ungültiger Modus "${access}" in "${name}".`)

      const rawReturnTarget = typeof sRaw.onReturnStepId === 'string' && sRaw.onReturnStepId.trim()
        ? slugId(sRaw.onReturnStepId.trim(), '')
        : null
      tempSteps.push({
        id: stepId,
        title: String(sRaw.title ?? '').trim() || `Schritt ${si + 1}`,
        role,
        engine,
        enginePolicy,
        access,
        rule: String(sRaw.rule ?? '').trim(),
        onReturnStepId: rawReturnTarget || null,
        onReturnLabel: typeof sRaw.onReturnLabel === 'string' && sRaw.onReturnLabel.trim() ? sRaw.onReturnLabel.trim() : null,
      })
    }

    // Ensure return targets reference an existing step (and never self-loop).
    for (const st of tempSteps) {
      if (st.onReturnStepId && (!usedStepIds.has(st.onReturnStepId) || st.onReturnStepId === st.id)) {
        st.onReturnStepId = null
        st.onReturnLabel = null
      }
    }

    workflows.push({
      id: wfId,
      name,
      description,
      appliesTo,
      updatedAt: now,
      steps: tempSteps,
    })
  }

  return {
    schemaVersion: 1,
    updatedAt: now,
    workflows,
  }
}

export async function loadWorkflows(cwd: string): Promise<WorkflowsResponse> {
  const filePath = workflowsFilePath(cwd)
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed = JSON.parse(raw)
    const doc = validateAndNormalizeWorkflowsDoc(parsed)
    return {
      path: filePath,
      relativePath: WORKFLOWS_REL_PATH,
      exists: true,
      doc,
      error: null,
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ENOENT') {
      return {
        path: filePath,
        relativePath: WORKFLOWS_REL_PATH,
        exists: false,
        doc: defaultWorkflowsDocument(),
        error: null,
      }
    }
    return {
      path: filePath,
      relativePath: WORKFLOWS_REL_PATH,
      exists: true,
      doc: defaultWorkflowsDocument(),
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

let saveSeq = 0

export async function saveWorkflows(cwd: string, payload: unknown): Promise<WorkflowsResponse> {
  const doc = validateAndNormalizeWorkflowsDoc(payload)
  const filePath = workflowsFilePath(cwd)
  await mkdir(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${++saveSeq}`
  try {
    await writeFile(tmpPath, `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
    await rename(tmpPath, filePath)
  } catch (err) {
    await unlink(tmpPath).catch(() => {})
    throw err
  }
  return {
    path: filePath,
    relativePath: WORKFLOWS_REL_PATH,
    exists: true,
    doc,
    error: null,
  }
}
