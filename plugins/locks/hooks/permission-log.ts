import type { EngineInterface } from 'claude-code'

import { toBash } from './shared/powershell'
import { bare, headOf as nameOf, isRunner, parse, unwrap } from './shared/shell'

// The permission log (off by default): one JSON line for each permission prompt that reaches you,
// main thread and subagents, with the rule that prompt would need in permission-rule syntax
// (`Bash(git push:*)`, `WebFetch(domain:example.com)`): a prefix rule where that is safe, else the
// command's exact text (`Bash(python3 x.py)`), and the bare command when no rule can let it through. A prompt that a hook or rule beneath
// answered never reached you and is not logged. Nothing is ever written to settings.json: read the
// log and add the rules you want yourself.

/** Tools whose second word is a subcommand that belongs in the rule: `git push`, `npm run`. */
const SUBCOMMAND_TOOLS = new Set([
  'git', 'gh', 'npm', 'pnpm', 'yarn', 'bun', 'npx', 'docker', 'kubectl', 'brew', 'cargo', 'go', 'pip', 'pip3',
  'uv', 'poetry', 'aws', 'gcloud', 'az', 'claude', 'terraform', 'make', 'systemctl', 'launchctl',
  'defaults', 'deno', 'dotnet', 'swift', 'xcrun', 'gem', 'bundle', 'rails', 'mix', 'helm', 'pulumi', 'vercel',
])

const base = (word: string): string => word.replace(/^.*[\\/]/, '')

/** The command's segments, split on && || ; | and newlines (quotes are not parsed). */
const segments = (command: string): string[] =>
  command.split(/&&|\|\||[;|\n]/).map(s => s.trim()).filter(Boolean)

