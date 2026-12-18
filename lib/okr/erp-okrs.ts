/**
 * What the OKR page of Zare (erp.eldix.et) shows one person. Used only by app/api/integrations/erp.
 *
 * Visibility is the app's own (lib/okr/visibility-scope.ts) with `erpObjectiveWhere` below. Two things are stricter here: an item the person would see
 * redacted is left out, and other people's individual OKRs appear only when there is a reason (team, shared work, linked).
 * `team` comes from the ERP's org chart, because manager links are not kept in this app. It only decides under which
 * heading an OKR appears; it never makes a private one visible.
 */
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { resolveDefaultTimeframe } from '@/lib/okr/active-timeframe'
import { isTimeframeEnded } from '@/lib/okr/period-close'
import { summarizeCheckInsDue } from '@/lib/okr/dashboard-home'
import { canEditKeyResultInMemory, canWorkOnKeyResult, type OkrEditViewer } from '@/lib/okr/edit-scope'
import {
  buildObjectiveVisibilityWhere, canViewKeyResultInMemory, canViewObjectiveInMemory, loadViewerContext,
  type Viewer, type ViewerContext,
} from '@/lib/okr/visibility-scope'
import { canReadTodo, canWriteTodo } from '@/lib/todos/access'

const PERSON = { select: { id: true, name: true, email: true } } as const
const KR = {
  id: true, title: true, ownerId: true, isPrivate: true, startValue: true, currentValue: true, targetValue: true,
  unit: true, progress: true, confidence: true, closureStatus: true, isLocked: true, checkInCadence: true,
  createdAt: true, direction: true, owner: PERSON,
} as const
const OBJECTIVE = {
  id: true, title: true, level: true, ownerId: true, isPrivate: true, departmentId: true, parentObjectiveId: true,
  progress: true, goalStatus: true, closureStatus: true, isLocked: true, owner: PERSON,
  timeframe: { select: { id: true, name: true, startDate: true, endDate: true } },
  contributors: { select: { userId: true } },
  keyResults: { where: { status: 'ACTIVE' }, select: KR, orderBy: { createdAt: 'asc' } },
} as const
const TODO = {
  id: true, title: true, status: true, kind: true, dueDate: true, sprintId: true, keyResultId: true, objectiveId: true,
  assigneeId: true, assignee: PERSON,
} as const
const WORK_KINDS = ['INITIATIVE', 'MILESTONE', 'TASK', 'DEPENDENCY']

/**
 * Which objectives the person gets in the ERP (owner's decision, 2026-12-18). Executives and administrators: all. Everybody
 * else: what the app's own rule gives them, but company objectives only with a reason, and whatever concerns them directly:
 * they own or contribute to it, are responsible for a key result or a piece of work in it, or it is directly above or
 * below an objective of theirs. Private ones stay redacted or left out as before.
 */
export function erpObjectiveWhere(ctx: ViewerContext): Prisma.ObjectiveWhereInput {
  if (ctx.seesAll) return buildObjectiveVisibilityWhere(ctx)
  const me = ctx.userId
  const work = { kind: { in: WORK_KINDS }, archivedAt: null, status: { not: 'CANCELLED' }, OR: [{ assigneeId: me }, { members: { some: { userId: me } } }] }
  return {
    OR: [
      { AND: [buildObjectiveVisibilityWhere(ctx), { level: { not: 'COMPANY' } }] },
      { ownerId: me },
      { contributors: { some: { userId: me } } },
      { keyResults: { some: { status: 'ACTIVE', OR: [{ ownerId: me }, { todos: { some: work } }] } } },
      { todos: { some: work } },
      { childObjectives: { some: { ownerId: me, status: 'ACTIVE' } } },
      { parentObjective: { ownerId: me, status: 'ACTIVE' } },
    ],
  }
}

const mayOpen = async (ctx: ViewerContext, id: string) =>
  (await prisma.objective.count({ where: { AND: [erpObjectiveWhere(ctx), { id, status: 'ACTIVE' }] } })) > 0

/** For comments on an objective: the same rule as for opening it. */
export async function canOpenErpObjective(viewer: Viewer, id: string) {
  return mayOpen(await loadViewerContext(viewer), id)
}

