import { prisma } from '@/lib/prisma'
import { resolveParams, type RouteIdParams } from '@/lib/resolve-route-params'
import { loadViewerContext, redactObjectiveForViewer } from '@/lib/okr/visibility-scope'
import { apiSuccess, apiBadRequest, apiNotFound, withAuth } from '@/lib/api'

export const GET = withAuth<RouteIdParams>(async (_request, { session, params }) => {
  const { id: objectiveId } = await resolveParams(params)
  if (!objectiveId) return apiBadRequest('Invalid objective id')

  const parentObjective = await prisma.objective.findUnique({
    where: { id: objectiveId },
    select: { id: true, title: true, level: true, ownerId: true, isPrivate: true, status: true },
  })

  if (!parentObjective || parentObjective.status === 'DELETED') return apiNotFound('Parent objective not found')

  const childObjectives = await prisma.objective.findMany({
    where: { parentObjectiveId: objectiveId, status: 'ACTIVE' },
    include: {
      owner: { select: { id: true, name: true, avatar: true } },
      timeframe: true,
      department: { select: { id: true, name: true } },
      _count: { select: { keyResults: true, childObjectives: true } },
    },
    orderBy: { updatedAt: 'desc' },
  })

  // Private objectives of others show the "[Private …]" form, as everywhere else.
  const ctx = await loadViewerContext({ id: session.user.id, role: session.user.role })
  const { id, title, level } = redactObjectiveForViewer(ctx, parentObjective)
  return apiSuccess({
    parentObjective: { id, title, level },
    childObjectives: childObjectives.map((o) => redactObjectiveForViewer(ctx, o)),
  })
})
