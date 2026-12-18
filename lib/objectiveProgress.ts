import type { Prisma, PrismaClient } from '@prisma/client'
import { krProgressFraction, normalizeKrDirection } from './keyResultNumbers'

export type DbLike = Prisma.TransactionClient | PrismaClient

/**
 * Weighted average where `weight = 0` means "auto" (equal split).
 * If every item has weight 0, falls back to a plain average; otherwise each
 * zero-weight item gets a synthetic weight equal to `avg(non-zero weights)`
 * so manual overrides compose naturally with auto siblings.
 */
export function weightedAverage(items: Array<{ value: number; weight: number }>): number {
  if (items.length === 0) return 0
  const explicit = items.filter((i) => i.weight > 0)
  if (explicit.length === 0) {
    return items.reduce((s, i) => s + i.value, 0) / items.length
  }
  const avgExplicit = explicit.reduce((s, i) => s + i.weight, 0) / explicit.length
  let totalW = 0
  let totalWV = 0
  for (const { value, weight } of items) {
    const w = weight > 0 ? weight : avgExplicit
    totalW += w
    totalWV += w * value
  }
  return totalW > 0 ? totalWV / totalW : 0
}

/** Resolve the contribution % each item has toward its parent. Same auto-fill rules as weightedAverage. */
export function contributionPercents(
  items: Array<{ id: string; weight: number }>,
): Record<string, number> {
  if (items.length === 0) return {}
  const explicit = items.filter((i) => i.weight > 0)
  const avgExplicit =
    explicit.length > 0 ? explicit.reduce((s, i) => s + i.weight, 0) / explicit.length : 1
  const effective = items.map((i) => ({ id: i.id, w: i.weight > 0 ? i.weight : avgExplicit }))
  const total = effective.reduce((s, i) => s + i.w, 0) || 1
  const out: Record<string, number> = {}
  for (const { id, w } of effective) out[id] = (w / total) * 100
  return out
}

/**
 * One KR's contribution (0..100, unrounded) to its objective's LOOSE roll-up.
 * FND-3: the same span formula as KR progress — (current − start) / (target − start),
 * clamped 0..1; KRX-1: DECREASE uses (start − current) / (start − target).
 * A degenerate span (start === target, or a legacy row whose target is on the wrong
 * side of start) falls back to the stored KR progress, capped 0..100.
 */
export function krRollupPercent(kr: {
  startValue?: number | null
  currentValue: number
  targetValue: number
  direction?: string | null
  progress: number
}): number {
  const f = krProgressFraction({
    startValue: kr.startValue ?? 0,
    currentValue: kr.currentValue,
    targetValue: kr.targetValue,
    direction: kr.direction,
  })
  if (f !== null) return f * 100
  return Math.min(100, Math.max(0, kr.progress))
}

/**
 * Recompute stored progress for one objective: strict roll-up from active children when enabled,
 * otherwise weighted average of active key results (each per `krRollupPercent`, 0–100).
 */
export async function recalcObjectiveStoredProgress(tx: DbLike, objectiveId: string): Promise<number> {
  const obj = await tx.objective.findUnique({
    where: { id: objectiveId },
    select: {
      alignmentType: true,
      rollupCalculation: true,
    },
  })
  if (!obj) return 0
  return storeObjectiveProgress(tx, objectiveId, obj)
}

/** Shared body of recalcObjectiveStoredProgress once the objective's rollup settings are known. */
async function storeObjectiveProgress(
  tx: DbLike,
  objectiveId: string,
  obj: { alignmentType: string | null; rollupCalculation: string | null },
): Promise<number> {
  const children = await tx.objective.findMany({
    where: { parentObjectiveId: objectiveId, status: 'ACTIVE' },
    select: { progress: true, weight: true },
  })

  let progress: number
  if (
    obj.alignmentType === 'STRICT_DEPENDENCY' &&
    obj.rollupCalculation !== 'NONE' &&
    children.length > 0
  ) {
    if (obj.rollupCalculation === 'AVERAGE') {
      progress = weightedAverage(
        children.map((c) => ({ value: c.progress, weight: c.weight })),
      )
    } else {
      progress = Math.min(100, children.reduce((s, c) => s + c.progress, 0))
    }
  } else {
    const krs = await tx.keyResult.findMany({
      where: { objectiveId, status: 'ACTIVE' },
      select: {
        startValue: true,
        currentValue: true,
        targetValue: true,
        direction: true,
        progress: true,
        weight: true,
      },
    })
    if (krs.length === 0) {
      progress = 0
    } else {
      progress = weightedAverage(
        krs.map((kr) => ({ value: krRollupPercent(kr), weight: kr.weight })),
      )
    }
  }

  const rounded = Math.round(Math.min(100, Math.max(0, progress)))
  await tx.objective.update({
    where: { id: objectiveId },
    data: { progress: rounded },
  })
  return rounded
}

/**
 * Recompute a Key Result's currentValue from its initiatives' contributions.
 *
 * Every initiative (Todo) linked to a KR may carry a `progressValue` in the KR's unit
 * (ETB, pcs, qty, hours, %, …). When an initiative is COMPLETED, its value counts;
 * the total is added to the KR's startValue to produce currentValue, which is then
 * clamped and used to recompute KR.progress %.
 *
 * The value is left alone when it has a better source (owner's decision, 2026-12-18):
 *   - the KR has a check-in: the checked-in value wins;
 *   - no initiative of the KR carries a progressValue: there is nothing to add up;
 *   - the KR or its objective is closed and locked.
 *
 * Returns the KR's currentValue, or null if the KR no longer exists.
 */
