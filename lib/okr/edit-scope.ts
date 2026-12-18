/**
 * In-memory mirrors of the OKR edit rules in lib/permissions.ts, for lists: the
 * facts (departments, direct reports) are loaded once (`loadViewerContext`).
 * Display only — every acting route checks lib/permissions.ts again.
 */

export interface OkrEditViewer {
  id: string
  role: string
  /** Departments the viewer currently belongs to. */
  departmentIds: ReadonlySet<string>
  /** Users the viewer currently manages. */
  directReportIds: ReadonlySet<string>
}

const SEES_ALL: readonly string[] = ['ADMIN', 'EXECUTIVE']

export function isSeesAllRole(role: string | null | undefined): boolean {
  return SEES_ALL.includes(role ?? '')
}

/** Mirror of `canEditObjective` (lib/permissions.ts). */
export function canEditObjectiveInMemory(
  viewer: OkrEditViewer,
  objective: { level: string; ownerId: string; departmentId?: string | null },
): boolean {
  if (isSeesAllRole(viewer.role)) return true
  if (objective.ownerId === viewer.id) return true
  if (viewer.role === 'DEPARTMENT_LEAD') {
    if (objective.level === 'DEPARTMENT' && objective.departmentId) {
      return viewer.departmentIds.has(objective.departmentId)
    }
    if (objective.level === 'INDIVIDUAL') return viewer.directReportIds.has(objective.ownerId)
  }
  return false
}

/** Mirror of `canEditKeyResultWithObjectiveContext` (lib/permissions.ts). */
export function canEditKeyResultInMemory(
  viewer: OkrEditViewer,
  keyResult: { ownerId: string },
  objective: { level: string; ownerId: string; departmentId?: string | null },
): boolean {
  if (isSeesAllRole(viewer.role)) return true
  if (keyResult.ownerId === viewer.id) return true
  if (viewer.role === 'DEPARTMENT_LEAD' && viewer.directReportIds.has(keyResult.ownerId)) return true
  if (objective.ownerId === viewer.id) return true
  return canEditObjectiveInMemory(viewer, objective)
}

/** Check in / add initiative: edit rule, open and unlocked, and the period is still live. */
export function canWorkOnKeyResult(input: {
  canEdit: boolean
  redacted: boolean
  closureStatus: string
  krLocked: boolean
  objectiveLocked: boolean
  timeframeEnded: boolean
}): boolean {
  if (input.redacted || !input.canEdit) return false
  if (input.closureStatus !== 'OPEN') return false
  if (input.krLocked || input.objectiveLocked) return false
  return !input.timeframeEnded
}
