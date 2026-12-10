import type { EngineInterface, HookOf, PluginOptions, Register } from 'claude-code'
import { BLOCKS, gitBlocks, type BlockId } from './git-blocks'
import { hitsOf, lockLine, merge, parseFile, pathOf, type Call, type HardSetting, type Table } from './locks'
import { homeOf, readOr, recordPrompt } from './permission-log'

// locks: one PreToolUse door.
//   1. The hard blocks (git-blocks.ts): destructive git commands, denied in any repo, and a file
//      tool changing a locks.json, asked. Each switchable off.
//   2. The lock table (locks.ts): rows from ~/.claude/locks.json and <project>/.claude/locks.json.
//   3. The permission log (permission-log.ts), off by default: each prompt that reaches the user.
// How answers combine: a deny answers at once and nothing beneath runs. An ask runs what is
// beneath first; a deny there stands, else the call asks. No hit: the call goes on untouched.
// A check that throws denies the call (fail closed).

type Pre = HookOf<'classic.PreToolUse'>
const SHELL = /^(Bash|PowerShell)$/
const FILE_TOOLS = /^(Write|Edit|MultiEdit|NotebookEdit)$/
const LOCKS_FILE = /(^|\/)\.claude\/locks\.json$/i

const opt = (o: PluginOptions, k: string, d: boolean): boolean => (typeof o[k] === 'boolean' ? (o[k] as boolean) : d)
const optText = (o: PluginOptions, k: string): string => (typeof o[k] === 'string' ? (o[k] as string) : '')

/** The table: the user file, then the project file's new rows. */
async function load($: EngineInterface, home: string, cwd: string | null, project: boolean): Promise<Table> {
  const empty: Table = { locks: [], hard: {}, problems: [] }
  const userText = home ? await readOr($, `${home}/.claude/locks.json`) : undefined
  const user = userText === undefined ? empty : parseFile(userText, 'user', '~/.claude/locks.json')
  const projPath = project && cwd ? `${cwd.replace(/\\/g, '/').replace(/\/$/, '')}/.claude/locks.json` : undefined
  if (!projPath || projPath.toLowerCase() === `${home}/.claude/locks.json`.toLowerCase()) return user
  const projText = await readOr($, projPath)
  return merge(user, projText === undefined ? empty : parseFile(projText, 'project', '.claude/locks.json'))
}

/** What a hard block answers: the locks.json setting, then the option's off list, then its default. */
export function hardSetting(id: BlockId, table: Table, o: PluginOptions): HardSetting {
  if (!opt(o, 'hard_blocks', true)) return 'off'
  const off = optText(o, 'hard_blocks_off').split(/[\s,]+/).filter(Boolean).map(s => s.toLowerCase())
  if (off.includes('all') || off.includes(id)) return 'off'
  return table.hard[id] ?? (id === 'locks-file' ? 'ask' : 'deny')
}

const shown = new Set<string>()
function notify($: EngineInterface, problems: string[]) {
  const fresh = problems.filter(p => !shown.has(p))
  if (!fresh.length) return
  for (const p of fresh) shown.add(p)
  try {
    $.ui.toast(`locks: ${fresh.join('; ')}`)
  } catch {}
}

export const register: Register = (on, options) => {
  on('classic.PreToolUse', async ($, e, next) => {
    const call = e as unknown as Call
    const tool = String(call.tool ?? '')
    const home = await homeOf($)
    const cwd = await $.session.cwd()
    const table = await load($, home, cwd, opt(options, 'project_locks', true))
    notify($, table.problems)

    const deny: string[] = []
    const ask: string[] = []
    const put = (s: HardSetting, line: string) => (s === 'deny' ? deny.push(line) : s === 'ask' ? ask.push(line) : 0)
    if (SHELL.test(tool) && typeof call.command === 'string') {
      for (const h of gitBlocks(call.command, tool as 'Bash' | 'PowerShell'))
        put(hardSetting(h.id, table, options), `locks [${h.id}]: ${BLOCKS[h.id]} (${h.what}). If it is needed, ask the user to run it themselves.`)
    }
    if (FILE_TOOLS.test(tool) && LOCKS_FILE.test(pathOf(call, cwd, home) ?? ''))
      put(hardSetting('locks-file', table, options), `locks [locks-file]: ${BLOCKS['locks-file']}; the user confirms each change.`)
    for (const l of hitsOf(table, call, cwd, home)) put(l.action, lockLine(l))

    if (deny.length) return { deny: deny.join('\n') }
    if (!ask.length) return next(e)
    const below = await next(e)
    if (below.deny !== undefined) return below
    return {
      ask: ask.join('\n'),
      ...(below.updatedInput ? { updatedInput: below.updatedInput } : {}),
      ...(below.additionalContext?.length ? { additionalContext: below.additionalContext } : {}),
    }
  }).catch(($, e, next) =>
    next.called ? next(e) : { deny: 'locks: the lock check failed, so this call is denied (fail closed). See the debug log for the error.' })

  // The permission log: a prompt nothing beneath decided is one the user sees.
  on('classic.PermissionRequest', async ($, e, next) => {
    const r = await next(e)
    if (opt(options, 'permission_log', false) && r.decision === undefined)
      await recordPrompt($, optText(options, 'permission_log_path'), e as never).catch(() => undefined)
    return r
  }).catch(($, e, next) => next(e))
}
