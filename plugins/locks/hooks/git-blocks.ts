import { parse, unwrap } from './shared/shell'
import { toBash } from './shared/powershell'

// The hard blocks: git commands that rewrite or drop history or uncommitted
// work, in any repo. Each has an id the user can switch off (or turn into an
// ask) in ~/.claude/locks.json `hardBlocks` or the plugin's `hard_blocks_off`
// option. The command is parsed, not grepped: a commit message or an echo that
// only mentions `git push --force` passes; `bash -c`, `eval`, `$( )`,
// `cmd /c`, `pwsh -Command`, `sudo` and `xargs` wrappers are opened up.

export type BlockId =
  | 'force-push' | 'push-delete' | 'reset-hard' | 'branch-force-delete' | 'clean-force' | 'history-rewrite'
  | 'reflog-expire' | 'gc-prune' | 'prune' | 'stash-drop' | 'discard-all' | 'locks-file'

// Every block denies by default but locks-file, which asks.
export const BLOCKS: Record<BlockId, string> = {
  'locks-file': 'a file tool is changing a locks.json lock table',
  'force-push': 'git push --force, -f, --force-with-lease, --mirror or a +refspec overwrites remote history',
  'push-delete': 'git push --delete, -d, --prune or a :ref deletes remote branches or tags',
  'reset-hard': 'git reset --hard throws away uncommitted work',
  'branch-force-delete': 'git branch -D (or -d --force) deletes a branch that may hold unmerged commits',
  'clean-force': 'git clean -f deletes untracked files for good',
  'history-rewrite': 'git filter-branch and git filter-repo rewrite every commit',
  'reflog-expire': 'git reflog expire or delete drops the safety net for lost commits',
  'gc-prune': 'git gc --prune=now deletes unreachable commits at once',
  'prune': 'git prune deletes unreachable objects',
  'stash-drop': 'git stash drop or clear deletes stashed work',
  'discard-all': 'git checkout or restore of the whole tree (. :/ *) throws away every uncommitted change',
}

export type Hit = { id: BlockId; what: string }

// git's subcommand and its arguments, global options skipped.
function gitSub(args: string[]): { sub: string; rest: string[] } {
  let i = 0
  while (i < args.length && (args[i] ?? '').startsWith('-')) {
    const a = args[i] ?? ''
    i += /^(-C|-c|--git-dir|--work-tree|--namespace|--super-prefix|--config-env)$/.test(a) ? 2 : 1
  }
  return { sub: args[i] ?? '', rest: args.slice(i + 1) }
}

const PUSH_TAKES = /^(-o|--push-option|--repo|--receive-pack|--exec)$/
const WHOLE_TREE = new Set(['.', './', ':/', ':/*', '*', ':(top)'])

/** The hard block a git command (its words after `git`) hits, or undefined. */
export function gitBlock(args: string[]): Hit | undefined {
  const { sub, rest } = gitSub(args)
  const flags = rest.filter(a => a.startsWith('-'))
  const has = (re: RegExp) => flags.some(a => re.test(a))
  const hit = (id: BlockId, what: string): Hit => ({ id, what: what.trim() })
  switch (sub) {
    case 'push': {
      if (has(/^(--force|--force-with-lease(=.*)?|--mirror)$/) || has(/^-[a-zA-Z]*f[a-zA-Z]*$/)) return hit('force-push', `git push ${flags.join(' ')}`)
      if (has(/^(--delete|--prune)$/) || has(/^-[a-zA-Z]*d[a-zA-Z]*$/)) return hit('push-delete', `git push ${flags.join(' ')}`)
      const ops: string[] = []
      for (let i = 0; i < rest.length; i++) {
        const a = rest[i] ?? ''
        if (PUSH_TAKES.test(a)) i++
        else if (!a.startsWith('-')) ops.push(a)
      }
      const ref = ops.slice(1).find(o => o.startsWith('+') || o.startsWith(':'))
      if (!ref) return undefined
      return ref.startsWith('+') ? hit('force-push', `git push with a forced refspec ${ref}`) : hit('push-delete', `git push deleting a remote ref ${ref}`)
    }
    case 'reset':
      return has(/^--hard$/) ? hit('reset-hard', 'git reset --hard') : undefined
    case 'branch':
      if (has(/^-[a-zA-Z]*D/)) return hit('branch-force-delete', 'git branch -D')
      return has(/^(-[a-zA-Z]*d[a-zA-Z]*|--delete)$/) && has(/^(-[a-zA-Z]*f[a-zA-Z]*|--force)$/)
        ? hit('branch-force-delete', 'git branch --delete --force')
        : undefined
    case 'clean':
      return has(/^(-[a-zA-Z]*f[a-zA-Z]*|--force)$/) ? hit('clean-force', `git clean ${flags.join(' ')}`) : undefined
    case 'filter-branch':
    case 'filter-repo':
      return hit('history-rewrite', `git ${sub}`)
    case 'reflog':
      return rest[0] === 'expire' || rest[0] === 'delete' ? hit('reflog-expire', `git reflog ${rest[0]}`) : undefined
    case 'gc':
      return has(/^--prune=(now|all)$/) || (rest.includes('--prune') && /^(now|all)$/.test(rest[rest.indexOf('--prune') + 1] ?? ''))
        ? hit('gc-prune', 'git gc --prune=now')
        : undefined
    case 'prune':
      return has(/^(-n|--dry-run)$/) ? undefined : hit('prune', 'git prune')
    case 'stash':
      return rest[0] === 'clear' || rest[0] === 'drop' ? hit('stash-drop', `git stash ${rest[0]}`) : undefined
    case 'checkout':
    case 'restore': {
      if (sub === 'restore' && has(/^(-S|--staged)$/) && !has(/^(-W|--worktree)$/)) return undefined
      const dd = rest.indexOf('--')
      const paths = dd >= 0 ? rest.slice(dd + 1) : rest.filter(a => !a.startsWith('-'))
      const whole = paths.find(p => WHOLE_TREE.has(p))
      return whole ? hit('discard-all', `git ${sub} ${whole} (every file)`) : undefined
    }
    default:
      return undefined
  }
}

