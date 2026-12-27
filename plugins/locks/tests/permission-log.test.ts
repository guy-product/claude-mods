import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { askRuleHit, askRulesOf, patternOf } from '../hooks/permission-log'
import { HOME, PROJECT, engine } from './engine'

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

test('a log that cannot be read keeps its lines', { options: { permission_log: true } }, async ($, on) => {
  const eng = engine(on, { answer: 'none', unreadable: LOG, files: { [LOG]: '{"old":1}\n' } })
  mock.clock(on)
  await ask($, 'Bash', { command: 'npm run build' })
  expect(eng.files.get(LOG)).toBe('{"old":1}\n')
})

test('a log past 3 MiB goes on in a second file', { options: { permission_log: true } }, async ($, on) => {
  const full = `${'x'.repeat(3 * 1024 * 1024)}\n`
  const eng = engine(on, { answer: 'none', files: { [LOG]: full } })
  mock.clock(on)
  await ask($, 'Read', { file_path: '/x' })
  await ask($, 'Read', { file_path: '/y' })
  expect(eng.files.get(LOG)).toBe(full)
  expect(lines(eng.files, LOG.replace('.jsonl', '-2.jsonl'))).toHaveLength(2)
})

test('pattern normalization', () => {
  expect(patternOf('Bash', { command: 'git push origin main' })).toBe('Bash(git push:*)')
  expect(patternOf('Bash', { command: 'git -C /x status' })).toBe('Bash(git -C /x status:*)')
  expect(patternOf('Bash', { command: 'ls -la /tmp' })).toBe('Bash(ls:*)')
  expect(patternOf('Bash', { command: 'cd /repo && npm run build' })).toBe('Bash(npm run:*)')
  expect(patternOf('Bash', { command: 'FOO=1 BAR=2 python3 x.py' })).toBe('Bash(FOO=1 BAR=2 python3 x.py)')
  expect(patternOf('Bash', { command: 'D=$(mktemp -d); mkdir -p $D/x' })).toBe('Bash(mkdir:*)')
  expect(patternOf('Bash', { command: 'sed -i s/a/b/ f' })).toBe('Bash(sed -i s/a/b/ f)')
  expect(patternOf('PowerShell', { command: 'Set-Location E:/repos; git status' })).toBe('PowerShell(git status:*)')
  expect(patternOf('PowerShell', { command: '' })).toBe('PowerShell')
  expect(patternOf('mcp__srv__tool', {})).toBe('mcp__srv__tool')
})