/** Leading NAME=value assignments, values quoted or $(...) included (`D=$(mktemp -d)`). */
const LEADING_ASSIGNMENTS = /^(?:[A-Za-z_][A-Za-z0-9_]*\+?=(?:"[^"]*"|'[^']*'|\$\([^)]*\)|`[^`]*`|[^\s'"`])*(?:\s+|$))+/

/**
 * Commands that never need a prompt of their own and only set up the shell: `export NAME=value`,
 * `set -e`. The rule comes from the command after them, so a one-off value such as a session's
 * scratchpad path never becomes a rule that can never match again.
 */
const SETUP = new Set(['set', 'setopt', 'unsetopt', 'export', 'typeset', 'declare', 'local', 'readonly'])

const SED_HEADS = new Set(['sed', 'gsed'])

/**
 * `--in-place` or `-i` when sed's arguments hold an in-place flag, else undefined. Covers `-i`,
 * `-i.bak`, `-i ''`, BSD `-I`, short clusters like `-ni` or `-Ei`, and `--in-place[=SUF]`. In a
 * short cluster, -e, -f and -l take the rest as their argument, so the scan stops there.
 */
export const sedInPlaceFlag = (args: string[]): '-i' | '--in-place' | undefined => {
  for (const arg of args) {
    if (arg === '--') break
    if (/^--in-place(=|$)/.test(arg)) return '--in-place'
    if (!/^-[A-Za-z]/.test(arg)) continue
    for (const c of arg.slice(1)) {
      if (c === 'i' || c === 'I') return '-i'
      if (c === 'e' || c === 'f' || c === 'l' || !/[A-Za-z]/.test(c)) break
    }
  }
  return undefined
}

// Shell words that open or close a block and are no command: `for f in a b`, `done`, `[[ -f x ]]`.
const BLOCK = new Set(['for', 'select', 'case', 'esac', 'fi', 'done', 'do', 'then', 'else', 'function', '[', '[['])
const PS_BLOCK = new Set([...BLOCK, 'foreach', 'if', 'elseif', 'while', 'until', 'switch', 'try', 'catch', 'finally', 'param', 'begin', 'process', 'end', 'trap', 'return'])
// How Claude Code matches a Bash rule (https://code.claude.com/docs/en/permissions, Bash):
//   - it reads past these wrappers, and past xargs with no flags
//   - an allow rule reads past known-safe variables only; NODE_ENV is the one the docs name
//   - a prefix rule never lets through an exec wrapper (watch, setsid, flock) or a find that acts,
//     only the exact text does
//   - `*` is always a wildcard, so a command with one in it has no exact rule
const READ_PAST = new Set(['timeout', 'time', 'nice', 'nohup', 'stdbuf', 'command', 'builtin', 'noglob'])
const SAFE_VARS = new Set(['NODE_ENV'])
/** Runners a prefix rule may start with, written out: `sudo rm`. Any other runner needs the exact text. */
const NAMED = new Set(['sudo', 'env', 'exec', 'caffeinate', 'xargs'])

// Programs whose arguments can hold or name code to run, so `Bash(python3:*)` would allow anything.
const RUNS_CODE = new Set([
  'bash', 'sh', 'zsh', 'dash', 'ksh', 'ash', 'mksh', 'fish', 'csh', 'tcsh', 'cmd', 'pwsh', 'powershell', 'eval', 'source', '.', 'trap',
  'python', 'py', 'pypy', 'ipython', 'node', 'nodejs', 'tsx', 'ts-node', 'deno', 'bun', 'perl', 'ruby', 'irb', 'php', 'lua', 'luajit', 'r', 'rscript', 'julia',
  'groovy', 'java', 'jshell', 'scala', 'tclsh', 'wish', 'expect', 'osascript', 'guile', 'ghci', 'runghc', 'erl', 'elixir', 'iex', 'awk', 'gawk', 'mawk', 'nawk',
  'sed', 'gsed', 'fd', 'fdfind', 'rg', 'sort', 'tar', 'gtar', 'bsdtar', 'zip', 'rsync', 'ssh', 'scp', 'sftp', 'vi', 'vim', 'nvim', 'view', 'ex', 'ed', 'emacs',
  'less', 'more', 'man', 'gdb', 'lldb', 'sqlite3', 'psql', 'mysql', 'make', 'gmake', 'just', 'cmake', 'ninja', 'npx', 'pnpx', 'bunx', 'uvx', 'pipx', 'claude',
  'go', 'xcrun', 'direnv', 'devbox', 'mise', 'asdf', 'nix', 'nix-shell', 'tmux', 'screen', 'at', 'batch', 'crontab', 'hyperfine', 'docker-compose', 'gosu',
  'pytest', 'py.test', 'tox', 'nox', 'jest', 'vitest', 'mocha', 'bazel', 'gradle', 'gradlew', 'mvn', 'mvnw',
  'invoke-expression', 'start-process', 'saps', 'start', 'invoke-command', 'icm', 'start-job', 'sajb', 'invoke-item', 'ii', 'add-type', 'new-object',
  'foreach-object', 'where-object', '%', '?', 'foreach', 'where', 'measure-command',
])
// The same for one subcommand: `docker run`, `git config` (an alias or a pager is a command line).
const PACKAGES = /^(exec|x|dlx|install|i|in|add|ci|create|init|node|it|install-test|update|up|upgrade|link|explore)$/
const SUBS_RUN_CODE: Record<string, RegExp> = {
  git: /^(config|bisect|rebase|submodule|filter-branch|difftool|mergetool|grep)$/,
  npm: PACKAGES, pnpm: PACKAGES, yarn: PACKAGES,
  pip: /^(install|download|wheel)$/, uv: /^(run|pip|add|tool|sync|x)$/, poetry: /^(run|add|install)$/, gem: /^(install|exec)$/,
  bundle: /^(exec|install|config)$/, brew: /^(install|reinstall|ruby|sh)$/, cargo: /^(run|r|install)$/, rails: /^(runner|r|console|c)$/,
  mix: /^(run|eval|do)$/, dotnet: /^(run|exec|script|tool|fsi)$/, swift: /^(run|repl|script)$/,
  docker: /^(run|exec|compose|build|buildx|container)$/, kubectl: /^(run|exec|debug)$/, gcloud: /^compute$/, gh: /^(extension|ext|alias|codespace|cs)$/,
  systemctl: /^(edit|link)$/, launchctl: /^(submit|load|bootstrap)$/, helm: /^plugin$/,
}

// The code these run can come from standard input, which no rule sees: `curl x | sh`, `python3 - <<EOF`.
const FROM_STDIN = /^(bash|sh|zsh|dash|ksh|ash|mksh|fish|csh|tcsh|cmd|pwsh|powershell|python|py|pypy|ipython|node|nodejs|tsx|ts-node|deno|bun|perl|ruby|irb|php|lua|luajit|r|rscript|julia|tclsh|expect|osascript|guile|ghci|elixir)$/
const ALWAYS_STDIN = /^(psql|mysql|sqlite3|ssh|at|batch|crontab|gdb|lldb|parallel|sem|entr)$/

/**
 * `words`: what a rule is matched against, as words; `run`: what they really run (`sudo rm x` runs
 * `rm x`); `text`: the same command as it was written, quotes on; `exact`: only its exact text is safe.
 */
type Part = { words: string[]; run: string[]; text?: string; exact: boolean; unsafeVar: boolean; viaXargs: boolean }

/**
 * The commands a prompt can be about, each as the words a rule is matched against and the words it
 * really runs (`sudo rm x` runs `rm x`). Comments, quoted text, here-docs, assignments, loop and
 * `if` keywords are read past, and so are the wrappers Claude Code reads past (`timeout 60 npm test`).
 */
const asWritten = (text: string): RegExp => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\/|\\\\/g, '[\\\\/]'))
const partsOf = (command: string, tool: 'Bash' | 'PowerShell'): Part[] => {
  const ps = tool === 'PowerShell'
  const out: Part[] = []
  let inCase = 0
  let until: string | undefined // skip to this word: the rest of a `for ((...))` or a `[[ a && b ]]`
  const source = ps ? toBash(command) : command
  const parsed = parse(source)
  for (const s of parsed) {
    const head = s.words[0] ?? ''
    if (until === 'do' && head === 'do') until = undefined
    if (until !== undefined) {
      if (s.words.includes(until)) until = undefined
      continue
    }
    if (head === 'esac') inCase--
    if (inCase > 0 && s.after[0] === ')' && !s.before.includes('(')) continue // a case pattern
    if (s.after[0] === '(' && s.after[1] === ')') continue // f() { ...; }
    if (!ps && head === 'for') until = 'do'
    if (head === 'case') inCase++
    let run = unwrap(s.words)
    const lead = s.words.slice(0, s.words.length - run.length)
    // The first word a rule must name: a runner Claude Code does not read past, or a $(...).
    const at = lead.findIndex(w => (isRunner(w) && !READ_PAST.has(w)) || bare(w) !== w)
    let from = at < 0 ? lead.length : at
    let words = s.words.slice(from)
    const query = lead.at(-1) === '-v' || lead.at(-1) === '-V' ? lead.lastIndexOf('command') : -1
    if (query >= 0) words = s.words.slice((from = query)) // `command -v x` looks x up, it does not run it
    const unsafeVar = Object.keys(s.assigns).some(n => !SAFE_VARS.has(n))
    if (words[0] === 'xargs' && words.length > run.length && words.length - run.length === 1) words = s.words.slice((from = lead.length)) // plain xargs is read past
    if (run[0] === '[[' && !run.includes(']]')) until = ']]'
    if (ps) {
      // toBash turns \ into / and pwsh -Command into bash -c: name the program as it was written.
      const name = words[0] ?? ''
      const written = [name, name.replace(/\//g, '\\')].find(n => command.includes(n))
        ?? (name === 'bash' ? /\b(?:pwsh|powershell)(?:\.exe)?\b/i.exec(command)?.[0] : undefined) ?? name
      words = [written, ...words.slice(1)]
      if (run.length === words.length) run = words
    }
    const cmd = run[0] ?? ''
    if (cmd === '' || (ps ? PS_BLOCK.has(cmd.toLowerCase()) || /^[$[@]/.test(cmd) : BLOCK.has(cmd))) continue
    const start = unsafeVar ? s.from : s.starts[from] ?? s.from
    let text: string | undefined = source.slice(start, s.end)
    if (ps) {
      // The rewritten text is not what PowerShell was given: quote only what is really there.
      const all = command.trim()
      text = [text, words.join(' ')].map(t => asWritten(t).exec(command)?.[0]).find(Boolean)
        ?? (parsed.length === 1 && !all.includes('\n') && all.startsWith(words[0] ?? '') ? all : undefined)
    }
    const outer = words.slice(0, words.length - run.length)
    const exact = unsafeVar || query >= 0 || outer.some(w => bare(w) !== w || (isRunner(w) && !READ_PAST.has(w) && !NAMED.has(w)))
    out.push({ words, run, text, exact, unsafeVar, viaXargs: lead.includes('xargs') })
  }
  return out
}

const headOf = (words: string[]): string => base(words[0] ?? '').toLowerCase().replace(/\.exe$/, '')

// git's own options in front of the subcommand: how many words, and whether one can name a program.
const gitOptions = (args: string[]): { words: number; runs: boolean } => {
  let i = 0
  let runs = false
  while ((args[i] ?? '').startsWith('-')) {
    const a = args[i] ?? ''
    if (/^(-c|--config-env|--exec-path)(=|$)/.test(a)) runs = true
    i += /^(-C|-c|--git-dir|--work-tree|--namespace|--super-prefix|--config-env)$/.test(a) ? 2 : 1
  }
  return { words: i, runs }
}

/** Commands that only read, whatever their arguments; `sed` and `find` when no argument edits, deletes or runs. */
const READS = new Set([
  'ls', 'dir', 'cat', 'head', 'tail', 'wc', 'pwd', 'echo', 'printf', 'grep', 'egrep', 'fgrep', 'rg', 'diff', 'cmp', 'file', 'stat',
  'du', 'df', 'which', 'whereis', 'type', 'whoami', 'id', 'uname', 'printenv', 'tree', 'jq', 'basename', 'dirname', 'realpath',
  'readlink', 'cut', 'nl', 'sort', 'uniq', 'tr', 'column', 'test', 'true', 'false', 'comm', 'ps', 'date', 'sleep', 'wait', 'break', 'continue', 'exit',
  'find', 'sed', 'gsed', 'gci', 'gc', 'gi', 'gl', 'sls', 'select', 'where', '?', '%', 'foreach-object', 'where-object', 'sort-object', 'write-output', 'write-host',
])
const GIT_READS = new Set(['status', 'log', 'diff', 'show', 'blame', 'rev-parse', 'ls-files', 'ls-tree', 'cat-file', 'describe', 'shortlog', 'grep', 'merge-base', 'rev-list'])
const DELETES = new Set(['rm', 'rmdir', 'unlink', 'shred', 'del', 'erase', 'rd', 'ri', 'trash'])
const DELETE_SUBS = new Set(['rm', 'rmi', 'delete', 'remove', 'uninstall', 'clean', 'prune', 'destroy', 'gc'])
const NETWORK = new Set([
  'curl', 'wget', 'ssh', 'scp', 'sftp', 'rsync', 'nc', 'gh', 'aws', 'gcloud', 'az', 'kubectl', 'helm', 'vercel', 'npx',
  'iwr', 'irm', 'invoke-webrequest', 'invoke-restmethod',
])
const NETWORK_SUBS = new Set(['install', 'i', 'add', 'update', 'upgrade', 'ci', 'fetch', 'pull', 'clone', 'download'])
const WRITES = new Set(['mv', 'cp', 'mkdir', 'touch', 'chmod', 'chown', 'ln', 'tee', 'dd', 'truncate', 'patch', 'tar', 'unzip', 'kill', 'pkill', 'killall', 'awk', 'perl', 'ruby', 'python', 'python3', 'py', 'node', 'bash', 'sh', 'zsh', 'pwsh', 'powershell', 'eval', 'source', '.'])

const findActs = (words: string[]): boolean =>
  headOf(words) === 'find' && words.some(w => /^-(delete|exec|execdir|ok|okdir|rm|fprint0?|fprintf|fls|files0-from)$/.test(w))

/** How risky a command is: delete 5, send 4, network 3, write 2, unknown 1, read 0. */
const riskOf = (run: string[]): number => {
  const head = headOf(run)
  const sub = run[head === 'git' ? gitOptions(run.slice(1)).words + 1 : 1]?.toLowerCase() ?? ''
  if (DELETES.has(head) || /^(remove|clear|uninstall)-/.test(head)) return 5
  if (SUBCOMMAND_TOOLS.has(head)) {
    if (DELETE_SUBS.has(sub)) return 5
    if (sub === 'push' || sub === 'publish') return 4
    if (head === 'git' && GIT_READS.has(sub)) return 0
    if (NETWORK.has(head) || (NETWORK_SUBS.has(sub) && !(head === 'git' && sub === 'add'))) return 3
    return 2
  }
  if (/^(send|publish)-/.test(head)) return 4
  if (NETWORK.has(head)) return 3
  if (findActs(run)) return run.includes('-delete') || run.includes('-rm') ? 5 : 2
  if (SED_HEADS.has(head) && sedInPlaceFlag(run.slice(1)) !== undefined) return 2
  if (WRITES.has(head) || /^(set|new|copy|move|rename|add|out|start|stop|invoke)-/.test(head)) return 2
  if (READS.has(head) || /^(get|test|measure|resolve|select|compare|format)-/.test(head) || head.startsWith('$')) return 0
  return 1
}

/** The rule for a command's exact text, or that text alone when no rule can match just it: `*` is a wildcard in every rule. */
const exactRule = (text: string, tool: 'Bash' | 'PowerShell'): string => (text.includes('*') ? text : `${tool}(${text})`)

/** True when the shell fills in part of the text (`$f`, `$(x)`), so the same text can run anything. */
const filledIn = (text: string): boolean =>
  /[$`]/.test(text.replace(/"(?:\\[\s\S]|[^"\\])*"|'[^']*'/g, m => (m[0] === '"' ? m : '')))

