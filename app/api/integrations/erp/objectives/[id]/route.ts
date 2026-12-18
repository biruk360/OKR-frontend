import { apiNotFound, apiSuccess } from '@/lib/api'
import { withErpUser } from '@/lib/erp-auth'
import { loadErpObjective } from '@/lib/okr/erp-okrs'

export const POST = withErpUser(async (_req, { session, params }) => {
  const found = await loadErpObjective({ id: session.user.id, role: session.user.role }, params.id)
  return found ? apiSuccess(found) : apiNotFound('Objective not found')
})