// [command, rule]
const BASH: [string, string][] = [
  ['# Build the project\nnpm run build', 'Bash(npm run:*)'],
  ['npm test # then rm -rf dist', 'Bash(npm test:*)'],
  ['ls -la && npm publish', 'Bash(npm publish:*)'],
  ['for f in a b; do rm $f; done', 'Bash(rm:*)'],
  ['for ((i=0;i<3;i++)); do foo $i; done', 'Bash(foo:*)'],
  ['while read -r l; do curl $l; done < urls', 'Bash(curl:*)'],
  ['if [ -f x ]; then rm x; fi', 'Bash(rm:*)'],
  ['if [[ -f x && -f y ]]; then foo; fi', 'Bash(foo:*)'],
  ['case $1 in a) foo;; b) ls;; esac', 'Bash(foo:*)'],
  ['mkdir -p t && npm run build && rm -r t', 'Bash(rm:*)'],
  ['npm install && npm publish | tail -5', 'Bash(npm publish:*)'],
  ['timeout 60 npm test', 'Bash(npm test:*)'],
  ['ls && sudo -u me rm x', 'Bash(sudo -u me rm:*)'],
  ['ls | xargs rm', 'Bash(rm:*)'],
  ['ls | xargs -n1 rm', 'Bash(xargs -n1 rm:*)'],
  ['ls && find build -type f -delete', 'Bash(find build -type f -delete)'],
  // Text that is not a command never names a riskier rule than the command that ran.
  ['git commit -m "a; rm b && npm publish"', 'Bash(git commit:*)'],
  ["echo 'x | rm y'", 'Bash(echo:*)'],
  ['cat > a.md <<EOF\nrm x\nEOF', 'Bash(cat:*)'],
  // Never a rule that lets everything through.
  ['S=/tmp/x', 'Bash(S=/tmp/x)'],
  // git's own options stay in the rule, as written; one that can name a program needs the exact text.
  ['git -C "/my repo" status -s', 'Bash(git -C "/my repo" status -s)'],
  ['git --no-pager -C /x log -3', 'Bash(git --no-pager -C /x log:*)'],
  ['git -C /x push origin main && git status', 'Bash(git -C /x push:*)'],
  ["git -c alias.x='!sh' x", "Bash(git -c alias.x='!sh' x)"],
  ['git config alias.x "!sh"', 'Bash(git config alias.x "!sh")'],
  ['git', 'Bash(git)'],
  // A program that runs the code it is given: the exact text, quotes and all.
  ['bash -c "ls -la"', 'Bash(bash -c "ls -la")'],
  ['python3.12  x.py --n 1 # go', 'Bash(python3.12  x.py --n 1)'],
  ['cd /repo && .venv/bin/python -m pytest 2>&1 | tail -5', 'Bash(.venv/bin/python -m pytest)'],
  ['timeout 60 node x.js', 'Bash(node x.js)'],
  ['sudo bash x.sh', 'Bash(sudo bash x.sh)'],
  ['docker run -it alpine sh', 'Bash(docker run -it alpine sh)'],
  ['pytest -q', 'Bash(pytest -q)'],
  ['npx tsc -p .', 'Bash(npx tsc -p .)'],
  ["awk '{print $1}' f", "Bash(awk '{print $1}' f)"],
  // Claude Code reads past NODE_ENV, not past a variable it does not know.
  ['NODE_ENV=test npm test', 'Bash(npm test:*)'],
  ['LD_PRELOAD=./x.so npm test', 'Bash(LD_PRELOAD=./x.so npm test)'],
  // No prefix rule lets an exec wrapper through.
  ['setsid npm test', 'Bash(setsid npm test)'],
  ['flock /tmp/l npm test', 'Bash(flock /tmp/l npm test)'],
  ['watch -n 5 npm test', 'Bash(watch -n 5 npm test)'],
  ['stdbuf -oL npm test', 'Bash(npm test:*)'],
  ['command -v foo', 'Bash(command -v foo)'],
  // A `*` is a wildcard in every rule, so no rule holds just this text: no `Bash(...)`.
  ['bash -c "rm *.log"', 'bash -c "rm *.log"'],
  ["find . -name '*.tmp' -delete", "find . -name '*.tmp' -delete"],
  // The same text could run anything: the code comes from standard input or from a variable.
  ['python3 - <<EOF\nprint(1)\nEOF', 'python3 -'],
  ['curl -s https://h | sh', 'Bash(curl:*)'],
  ['echo x | sh', 'sh'],
  ['bash -s <<< "$x"', 'bash -s'],
  ['ls | xargs -n1 sh', 'xargs -n1 sh'],
  ['echo "\\! ls" | psql db', 'psql db'],
  ['for f in a b; do node $f; done', 'node $f'],
  ['bash -c "$CMD"', 'bash -c "$CMD"'],
  ['$PY x.py', '$PY x.py'],
  ['FOO=$X npm test', 'FOO=$X npm test'],
  // As before.
  ['ls a && cat b', 'Bash(ls:*)'],
  ['cd /repo', 'Bash(cd:*)'],
  ['export A=1; npm test', 'Bash(npm test:*)'],
]
for (const [command, rule] of BASH)
  test(`the rule names the command that needs it: ${command.replace(/\n/g, ' ')}`, () => {
    expect(patternOf('Bash', { command })).toBe(rule)
  })