export async function recalcKrFromInitiatives(
  tx: DbLike,
  keyResultId: string,
): Promise<number | null> {
  const kr = await tx.keyResult.findUnique({
    where: { id: keyResultId },
    select: {
      id: true,
      objectiveId: true,
      startValue: true,
      targetValue: true,
      currentValue: true,
      direction: true,
      isLocked: true,
      objective: { select: { isLocked: true } },
    },
  })
  if (!kr) return null
  if (kr.isLocked || kr.objective?.isLocked) return kr.currentValue

  const [checkIns, contributing] = await Promise.all([
    tx.keyResultCheckIn.count({ where: { keyResultId } }),
    tx.todo.count({ where: { keyResultId, progressValue: { not: null } } }),
  ])
  if (checkIns > 0 || contributing === 0) return kr.currentValue

  const initiatives = await tx.todo.findMany({
    where: { keyResultId, status: 'COMPLETED' },
    select: { progressValue: true },
  })

  const contributed = initiatives.reduce(
    (sum, t) => sum + (typeof t.progressValue === 'number' ? t.progressValue : 0),
    0,
  )

  let nextCurrent: number
  if (normalizeKrDirection(kr.direction) === 'DECREASE') {
    // KRX-1: contributions move the value DOWN from start toward target —
    // currentValue = startValue − contribution, clamped to [targetValue, startValue].
    nextCurrent = Math.min(
      kr.startValue,
      Math.max(kr.startValue - contributed, kr.targetValue),
    )
  } else {
    // currentValue = startValue + contribution, clamped to [startValue, targetValue].
    nextCurrent = Math.max(
      kr.startValue,
      Math.min(kr.startValue + contributed, kr.targetValue),
    )
  }

  const fraction = krProgressFraction({ ...kr, currentValue: nextCurrent })
  const progress = fraction === null ? 0 : fraction * 100

  await tx.keyResult.update({
    where: { id: keyResultId },
    data: {
      currentValue: nextCurrent,
      progress: Math.round(progress),
    },
  })

  return nextCurrent
}

/** Recompute this objective, then each ancestor up to the root (e.g. after KR change or moving alignment). */
export async function recalcNodeAndAncestors(tx: DbLike, startObjectiveId: string): Promise<void> {
  // Each level depends on the freshly-stored progress of the level below, so the
  // walk is inherently sequential (and stays inside the caller's transaction —
  // invariant #9). The node lookup also fetches the rollup settings so each level
  // costs one fewer query. `seen` guards against a corrupt parent cycle, which
  // would otherwise loop forever.
  const seen = new Set<string>()
  let cur: string | null = startObjectiveId
  while (cur !== null && !seen.has(cur)) {
    const id: string = cur
    seen.add(id)
    const node = await tx.objective.findUnique({
      where: { id },
      select: {
        parentObjectiveId: true,
        isLocked: true,
        alignmentType: true,
        rollupCalculation: true,
      },
    })
    if (!node) return
    // A CLOSED (locked) objective's progress is frozen — never recompute it.
    // We still walk to ancestors: a locked child's frozen `progress` rolls up
    // into any unlocked parent as-is.
    if (!node.isLocked) {
      await storeObjectiveProgress(tx, id, node)
    }
    cur = node.parentObjectiveId ?? null
  }
}

/** True if `ancestorId` appears when walking parents upward from `startId`. */
export async function isAncestorOf(
  tx: DbLike,
  ancestorId: string,
  startId: string
): Promise<boolean> {
  let cursor: string | null = startId
  const seen = new Set<string>()
  while (cursor !== null) {
    const id: string = cursor
    if (id === ancestorId) return true
    if (seen.has(id)) return true
    seen.add(id)
    const nextParent = await tx.objective.findUnique({
      where: { id },
      select: { parentObjectiveId: true },
    })
    cursor = nextParent?.parentObjectiveId ?? null
  }
  return false
}

/**
 * Setting objective `childId` parent to `proposedParentId` would create a cycle.
 * (Walk up from proposed parent; if we hit childId, child would become its own ancestor.)
 */
export async function wouldCreateAlignmentCycle(
  tx: DbLike,
  childId: string | null,
  proposedParentId: string
): Promise<boolean> {
  if (childId && proposedParentId === childId) return true
  if (!childId) return false
  return isAncestorOf(tx, childId, proposedParentId)
}

/**
 * All objectives in the subtree under rootId (not including rootId — unless a
 * corrupt parent cycle leads back to it). Each id is visited at most once, so a
 * cycle in `parentObjectiveId` (a → b → a) terminates instead of looping forever.
 */
export async function getDescendantObjectiveIds(tx: DbLike, rootId: string): Promise<string[]> {
  const out: string[] = []
  const seen = new Set<string>()
  let frontier: string[] = [rootId]
  while (frontier.length > 0) {
    const children = await tx.objective.findMany({
      where: { parentObjectiveId: { in: frontier } },
      select: { id: true },
    })
    frontier = []
    for (const c of children) {
      if (seen.has(c.id)) continue
      seen.add(c.id)
      frontier.push(c.id)
      out.push(c.id)
    }
  }
  return out
}
