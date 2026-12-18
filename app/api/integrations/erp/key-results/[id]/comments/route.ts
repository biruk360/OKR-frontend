import { apiBadRequest, apiNotFound } from '@/lib/api'
import { requestWith, withErpUser } from '@/lib/erp-auth'
import { loadErpKeyResult } from '@/lib/okr/erp-okrs'
import { commentOnKeyResult } from '@/lib/okr/comment-key-result'

/** Body: { text }. The person must be able to open the OKR in the ERP; the handler also checks that they see it in full. */
export const POST = withErpUser(async (req, { data, ...ctx }) => {
  const text = typeof data.text === 'string' ? data.text.trim() : ''
  if (!text || text.length > 4000) return apiBadRequest('Write a comment of at most 4,000 characters')
  if (!(await loadErpKeyResult({ id: ctx.session.user.id, role: ctx.session.user.role }, ctx.params.id))) return apiNotFound('Key result not found')
  return commentOnKeyResult(requestWith(req, { content: text }), ctx)
})