/** True when the program's code is not in its arguments, so its exact text can run anything too. */
const codeFromStdin = (run: string[], name: string): boolean => {
  const args = run.slice(1)
  if (ALWAYS_STDIN.test(name)) return true
  return FROM_STDIN.test(name) && (args.includes('-') || args.every(a => a.startsWith('-')) || (/sh$/.test(name) && /^-[a-z]*s$/.test(args[0] ?? '')))
}

/** `<Tool>(first[ sub]:*)` for one command, or its exact text when that prefix would allow other code or not match. */
const rulePattern = ({ words, run, text, exact, unsafeVar, viaXargs }: Part, tool: 'Bash' | 'PowerShell', command: string): string => {
  if (text === undefined) return command.trim()
  const head = nameOf(run[0])
  const name = head.replace(/(?<=[a-z])[\d.]+$/, '') // python3.12 is python
  const opts = head === 'git' ? gitOptions(run.slice(1)) : { words: 0, runs: false }
  const sub = run[opts.words + 1]
  const hasSub = SUBCOMMAND_TOOLS.has(head)
  const code = RUNS_CODE.has(head) || SETUP.has(head) || RUNS_CODE.has(name) || isRunner(run[0] ?? '') || opts.runs || findActs(run)
    || /[$`*]/.test(run[0] ?? '') || (SUBS_RUN_CODE[head] ?? SUBS_RUN_CODE[name])?.test(sub ?? '')
  if ((code || unsafeVar) && filledIn(text)) return text
  if (code && (viaXargs || codeFromStdin(run, name))) return text
  if (exact || code || (hasSub && !/^[A-Za-z][\w:.-]*$/.test(sub ?? ''))) return exactRule(text, tool)
  const prefix = words.slice(0, words.length - run.length + (hasSub ? opts.words + 2 : 1)).join(' ')
  // The prefix is matched as written: quotes or a double space in it need the exact text.
  const same = (t: string) => (tool === 'PowerShell' ? t.replace(/\\/g, '/') : t)
  const next = same(text).startsWith(same(prefix)) ? text[prefix.length] ?? ' ' : ''
  return /\s/.test(next) && !/[*$`]/.test(prefix) ? `${tool}(${text.slice(0, prefix.length)}:*)` : exactRule(text, tool)
}

