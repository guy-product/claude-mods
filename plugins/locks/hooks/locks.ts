import { BLOCKS, type BlockId } from './git-blocks'

// The lock table: rows from ~/.claude/locks.json (user) and <project>/.claude/locks.json
// (project), each covering some tool calls and answering ask or deny.
//
//   { "id": "no-env-edits", "tool": "Write|Edit", "path": "**/.env*", "action": "deny", "reason": "..." }
//
//   tool     a regex on the tool name, anchored (`Write|Edit`, `mcp__.*__send_.*`). Left out: Bash and
//            PowerShell for a `command` row, the file tools for a `path` row, else every tool.
//   path     a glob on the call's file path (file_path, notebook_path or path): `*` within a folder,
//            `**` across folders, `?` one character. A glob with no `/` matches the file name in any
//            folder; a relative one matches under any folder. Case-insensitive.
//   command  a regex on a Bash or PowerShell command (unanchored, case-insensitive).
//   action   ask (a permission prompt) or deny (the call is refused, the model reads the reason).
//
// A row needs an id, an action, and at least one of tool, path, command; a bad row is skipped and
// named in the load's problems. The project file can only add rows: a project row whose id the
// user file already has is skipped, and only the user file can switch hard blocks.

export type Action = 'ask' | 'deny'
export type Lock = { id: string; action: Action; reason: string; tool?: RegExp; path?: RegExp; command?: RegExp; from: 'user' | 'project' }
export type HardSetting = Action | 'off'
export type Table = { locks: Lock[]; hard: Partial<Record<BlockId, HardSetting>>; problems: string[] }
export type Call = Record<string, unknown> & { tool: string }

const SHELL = /^(Bash|PowerShell)$/
const PATH_TOOLS = /^(Read|Write|Edit|MultiEdit|NotebookEdit|Glob|Grep)$/
const FOLDER_TOOLS = /^(Glob$|Grep$|mcp__)/

