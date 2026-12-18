import { prisma } from '@/lib/prisma'
import { apiBadRequest, apiError, apiNotFound, apiSuccess } from '@/lib/api'
import { requestWith, withErpUser } from '@/lib/erp-auth'
import { checkInHandler } from '@/lib/okr/check-in-handler'
import { loadErpKeyResult } from '@/lib/okr/erp-okrs'
import { krProgressFraction, parseProgressInput } from '@/lib/keyResultNumbers'

const saving = new Set<string>()

/**
 * Body: { value: "12" | "+5", was: number, note? }. `was` is the value the person saw: if somebody else changed it in
 * the meantime nothing is saved (409 CHANGED). A second tap with the same content returns the first result.
 */
export const POST = withErpUser(async (req, { data, ...ctx }) => {
  const id = ctx.params.id
  const viewer = { id: ctx.session.user.id, role: ctx.session.user.role }
  if (!(await loadErpKeyResult(viewer, id))) return apiNotFound('Key result not found')
  const note = typeof data.note === 'string' ? data.note.trim().slice(0, 4000) : ''
  const value = typeof data.value === 'number' ? String(data.value) : data.value
  if (typeof value !== 'string' || !value.trim()) return apiBadRequest('Enter the new value')

  const lock = `${viewer.id}:${id}`
  if (saving.has(lock)) return apiError('Already being saved', { status: 409, code: 'SAVING' })
  saving.add(lock)
  try {
    const kr = await prisma.keyResult.findUnique({
      where: { id },
      select: {
        startValue: true, targetValue: true, currentValue: true, direction: true,
        objective: { select: { timeframe: { select: { startDate: true, endDate: true } } } },
      },
    })
    if (!kr) return apiNotFound('Key result not found')

    const recent = await prisma.keyResultCheckIn.findFirst({
      where: { keyResultId: id, createdById: viewer.id, createdAt: { gte: new Date(Date.now() - 60_000) } },
      orderBy: { createdAt: 'desc' },
    })
    const relative = /^[+-]/.test(value.trim())
    const entered = parseProgressInput(value, relative && typeof data.was === 'number' ? data.was : kr.currentValue)
    if (!entered.ok) return apiBadRequest(entered.message)
    if (recent && recent.value === entered.value && (recent.analysis ?? '') === note) {
      return apiSuccess(await loadErpKeyResult(viewer, id))
    }
    if (data.was !== kr.currentValue) {
      return apiError('The value changed in the meantime', { status: 409, code: 'CHANGED', details: { value: kr.currentValue } })
    }

    // The same score the app's own check-in window sends: 50 plus the distance to the expected pace.
    const { startDate, endDate } = kr.objective.timeframe
    const passed = (Date.now() - startDate.getTime()) / Math.max(endDate.getTime() - startDate.getTime(), 1)
    const expected = Math.round(Math.min(Math.max(passed, 0), 1) * 100)
    const actual = (krProgressFraction({ ...kr, currentValue: entered.value }) ?? 0) * 100
    const confidenceScore = Math.max(0, Math.min(100, 50 + Math.round(actual - expected)))

    const saved = await checkInHandler(
      requestWith(req, { asOfDate: new Date().toISOString(), progress: entered.value, confidenceScore, analysis: note }), ctx,
    )
    return saved.ok ? apiSuccess(await loadErpKeyResult(viewer, id), { status: 201 }) : saved
  } finally {
    saving.delete(lock)
  }
})
