import { prisma } from '@/lib/prisma'
import { canViewKeyResult } from '@/lib/permissions'
import { resolveParams, type RouteIdParams } from '@/lib/resolve-route-params'
import { checkInHandler } from '@/lib/okr/check-in-handler'
import { apiSuccess, apiBadRequest, apiForbidden, apiNotFound, withAuth } from '@/lib/api'

export const GET = withAuth<RouteIdParams>(async (_request, { session, params }) => {
  const { id } = await resolveParams(params)
  if (!id) return apiBadRequest('Invalid key result id')

  const keyResult = await prisma.keyResult.findUnique({
    where: { id },
    select: { id: true, ownerId: true, objectiveId: true, isPrivate: true },
  })
  if (!keyResult) return apiNotFound('Key result not found')

  const visibility = await canViewKeyResult(session.user.role as any, session.user.id, {
    ownerId: keyResult.ownerId,
    objectiveId: keyResult.objectiveId,
    isPrivate: keyResult.isPrivate,
  })
  if (!visibility.canView) return apiForbidden('Access denied')
  // Check-in history (values + analysis) is private content; a redacted viewer
  // sees only that the KR exists — same as the full page.
  if (visibility.isRedacted) return apiSuccess([])

  const checkIns = await prisma.keyResultCheckIn.findMany({
    where: { keyResultId: id },
    orderBy: { asOfDate: 'asc' },
    include: {
      createdBy: { select: { id: true, name: true, avatar: true } },
    },
  })

  return apiSuccess(checkIns)
})

export const POST = withAuth<RouteIdParams>(checkInHandler)
