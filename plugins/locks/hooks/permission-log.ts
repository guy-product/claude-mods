import type { EngineInterface } from 'claude-code'

import { toBash } from './shared/powershell'
import { parse, unwrap } from './shared/shell'

// The permission log (off by default): one JSON line for each permission prompt that reaches you,
// main thread and subagents, with the rule that prompt would need in permission-rule syntax
// (`Bash(git push:*)`, `WebFetch(domain:example.com)`). A prompt that a hook or rule beneath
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
/** Runners a Bash rule must name, since Claude Code matches the text with them on (`sudo rm`). */
const RUNNER = new Set(['sudo', 'env', 'exec', 'caffeinate', 'xargs'])

type Part = { words: string[]; run: string[] }

/**
 * The commands a prompt can be about, each as the words a rule is matched against and the words it
 * really runs (`sudo rm x` runs `rm x`). Comments, quoted text, here-docs, assignments, loop and
 * `if` keywords are read past, and so are the wrappers Claude Code reads past (`timeout 60 npm test`).
 */
const partsOf = (command: string, tool: 'Bash' | 'PowerShell'): Part[] => {
  const ps = tool === 'PowerShell'
  const out: Part[] = []
  let inCase = 0
  let until: string | undefined // skip to this word: the rest of a `for ((...))` or a `[[ a && b ]]`
  for (const s of parse(ps ? toBash(command) : command)) {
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
    const at = lead.findIndex(w => RUNNER.has(w) || /\$\(|`/.test(w))
    let words = at < 0 ? run : s.words.slice(at)
    if (words[0] === 'xargs' && words.length > run.length && words.length - run.length === 1) words = run // plain xargs is read past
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
    out.push({ words, run })
  }
  return out
}

const headOf = (words: string[]): string => base(words[0] ?? '').toLowerCase().replace(/\.exe$/, '')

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
  const sub = (head === 'git' && run[1] === '-C' ? run[3] : run[1])?.toLowerCase() ?? ''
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

/** `<Tool>(first[ sub]:*)` for one command. */
const rulePattern = ({ words, run }: Part, tool: 'Bash' | 'PowerShell'): string => {
  // No prefix rule lets a find that deletes or runs something through, only its exact text.
  if (tool === 'Bash' && findActs(run)) return `${tool}(${words.join(' ')})`
  const lead = words.slice(0, words.length - run.length).map(w => `${w} `).join('')
  const first = run[0] ?? ''
  const second = run[1]
  const head = headOf(run)
  // sed editing files in place keys its own pattern (`sed -i` or `sed --in-place`), which is
  // never added; plain sed keeps `Bash(sed:*)` and may still be added.
  const inPlace = SED_HEADS.has(head) ? sedInPlaceFlag(run.slice(1)) : undefined
  if (inPlace !== undefined) return `${tool}(${lead}${first} ${inPlace}:*)`
  const sub = SUBCOMMAND_TOOLS.has(head) && second !== undefined && /^[A-Za-z][\w:.-]*$/.test(second)
    ? ` ${second}` : ''
  return `${tool}(${lead}${first}${sub}:*)`
}

/**
 * The allow rule a shell prompt needs. Every command in a chain needs its own, so it is that of the
 * riskiest one (the first on a tie) that no rule in `allowed` lets through yet. `cd` and setup count
 * only when nothing else is there; a line with no command at all is logged as its exact text.
 */
export const bashPattern = (command: string, tool: 'Bash' | 'PowerShell' = 'Bash', allowed: string[] = []): string => {
  const cd = tool === 'PowerShell' ? /^(cd|pushd|set-location|sl|push-location)$/i : /^(cd|pushd)$/
  const parts = partsOf(command, tool)
  const real = parts.filter(p => !SETUP.has(p.run[0] ?? ''))
  const work = real.filter(p => !cd.test(p.run[0] ?? ''))
  const res = allowed.map(ruleRe).filter(re => re !== undefined)
  const open = work.filter(p => !res.some(re => re.test(p.words.join(' '))))
  const from = [open, work, real, parts].find(l => l.length > 0)
  if (from === undefined) return `${tool}(${command.trim()})`
  return rulePattern(from.reduce((a, p) => (riskOf(p.run) > riskOf(a.run) ? p : a)), tool)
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

/** Log one prompt that reached the user to `logPath` (`~/` allowed). */
export function recordPrompt($: EngineInterface, logPath: string, e: { session_id: string; agent_id?: string; tool_name: string; tool_input: unknown }) {
  return serial(async () => {
    const home = await homeOf($)
    const path = (logPath.trim() || DEFAULT_LOG).replace(/\\/g, '/').replace(/^~(?=\/)/, home)
    if (path.startsWith('~')) return
    const command = e.tool_name === 'Bash' || e.tool_name === 'PowerShell' ? str((e.tool_input as Record<string, unknown> | null)?.command) : undefined
    const settings = command !== undefined ? await settingsTexts($, home) : []
    const askHit = command !== undefined ? askRuleHit(command, askRulesOf(settings, e.tool_name)) : undefined
    const line: LogLine = {
      date: new Date(await $.clock.now()).toISOString(),
      session: e.session_id,
      pattern: askHit ?? patternOf(e.tool_name, e.tool_input, askRulesOf(settings, e.tool_name, 'allow')),
      tool: e.tool_name,
      ...(e.agent_id !== undefined ? { agent: e.agent_id } : {}),
      ...(askHit !== undefined ? { detail: 'ask rule' } : {}),
    }
    const old = (await readOr($, path)) ?? ''
    const sep = old === '' || old.endsWith('\n') ? '' : '\n'
    await $.fs.write(path, `${old}${sep}${JSON.stringify(line)}\n`)
  })
}
