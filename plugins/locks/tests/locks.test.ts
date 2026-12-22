import { expect, test } from 'claude-code/testing'
import { globRe, merge, parseFile } from '../hooks/locks'
import { HOME, PROJECT, asked, bash, denied, engine, passes } from './engine'

// The lock table: rows from the user and project locks.json, through the whole plugin.

const USER = `${HOME}/.claude/locks.json`
const PROJ = `${PROJECT}/.claude/locks.json`
const file = (locks: unknown[], extra: Record<string, unknown> = {}) => JSON.stringify({ locks, ...extra })

const ROWS = [
  { id: 'no-env', path: '**/.env*', action: 'deny', reason: 'Secrets stay out of the model.' },
  { id: 'apply', command: '\\bterraform\\s+apply\\b', action: 'ask', reason: 'Infra changes need a look.' },
  { id: 'slack-send', tool: 'mcp__.*[Ss]lack.*[Ss]end.*', action: 'ask', reason: 'Messages go out under your name.' },
  { id: 'migrations', tool: 'Write|Edit', path: 'db/migrations/*.sql', action: 'ask', reason: 'Migrations are reviewed.' },
]

test('no locks.json: nothing is locked', async ($, on) => {
  await passes($, engine(on), { tool: 'Write', file_path: `${PROJECT}/.env`, content: 'x' })
})

test('a path row denies a Read, Write or Edit of a matching file, relative paths too', async ($, on) => {
  const eng = engine(on, { files: { [USER]: file(ROWS) } })
  await denied($, eng, { tool: 'Read', file_path: `${PROJECT}/.env` }, 'no-env')
  await denied($, eng, { tool: 'Edit', file_path: 'config/.env.local', old_string: 'a', new_string: 'b' }, 'no-env')
  const r = await $.tool.call({ tool: 'Read', file_path: `${PROJECT}/.env` })
  expect(r.text).toContain('Secrets stay out of the model.')
})

test('a Windows path matches with backslashes and any case', async ($, on) => {
  const eng = engine(on, { files: { [USER]: file(ROWS) } })
  await denied($, eng, { tool: 'Read', file_path: 'C:\\Work\\App\\.ENV' }, 'no-env')
})

test('a command row asks on Bash and PowerShell, not on other text', async ($, on) => {
  const eng = engine(on, { files: { [USER]: file(ROWS) } })
  await asked($, eng, bash('cd infra && terraform apply -auto-approve'), 'apply')
})
test('a command row reads PowerShell too', async ($, on) => {
  const eng = engine(on, { files: { [USER]: file(ROWS) } })
  await asked($, eng, { tool: 'PowerShell', command: 'terraform apply' }, 'apply')
})
test('a command row passes a near miss', async ($, on) => {
  const eng = engine(on, { files: { [USER]: file(ROWS) } })
  await passes($, eng, bash('terraform plan'))
})

test('a tool row asks on an MCP tool by name', async ($, on) => {
  const eng = engine(on, { files: { [USER]: file(ROWS) } })
  await asked($, eng, { tool: 'mcp__slack__send_message', text: 'hi' }, 'slack-send')
})

test('the README Slack row matches claude.ai and plain Slack sends, not reads', () => {
  // The chat-sends row of the README sample, as written there.
  const t = parseFile(String.raw`{ "locks": [{ "id": "chat-sends", "tool": "mcp__.*[Ss]lack.*[Ss]end.*", "action": "ask" }] }`, 'user', 'readme')
  expect(t.problems).toEqual([])
  const tool = t.locks[0]?.tool
  for (const name of ['mcp__claude_ai_Slack__slack_send_message', 'mcp__slack__send_message', 'mcp__slack__chat_send'])
    expect(tool?.test(name)).toBe(true)
  expect(tool?.test('mcp__claude_ai_Slack__slack_read_channel')).toBe(false)
})

test('tool and path together: both must match', async ($, on) => {
  const eng = engine(on, { files: { [USER]: file(ROWS) } })
  await passes($, eng, { tool: 'Read', file_path: `${PROJECT}/db/migrations/001.sql` })
})
test('tool and path together: a match asks', async ($, on) => {
  const eng = engine(on, { files: { [USER]: file(ROWS) } })
  await asked($, eng, { tool: 'Write', file_path: `${PROJECT}/db/migrations/001.sql`, content: '' }, 'migrations')
})

test('an ask the user allows runs the call', async ($, on) => {
  const eng = engine(on, { files: { [USER]: file(ROWS) }, answer: 'allow' })
  const r = await $.tool.call(bash('terraform apply'))
  expect(eng.asks).toHaveLength(1)
  expect(r.isError).toBeUndefined()
  expect(eng.ran()).toBe(1)
})

test('a project file adds rows', async ($, on) => {
  const eng = engine(on, { files: { [PROJ]: file([{ id: 'no-dist', path: 'dist/**', action: 'deny', reason: 'Built files.' }]) } })
  await denied($, eng, { tool: 'Write', file_path: `${PROJECT}/dist/a.js`, content: '' }, 'no-dist')
})

test('a project row cannot replace a user row of the same id', async ($, on) => {
  const eng = engine(on, {
    files: {
      [USER]: file([ROWS[0]]),
      [PROJ]: file([{ id: 'no-env', tool: 'Bash', action: 'ask' }]),
    },
  })
  await passes($, eng, bash('ls'))
})

