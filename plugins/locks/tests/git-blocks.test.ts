import { expect, test } from 'claude-code/testing'
import { gitBlocks } from '../hooks/git-blocks'
import { HOME, asked, bash, denied, engine, passes } from './engine'

// The hard blocks, through the whole plugin, then the reader alone.

const blocked: [string, string][] = [
  ['git push --force origin main', 'force-push'],
  ['git push -f origin main', 'force-push'],
  ['git push -fu origin feat', 'force-push'],
  ['git push -4f origin main', 'force-push'],
  ['git push -f4 origin main', 'force-push'],
  ['git push -4d origin old', 'push-delete'],
  ['bash -ce "git reset --hard"', 'reset-hard'],
  ['bash -cx "git reset --hard"', 'reset-hard'],
  ['bash -c -- "git reset --hard"', 'reset-hard'],
  ['bash -restricted -c "git reset --hard"', 'reset-hard'],
  ['bash -c -x "git reset --hard"', 'reset-hard'],
  ['bash -c -e -- "git reset --hard"', 'reset-hard'],
  ['bash -co pipefail "git reset --hard"', 'reset-hard'],
  ['bash -o pipefail -c "git reset --hard"', 'reset-hard'],
  ['bash --rcfile x -lc "git reset --hard"', 'reset-hard'],
  ['bash --norc -norc -c "git reset --hard"', 'reset-hard'],
  ['git push --force-with-lease origin main', 'force-push'],
  ['git push --force-with-lease=main:abc origin main', 'force-push'],
  ['git push --mirror backup', 'force-push'],
  ['git push origin +main', 'force-push'],
  ['git push origin --delete old', 'push-delete'],
  ['git push origin :old', 'push-delete'],
  ['git -C ~/repo push -f', 'force-push'],
  ['git reset --hard origin/main', 'reset-hard'],
  ['cd /tmp/repo && git reset --hard HEAD~1', 'reset-hard'],
  ['git branch -D old', 'branch-force-delete'],
  ['git branch --delete --force old', 'branch-force-delete'],
  ['git branch -d -f old', 'branch-force-delete'],
  ['git clean -fdx', 'clean-force'],
  ['git clean -f', 'clean-force'],
  ["git filter-branch --tree-filter 'rm x' HEAD", 'history-rewrite'],
  ['git filter-repo --path secrets --invert-paths', 'history-rewrite'],
  ['git reflog expire --expire=now --all', 'reflog-expire'],
  ['git gc --prune=now', 'gc-prune'],
  ['git prune', 'prune'],
  ['git checkout -- .', 'discard-all'],
  ['git checkout .', 'discard-all'],
  ['git restore .', 'discard-all'],
  ['git restore --worktree --staged :/', 'discard-all'],
  ['git checkout -f', 'discard-all'],
  ['git checkout -qf main', 'discard-all'],
  ['git checkout --force main', 'discard-all'],
  ['git checkout -fb fix', 'discard-all'],
  ['git switch -f main', 'discard-all'],
  ['git switch --discard-changes main', 'discard-all'],
  ['git restore "**"', 'discard-all'],
  ['git restore ./*', 'discard-all'],
  ['git reset --har HEAD~1', 'reset-hard'],
  ['git clean --forc', 'clean-force'],
  ['git push --mirro backup', 'force-push'],
  ['git push --del origin old', 'push-delete'],
  ['git stash clear', 'stash-drop'],
  ['git stash drop stash@{0}', 'stash-drop'],
  ['bash -c "git push --force"', 'force-push'],
  ['sudo git reset --hard', 'reset-hard'],
  ['echo start && git push -f && echo done', 'force-push'],
  ['echo "$(git stash clear)"', 'stash-drop'],
  ['/usr/bin/git reset --hard', 'reset-hard'],
  ['cmd /c git reset --hard', 'reset-hard'],
  ['flock f git push --force', 'force-push'],
  ['find . -exec git reset --hard \\;', 'reset-hard'],
]
for (const [command, id] of blocked)
  test(`hard block ${id}: ${command}`, async ($, on) => {
    await denied($, engine(on), bash(command), id)
  })