/**
 * The allow rule a shell prompt needs. Every command in a chain needs its own, so it is that of the
 * riskiest one (the first on a tie) that no rule in `allowed` lets through yet. `cd` and setup count
 * only when nothing else is there; a line with no command at all is logged as its exact text. A
 * command no rule can let through comes back as it is, with no `Bash(...)` around it.
 */
export const bashPattern = (command: string, tool: 'Bash' | 'PowerShell' = 'Bash', allowed: string[] = []): string => {
  const cd = tool === 'PowerShell' ? /^(cd|pushd|set-location|sl|push-location)$/i : /^(cd|pushd)$/
  const parts = partsOf(command, tool)
  const real = parts.filter(p => !SETUP.has(p.run[0] ?? ''))
  const work = real.filter(p => !cd.test(p.run[0] ?? ''))
  const res = allowed.map(ruleRe).filter(re => re !== undefined)
  const open = work.filter(p => !res.some(re => re.test(p.text ?? '') || (!p.exact && re.test(p.words.join(' ')))))
  const from = [open, work, real, parts].find(l => l.length > 0)
  if (from === undefined) return exactRule(command.trim(), tool)
  return rulePattern(from.reduce((a, p) => (riskOf(p.run) > riskOf(a.run) ? p : a)), tool, command)
}

