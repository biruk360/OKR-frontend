import { prisma } from '@/lib/prisma'
import { attachmentsForComments } from '@/lib/attachments/claim'
import { resolveParams, type RouteIdParams } from '@/lib/resolve-route-params'
import { apiSuccess, apiBadRequest, apiNotFound, withAuth } from '@/lib/api'
import { canAccessOkrComments } from '@/lib/okr/comment-access'
import { commentOnKeyResult } from '@/lib/okr/comment-key-result'

export const GET = withAuth<RouteIdParams>(async (_req, { session, params }) => {
  const { id } = await resolveParams(params)
  if (!id) return apiBadRequest('Invalid id')
  if (!(await canAccessOkrComments(session.user, 'KEY_RESULT', id))) return apiNotFound('Key result not found')
  const comments = await prisma.comment.findMany({
    where: { keyResultId: id },
    orderBy: { createdAt: 'asc' },
    include: { author: { select: { id: true, name: true, avatar: true, email: true } } },
  })
  // One query for the whole thread rather than one per comment.
  const byComment = await attachmentsForComments('OKR', comments.map((c) => c.id))
  return apiSuccess(comments.map((c) => ({ ...c, attachments: byComment.get(c.id) ?? [] })))
})

export const POST = withAuth<RouteIdParams>(commentOnKeyResult)