const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh'])
const headOf = (w: string | undefined) => (w ?? '').replace(/\\/g, '/').replace(/^.*\//, '').toLowerCase().replace(/\.(exe|cmd|bat)$/, '')

// Command substitutions left inside quoted words: "$(...)" and `...`.
function substitutions(w: string): string[] {
  const out: string[] = []
  for (let i = 0; i < w.length; i++) {
    if (w[i] === '$' && w[i + 1] === '(') {
      let d = 1
      let j = i + 2
      for (; j < w.length && d; j++) d += w[j] === '(' ? 1 : w[j] === ')' ? -1 : 0
      out.push(w.slice(i + 2, d ? j : j - 1))
      i = j - 1
    } else if (w[i] === '`') {
      const j = w.indexOf('`', i + 1)
      out.push(w.slice(i + 1, j < 0 ? w.length : j))
      i = j < 0 ? w.length : j
    }
  }
  return out
}

/** Every simple command a Bash line runs, wrappers off; the first non-undefined answer of `fn` ends the walk. */
export function eachCommand<T>(command: string, fn: (w: string[]) => T | undefined, depth = 0): T | undefined {
  if (depth > 3) return undefined
  for (const s of parse(command)) {
    for (const word of s.words)
      for (const inner of substitutions(word)) {
        const r = eachCommand(inner, fn, depth + 1)
        if (r !== undefined) return r
      }
    const w = unwrap(s.words)
    const head = headOf(w[0])
    let inner: string | undefined
    if (SHELLS.has(head)) {
      const ci = w.slice(1).findIndex(a => /^-[a-z]*c$/.test(a))
      if (ci >= 0) inner = w[ci + 2] ?? ''
    } else if (head === 'eval') inner = w.slice(1).join(' ')
    else if (head === 'cmd') {
      const i = w.findIndex((a, k) => k > 0 && /^\/{1,2}[ck]$/i.test(a))
      if (i > 0) inner = w.slice(i + 1).join(' ')
    } else if (head === 'pwsh' || head === 'powershell') {
      const i = w.findIndex((a, k) => k > 0 && /^-(c|command)$/i.test(a))
      if (i > 0) {
        inner = w.slice(i + 1).join(' ')
        try {
          inner = toBash(inner)
        } catch {}
      }
    }
    if (inner !== undefined) {
      const r = eachCommand(inner, fn, depth + 1)
      if (r !== undefined) return r
      continue
    }
    const r = fn(w)
    if (r !== undefined) return r
  }
  return undefined
}

/** Every hard block a shell command hits, PowerShell read as the Bash line it amounts to. */
export function gitBlocks(command: string, shell: 'Bash' | 'PowerShell' = 'Bash'): Hit[] {
  let text = command
  if (shell === 'PowerShell') {
    try {
      text = toBash(command)
    } catch {}
  }
  const hits: Hit[] = []
  eachCommand(text, w => {
    if (headOf(w[0]) !== 'git') return undefined
    const h = gitBlock(w.slice(1))
    if (h && !hits.some(x => x.id === h.id)) hits.push(h)
    return undefined
  })
  return hits
}