const domainOf = (url: string): string | undefined =>
  /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:?#]+)/i.exec(url.trim())?.[1]?.toLowerCase()

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

/** The permission rule a prompt for this tool call would need. */
export const patternOf = (tool: string, input: unknown, allowed: string[] = []): string => {
  const rec = (input ?? {}) as Record<string, unknown>
  if (tool === 'Bash' || tool === 'PowerShell') {
    const command = str(rec.command)
    return command && command.trim() !== '' ? bashPattern(command, tool, allowed) : tool
  }
  if (tool === 'WebFetch') {
    const domain = domainOf(str(rec.url) ?? '')
    return domain ? `WebFetch(domain:${domain})` : 'WebFetch'
  }
  return tool
}

const KEYWORD_HEAD = /^\s*(?:(?:do|then|else|elif|if|while|until|time|!|\{)\s+)+/

/** Every part of a command a rule is matched against: its segments and each $(...) or `...` inside. */
const ruleParts = (command: string): string[] => {
  const inner = [...command.matchAll(/\$\(([^()]*)\)|`([^`]*)`/g)].map(m => m[1] ?? m[2] ?? '')
  return [command, ...inner].flatMap(segments).map(s => s.replace(LEADING_ASSIGNMENTS, '').replace(KEYWORD_HEAD, '').trim()).filter(Boolean)
}

const globRe = (body: string): RegExp => {
  const legacy = body.endsWith(':*')
  const text = legacy ? body.slice(0, -2) : body
  const esc = (t: string) => t.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[\\s\\S]*')
  if (legacy) return new RegExp(`^${esc(text)}(\\s[\\s\\S]*)?$`)
  if (text.endsWith(' *')) return new RegExp(`^${esc(text.slice(0, -2))}(\\s[\\s\\S]*)?$`)
  return new RegExp(`^${esc(text)}$`)
}

/** What a rule such as `Bash(git push *)` matches; undefined for one with no text in it. */
const ruleRe = (rule: string): RegExp | undefined => {
  const body = /^[A-Za-z]+\(([\s\S]*)\)$/.exec(rule)?.[1]
  return body === undefined || body.trim() === '' ? undefined : globRe(body)
}

/** The `permissions.ask` (or `allow`) rules for one tool across settings files (unreadable files skipped). */
export const askRulesOf = (texts: (string | undefined)[], tool = 'Bash', list: 'ask' | 'allow' = 'ask'): string[] =>
  texts.flatMap(text => {
    try {
      const rules = (JSON.parse(text ?? '') as { permissions?: { ask?: unknown; allow?: unknown } })?.permissions?.[list]
      return Array.isArray(rules) ? rules.filter((r): r is string => typeof r === 'string' && r.startsWith(`${tool}(`) && r.endsWith(')')) : []
    } catch {
      return []
    }
  })

/**
 * The ask rule one part of the command matches, else undefined. An ask rule beats every allow
 * rule, matches past any assignment and inside a loop or $(...), and still prompts in auto mode,
 * so an allow rule can never stop that prompt: it is logged under the ask rule and never added.
 */
export const askRuleHit = (command: string, rules: string[]): string | undefined => {
  const parts = ruleParts(command)
  for (const rule of rules) {
    const re = ruleRe(rule)
    if (re !== undefined && parts.some(p => re.test(p))) return rule
  }
  return undefined
}

export type LogLine = {
  date: string
  session: string
  pattern: string
  tool: string
  agent?: string
  detail?: string
}

export async function homeOf($: Pick<EngineInterface, 'env'>): Promise<string> {
  const home = (await $.env.get('HOME')) || (await $.env.get('USERPROFILE')) || ''
  return home.replace(/\\/g, '/').replace(/\/$/, '')
}

export async function readOr($: Pick<EngineInterface, 'fs'>, path: string): Promise<string | undefined> {
  try {
    return await $.fs.read(path)
  } catch {
    return undefined
  }
}

// One read-modify-write of the log at a time within this process (parallel subagent prompts).
let queue: Promise<unknown> = Promise.resolve()
const serial = <T>(work: () => Promise<T>): Promise<T> => {
  const run = queue.then(work, work)
  queue = run.catch(() => undefined)
  return run
}

export const DEFAULT_LOG = '~/.claude/locks/permission-log.jsonl'

/** The user's and the project's settings files, as text. */
async function settingsTexts($: EngineInterface, home: string): Promise<(string | undefined)[]> {
  const cwd = ((await $.session.cwd()) ?? '').replace(/\\/g, '/').replace(/\/$/, '')
  const files = [home, cwd].filter(Boolean).flatMap(d => [`${d}/.claude/settings.json`, `${d}/.claude/settings.local.json`])
  return Promise.all(files.map(f => readOr($, f)))
}

// $.fs.read rejects a file over 4 MiB, so a log past this size goes on in <name>-2.jsonl, then -3.
const PART_BYTES = 3 * 1024 * 1024
const TRIES = 5

/** One try at adding text to the log: false when another session wrote it first, so read again. */
async function append($: Pick<EngineInterface, 'fs'>, path: string, text: string): Promise<boolean> {
  const stat = (p: string) => $.fs.stat(p).catch(() => undefined)
  let to = path
  let at = await stat(to)
  for (let n = 2; at && at.size >= PART_BYTES; n++) at = await stat((to = path.replace(/(\.[^./]*)?$/, `-${n}$1`)))
  // A log that is there but cannot be read is left alone, by the throw: writing would drop its lines.
  const old = at || (await $.fs.exists(to)) ? await $.fs.read(to) : ''
  const next = `${old}${old === '' || old.endsWith('\n') ? '' : '\n'}${text}`
  return (await $.fs.write(to, next, { ifVersion: at?.version ?? 0 })).isSet
}

/** Log one prompt that reached the user to `logPath` (`~/` allowed). */
export function recordPrompt($: EngineInterface, logPath: string, e: { session_id: string; agent_id?: string; tool_name: string; tool_input: unknown }) {
  return serial(async () => {
    const home = await homeOf($)
    const path = (logPath.trim() || DEFAULT_LOG).replace(/\\/g, '/').replace(/^~(?=\/)/, home)
    if (path.startsWith('~')) return
    const command = e.tool_name === 'Bash' || e.tool_name === 'PowerShell' ? str((e.tool_input as Record<string, unknown> | null)?.command) : undefined
    const settings = command !== undefined ? await settingsTexts($, home) : []
    const askHit = command !== undefined ? askRuleHit(command, askRulesOf(settings, e.tool_name)) : undefined
    const pattern = askHit ?? patternOf(e.tool_name, e.tool_input, askRulesOf(settings, e.tool_name, 'allow'))
    const detail = askHit !== undefined ? 'ask rule' : command !== undefined && !pattern.startsWith(e.tool_name) ? 'no rule' : undefined
    const line: LogLine = {
      date: new Date(await $.clock.now()).toISOString(),
      session: e.session_id,
      pattern,
      tool: e.tool_name,
      ...(e.agent_id !== undefined ? { agent: e.agent_id } : {}),
      ...(detail !== undefined ? { detail } : {}),
    }
    for (let i = 0; i < TRIES; i++) if (await append($, path, `${JSON.stringify(line)}\n`)) return
  })
}
