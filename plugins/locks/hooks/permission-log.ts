import type { EngineInterface } from 'claude-code'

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
const unquote = (word: string): string => word.replace(/^['"]|['"]$/g, '')

/** The command's segments, split on && || ; | and newlines (quotes are not parsed). */
const segments = (command: string): string[] =>
  command.split(/&&|\|\||[;|\n]/).map(s => s.trim()).filter(Boolean)

/** Leading NAME=value assignments, values quoted or $(...) included (`D=$(mktemp -d)`). */
const LEADING_ASSIGNMENTS = /^(?:[A-Za-z_][A-Za-z0-9_]*\+?=(?:"[^"]*"|'[^']*'|\$\([^)]*\)|`[^`]*`|[^\s'"`])*(?:\s+|$))+/

/** A segment's words, leading VAR=value assignments dropped (an assignment-only segment has none). */
const wordsOf = (segment: string): string[] =>
  segment.replace(LEADING_ASSIGNMENTS, '').split(/\s+/).filter(Boolean).map(unquote)

/**
 * Segments that never need a prompt of their own and only set up the shell: an assignment
 * (`S=/tmp/x`), `export NAME=value`, `set -e`. The rule comes from the command after them, so a
 * one-off value such as a session's scratchpad path never becomes a rule (like
 * `Bash(S=/private/tmp/.../<session>/scratchpad:*)`, which can never match again).
 */
const isSetupOnly = (seg: string): boolean => {
  const words = wordsOf(seg)
  if (words.length === 0) return true
  const head = words[0]
  if (head === 'set' || head === 'setopt' || head === 'unsetopt') return true
  if (head === 'export' || head === 'typeset' || head === 'declare' || head === 'local' || head === 'readonly') {
    return wordsOf(seg.replace(/^\s*\S+\s*/, '').replace(/^(-[A-Za-z]+\s+)+/, '')).length === 0
  }
  return false
}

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

/** `<Tool>(first[ sub]:*)` from the first segment that is not a `cd` (Bash, or PowerShell). */
export const bashPattern = (command: string, tool: 'Bash' | 'PowerShell' = 'Bash'): string => {
  const segs = segments(command)
  const cd = tool === 'PowerShell' ? /^(cd|pushd|set-location|sl|push-location)$/i : /^(cd|pushd)$/
  const seg = segs.find(s => !isSetupOnly(s) && !cd.test(wordsOf(s)[0] ?? ''))
    ?? segs.find(s => !isSetupOnly(s)) ?? segs[0] ?? command.trim()
  const words = wordsOf(seg)
  const first = words[0] ?? ''
  const second = words[1]
  const head = base(first).toLowerCase().replace(/\.exe$/, '')
  // sed editing files in place keys its own pattern (`sed -i` or `sed --in-place`), which is
  // never added; plain sed keeps `Bash(sed:*)` and may still be added.
  const inPlace = SED_HEADS.has(head) ? sedInPlaceFlag(words.slice(1)) : undefined
  if (inPlace !== undefined) return `${tool}(${first} ${inPlace}:*)`
  const sub = SUBCOMMAND_TOOLS.has(head) && second !== undefined && /^[A-Za-z][\w:.-]*$/.test(second)
    ? ` ${second}` : ''
  return `${tool}(${first}${sub}:*)`
}

const domainOf = (url: string): string | undefined =>
  /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:?#]+)/i.exec(url.trim())?.[1]?.toLowerCase()

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

/** The permission rule a prompt for this tool call would need. */
export const patternOf = (tool: string, input: unknown): string => {
  const rec = (input ?? {}) as Record<string, unknown>
  if (tool === 'Bash' || tool === 'PowerShell') {
    const command = str(rec.command)
    return command && command.trim() !== '' ? bashPattern(command, tool) : tool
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

/** The `permissions.ask` rules for one tool across settings files (unreadable files skipped). */
export const askRulesOf = (texts: (string | undefined)[], tool = 'Bash'): string[] =>
  texts.flatMap(text => {
    try {
      const ask = (JSON.parse(text ?? '') as { permissions?: { ask?: unknown } })?.permissions?.ask
      return Array.isArray(ask) ? ask.filter((r): r is string => typeof r === 'string' && r.startsWith(`${tool}(`) && r.endsWith(')')) : []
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
    const body = /^[A-Za-z]+\(([\s\S]*)\)$/.exec(rule)?.[1]
    if (body === undefined || body.trim() === '') continue
    const re = globRe(body)
    if (parts.some(p => re.test(p))) return rule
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

/** Log one prompt that reached the user to `logPath` (`~/` allowed). */
export function recordPrompt($: EngineInterface, logPath: string, e: { session_id: string; agent_id?: string; tool_name: string; tool_input: unknown }) {
  return serial(async () => {
    const home = await homeOf($)
    const path = (logPath.trim() || DEFAULT_LOG).replace(/\\/g, '/').replace(/^~(?=\/)/, home)
    if (path.startsWith('~')) return
    const command = e.tool_name === 'Bash' || e.tool_name === 'PowerShell' ? str((e.tool_input as Record<string, unknown> | null)?.command) : undefined
    const askHit = command !== undefined && home
      ? askRuleHit(command, askRulesOf([await readOr($, `${home}/.claude/settings.json`), await readOr($, `${home}/.claude/settings.local.json`)], e.tool_name))
      : undefined
    const line: LogLine = {
      date: new Date(await $.clock.now()).toISOString(),
      session: e.session_id,
      pattern: askHit ?? patternOf(e.tool_name, e.tool_input),
      tool: e.tool_name,
      ...(e.agent_id !== undefined ? { agent: e.agent_id } : {}),
      ...(askHit !== undefined ? { detail: 'ask rule' } : {}),
    }
    const old = (await readOr($, path)) ?? ''
    const sep = old === '' || old.endsWith('\n') ? '' : '\n'
    await $.fs.write(path, `${old}${sep}${JSON.stringify(line)}\n`)
  })
}