const passing = [
  'git push origin main',
  'git push -u origin feat',
  'git commit -m "fix: push --force no longer needed"',
  "git commit -m 'git reset --hard is gone'",
  'echo "git push -f origin main"',
  'grep "git push --force" notes.md',
  'find . -exec grep "git push --force" {} \\;',
  'git log --grep "push --force"',
  'git reset HEAD~1',
  'git reset --soft HEAD~1',
  'git branch -d merged',
  'git clean -n',
  'git checkout main',
  'git checkout -- app/x.py',
  'git checkout -f -- app/x.py',
  'git checkout -f main app/x.py',
  'git checkout -bfix',
  'git checkout -b fix',
  'git switch -cfix',
  'git switch main',
  'git switch --detach main',
  'git reset --help',
  'git push --dry-run origin main',
  'git restore --staged .',
  'git restore notes/a.md',
  'git gc',
  'git reflog',
  'git stash',
  'git stash list',
  'git prune --dry-run',
  "cat > /tmp/n.md <<'EOF'\ngit push --force\nEOF",
]
for (const command of passing)
  test(`passes: ${command.split('\n')[0]}`, async ($, on) => {
    await passes($, engine(on), bash(command))
  })

test('PowerShell: a backslash path and the call operator still read as git', async ($, on) => {
  const eng = engine(on)
  await denied($, eng, { tool: 'PowerShell', command: 'Set-Location C:\\repo; & git.exe reset --hard' }, 'reset-hard')
  const r = await $.tool.call({ tool: 'PowerShell', command: 'pwsh -Command "git push --force"' })
  expect(r.text).toContain('locks [force-push]')
})

test('a block switched off by the option passes; the others still deny', { options: { hard_blocks_off: 'force-push, reset-hard' } }, async ($, on) => {
  const eng = engine(on)
  await passes($, eng, bash('git push --force origin feat'))
  const r = await $.tool.call(bash('git clean -fd'))
  expect(r.text).toContain('locks [clean-force]')
})

test('hard_blocks off switches every block off', { options: { hard_blocks: false } }, async ($, on) => {
  await passes($, engine(on), bash('git reset --hard && git clean -fdx'))
})

test('locks.json hardBlocks: false switches one off, "ask" asks', async ($, on) => {
  const eng = engine(on, { files: { [`${HOME}/.claude/locks.json`]: JSON.stringify({ hardBlocks: { 'reset-hard': false, 'force-push': 'ask' } }) } })
  await passes($, eng, bash('git reset --hard'))
  const r = await $.tool.call(bash('git push -f'))
  expect(eng.asks).toHaveLength(1)
  expect(eng.asks[0]).toContain('locks [force-push]')
  expect(r.isError).toBe(true)
})

test('a project locks.json cannot switch a hard block off', async ($, on) => {
  const eng = engine(on, { files: { '/work/app/.claude/locks.json': JSON.stringify({ hardBlocks: { 'reset-hard': false } }) } })
  await denied($, eng, bash('git reset --hard'), 'reset-hard')
})

test('locks-file: a file tool editing a locks.json asks', async ($, on) => {
  const eng = engine(on)
  await asked($, eng, { tool: 'Write', file_path: `${HOME}/.claude/locks.json`, content: '{}' }, 'locks-file')
})

test('gitBlocks reports each block once, in order', () => {
  expect(gitBlocks('git reset --hard; git clean -f; git reset --hard').map(h => h.id)).toEqual(['reset-hard', 'clean-force'])
  for (const c of ['git status && git diff', 'git push -4 origin main', 'bash -c "git status"', 'bash tools/run.sh -check "git reset --hard"', 'bash -restricted script.sh', 'bash -ce -- "git status"']) expect(gitBlocks(c)).toEqual([])
})