/** A glob as a regex on a forward-slash path. */
export function globRe(glob: string): RegExp {
  let g = glob.replace(/\\/g, '/').trim()
  if (!g.includes('/')) g = `**/${g}`
  else if (!/^(\/|[A-Za-z]:\/|~\/|\*\*\/)/.test(g)) g = `**/${g.replace(/^\.\//, '')}`
  let out = ''
  for (let i = 0; i < g.length; i++) {
    const c = g[i] as string
    if (c === '*' && g[i + 1] === '*') {
      if (g[i + 2] === '/') {
        out += '(?:.*/)?'
        i += 2
      } else {
        out += '.*'
        i++
      }
    } else if (c === '*') out += '[^/]*'
    else if (c === '?') out += '[^/]'
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${out}$`, 'i')
}

/** The call's path, absolute with forward slashes when it can be placed. */
export function pathOf(call: Call, cwd: string | null, home: string): string | undefined {
  const raw = [call.file_path, call.notebook_path, call.path].find(v => typeof v === 'string' && v !== '') as string | undefined
  if (raw === undefined) return undefined
  let p = raw.replace(/\\/g, '/').replace(/^~(?=\/|$)/, home)
  if (!/^(\/|[A-Za-z]:\/)/.test(p) && cwd) p = `${cwd.replace(/\\/g, '/').replace(/\/$/, '')}/${p}`
  const parts: string[] = []
  for (const seg of p.split('/')) {
    if (seg === '.' || (seg === '' && parts.length)) continue
    if (seg === '..' && parts.length > 1) parts.pop()
    else parts.push(seg)
  }
  return parts.join('/')
}

const rx = (src: unknown, flags: string): RegExp | undefined => {
  if (typeof src !== 'string' || !src) return undefined
  try {
    return new RegExp(src, flags)
  } catch {
    return undefined
  }
}

/** Parse one locks.json text into rows, hard-block settings and problems. */
export function parseFile(text: string, from: 'user' | 'project', label: string): Table {
  const out: Table = { locks: [], hard: {}, problems: [] }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    out.problems.push(`${label}: not valid JSON, ignored`)
    return out
  }
  const obj = (data && typeof data === 'object' && !Array.isArray(data) ? data : {}) as Record<string, unknown>
  const rows = Array.isArray(data) ? data : obj.locks
  for (const [i, r] of (Array.isArray(rows) ? rows : []).entries()) {
    const row = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>
    const id = typeof row.id === 'string' && row.id.trim() ? row.id.trim() : `row ${i + 1}`
    const action = row.action === 'ask' || row.action === 'deny' ? row.action : undefined
    const tool = rx(typeof row.tool === 'string' ? `^(?:${row.tool})$` : undefined, '')
    const path = typeof row.path === 'string' && row.path.trim() ? globRe(row.path) : undefined
    const command = rx(row.command, 'i')
    const bad =
      typeof row.id !== 'string' ? 'no id'
      : !action ? 'action must be "ask" or "deny"'
      : row.tool !== undefined && !tool ? 'tool is not a valid regex'
      : row.path !== undefined && !path ? 'path must be one glob string'
      : row.command !== undefined && !command ? 'command is not a valid regex'
      : !tool && !path && !command ? 'needs tool, path or command'
      : path && command ? 'use path or command, not both'
      : undefined
    if (bad || !action) {
      out.problems.push(`${label} ${id}: ${bad}, skipped`)
      continue
    }
    const reason = typeof row.reason === 'string' && row.reason.trim() ? row.reason.trim() : `matches lock ${id}`
    out.locks.push({ id, action, reason, from, ...(tool ? { tool } : {}), ...(path ? { path } : {}), ...(command ? { command } : {}) })
  }
  const hard = obj.hardBlocks
  if (hard && typeof hard === 'object' && !Array.isArray(hard)) {
    for (const [k, v] of Object.entries(hard as Record<string, unknown>)) {
      if (!(k in BLOCKS)) out.problems.push(`${label} hardBlocks.${k}: no such hard block`)
      else if (from === 'project') out.problems.push(`${label} hardBlocks.${k}: only ~/.claude/locks.json can switch hard blocks, ignored`)
      else if (v === false || v === 'off') out.hard[k as BlockId] = 'off'
      else if (v === 'ask' || v === 'deny' || v === true) out.hard[k as BlockId] = v === true ? 'deny' : v
      else out.problems.push(`${label} hardBlocks.${k}: use false, "ask" or "deny"`)
    }
  }
  return out
}

/** The user table, then the project rows whose ids the user table does not have. */
export function merge(user: Table, project: Table): Table {
  const ids = new Set(user.locks.map(l => l.id))
  const extra = project.locks.filter(l => !ids.has(l.id))
  const dup = project.locks.filter(l => ids.has(l.id)).map(l => `project lock ${l.id}: the user file has this id, skipped`)
  return { locks: [...user.locks, ...extra], hard: user.hard, problems: [...user.problems, ...project.problems, ...dup] }
}

/** The rows a call hits. */
export function hitsOf(table: Table, call: Call, cwd: string | null, home: string): Lock[] {
  const tool = String(call.tool)
  const command = SHELL.test(tool) && typeof call.command === 'string' ? call.command : undefined
  let path: string | undefined | null = null
  return table.locks.filter(l => {
    if (l.tool) {
      if (!l.tool.test(tool)) return false
    } else if (l.command && !l.path) {
      if (!SHELL.test(tool)) return false
    } else if (l.path && !l.command) {
      if (!PATH_TOOLS.test(tool) && !tool.startsWith('mcp__')) return false
    }
    if (l.command && (command === undefined || !l.command.test(command))) return false
    if (l.path) {
      if (path === null) path = pathOf(call, cwd, home)
      if (path === undefined) return false
      // A `~/` glob matches a path under the home folder.
      const h = home.replace(/\\/g, '/').replace(/\/$/, '')
      const re = l.path
      const matches = (p: string) => re.test(p) || (h !== '' && p.toLowerCase().startsWith(`${h.toLowerCase()}/`) && re.test(`~${p.slice(h.length)}`))
      // A search or MCP tool given the folder itself reads what is in it: `dir/` meets `dir/**`.
      if (!matches(path) && !(FOLDER_TOOLS.test(tool) && matches(`${path}/`))) return false
    }
    return true
  })
}

export const lockLine = (l: Lock): string => `locks [${l.id}]: ${l.reason}`
