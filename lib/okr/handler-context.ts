import type { Session } from 'next-auth'
import type { RouteIdParams } from '@/lib/resolve-route-params'

/** What an OKR handler shared by the app's routes and the ERP interface receives. */
export interface OkrHandlerContext {
  session: Session
  params: RouteIdParams
  /** Where the change came from when not this app ("zare"); written to the activity log. */
  source?: string
}
