import { apiBadRequest, apiNotFound, apiSuccess } from '@/lib/api'
import { requestWith, withErpUser } from '@/lib/erp-auth'
import { canReadTodo } from '@/lib/todos/access'
import { updateCard } from '@/lib/todos/update-card'

const STATUSES = ['PENDING', 'IN_PROGRESS', 'IN_REVIEW', 'STUCK', 'COMPLETED']

/** Body: { status }. Nothing else of the card can be changed from the ERP. */
export const POST = withErpUser(async (req, { data, ...ctx }) => {
  const status = String(data.status ?? '')
  if (!STATUSES.includes(status)) return apiBadRequest('Unknown status')
  if (!(await canReadTodo({ id: ctx.session.user.id, role: ctx.session.user.role }, ctx.params.id))) return apiNotFound('Not found')
  const done = status === 'COMPLETED' ? new Date().toISOString() : null
  const saved = await updateCard(requestWith(req, { status, completedAt: done }), ctx)
  return saved.ok ? apiSuccess({ id: ctx.params.id, status }) : saved
})
