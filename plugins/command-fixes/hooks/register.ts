import type { Register, EngineInterface, PluginOptions } from 'claude-code'
import { fixCommand, contextLine, warnings, setupWarning, scratchRmWarning, scratchRoot, RULES, SETUP_RULES, TAILSCALE_APP, type Facts, type Rule } from './rules'

// command-fixes: rewrites known-bad Bash commands before they run, so the
// model does not hit the same shell error and retry. The rewrite table is in
// rules.ts. A rewrite adds one line of model-visible context after the
// result; the person sees nothing else. Any failure runs the call unchanged.
//
// plugin.json userConfig (see readSettings), all optional:
//   disabledRules         rule names never to apply: a rewrite, a setup rewrite or a note's tag
//   rewriteInPlace        off: a fixed command is always handed back, in every mode (default on)
//   warnTwoRepoCommit     the [two-repo-commit] note (default on)
//   scratchRmNote         the [scratch-rm] note (default off)
//   macOpenApp            the Mac app a bare `open <page>` goes to (mac-open-browser); empty: off

const NO_FACTS: Facts = {
  isDarwin: false,
  isWindows: false,
  isZsh: false,
  hasPython: true,
  hasPython3: false,
  isBsdSed: false,
  hasTailscaleCli: true,
  hasTailscaleApp: false,
}

// One probe in the user's own shell, so PATH and aliases match the Bash tool.
const PROBE = [
  'printf "CF_OS=%s\\n" "$(uname -s 2>/dev/null)"',
  'command -v python >/dev/null 2>&1 && echo CF_PY=1',
  'command -v python3 >/dev/null 2>&1 && echo CF_PY3=1',
  'command -v tailscale >/dev/null 2>&1 && echo CF_TS=1',
  `test -x '${TAILSCALE_APP}' && echo CF_TSAPP=1`,
  'sed --version >/dev/null 2>&1 || echo CF_BSDSED=1',
  // Names only, never values: a variable that is already exported is read by every program.
  "env | LC_ALL=C sed -n -E 's/^([A-Za-z_][A-Za-z0-9_]*)=.*/CF_ENV=\\1/p'",
  'true',
].join('; ')

export const parseProbe = (stdout: string, shell: string | undefined): Facts => {
  const has = (k: string) => new RegExp(`^${k}=1\\s*$`, 'm').test(stdout)
  const isDarwin = /^CF_OS=Darwin\s*$/m.test(stdout)
  return {
    isDarwin,
    isWindows: /^CF_OS=(MINGW|MSYS|CYGWIN)/m.test(stdout),
    isZsh: typeof shell === 'string' && /\/zsh$/.test(shell),
    hasPython: has('CF_PY'),
    hasPython3: has('CF_PY3'),
    isBsdSed: isDarwin && has('CF_BSDSED'),
    hasTailscaleCli: has('CF_TS'),
    hasTailscaleApp: has('CF_TSAPP'),
    exported: new Set([...stdout.matchAll(/^CF_ENV=(\w+)\s*$/gm)].map(m => m[1]!)),
  }
}

let facts: Promise<Facts> | undefined

// The host OS, read without a shell: the PowerShell tool and an empty SHELL
// give no POSIX shell to probe, but the Windows rules (| clip) still apply.
const hostPlatform = (): string | undefined =>
  (globalThis as { process?: { platform?: string } }).process?.platform
let platformOverride: string | undefined

/** The Git Bash the Bash tool runs on Windows, where the engine's SHELL is empty or a Windows path.
 *  Never System32's or WindowsApps' bash.exe: those start WSL. */
const gitBash = async ($: EngineInterface, named: string | undefined): Promise<string | undefined> => {
  for (const p of [await $.env.get('CLAUDE_CODE_GIT_BASH_PATH').catch(() => undefined), named])
    if (p && /[\\/]bash\.exe$/i.test(p) && !/[\\/](?:system32|windowsapps)[\\/]/i.test(p)) return p
  const local = await $.env.get('LOCALAPPDATA').catch(() => undefined)
  for (const dir of [await $.env.get('ProgramFiles').catch(() => undefined), local && `${local}\\Programs`]) {
    if (!dir) continue
    const p = `${dir}\\Git\\bin\\bash.exe`
    if (await $.fs.exists(p).catch(() => false)) return p
  }
  return undefined
}