async function loadObjectives(ctx: ViewerContext, timeframeId: string) {
  return prisma.objective.findMany({
    where: { AND: [erpObjectiveWhere(ctx), { timeframeId, status: 'ACTIVE' }] },
    select: OBJECTIVE, orderBy: [{ level: 'asc' }, { createdAt: 'asc' }], take: 500,
  })
}
type ObjectiveRow = Awaited<ReturnType<typeof loadObjectives>>[number]
type KrRow = ObjectiveRow['keyResults'][number]

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null)
// The e-mail goes to the ERP server only, which uses it to recognise the person's own team and does not pass it on.
const person = (p: { id: string; name: string; email: string } | null) => (p ? { id: p.id, name: p.name, email: p.email.toLowerCase() } : null)
const ended = (t: { endDate: Date } | null | undefined) => !!t && isTimeframeEnded(t.endDate)

function editor(ctx: ViewerContext): OkrEditViewer {
  return { id: ctx.userId, role: ctx.role, departmentIds: ctx.departmentIds, directReportIds: ctx.directReportIds }
}

function krDto(ctx: ViewerContext, kr: KrRow, o: ObjectiveRow, last: Map<string, Date | null>) {
  const canEdit = canEditKeyResultInMemory(editor(ctx), kr, o)
  return {
    id: kr.id, title: kr.title, owner: person(kr.owner), mine: kr.ownerId === ctx.userId,
    start: kr.startValue, value: kr.currentValue, target: kr.targetValue, unit: kr.unit,
    progress: Math.round(kr.progress), status: kr.closureStatus === 'CLOSED' ? 'CLOSED' : kr.confidence,
    lastCheckIn: iso(last.get(kr.id) ?? null),
    canWork: canWorkOnKeyResult({
      canEdit, redacted: false, closureStatus: kr.closureStatus, krLocked: kr.isLocked, objectiveLocked: o.isLocked,
      timeframeEnded: ended(o.timeframe),
    }),
  }
}

function objectiveDto(ctx: ViewerContext, o: ObjectiveRow, krs: KrRow[], last: Map<string, Date | null>) {
  const hidden = canViewObjectiveInMemory(ctx, o).isRedacted
  return {
    id: hidden ? null : o.id, title: hidden ? null : o.title, level: o.level, owner: person(o.owner),
    mine: o.ownerId === ctx.userId, progress: Math.round(o.progress),
    status: o.closureStatus === 'CLOSED' ? 'CLOSED' : o.goalStatus, keyResults: krs.map((k) => krDto(ctx, k, o, last)),
  }
}

function visibleKrs(ctx: ViewerContext, o: ObjectiveRow) {
  const verdict = canViewObjectiveInMemory(ctx, o)
  return o.keyResults.filter((k) => !canViewKeyResultInMemory(ctx, k, verdict).isRedacted)
}

async function lastCheckIns(ids: string[]) {
  if (!ids.length) return new Map<string, Date | null>()
  const rows = await prisma.keyResultCheckIn.groupBy({
    by: ['keyResultId'], where: { keyResultId: { in: ids } }, _max: { createdAt: true },
  })
  return new Map(rows.map((r) => [r.keyResultId, r._max.createdAt ?? null]))
}

