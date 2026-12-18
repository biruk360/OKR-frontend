import { apiBadRequest } from '@/lib/api'
import { requestWith, withErpUser } from '@/lib/erp-auth'
import { commentOnKeyResult } from '@/lib/okr/comment-key-result'

/** Body: { text }. The handler checks that the person sees the OKR in full. */
export const POST = withErpUser(async (req, { data, ...ctx }) => {
  const text = typeof data.text === 'string' ? data.text.trim() : ''
  if (!text || text.length > 4000) return apiBadRequest('Write a comment of at most 4,000 characters')
  return commentOnKeyResult(requestWith(req, { content: text }), ctx)
})
