import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// OKR comments are content of the OKR: both reading and posting must pass the
// full-view gate, or comments on private objectives/KRs leak to any signed-in user.
const ROOT = join(__dirname, '..', '..')
const ROUTES = [
  ['app/api/objectives/[id]/comments/route.ts', "'OBJECTIVE'", 'commentOnObjective', 'lib/okr/comment-objective.ts'],
  ['app/api/keyresults/[id]/comments/route.ts', "'KEY_RESULT'", 'commentOnKeyResult', 'lib/okr/comment-key-result.ts'],
] as const

for (const [file, entity, posts, postFile] of ROUTES) {
  test(`${file}: GET and POST both gate on canAccessOkrComments`, () => {
    const src = readFileSync(join(ROOT, file), 'utf8')
    // POST lives in lib/, shared with the ERP interface.
    assert.match(src, new RegExp(`export const POST = withAuth<RouteIdParams>\\(${posts}\\)`))
    const post = readFileSync(join(ROOT, postFile), 'utf8')
    const get = src.slice(src.indexOf('export const GET ='), src.indexOf('export const POST ='))
    for (const [method, body] of [['GET', get], ['POST', post.slice(post.indexOf(`export async function ${posts}`))]]) {
      assert.ok(body.length > 100, `${method} handler missing`)
      assert.match(body, new RegExp(`canAccessOkrComments\\(session\\.user, ${entity}, id\\)`), `${method} must call the gate`)
      assert.ok(
        body.indexOf('canAccessOkrComments(') < body.indexOf('prisma.comment.'),
        `${method} must gate before touching comments`,
      )
    }
  })
}