export async function loadErpOkrs(viewer: Viewer, opts: { timeframeId?: string; team?: string[] }, now = new Date()) {
  const timeframes = await prisma.timeframe.findMany({
    where: { startDate: { lte: new Date(now.getTime() + 92 * 864e5) }, objectives: { some: { status: 'ACTIVE' } } },
    orderBy: [{ startDate: 'desc' }, { name: 'asc' }], take: 12,
    select: { id: true, name: true, startDate: true, endDate: true },
  })
  const chosen = timeframes.find((t) => t.id === opts.timeframeId) ?? (await resolveDefaultTimeframe())
  const base = {
    timeframes: timeframes.map((t) => ({ id: t.id, name: t.name })),
    timeframe: chosen && { id: chosen.id, name: chosen.name, ended: isTimeframeEnded(chosen.endDate) },
  }
  if (!chosen) return { ...base, due: [], mine: [], work: [], others: [] }

  const ctx = await loadViewerContext(viewer)
  const rows = await loadObjectives(ctx, chosen.id)
  const last = await lastCheckIns(rows.flatMap((o) => o.keyResults.map((k) => k.id)))
  const me = viewer.id

  const mine = rows
    .filter((o) => o.ownerId === me || o.keyResults.some((k) => k.ownerId === me))
    .map((o) => objectiveDto(ctx, o, o.ownerId === me ? visibleKrs(ctx, o) : o.keyResults.filter((k) => k.ownerId === me), last))
    .sort((a, b) => Number(b.mine) - Number(a.mine))

  // Late, or due by tomorrow; for the chosen period only.
  const own = base.timeframe?.ended ? [] : rows.flatMap((o) =>
    o.keyResults.filter((k) => k.ownerId === me && k.closureStatus === 'OPEN' && !k.isLocked && !o.isLocked).map((k) => ({ k, o })))
  const due = summarizeCheckInsDue(
    own.map(({ k }) => ({ id: k.id, checkInCadence: k.checkInCadence, createdAt: k.createdAt, lastCheckInAt: last.get(k.id) ?? null })),
    now,
    1, // with the app's own seven days, a weekly key result would be due again right after its check-in
  ).items.map(({ id, state }) => ({ id, state }))

  // My work, also under other people's key results; titles of parents the person sees redacted are left out.
  const byKr = new Map(rows.flatMap((o) => o.keyResults.map((k) => [k.id, { k, o }] as const)))
  const byObjective = new Map(rows.map((o) => [o.id, o]))
  const cards = await prisma.todo.findMany({
    where: {
      kind: { in: WORK_KINDS }, archivedAt: null, recurrenceParentId: null, status: { notIn: ['CANCELLED', 'COMPLETED'] },
      AND: [
        { OR: [{ assigneeId: me }, { members: { some: { userId: me } } }] },
        { OR: [{ keyResultId: { in: Array.from(byKr.keys()) } }, { keyResultId: null, objectiveId: { in: Array.from(byObjective.keys()) } }] },
      ],
    },
    select: TODO, orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }], take: 100,
  })
  const workIn = new Set<string>()
  const work = cards.map((c) => {
    const parent = c.keyResultId ? byKr.get(c.keyResultId) : null
    const o = parent?.o ?? byObjective.get(c.objectiveId ?? '')
    if (o) workIn.add(o.id)
    const open = parent && !canViewKeyResultInMemory(ctx, parent.k, canViewObjectiveInMemory(ctx, parent.o)).isRedacted
    return {
      id: c.id, title: c.title, status: c.status, kind: c.kind, due: iso(c.dueDate),
      keyResultId: open ? c.keyResultId : null, under: open ? parent.k.title : null,
    }
  })

  const team = new Set((opts.team ?? []).map((e) => e.toLowerCase()))
  const inTeam = (p: { email: string } | null) => !!p && team.has(p.email.toLowerCase())
  const mineIds = new Set(rows.filter((o) => o.ownerId === me).map((o) => o.id))
  const above = new Set(rows.filter((o) => mineIds.has(o.id)).map((o) => o.parentObjectiveId).filter(Boolean))
  const groupOf = (o: ObjectiveRow) => {
    if (inTeam(o.owner) || visibleKrs(ctx, o).some((k) => inTeam(k.owner))) return 'team'
    if (o.contributors.some((c) => c.userId === me) || o.keyResults.some((k) => k.ownerId === me) || workIn.has(o.id)) return 'contribute'
    if (above.has(o.id) || (o.parentObjectiveId && mineIds.has(o.parentObjectiveId))) return 'linked'
    if (o.level === 'COMPANY') return 'company'
    if (o.level === 'DEPARTMENT') return 'company'
    return null
  }
  const others = rows
    .filter((o) => o.ownerId !== me && !canViewObjectiveInMemory(ctx, o).isRedacted)
    .flatMap((o) => {
      const group = groupOf(o)
      return group ? [{ group, ...objectiveDto(ctx, o, visibleKrs(ctx, o), last) }] : []
    })

  return { ...base, due, mine, work, others }
}

async function comments(where: { keyResultId: string } | { objectiveId: string }) {
  const rows = await prisma.comment.findMany({
    where, orderBy: { createdAt: 'desc' }, take: 30,
    select: { id: true, content: true, createdAt: true, author: { select: { name: true } } },
  })
  return rows.reverse().map((c) => ({ id: c.id, text: c.content, at: iso(c.createdAt), by: c.author.name }))
}

