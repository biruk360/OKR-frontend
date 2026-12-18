import { withAuth } from '@/lib/api'
import type { RouteIdParams } from '@/lib/resolve-route-params'
import { requestCheckIn } from '@/lib/okr/request-check-in'

/** Request a check-in from the KR owner (see lib/okr/request-check-in.ts). */
export const POST = withAuth<RouteIdParams>(requestCheckIn)