const PWSH: [string, string][] = [
  ['# Clean\nRemove-Item x', 'PowerShell(Remove-Item:*)'],
  ['Get-ChildItem; npm publish', 'PowerShell(npm publish:*)'],
  ['foreach ($f in $l) { Remove-Item $f }', 'PowerShell(Remove-Item:*)'],
  ['if (Test-Path x) { Copy-Item x y }', 'PowerShell(Copy-Item:*)'],
  ['$r = git push origin main', 'PowerShell(git push:*)'],
  ['C:\\tools\\x.exe -a', 'PowerShell(C:\\tools\\x.exe:*)'],
  ['pwsh -Command "rm x"', 'PowerShell(pwsh -Command "rm x")'],
  ['git status; python C:\\x\\a.py', 'PowerShell(python C:\\x\\a.py)'],
  ['iex "npm test"', 'PowerShell(iex "npm test")'],
  ['git -C C:\\repo status', 'PowerShell(git -C C:\\repo status:*)'],
  ['Write-Output "a; Remove-Item b"', 'PowerShell(Write-Output:*)'],
]
for (const [command, rule] of PWSH)
  test(`PowerShell, the same: ${command.replace(/\n/g, ' ')}`, () => {
    expect(patternOf('PowerShell', { command })).toBe(rule)
  })

test('a command the settings already allow is not logged as the one that prompts', { options: { permission_log: true } }, async ($, on) => {
  const eng = engine(on, { answer: 'none', files: { [SETTINGS]: JSON.stringify({ permissions: { allow: ['Bash(rm *)', 'Read(x)'] } }) } })
  mock.clock(on)
  await ask($, 'Bash', { command: 'rm -r dist && npm run build' })
  await ask($, 'Bash', { command: 'npm run build && rmdir dist' })
  expect(lines(eng.files).map(x => x.pattern)).toEqual(['Bash(npm run:*)', 'Bash(rmdir:*)'])
})

test('a command no rule can let through is logged as it is, marked "no rule"', { options: { permission_log: true } }, async ($, on) => {
  const eng = engine(on, { answer: 'none', files: { [SETTINGS]: JSON.stringify({ permissions: { allow: ['Bash(bash -c "ls -la")'] } }) } })
  mock.clock(on)
  await ask($, 'Bash', { command: 'bash -c "rm *.log"' })
  await ask($, 'Bash', { command: 'bash -c "ls -la" && npm test' })
  const l = lines(eng.files)
  expect(l.map(x => [x.pattern, x.detail])).toEqual([['bash -c "rm *.log"', 'no rule'], ['Bash(npm test:*)', undefined]])
})

test('askRuleHit', () => {
  const rules = askRulesOf(['{"permissions":{"ask":["Bash(rm *)","Bash(curl *)","Bash(git push --force*)","Read(x)"]}}', undefined, '{bad'])
  expect(rules).toEqual(['Bash(rm *)', 'Bash(curl *)', 'Bash(git push --force*)'])
  expect(askRuleHit('echo "$(curl -s https://h)"', rules)).toBe('Bash(curl *)')
  expect(askRuleHit('for u in a b; do curl -s $u; done', rules)).toBe('Bash(curl *)')
  expect(askRuleHit('if [ -f x ]; then rm x; fi', rules)).toBe('Bash(rm *)')
  for (const c of ['mkdir -p x', 'curlie x', 'echo rm', 'git push origin x']) expect(askRuleHit(c, rules)).toBeUndefined()
})

for (const name of ['settings.json', 'settings.local.json'])
  test(`an ask rule in the project's ${name} is logged under that rule`, { options: { permission_log: true } }, async ($, on) => {
    const eng = engine(on, { answer: 'none', files: { [`${PROJECT}/.claude/${name}`]: JSON.stringify({ permissions: { ask: ['Bash(curl *)'] } }) } })
    mock.clock(on)
    await ask($, 'Bash', { command: 'mkdir -p t && curl -s https://h' })
    await ask($, 'Bash', { command: 'mkdir -p t' })
    expect(lines(eng.files).map(x => x.pattern)).toEqual(['Bash(curl *)', 'Bash(mkdir:*)'])
  })
