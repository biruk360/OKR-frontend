import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { checkErpSignature, claimNonce, erpSignature, ERP_WINDOW_SECONDS, type ErpRequestParts } from '../erp-auth'

const KEY = 'k'.repeat(32)
const NOW = 1_800_000_000
const parts: ErpRequestParts = {
  method: 'POST', path: '/api/integrations/erp/okrs', user: 'a@example.com', time: String(NOW), nonce: 'n'.repeat(20), body: '{"x":1}',
}
const verdict = (p: ErpRequestParts, sig = erpSignature(KEY, parts), now = NOW, key: string | undefined = KEY) => {
  const v = checkErpSignature(key, p, sig, now)
  return v.ok ? 200 : v.status
}

test('erp: a correct signature passes; without a key everything is refused', () => {
  assert.equal(verdict(parts), 200)
  assert.equal(checkErpSignature(undefined, parts, erpSignature(KEY, parts), NOW).ok, false)
  assert.equal(verdict(parts, erpSignature('short', parts), NOW, 'short'), 503)
})

test('erp: changing the person, path, body, time or nonce breaks the signature', () => {
  for (const change of [
    { user: 'boss@example.com' }, { path: '/api/integrations/erp/people' }, { body: '{"x":2}' },
    { time: String(NOW + 1) }, { nonce: 'm'.repeat(20) }, { method: 'GET' },
  ]) assert.equal(verdict({ ...parts, ...change }), 401, JSON.stringify(change))
  assert.equal(verdict(parts, ''), 401)
})

test('erp: a signature expires', () => {
  const sig = erpSignature(KEY, parts)
  assert.equal(verdict(parts, sig, NOW + ERP_WINDOW_SECONDS), 200)
  assert.equal(verdict(parts, sig, NOW + ERP_WINDOW_SECONDS + 1), 401)
  assert.equal(verdict(parts, sig, NOW - ERP_WINDOW_SECONDS - 1), 401)
})

test('erp: a nonce works once', () => {
  assert.equal(claimNonce('once-and-only-once', NOW), true)
  assert.equal(claimNonce('once-and-only-once', NOW + 1), false)
})

test('erp: every route is a POST through withErpUser; only the people list runs without a person', () => {
  const root = join(__dirname, '..', '..', 'app', 'api', 'integrations', 'erp')
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]))
  const routes = walk(root)
  assert.ok(routes.length >= 9)
  for (const file of routes) {
    const src = readFileSync(file, 'utf8')
    assert.doesNotMatch(src, /export const (GET|PUT|PATCH|DELETE)/, file)
    assert.match(src, file.includes(`${join('erp', 'people')}`) ? /withErpSystem\(/ : /export const POST = withErpUser\(/, file)
  }
})
