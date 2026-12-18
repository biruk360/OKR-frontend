import { createHash, createHmac } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import type { Session } from 'next-auth'
import { prisma } from '@/lib/prisma'
import { apiError } from '@/lib/api/apiResponse'
import { handleApiError } from '@/lib/api/handleError'
import { safeEqual } from '@/lib/cron-auth'
import type { UserRole } from '@/types'

/**
 * Authentication for `app/api/integrations/erp/**`: the company's ERP (erp.eldix.et) acts for ONE signed-in person.
 *
 *  - The ERP server signs every request with ERP_OKR_KEY (HMAC-SHA256 over time, nonce, method, path, person and
 *    body). The key itself is never sent. No key, or one under 32 characters: every call is refused with 503.
 *  - A signature is valid for two minutes and once: nonces are remembered for longer than that.
 *  - The person is matched by e-mail to one ACTIVE user, read from the database on every call. Their role and rights
 *    are the ones of this app; the ERP cannot send a role.
 *  - ERP_OKR_KEY is separate from INTEGRATION_API_KEY, which opens other data and knows no person.
 *
 * One web process runs (ecosystem.config.cjs, instances: 1), so the nonce memory is complete; after a restart the
 * two-minute window is the limit.
 */

export const ERP_MIN_KEY = 32
export const ERP_WINDOW_SECONDS = 120
const MAX_BODY = 64 * 1024

export interface ErpRequestParts {
  method: string
  path: string
  user: string
  time: string
  nonce: string
  body: string
}

export function erpSignature(key: string, p: ErpRequestParts): string {
  const digest = createHash('sha256').update(p.body, 'utf8').digest('hex')
  return createHmac('sha256', key)
    .update(['v1', p.time, p.nonce, p.method, p.path, p.user, digest].join('\n'), 'utf8')
    .digest('hex')
}

export type ErpVerdict = { ok: true } | { ok: false; status: 401 | 503; code: string }

/** Pure decision (no replay memory); the key and the clock are passed in so tests need no environment. */
export function checkErpSignature(
  key: string | undefined,
  parts: ErpRequestParts,
  signature: string,
  nowSeconds: number,
): ErpVerdict {
  if (!key || key.length < ERP_MIN_KEY) return { ok: false, status: 503, code: 'INTEGRATION_NOT_CONFIGURED' }
  const refused = { ok: false, status: 401, code: 'UNAUTHORIZED' } as const
  if (!/^\d{9,12}$/.test(parts.time) || Math.abs(nowSeconds - Number(parts.time)) > ERP_WINDOW_SECONDS) return refused
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(parts.nonce) || !signature) return refused
  return safeEqual(signature, erpSignature(key, parts)) ? { ok: true } : refused
}

const usedNonces = new Map<string, number>()

/** True the first time a nonce is seen. */
export function claimNonce(nonce: string, nowSeconds: number): boolean {
  if (usedNonces.size > 5000) {
    usedNonces.forEach((until, n) => {
      if (until < nowSeconds) usedNonces.delete(n)
    })
  }
  if ((usedNonces.get(nonce) ?? 0) >= nowSeconds) return false
  usedNonces.set(nonce, nowSeconds + 3 * ERP_WINDOW_SECONDS)
  return true
}

async function verify(req: NextRequest): Promise<{ denied: NextResponse } | { body: string; user: string }> {
  const h = (name: string) => req.headers.get(name)?.trim() ?? ''
  if (Number(h('content-length') || 0) > MAX_BODY) return { denied: apiError('Too large', { status: 413 }) }
  const body = await req.text()
  if (body.length > MAX_BODY) return { denied: apiError('Too large', { status: 413 }) }
  const now = Math.floor(Date.now() / 1000)
  const user = h('x-erp-user').toLowerCase()
  const verdict = checkErpSignature(
    process.env.ERP_OKR_KEY,
    { method: req.method, path: new URL(req.url).pathname, user, time: h('x-erp-time'), nonce: h('x-erp-nonce'), body },
    h('x-erp-signature'),
    now,
  )
  if (!verdict.ok) {
    return { denied: apiError(verdict.status === 503 ? 'Not configured' : 'Unauthorized', verdict) }
  }
  if (!claimNonce(h('x-erp-nonce'), now)) {
    return { denied: apiError('Unauthorized', { status: 401, code: 'UNAUTHORIZED' }) }
  }
  return { body, user }
}

async function erpSession(email: string): Promise<Session | null> {
  if (!email) return null
  const found = await prisma.user.findMany({
    where: { email: { equals: email, mode: 'insensitive' }, isActive: true },
    select: { id: true, email: true, name: true, role: true, isProjectManager: true, avatar: true },
    take: 2,
  })
  // `equals` + `insensitive` is ILIKE in PostgreSQL, where "_" matches any character: compare again here.
  const user = found.filter((u) => u.email.toLowerCase() === email)
  if (user.length !== 1) return null
  return {
    user: { ...user[0], role: user[0].role as UserRole },
    expires: new Date(Date.now() + 60_000).toISOString(),
  } as Session
}

export interface ErpContext<P> {
  session: Session
  params: P
  source: 'zare'
  /** The parsed JSON body ({} when there is none). */
  data: Record<string, unknown>
}

type RouteCtx<P> = { params: P } | undefined

async function run(req: NextRequest, work: (body: string, user: string) => Promise<Response>): Promise<Response> {
  try {
    const checked = await verify(req)
    if ('denied' in checked) return checked.denied
    return await work(checked.body, checked.user)
  } catch (error) {
    return handleApiError(error, `${req.method} ${new URL(req.url).pathname}`)
  }
}

function parse(body: string): Record<string, unknown> {
  try {
    const data = JSON.parse(body || '{}')
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {}
  } catch {
    return {}
  }
}

/** Runs the handler as the person the ERP signed the request for. */
export function withErpUser<P = { id: string }>(handler: (req: NextRequest, ctx: ErpContext<P>) => Promise<Response>) {
  return (req: NextRequest, routeCtx?: RouteCtx<P>) =>
    run(req, async (body, email) => {
      const session = await erpSession(email)
      if (!session) return apiError('No OKR account for this person', { status: 403, code: 'NO_ACCOUNT' })
      return handler(req, {
        session, source: 'zare', data: parse(body), params: (routeCtx?.params ?? {}) as P,
      })
    })
}

/** For the ERP itself, without a person: only lists who has an account. */
export function withErpSystem(handler: (data: Record<string, unknown>) => Promise<Response>) {
  return (req: NextRequest) => run(req, (body) => handler(parse(body)))
}

/** The same request with another JSON body, for the app's own handlers. */
export function requestWith(req: NextRequest, data: unknown): NextRequest {
  return new NextRequest(req.url, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
  })
}