const probe = async ($: EngineInterface): Promise<Facts> => {
  // process.platform, or OS=Windows_NT from the engine env (the mod sandbox may hide process).
  let win = (platformOverride ?? hostPlatform()) === 'win32'
  try {
    win ||= (await $.env.get('OS')) === 'Windows_NT'
  } catch {}
  const fallback: Facts = win ? { ...NO_FACTS, isWindows: true } : NO_FACTS
  try {
    const named = await $.env.get('SHELL')
    const shell = named?.startsWith('/') ? named : win ? await gitBash($, named) : undefined
    if (shell === undefined) return fallback
    const { stdout } = await $.process.run([shell, '-i', '-c', PROBE], { timeoutMs: 15_000 })
    const home = await $.env.get('HOME').catch(() => undefined)
    const f = { ...parseProbe(stdout, shell), ...(home && home.startsWith('/') ? { home: home.replace(/\/$/, '') } : {}) }
    return win ? { ...f, isWindows: true } : f
  } catch {
    return fallback
  }
}

const getFacts = ($: EngineInterface): Promise<Facts> => {
  facts ??= probe($)
  return facts
}

/** For tests: forget the probed facts, and optionally pretend the host is `platform`. */
export const resetFacts = (platform?: string) => {
  facts = undefined
  platformOverride = platform
}

// The permission mode per loop ('main' or a subagent's id). tool.call carries
// none, so it is read off the classic events that do (permission_mode).
const modes = new Map<string, string>()
const noteMode = (e: { permission_mode?: string; agent_id?: string }) => {
  if (typeof e.permission_mode === 'string' && e.permission_mode) modes.set(e.agent_id ?? 'main', e.permission_mode)
}

/** For tests: forget the tracked permission modes and the scratchpad seen. */
export const resetModes = () => {
  modes.clear()
  seenScratch = undefined
}

// The last session scratchpad a Bash command named, so the scratch-rm note can inline the path
// when the rm itself names none (./x.tmp.mjs).
let seenScratch: string | undefined

/**
 * What the loop's permission mode allows:
 * - `setup`: unroll-for-loop and inline-shell-var (and the [setup-prefix] note) exist only so
 *   allow rules can match a plain command. Auto mode runs a command on its own review, not on
 *   allow rules, so there the command runs as written. Other modes, unknown too, keep them.
 * - `rewrite`: in-place rewriting is safe only in a known mode that is not auto. Auto mode
 *   reviews the call before any hook runs (tool.call is the outermost phase), so a rewrite after
 *   it gets no verdict and the call is refused. Unknown counts as auto: handing the fix back
 *   costs one retry in any mode, a rewrite in auto costs a refused call and a retry.
 */
const modeAllows = (agentId: string | undefined): { setup: boolean; rewrite: boolean } => {
  const m = (agentId !== undefined ? modes.get(agentId) : undefined) ?? modes.get('main')
  return { setup: m !== 'auto', rewrite: m !== undefined && m !== 'auto' }
}

/** The user's switches (plugin.json userConfig), read defensively. */
export type Settings = {
  rules: readonly Rule[]
  setupRules: ReadonlySet<string>
  /** Rule names and note tags never to apply. */
  disabled: ReadonlySet<string>
  rewriteInPlace: boolean
  warnTwoRepoCommit: boolean
  scratchRmNote: boolean
  /** The Mac app a bare `open <page>` goes to; undefined turns mac-open-browser off. */
  macOpenApp?: string
}

const isOff = (v: unknown): boolean =>
  v === false || (typeof v === 'string' && ['false', '0', 'no', 'off', ''].includes(v.trim().toLowerCase()))
const isOn = (v: unknown): boolean =>
  v === true || (typeof v === 'string' && ['true', '1', 'yes', 'on'].includes(v.trim().toLowerCase()))

