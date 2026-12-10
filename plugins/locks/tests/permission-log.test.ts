import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { askRuleHit, askRulesOf, patternOf } from '../hooks/permission-log'
import { HOME, engine } from './engine'

// The permission log: off by default; on, one line per prompt that reaches the user.

const LOG = `${HOME}/.claude/locks/permission-log.jsonl`
const SETTINGS = `${HOME}/.claude/settings.json`
const ask = ($: Engine, tool_name: string, tool_input: unknown, agent_id?: string) =>
  $.classic.PermissionRequest({ session_id: 's1', tool_name, tool_input, ...(agent_id ? { agent_id } : {}) })
const lines = (files: Map<string, string>, path = LOG) => (files.get(path) ?? '').trim().split('\n').filter(Boolean).map(l => JSON.parse(l))

test('off by default: nothing is written', async ($, on) => {
  const eng = engine(on, { answer: 'none' })
  mock.clock(on)
  await ask($, 'Bash', { command: 'rm a.txt' })
  expect(eng.files.has(LOG)).toBe(false)
})

test('on: each prompt that reaches the user is logged as its rule; settings.json is never written', { options: { permission_log: true } }, async ($, on) => {
  const eng = engine(on, { answer: 'none', files: { [SETTINGS]: '{"model":"x"}' } })
  mock.clock(on)
  await ask($, 'Bash', { command: 'git push origin main' })
  await ask($, 'Bash', { command: 'rm -f b.txt' }, 'agent-1')
  await ask($, 'WebFetch', { url: 'https://Docs.Example.com/a' })
  const l = lines(eng.files)
  expect(l.map(x => x.pattern)).toEqual(['Bash(git push:*)', 'Bash(rm:*)', 'WebFetch(domain:docs.example.com)'])
  expect(l[1].agent).toBe('agent-1')
  expect(l[0].session).toBe('s1')
  expect(typeof l[0].date).toBe('string')
  expect(eng.files.get(SETTINGS)).toBe('{"model":"x"}')
})

test('a prompt the hooks beneath decided is not logged', { options: { permission_log: true } }, async ($, on) => {
  const eng = engine(on, { answer: 'allow' })
  mock.clock(on)
  const r = await ask($, 'Bash', { command: 'ls' })
  expect(r.decision?.behavior).toBe('allow')
  expect(eng.files.has(LOG)).toBe(false)
})

test('the log path option is used', { options: { permission_log: true, permission_log_path: '~/logs/prompts.jsonl' } }, async ($, on) => {
  const eng = engine(on, { answer: 'none' })
  mock.clock(on)
  await ask($, 'Read', { file_path: '/x' })
  expect(lines(eng.files, `${HOME}/logs/prompts.jsonl`).map(x => x.pattern)).toEqual(['Read'])
})

test('an ask-rule prompt is logged under that rule', { options: { permission_log: true } }, async ($, on) => {
  const eng = engine(on, { answer: 'none', files: { [SETTINGS]: JSON.stringify({ permissions: { ask: ['Bash(curl *)'] } }) } })
  mock.clock(on)
  await ask($, 'Bash', { command: 'mkdir -p t && curl -s -o a.png https://h/1' })
  const l = lines(eng.files)
  expect(l[0].pattern).toBe('Bash(curl *)')
  expect(l[0].detail).toBe('ask rule')
})

test('pattern normalization', () => {
  expect(patternOf('Bash', { command: 'git push origin main' })).toBe('Bash(git push:*)')
  expect(patternOf('Bash', { command: 'git -C /x status' })).toBe('Bash(git:*)')
  expect(patternOf('Bash', { command: 'ls -la /tmp' })).toBe('Bash(ls:*)')
  expect(patternOf('Bash', { command: 'cd /repo && npm run build' })).toBe('Bash(npm run:*)')
  expect(patternOf('Bash', { command: 'FOO=1 BAR=2 python3 x.py' })).toBe('Bash(python3:*)')
  expect(patternOf('Bash', { command: 'D=$(mktemp -d); mkdir -p $D/x' })).toBe('Bash(mkdir:*)')
  expect(patternOf('Bash', { command: 'sed -i s/a/b/ f' })).toBe('Bash(sed -i:*)')
  expect(patternOf('PowerShell', { command: 'Set-Location E:/repos; git status' })).toBe('PowerShell(git status:*)')
  expect(patternOf('PowerShell', { command: '' })).toBe('PowerShell')
  expect(patternOf('mcp__srv__tool', {})).toBe('mcp__srv__tool')
})

test('askRuleHit', () => {
  const rules = askRulesOf(['{"permissions":{"ask":["Bash(rm *)","Bash(curl *)","Bash(git push --force*)","Read(x)"]}}', undefined, '{bad'])
  expect(rules).toEqual(['Bash(rm *)', 'Bash(curl *)', 'Bash(git push --force*)'])
  expect(askRuleHit('echo "$(curl -s https://h)"', rules)).toBe('Bash(curl *)')
  expect(askRuleHit('for u in a b; do curl -s $u; done', rules)).toBe('Bash(curl *)')
  expect(askRuleHit('if [ -f x ]; then rm x; fi', rules)).toBe('Bash(rm *)')
  for (const c of ['mkdir -p x', 'curlie x', 'echo rm', 'git push origin x']) expect(askRuleHit(c, rules)).toBeUndefined()
})
