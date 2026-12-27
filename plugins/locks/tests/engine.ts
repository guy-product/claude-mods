import type { On } from 'claude-code'
import { expect } from 'claude-code/testing'

// A fake engine beneath the plugin: a fake home and project, files in memory, and a stand-in user
// who answers every permission prompt with `answer` (no by default; none: no decision).

export const HOME = '/home/you'
export const PROJECT = '/work/app'
// The Windows test engine hands fs handlers native paths: compare drive-less with forward slashes.
export const norm = (p: string) => p.replace(/\\/g, '/').replace(/^(?:.*\/)?[A-Za-z]:(?=\/|$)/, '')

export type Opts = { cwd?: string; files?: Record<string, string>; answer?: 'allow' | 'deny' | 'none'; /** A file that is there and cannot be read. */ unreadable?: string }

export function engine(on: On, o: Opts = {}) {
  const files = new Map(Object.entries(o.files ?? {}).map(([p, t]) => [norm(p), t]))
  on('env.get', (_, e) => ({ value: e.name === 'HOME' ? HOME : undefined }))
  on('session.cwd', () => ({ value: o.cwd ?? PROJECT }))
  on('fs.read', (_, e) => {
    const text = files.get(norm(String(e.path)))
    if (text === undefined || norm(String(e.path)) === o.unreadable) throw new Error('ENOENT')
    return { value: text }
  })
  // The version is a count of writes, so ifVersion lands only on the text that was read.
  const versions = new Map<string, number>()
  const version = (p: string) => (files.has(p) ? versions.get(p) ?? 1 : 0)
  on('fs.exists', (_, e) => ({ value: files.has(norm(String(e.path))) }))
  on('fs.stat', (_, e) => {
    const p = norm(String(e.path))
    if (!files.has(p)) throw new Error('ENOENT')
    return { value: { kind: 'file', size: files.get(p)!.length, mtimeMs: 1, isLink: false, version: version(p) } as never }
  })
  on('fs.write', (_, e: any) => {
    const p = norm(e.path)
    const at = version(p)
    if (e.ifVersion !== undefined && e.ifVersion !== at) return { value: { isSet: false, version: at } as never }
    files.set(p, e.text)
    versions.set(p, at + 1)
    return { value: (e.ifVersion === undefined ? undefined : { isSet: true, version: at + 1 }) as never }
  })
  const asks: string[] = []
  on('tool.check', async (_, e, next) => {
    const v = await next(e)
    if (v.decision === 'ask') asks.push(String((v as { reason?: unknown }).reason ?? ''))
    return v
  })
  let prompts = 0
  on('classic.PermissionRequest', () => {
    prompts++
    if (o.answer === 'none') return {}
    if (o.answer === 'allow') return { decision: { behavior: 'allow' as const } }
    return { decision: { behavior: 'deny' as const, message: 'the user said no' } }
  })
  let ran = 0
  on('tool.call', () => (ran++, { result: { ok: true } }))
  return { asks, files, prompts: () => prompts, ran: () => ran }
}

type Eng = ReturnType<typeof engine>
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type T = any

export const bash = (command: string) => ({ tool: 'Bash' as const, command })

export async function denied($: T, eng: Eng, call: Record<string, unknown>, tag: string) {
  const r = await $.tool.call(call)
  expect(r.isError).toBe(true)
  expect(r.text).toContain(`locks [${tag}]`)
  expect(eng.asks).toHaveLength(0)
  expect(eng.ran()).toBe(0)
}
export async function asked($: T, eng: Eng, call: Record<string, unknown>, tag: string) {
  const r = await $.tool.call(call)
  expect(eng.asks).toHaveLength(1)
  expect(eng.asks[0]).toContain(`locks [${tag}]`)
  expect(r.isError).toBe(true) // the stand-in user said no
  expect(eng.ran()).toBe(0)
}
export async function passes($: T, eng: Eng, call: Record<string, unknown>) {
  const r = await $.tool.call(call)
  expect(r.isError).toBeUndefined()
  expect(eng.asks).toHaveLength(0)
  expect(eng.ran()).toBe(1)
}
