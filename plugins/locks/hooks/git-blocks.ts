import { SHELLS, bare, headOf, lead, openRunner, parse } from './shared/shell'
import { toBash } from './shared/powershell'

// The hard blocks: git commands that rewrite or drop history or uncommitted
// work, in any repo. Each has an id the user can switch off (or turn into an
// ask) in ~/.claude/locks.json `hardBlocks` or the plugin's `hard_blocks_off`
// option. The command is parsed, not grepped: a commit message or an echo that
// only mentions `git push --force` passes; `bash -c`, `eval`, `$( )`,
// `cmd /c`, `pwsh -Command`, `find -exec`, git's own runners (`submodule foreach`)
// and every program in shell.ts ROWS (`sudo`, `flock`, `watch`) are opened up.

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
  'discard-all': 'git checkout or restore of the whole tree (. :/ *), or a forced checkout or switch (-f), throws away every uncommitted change',
}

export type Hit = { id: BlockId; what: string }

// git's subcommand and its arguments, global options skipped.
function gitSub(args: string[]): { sub: string; rest: string[] } {
  let i = 0
  while (i < args.length && (args[i] ?? '').startsWith('-')) {
    const a = args[i] ?? ''
    i += /^(-C|-c|--git-dir|--work-tree|--namespace|--super-prefix|--config-env)$/.test(a) ? 2 : 1
  }
  return { sub: bare(args[i] ?? ''), rest: args.slice(i + 1) }
}

const PUSH_TAKES = /^(-o|--push-option|--repo|--receive-pack|--exec)$/
const WHOLE_TREE = new Set(['.', ':/', ':/*', '*', '**', ':(top)'])
// `./`, `./*` and `./.` name the same files as `.` and `*`.
const treePath = (p: string) => p.replace(/^(?:\.\/+)+/, '') || '.'

/** Matches a long option as git reads it: whole, or cut to `min` letters or more (`--har` is `--hard`). */
const long = (name: string, min: number): RegExp =>
  new RegExp(`^--${name.slice(0, min)}${[...name.slice(min)].reduceRight((rest, c) => `(?:${c}${rest})?`, '')}$`)
const HARD = long('hard', 1)
const MIRROR = long('mirror', 1)
const PUSH_DELETE = long('delete', 2)
const PUSH_PRUNE = long('prune', 3)
const FORCE = long('force', 1)
const BRANCH_FORCE = long('force', 4) // `--for` could be `--format`
const DISCARD = long('discard-changes', 2)

