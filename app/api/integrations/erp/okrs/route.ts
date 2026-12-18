import { apiSuccess } from '@/lib/api'
import { withErpUser } from '@/lib/erp-auth'
import { loadErpOkrs } from '@/lib/okr/erp-okrs'

/** The person's own OKRs, their work, what is due, and others' OKRs that concern them. Body: { timeframeId?, team? } */
export const POST = withErpUser(async (_req, { session, data }) => {
  const team = Array.isArray(data.team) ? data.team.filter((e): e is string => typeof e === 'string').slice(0, 500) : []
  const timeframeId = typeof data.timeframeId === 'string' ? data.timeframeId : undefined
  return apiSuccess(await loadErpOkrs({ id: session.user.id, role: session.user.role }, { timeframeId, team }))
})
