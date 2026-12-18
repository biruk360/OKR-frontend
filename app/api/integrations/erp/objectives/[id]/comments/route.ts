import { apiBadRequest } from '@/lib/api'
import { requestWith, withErpUser } from '@/lib/erp-auth'
import { commentOnObjective } from '@/lib/okr/comment-objective'

/** Body: { text }. The handler checks that the person sees the OKR in full. */
export const POST = withErpUser(async (req, { data, ...ctx }) => {
  const text = typeof data.text === 'string' ? data.text.trim() : ''
  if (!text || text.length > 4000) return apiBadRequest('Write a comment of at most 4,000 characters')
  return commentOnObjective(requestWith(req, { content: text }), ctx)
})