/** One key result in full, or null when the person may not read it (the same answer as "does not exist"). */
export async function loadErpKeyResult(viewer: Viewer, id: string) {
  const row = await prisma.keyResult.findUnique({
    where: { id },
    select: {
      ...KR, status: true, description: true, measuredBy: true, targetText: true, objectiveId: true,
      objective: { select: { ...OBJECTIVE, status: true, keyResults: false } },
      checkpoints: { orderBy: { dueDate: 'asc' }, select: { label: true, dueDate: true, status: true, targetText: true } },
    },
  })
  if (!row || row.status !== 'ACTIVE' || row.objective.status !== 'ACTIVE') return null
  const ctx = await loadViewerContext(viewer)
  const o = { ...row.objective, keyResults: [] } as unknown as ObjectiveRow
  const objectiveVerdict = canViewObjectiveInMemory(ctx, o)
  if (canViewKeyResultInMemory(ctx, row, objectiveVerdict).isRedacted || !(await mayOpen(ctx, row.objectiveId))) return null

  const [checkIns, cards, talk] = await Promise.all([
    prisma.keyResultCheckIn.findMany({
      where: { keyResultId: id }, orderBy: [{ asOfDate: 'desc' }, { createdAt: 'desc' }], take: 60,
      select: { asOfDate: true, value: true, confidence: true, analysis: true, createdAt: true, createdBy: { select: { name: true } } },
    }),
    prisma.todo.findMany({
      where: { keyResultId: id, kind: { in: WORK_KINDS }, archivedAt: null, recurrenceParentId: null, status: { not: 'CANCELLED' } },
      select: TODO, orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }], take: 60,
    }),
    comments({ keyResultId: id }),
  ])
  const readable = await Promise.all(cards.map(async (c) => ((await canReadTodo(viewer, c.id))
    ? { id: c.id, title: c.title, status: c.status, kind: c.kind, due: iso(c.dueDate), who: person(c.assignee), canMove: await canWriteTodo(viewer, c.id) }
    : null)))
  const last = new Map([[id, checkIns.reduce<Date | null>((m, c) => (!m || c.createdAt > m ? c.createdAt : m), null)]])
  return {
    ...krDto(ctx, row, o, last),
    description: row.description, measuredBy: row.measuredBy, targetText: row.targetText,
    objective: objectiveVerdict.isRedacted ? null : { id: o.id, title: o.title, owner: person(o.owner) },
    checkpoints: row.checkpoints.map((c) => ({ label: c.label, due: iso(c.dueDate), status: c.status, text: c.targetText })),
    checkIns: checkIns.map((c) => ({ at: iso(c.asOfDate), value: c.value, status: c.confidence, note: c.analysis, by: c.createdBy?.name ?? '' })),
    work: readable.filter((c): c is NonNullable<typeof c> => c !== null),
    comments: talk,
  }
}

/** One objective in full, or null when the person may not read it. */
export async function loadErpObjective(viewer: Viewer, id: string) {
  const row = await prisma.objective.findUnique({
    where: { id },
    select: {
      ...OBJECTIVE, status: true, description: true,
      parentObjective: { select: OBJECTIVE },
      childObjectives: { where: { status: 'ACTIVE' }, select: OBJECTIVE, orderBy: { createdAt: 'asc' } },
    },
  })
  if (!row || row.status !== 'ACTIVE') return null
  const ctx = await loadViewerContext(viewer)
  if (canViewObjectiveInMemory(ctx, row).isRedacted || !(await mayOpen(ctx, id))) return null
  const near = await prisma.objective.findMany({
    where: { AND: [erpObjectiveWhere(ctx), { id: { in: [row.parentObjectiveId, ...row.childObjectives.map((c) => c.id)].filter((x): x is string => !!x) } }] },
    select: { id: true },
  })
  const open = new Set(near.map((n) => n.id))
  const last = await lastCheckIns(row.keyResults.map((k) => k.id))
  const short = (o: { id: string; title: string; ownerId: string; isPrivate: boolean; progress: number; goalStatus: string; owner: { id: string; name: string; email: string } }) =>
    (!open.has(o.id) || canViewObjectiveInMemory(ctx, o).isRedacted ? null
      : { id: o.id, title: o.title, owner: person(o.owner), progress: Math.round(o.progress), status: o.goalStatus })
  return {
    ...objectiveDto(ctx, row, visibleKrs(ctx, row), last),
    description: row.description, timeframe: row.timeframe.name,
    parent: row.parentObjective && short(row.parentObjective),
    children: row.childObjectives.map(short).filter(Boolean),
    comments: await comments({ objectiveId: id }),
  }
}
