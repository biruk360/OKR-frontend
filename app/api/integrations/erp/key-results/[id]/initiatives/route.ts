import { apiError, apiNotFound, apiSuccess, apiValidationError } from '@/lib/api'
import { prisma } from '@/lib/prisma'
import { withErpUser } from '@/lib/erp-auth'
import { keyResultLockResponse } from '@/lib/okr/lock-guard'
import { loadErpKeyResult } from '@/lib/okr/erp-okrs'
import { broadcastKeyResultEvent } from '@/lib/pusher'
import { OKR_REALTIME_EVENTS } from '@/lib/okr/realtime'
import { OkrProfileError } from '@/features/employee-profile/components/okr-profile/okr-profile.server'
import { createProfileInitiative } from '@/features/employee-profile/components/okr-profile/okr-profile-initiatives.server'
import { createProfileInitiativeSchema } from '@/features/employee-profile/components/okr-profile/schemas'

/** Body: { title, dueDate?: 'YYYY-MM-DD', email?: who does it, otherwise the person }. Needs the right to edit the key result. */
export const POST = withErpUser(async (_req, { session, params, data }) => {
  const viewer = { id: session.user.id, role: session.user.role }
  if (!(await loadErpKeyResult(viewer, params.id))) return apiNotFound('Key result not found')
  let assigneeId = viewer.id
  if (typeof data.email === 'string' && data.email) {
    const email = data.email.toLowerCase()
    const who = (await prisma.user.findMany({ where: { email: { equals: email, mode: 'insensitive' }, isActive: true }, select: { id: true, email: true } }))
      .find((u) => u.email.toLowerCase() === email)
    if (!who) return apiError('This colleague has no OKR account', { status: 400, code: 'NO_ACCOUNT' })
    assigneeId = who.id
  }
  const parsed = createProfileInitiativeSchema.safeParse({
    keyResultId: params.id, kind: 'TASK', title: data.title, assigneeId, ...(data.dueDate ? { dueDate: data.dueDate } : {}),
  })
  if (!parsed.success) return apiValidationError(parsed.error.issues[0]?.message ?? 'Invalid input', parsed.error.issues)
  const locked = await keyResultLockResponse(params.id)
  if (locked) return locked
  try {
    const made = await createProfileInitiative(viewer, assigneeId, parsed.data)
    broadcastKeyResultEvent(made.keyResultId, made.objectiveId, OKR_REALTIME_EVENTS.UPDATED, viewer.id)
    return apiSuccess(await loadErpKeyResult(viewer, params.id), { status: 201 })
  } catch (error) {
    if (error instanceof OkrProfileError) return apiError(error.message, { status: error.status })
    throw error
  }
})
