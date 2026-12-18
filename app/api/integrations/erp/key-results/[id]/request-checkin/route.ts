import { prisma } from '@/lib/prisma'
import { apiForbidden, apiNotFound } from '@/lib/api'
import { withErpUser } from '@/lib/erp-auth'
import { loadErpKeyResult } from '@/lib/okr/erp-okrs'
import { requestCheckIn } from '@/lib/okr/request-check-in'

/** A manager asks the owner for a check-in. Body: { team }: the ERP's org chart, as manager links are not kept here. */
export const POST = withErpUser(async (req, { data, ...ctx }) => {
  const found = await loadErpKeyResult({ id: ctx.session.user.id, role: ctx.session.user.role }, ctx.params.id)
  if (!found) return apiNotFound('Key result not found')
  const owner = found.owner && (await prisma.user.findUnique({ where: { id: found.owner.id }, select: { email: true } }))
  const team = Array.isArray(data.team) ? data.team.map((e) => String(e).toLowerCase()) : []
  if (!owner || !team.includes(owner.email.toLowerCase())) return apiForbidden('Only for your own team')
  return requestCheckIn(req, ctx)
})