export const readSettings = (o: PluginOptions | undefined): Settings => {
  const raw = o?.disabledRules
  const disabled = new Set(
    (Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\n,;]/) : [])
      .filter((x): x is string => typeof x === 'string')
      .map(x => x.trim())
      .filter(Boolean),
  )
  const app = o?.macOpenApp
  return {
    rules: RULES.filter(r => !disabled.has(r.name)),
    setupRules: new Set([...SETUP_RULES].filter(r => !disabled.has(r))),
    disabled,
    rewriteInPlace: !isOff(o?.rewriteInPlace),
    warnTwoRepoCommit: !isOff(o?.warnTwoRepoCommit),
    scratchRmNote: isOn(o?.scratchRmNote),
    ...(typeof app === 'string' && app.trim() !== '' ? { macOpenApp: app.trim() } : {}),
  }
}

/** The check id a note ends with: `... [scratch-rm]` -> scratch-rm. */
export const noteTag = (line: string): string | undefined => /\[([a-z0-9-]+)\]\s*$/.exec(line)?.[1]

export const register: Register = (on, options) => {
  const settings = readSettings(options)
  // Start the one shell probe at session start, so the first Bash call does not wait on an
  // interactive zsh starting up (up to 15 s on a slow .zshrc).
  on('classic.SessionStart', ($, e, next) => (noteMode(e), void getFacts($), next(e))).catch(($, e, next) => next(e))
  on('classic.UserPromptSubmit', ($, e, next) => (noteMode(e), next(e))).catch(($, e, next) => next(e))
  on('classic.SubagentStart', ($, e, next) => (noteMode(e), next(e))).catch(($, e, next) => next(e))
  on('classic.PostToolUse', ($, e, next) => (noteMode(e), next(e))).catch(($, e, next) => next(e))
  on('classic.PostToolUseFailure', ($, e, next) => (noteMode(e), next(e))).catch(($, e, next) => next(e))
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    if (e.tool !== 'Bash' || typeof e.command !== 'string') return next(e)
    let fixed: ReturnType<typeof fixCommand>
    let warns: string[] = []
    let rewrite = false
    try {
      let f = await getFacts($)
      if (settings.macOpenApp !== undefined) f = { ...f, macOpenApp: settings.macOpenApp }
      const allows = modeAllows(e.agentId)
      rewrite = settings.rewriteInPlace && allows.rewrite
      // No probe, no list of exported names: a dropped variable could be one.
      fixed = fixCommand(e.command, f, settings.rules, allows.setup && f.exported ? settings.setupRules : new Set())
      warns = settings.warnTwoRepoCommit ? warnings(e.command) : []
      const inlined = fixed.changes.some(c => SETUP_RULES.has(c.rule))
      const setup = inlined || !allows.setup || !f.exported ? undefined : setupWarning(e.command)
      if (setup !== undefined) warns.push(setup)
      if (settings.scratchRmNote) {
        seenScratch = scratchRoot(e.command) ?? seenScratch
        const scratch = scratchRmWarning(e.command, f.home, seenScratch)
        if (scratch !== undefined) warns.push(scratch)
      }
      warns = warns.filter(w => !settings.disabled.has(noteTag(w) ?? ''))
    } catch {
      return next(e)
    }
    if (fixed.changes.length === 0 && warns.length === 0) return next(e)
    // Auto mode (or a mode not yet seen): a rewrite after auto mode's review gets
    // no verdict and the call is refused. Hand the fixed command back instead, so
    // the model sends it and auto mode reviews that. rewriteInPlace off: always.
    if (fixed.changes.length && !rewrite) {
      return {
        deny: `command-fixes: not run. Send exactly this command instead, nothing else changed: ${fixed.command} [${[...new Set(fixed.changes.map(c => c.rule))].join(', ')}]`,
      }
    }
    const r = await next(fixed.changes.length ? { ...e, command: fixed.command } : e)
    if (r.deny !== undefined) return r
    const lines = [...(fixed.changes.length ? [contextLine(fixed.changes)] : []), ...warns]
    return { ...r, context: [...(r.context ?? []), ...lines] }
  }).catch(($, e, next) => next(e))
}