test('project_locks off: the project file is not read', { options: { project_locks: false } }, async ($, on) => {
  const eng = engine(on, { files: { [PROJ]: file([{ id: 'all-bash', tool: 'Bash', action: 'deny' }]) } })
  await passes($, eng, bash('ls'))
})

test('a deny and an ask on one call: the deny answers', async ($, on) => {
  const eng = engine(on, { files: { [USER]: file([{ id: 'a', tool: 'Bash', action: 'ask' }, { id: 'd', command: 'rm ', action: 'deny' }]) } })
  await denied($, eng, bash('rm x'), 'd')
})

test('a broken locks.json is skipped with a toast; hard blocks still run', async ($, on) => {
  const toasts: string[] = []
  on('ui.toast', (_, e) => (toasts.push(String((e as { text?: unknown }).text ?? '')), { value: undefined }) as never)
  const eng = engine(on, { files: { [USER]: '{ not json' } })
  await denied($, eng, bash('git reset --hard'), 'reset-hard')
  expect(toasts.join(' ')).toContain('not valid JSON')
})

test('parseFile: bad rows are skipped and named', () => {
  const t = parseFile(
    JSON.stringify({
      locks: [
        { id: 'ok', tool: 'Bash', action: 'deny' },
        { id: 'no-action', tool: 'Bash' },
        { id: 'bad-re', command: '(', action: 'ask' },
        { id: 'empty', action: 'ask' },
        { id: 'both', path: 'a', command: 'b', action: 'ask' },
        { tool: 'Bash', action: 'ask' },
      ],
      hardBlocks: { nope: false, 'reset-hard': 'maybe' },
    }),
    'user',
    'u',
  )
  expect(t.locks.map(l => l.id)).toEqual(['ok'])
  expect(t.problems).toHaveLength(7)
  expect(t.locks[0]?.reason).toBe('matches lock ok')
})

test('parseFile: a bare array is a list of rows', () => {
  expect(parseFile('[{"id":"x","tool":"Bash","action":"ask"}]', 'user', 'u').locks).toHaveLength(1)
})

test('merge keeps user rows first and skips project duplicates', () => {
  const u = parseFile(file([{ id: 'a', tool: 'Bash', action: 'ask' }], { hardBlocks: { prune: false } }), 'user', 'u')
  const p = parseFile(file([{ id: 'a', tool: 'Read', action: 'deny' }, { id: 'b', tool: 'Read', action: 'deny' }]), 'project', 'p')
  const m = merge(u, p)
  expect(m.locks.map(l => `${l.from}:${l.id}`)).toEqual(['user:a', 'project:b'])
  expect(m.hard).toEqual({ prune: 'off' })
})

test('globRe', () => {
  expect(globRe('*.pem').test('/a/b/key.pem')).toBe(true)
  expect(globRe('*.pem').test('/a/b/key.pem.txt')).toBe(false)
  expect(globRe('src/*.ts').test('/w/app/src/a.ts')).toBe(true)
  expect(globRe('src/*.ts').test('/w/app/src/x/a.ts')).toBe(false)
  expect(globRe('src/**/*.ts').test('/w/app/src/x/y/a.ts')).toBe(true)
  expect(globRe('src/**/*.ts').test('/w/app/src/a.ts')).toBe(true)
  expect(globRe('/etc/**').test('/etc/hosts')).toBe(true)
  expect(globRe('/etc/**').test('/home/etc/hosts')).toBe(false)
  expect(globRe('C:/Windows/**').test('c:/windows/system32/x')).toBe(true)
  expect(globRe('~/.ssh/*').test('~/.ssh/id_rsa')).toBe(true)
  expect(globRe('a?.md').test('/x/ab.md')).toBe(true)
})

test('a ~/ glob matches a file under the home folder', async ($, on) => {
  const eng = engine(on, { files: { [USER]: file([{ id: 'ssh', path: '~/.ssh/**', action: 'deny' }]) } })
  await denied($, eng, { tool: 'Read', file_path: `${HOME}/.ssh/id_rsa` }, 'ssh')
})

const SSH = file([{ id: 'ssh', path: '~/.ssh/**', action: 'deny' }])
for (const call of [
  { tool: 'Grep', pattern: '.', path: '~/.ssh' },
  { tool: 'Grep', pattern: '.', path: `${HOME}/.ssh/` },
  { tool: 'Glob', pattern: '*', path: `${HOME}/.ssh` },
])
  test(`a folder row stops ${call.tool} on the folder itself: ${call.path}`, async ($, on) => {
    await denied($, engine(on, { files: { [USER]: SSH } }), call, 'ssh')
  })
test('a folder row passes a Grep on another folder', async ($, on) => {
  await passes($, engine(on, { files: { [USER]: SSH } }), { tool: 'Grep', pattern: '.', path: `${HOME}/.sshd` })
})

test('parseFile: a path that is not one glob string is skipped and named, not widened', () => {
  const t = parseFile(file([
    { id: 'gen', tool: 'Write|Edit', path: ['dist/**', 'gen/**'], action: 'deny' },
    { id: 'blank', tool: 'Write', path: '', action: 'deny' },
    { id: 'ok', tool: 'Write', path: 'dist/**', action: 'deny' },
  ]), 'user', 'u')
  expect(t.locks.map(l => l.id)).toEqual(['ok'])
  expect(t.problems).toEqual(['u gen: path must be one glob string, skipped', 'u blank: path must be one glob string, skipped'])
})