/** The hard block a git command (its words after `git`) hits, or undefined. */
export function gitBlock(args: string[]): Hit | undefined {
  const { sub, rest } = gitSub(args)
  const flags = rest.filter(a => a.startsWith('-')).map(bare)
  const action = bare(rest[0] ?? '')
  const has = (re: RegExp) => flags.some(a => re.test(a))
  const hit = (id: BlockId, what: string): Hit => ({ id, what: what.trim() })
  switch (sub) {
    case 'push': {
      if (has(/^(--force|--force-w[a-z-]*(=.*)?)$/) || has(MIRROR) || has(/^-[a-zA-Z0-9]*f[a-zA-Z0-9]*$/)) return hit('force-push', `git push ${flags.join(' ')}`)
      if (has(PUSH_DELETE) || has(PUSH_PRUNE) || has(/^-[a-zA-Z0-9]*d[a-zA-Z0-9]*$/)) return hit('push-delete', `git push ${flags.join(' ')}`)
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
      return has(HARD) ? hit('reset-hard', 'git reset --hard') : undefined
    case 'branch':
      if (has(/^-[a-zA-Z]*D/)) return hit('branch-force-delete', 'git branch -D')
      return has(/^(-[a-zA-Z]*d[a-zA-Z]*|--delete)$/) && (has(/^-[a-zA-Z]*f[a-zA-Z]*$/) || has(BRANCH_FORCE))
        ? hit('branch-force-delete', 'git branch --delete --force')
        : undefined
    case 'clean':
      return has(/^-[a-zA-Z]*f[a-zA-Z]*$/) || has(FORCE) ? hit('clean-force', `git clean ${flags.join(' ')}`) : undefined
    case 'filter-branch':
    case 'filter-repo':
      return hit('history-rewrite', `git ${sub}`)
    case 'reflog':
      return action === 'expire' || action === 'delete' ? hit('reflog-expire', `git reflog ${action}`) : undefined
    case 'gc':
      return has(/^--prune=(now|all)$/) || (rest.includes('--prune') && /^(now|all)$/.test(rest[rest.indexOf('--prune') + 1] ?? ''))
        ? hit('gc-prune', 'git gc --prune=now')
        : undefined
    case 'prune':
      return has(/^(-n|--dry-run)$/) ? undefined : hit('prune', 'git prune')
    case 'stash':
      return action === 'clear' || action === 'drop' ? hit('stash-drop', `git stash ${action}`) : undefined
    case 'switch':
      // In a cluster, c and C take the rest as the new branch's name: `-cfix` forces nothing.
      return has(/^-[^-cC]*f/) || has(FORCE) || has(DISCARD) ? hit('discard-all', `git switch ${flags.join(' ')}`) : undefined
    case 'checkout':
    case 'restore': {
      if (sub === 'restore' && has(/^(-S|--staged)$/) && !has(/^(-W|--worktree)$/)) return undefined
      const dd = rest.indexOf('--')
      const paths = dd >= 0 ? rest.slice(dd + 1) : rest.filter(a => !a.startsWith('-'))
      const whole = paths.find(p => WHOLE_TREE.has(treePath(p)))
      if (whole) return hit('discard-all', `git ${sub} ${whole} (every file)`)
      // A forced checkout with no file named resets every file; b and B take the rest of a cluster as a name.
      const forced = sub === 'checkout' && (has(/^-[^-bB]*f/) || has(FORCE))
      const makes = has(/^-[^-]*[bB]$/) // the next word is the new branch, not a file
      return forced && dd < 0 && paths.length <= (makes ? 2 : 1) ? hit('discard-all', `git checkout ${flags.join(' ')}`) : undefined
    }
    default:
      return undefined
  }
}

/** The command line a shell, eval or a PowerShell runner is given, or undefined for any other program. */
function shellText(w: string[]): string | undefined {
  const head = headOf(w[0])
  if (SHELLS.has(head)) {
    // Options come first, -c in any cluster of them (-ce, -xc, -co pipefail); the command is the first word after them.
    let hasC = false
    let i = 1
    for (; /^[-+]/.test(w[i] ?? ''); i++) {
      const a = w[i] ?? ''
      if (a === '--' || a === '-') { i++; break }
      if (/^--?(?:rcfile|init-file)$/.test(a)) i++
      else if (!/^--|^-(?:norc|restricted|login|noprofile|noediting|posix|verbose|debugger)$/.test(a)) {
        if (/^-[a-zA-Z]*c/.test(a)) hasC = true
        i += a.match(/[oO]/g)?.length ?? 0 // -o and -O each take a word
      }
    }
    return hasC ? w[i] ?? '' : undefined
  }
  if (head === 'eval') return w.slice(1).join(' ')
  if (head === 'trap') return w[1] === '--' ? w[2] : w[1]
  if (head === 'iex' || head === 'invoke-expression') return psText(w.slice(1).filter(a => !/^-c(ommand)?$/i.test(a)).join(' '))
  if (head === 'start-process' || head === 'saps')
    return w.slice(1).filter(a => !/^-(FilePath|ArgumentList|Args|NoNewWindow|Wait|PassThru)$/i.test(a)).join(' ').replace(/,/g, ' ')
  if (head === 'cmd') {
    const i = w.findIndex((a, k) => k > 0 && /^\/{1,2}[ck]$/i.test(a))
    return i > 0 ? w.slice(i + 1).join(' ') : undefined
  }
  if (head === 'pwsh' || head === 'powershell') {
    const i = w.findIndex((a, k) => k > 0 && /^-(c|command)$/i.test(a))
    return i > 0 ? psText(w.slice(i + 1).join(' ')) : undefined
  }
  return undefined
}

function psText(text: string): string {
  try {
    return toBash(text)
  } catch {
    return text
  }
}

/** The command lines git itself runs: `submodule foreach`, `rebase --exec`, `bisect run`. */
function gitRuns(args: string[]): string[] {
  const { sub, rest } = gitSub(args)
  if (sub === 'submodule') {
    const i = rest.indexOf('foreach')
    return i < 0 ? [] : [rest.slice(i + 1).filter((a, k, l) => !(a.startsWith('-') && l.slice(0, k).every(b => b.startsWith('-')))).join(' ')]
  }
  if (sub === 'bisect') return rest[0] === 'run' ? [rest.slice(1).join(' ')] : []
  if (sub !== 'rebase') return []
  return rest.flatMap((a, i) => {
    if (a === '-x' || a === '--exec') return [rest[i + 1] ?? '']
    const own = /^(?:-x|--exec=)([\s\S]+)$/.exec(a)?.[1]
    return own ? [own] : []
  })
}

// One command's words: what its runners, shells and git run in turn, then the command itself.
function eachIn<T>(words: string[], fn: (w: string[]) => T | undefined, depth: number): T | undefined {
  let w = lead(words)
  for (;;) {
    const o = openRunner(w)
    if (!o) break
    for (const c of o.commands) {
      const r = eachIn(c, fn, depth + 1)
      if (r !== undefined) return r
    }
    for (const t of o.texts) {
      const r = eachCommand(t, fn, depth + 1)
      if (r !== undefined) return r
    }
    w = lead(o.rest)
  }
  const inner = shellText(w)
  if (inner !== undefined) return eachCommand(inner, fn, depth + 1)
  for (const t of headOf(w[0]) === 'git' ? gitRuns(w.slice(1)) : []) {
    const r = eachCommand(t, fn, depth + 1)
    if (r !== undefined) return r
  }
  return fn(w)
}

/** Every simple command a Bash line runs, wrappers off; the first non-undefined answer of `fn` ends the walk. */
export function eachCommand<T>(command: string, fn: (w: string[]) => T | undefined, depth = 0): T | undefined {
  if (depth > 10) return undefined
  for (const s of parse(command)) {
    for (const inner of s.subs) {
      const r = eachCommand(inner, fn, depth + 1)
      if (r !== undefined) return r
    }
    const r = eachIn(s.words, fn, depth)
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
