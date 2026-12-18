import { prisma } from '@/lib/prisma'
import { apiSuccess } from '@/lib/api'
import { withErpSystem } from '@/lib/erp-auth'

/** Body: { emails }. Answers only which of these addresses have no active OKR account. */
export const POST = withErpSystem(async (data) => {
  const emails = Array.isArray(data.emails) ? data.emails.map((e) => String(e).toLowerCase()).slice(0, 1000) : []
  const active = await prisma.user.findMany({ where: { isActive: true }, select: { email: true } })
  const known = new Set(active.map((u) => u.email.toLowerCase()))
  return apiSuccess({ unmatched: emails.filter((e) => !known.has(e)) })
})
