// command-fixes: the rewrite table and the small shell lexer it reads.
// Pure functions, no `$`: register.ts probes the machine once and hands the
// facts in. Every rule is deterministic and keeps the command's meaning as
// bash would read it; anything that needs judgment is left alone.

export type Facts = {
  /** `uname -s` said Darwin. */
  isDarwin: boolean
  /** `uname -s` said MINGW, MSYS or CYGWIN: Git Bash on Windows. */
  isWindows: boolean
  /** The Bash tool's shell is zsh ($SHELL ends in /zsh). */
  isZsh: boolean
  /** `python` resolves in the user's shell. */
  hasPython: boolean
  /** `python3` resolves in the user's shell. */
  hasPython3: boolean
  /** `sed --version` failed: BSD sed, where `-i` takes a suffix argument. */
  isBsdSed: boolean
  /** `tailscale` resolves in the user's shell. */
  hasTailscaleCli: boolean
  /** The macOS app's CLI binary is executable. */
  hasTailscaleApp: boolean
  /** $HOME, to inline a `~/...` value as the assignment expanded it. */
  home?: string
  /** Names that are already environment variables: every program a command runs reads them. Unset: not probed. */
  exported?: ReadonlySet<string>
  /** The Mac app a bare `open <page>` goes to, from the macOpenApp option; unset turns that rewrite off. */
  macOpenApp?: string
}

export const TAILSCALE_APP = '/Applications/Tailscale.app/Contents/MacOS/Tailscale'

export type Word = {
  start: number
  end: number
  raw: string
  /** Holds a quote or a backslash somewhere. */
  isQuoted: boolean
  /** Holds `$` or a backtick (an expansion). */
  hasExpansion: boolean
  /** The command name of its simple command. */
  isCommand: boolean
  /** A NAME=value word before the command name. */
  isAssignment: boolean
  /** The file of a redirection (`> out`). */
  isRedirectTarget: boolean
  /** Index of the simple command it belongs to. */
  segment: number
}

const OPERATOR_CHARS = new Set([';', '&', '|', '(', ')', '<', '>'])
const KEEP_COMMAND_POSITION = new Set(['then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', 'time', '{', '}'])

/** From just inside a `$'`, the index just past its closing quote; a backslash escapes there. */
const skipAnsi = (s: string, i: number): number => {
  let j = i
  while (j < s.length && s[j] !== "'") j += s[j] === '\\' ? 2 : 1
  return j + 1
}

/** Index just past the `)`/`}`/backtick closing the span opened at `i`. */
const skipSpan = (s: string, i: number, open: string, close: string): number => {
  let depth = 1
  let j = i
  while (j < s.length && depth > 0) {
    const c = s[j]
    if (c === '\\') {
      j += 2
      continue
    }
    if (c === '$' && s[j + 1] === '$') {
      j += 2
      continue
    }
    if (c === '$' && s[j + 1] === "'" && open !== '`') {
      j = skipAnsi(s, j + 2)
      continue
    }
    if (c === "'" && open !== '`') {
      const k = s.indexOf("'", j + 1)
      j = k < 0 ? s.length : k + 1
      continue
    }
    if (c === '"' && open !== '`') {
      j = skipDouble(s, j + 1)
      continue
    }
    if (open !== close && c === open) depth += 1
    else if (c === close) depth -= 1
    j += 1
  }
  return j
}

/** From just inside a `"`, the index just past its closing `"`. */
const skipDouble = (s: string, i: number): number => {
  let j = i
  while (j < s.length) {
    const c = s[j]
    if (c === '\\') {
      j += 2
      continue
    }
    if (c === '"') return j + 1
    if (c === '$' && s[j + 1] === '$') {
      j += 2
      continue
    }
    if (c === '$' && s[j + 1] === '(') {
      j = skipSpan(s, j + 2, '(', ')')
      continue
    }
    if (c === '`') {
      j = skipSpan(s, j + 1, '`', '`')
      continue
    }
    j += 1
  }
  return j
}

/**
 * Splits a command into words, outside quotes, expansions and comments. Stops
 * at the line after a heredoc starts (`<<`), so nothing in a heredoc body is
 * ever a word. `complete` is false when it stopped early or met something it
 * does not model; rules still only touch the words it returned.
 */
export const lex = (s: string): { words: Word[]; complete: boolean } => {
  const words: Word[] = []
  let i = 0
  let atCommand = true
  let segment = 0
  let heredocPending = false
  let redirectNext = false

  while (i < s.length) {
    const c = s[i]!
    if (c === '\n') {
      if (heredocPending) return { words, complete: false }
      atCommand = true
      segment += 1
      i += 1
      continue
    }
    if (c === ' ' || c === '\t') {
      i += 1
      continue
    }
    if (c === '\\' && s[i + 1] === '\n') {
      i += 2
      continue
    }
    if (c === '#') {
      const k = s.indexOf('\n', i)
      i = k < 0 ? s.length : k
      continue
    }
    if (OPERATOR_CHARS.has(c)) {
      if (c === '<' || c === '>') {
        if (s.startsWith('<<<', i)) i += 3
        else if (s.startsWith('<<', i)) {
          heredocPending = true
          i += s[i + 2] === '-' ? 3 : 2
        } else if (s[i + 1] === '(') {
          // process substitution <( ... ) / >( ... ): an argument, skip it
          i = skipSpan(s, i + 2, '(', ')')
          continue
        } else {
          i += 1
          if (s[i] === '>' || s[i] === '&' || s[i] === '|') i += 1
        }
        redirectNext = true
        continue
      }
      if (c === ')') atCommand = false
      else {
        atCommand = true
        segment += 1
      }
      i += c === '(' || c === ')' ? 1 : s[i + 1] === c || (c === '|' && s[i + 1] === '&') ? 2 : 1
      continue
    }

    // A word. A leading fd number before a redirection (2>, 2>&1) is part of it.
    const start = i
    let isQuoted = false
    let hasExpansion = false
    while (i < s.length) {
      const d = s[i]!
      if (d === ' ' || d === '\t' || d === '\n' || OPERATOR_CHARS.has(d)) break
      if (d === '\\') {
        isQuoted = true
        i += 2
        continue
      }
      if (d === "'") {
        isQuoted = true
        const k = s.indexOf("'", i + 1)
        i = k < 0 ? s.length : k + 1
        continue
      }
      if (d === '"') {
        isQuoted = true
        i = skipDouble(s, i + 1)
        continue
      }
      if (d === '`') {
        hasExpansion = true
        i = skipSpan(s, i + 1, '`', '`')
        continue
      }
      if (d === '$') {
        hasExpansion = true
        if (s[i + 1] === '$') {
          i += 2
          continue
        }
        if (s[i + 1] === "'") {
          isQuoted = true
          i = skipAnsi(s, i + 2)
          continue
        }
        if (s[i + 1] === '(') {
          i = skipSpan(s, i + 2, '(', ')')
          continue
        }
        if (s[i + 1] === '{') {
          i = skipSpan(s, i + 2, '{', '}')
          continue
        }
      }
      i += 1
    }
    const raw = s.slice(start, Math.min(i, s.length))
    if (/^\d+$/.test(raw) && (s[i] === '>' || s[i] === '<')) continue // fd of a redirection

    const isRedirectTarget = redirectNext
    redirectNext = false
    const isAssignment = atCommand && !isRedirectTarget && /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=/.test(raw)
    const isCommand = atCommand && !isRedirectTarget && !isAssignment
    words.push({ start, end: i, raw, isQuoted, hasExpansion, isCommand, isAssignment, isRedirectTarget, segment })
    if (isCommand && !KEEP_COMMAND_POSITION.has(raw)) atCommand = false
  }
  return { words, complete: !heredocPending }
}

/** The value of `NAME=value` as the shell would assign it, when plainly quoted. */
const assignedValue = (raw: string): { name: string; value: string } | undefined => {
  const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(raw)
  if (!m) return undefined
  const [, name, v] = m as unknown as [string, string, string]
  if (/^"[^"\\$`]*"$/.test(v) || /^'[^']*'$/.test(v)) return { name, value: v.slice(1, -1) }
  if (!/["'\\$`]/.test(v)) return { name, value: v }
  return undefined
}

export type Edit = { start: number; end: number; text: string }
export type Change = { rule: string; before: string; after: string }

export type Rule = {
  name: string
  /** Gate on the machine. */
  applies: (f: Facts) => boolean
  /** Edits on the command's words; none when it does not apply. */
  edits: (words: Word[], command: string, facts?: Facts) => Edit[]
}

const singleQuote = (s: string) => `'${s}'`
const SAFE_EQUALS_WORD = /^=[=A-Za-z0-9_.:,+/@%~-]+$/
const GLOB_FLAG = /^(--(?:include|exclude|exclude-dir|include-dir)=)([^'"\\$`{}\s]*[*?[][^'"\\$`{}\s]*)$/
const QUERY_WORD = /^[A-Za-z0-9_./:@%+~-]*\?[A-Za-z0-9_./:@%+~,-]*=[A-Za-z0-9_./:@%+~,=-]*$/
const VAR_WORD = /^\$(?:([A-Za-z_][A-Za-z0-9_]*)|\{([A-Za-z_][A-Za-z0-9_]*)\})$/

const commandArgs = (words: Word[], cmd: Word) =>
  words.filter(w => w.segment === cmd.segment && w.start > cmd.start && !w.isRedirectTarget)

/** Pipes stdin to the Windows clipboard, decoded as UTF-8 (clip.exe reads it in the OEM code page). */
export const SET_CLIPBOARD_STDIN =
  "powershell.exe -NoProfile -Command '$m = New-Object IO.MemoryStream; [Console]::OpenStandardInput().CopyTo($m); [Text.Encoding]::UTF8.GetString($m.ToArray()) | Set-Clipboard'"
/** The file form of the clipboard copy, for `cat <file> | clip`. */
export const setClipboardFile = (file: string) =>
  `powershell.exe -NoProfile -Command 'Get-Content ${file} -Raw -Encoding UTF8 | Set-Clipboard'`
const CLIP_WORD = /^clip(\.exe)?$/i
/** `open` sent to one named Mac app, the app name double-quoted. */
export const macOpen = (app: string) => `/usr/bin/open -a "${app.replace(/["\\$`]/g, '')}"`
// A URL (http, https, file) or an .html page, quoted or not.
const PAGE_WORD = {
  test: (raw: string) => {
    const inner = raw.replace(/^(['"])(.*)\1$/s, '$2')
    return !/['"\\]/.test(inner) && /^(?:(?:https?|file):\/\/\S|[^?#]*\.html?(?:[?#].*)?$)/i.test(inner)
  },
}
// A file PowerShell reads as Git Bash does: relative or C:/..., plain characters, no /c/... MSYS path.
const PS_PLAIN_FILE = /^(?:[A-Za-z]:\/|(?![-/~]))[A-Za-z0-9_.\/-]+$/

// Each rule says in a comment why it exists.
export const RULES: Rule[] = [
  {
    name: 'zsh-include-glob',
    // Why: zsh aborts on an unquoted --include=*.ext that matches no file ("no matches found"); bash passes it to grep as written.
    applies: f => f.isZsh,
    edits: words =>
      words.flatMap(w => {
        if (w.isCommand || w.isAssignment || w.isRedirectTarget || w.isQuoted || w.hasExpansion) return []
        const m = GLOB_FLAG.exec(w.raw)
        if (!m) return []
        return [{ start: w.start, end: w.end, text: `${m[1]}${singleQuote(m[2]!)}` }]
      }),
  },
  {
    name: 'zsh-equals-word',
    // Why: zsh reads an unquoted word starting with = as a command lookup (`echo ====` fails "=== not found"); bash prints it as written.
    applies: f => f.isZsh,
    edits: (words, command) => {
      // [[ ]] and (( )) give == its own meaning: leave such commands alone.
      if (command.includes('[[') || command.includes('((')) return []
      return words.flatMap(w =>
        !w.isCommand && !w.isAssignment && !w.isQuoted && !w.hasExpansion && SAFE_EQUALS_WORD.test(w.raw)
          ? [{ start: w.start, end: w.end, text: singleQuote(w.raw) }]
          : [],
      )
    },
  },
  {
    name: 'zsh-query-string',
    // Why: zsh aborts on an unquoted ?key=value (`gh api repos/x?ref=main`) as an unmatched glob; bash passes it as written.
    applies: f => f.isZsh,
    edits: words =>
      words.flatMap(w =>
        !w.isCommand && !w.isAssignment && !w.isRedirectTarget && !w.isQuoted && !w.hasExpansion && QUERY_WORD.test(w.raw)
          ? [{ start: w.start, end: w.end, text: singleQuote(w.raw) }]
          : [],
      ),
  },
  {
    name: 'zsh-split-command-var',
    // Why: zsh does not word-split $VAR, so G="grep -rn"; $G ... fails "command not found: grep -rn"; ${=G} splits it as bash does.
    applies: f => f.isZsh,
    edits: words => {
      const multiWord = new Set<string>()
      return words.flatMap(w => {
        if (w.isAssignment) {
          const a = assignedValue(w.raw)
          if (a && /\s/.test(a.value.trim())) multiWord.add(a.name)
          else if (a) multiWord.delete(a.name)
          return []
        }
        if (!w.isCommand) return []
        const m = VAR_WORD.exec(w.raw)
        const name = m?.[1] ?? m?.[2]
        return name !== undefined && multiWord.has(name) ? [{ start: w.start, end: w.end, text: `\${=${name}}` }] : []
      })
    },
  },
  {
    name: 'mac-python3',
    // Why: macOS has python3 and no python.
    applies: f => f.isDarwin && !f.hasPython && f.hasPython3,
    edits: words => words.flatMap(w => (w.isCommand && w.raw === 'python' ? [{ start: w.start, end: w.end, text: 'python3' }] : [])),
  },
  {
    name: 'mac-tailscale-app',
    // Why: the Mac App Store Tailscale app does not put its CLI on PATH; the app bundle carries it.
    applies: f => f.isDarwin && !f.hasTailscaleCli && f.hasTailscaleApp,
    edits: words =>
      words.flatMap(w => (w.isCommand && w.raw === 'tailscale' ? [{ start: w.start, end: w.end, text: TAILSCALE_APP }] : [])),
  },
  {
    name: 'bsd-sed-inplace',
    // Why: BSD sed -i takes a suffix argument, so `sed -i 's/a/b/' f` reads the script as the suffix; -i '' is GNU's -i.
    applies: f => f.isDarwin && f.isBsdSed,
    edits: words =>
      words.flatMap(cmd => {
        if (!cmd.isCommand || cmd.raw !== 'sed') return []
        const args = commandArgs(words, cmd)
        const k = args.findIndex(a => a.raw === '-i')
        if (k < 0) return []
        const nextArg = args[k + 1]
        if (nextArg === undefined) return []
        const n = nextArg.raw
        const isScriptNext =
          n === '-e' || n === '-E' || n === '-n' || n === '-f' ||
          (/^['"]/.test(n) && n.length > 2 && !/^['"]\./.test(n))
        if (!isScriptNext || n === "''" || n === '""') return []
        // `sed -i 'bak' 's/a/b/' f`: a quoted word with a script right after it is the backup suffix.
        if (/^['"][^\/]*['"]$/.test(n) && args[k + 3] !== undefined && /^(?:-e$|['"]?(?:[sy]([\/|#,:@!])[^\s'"]*\1|\/))/.test(args[k + 2]?.raw ?? '')) return []
        const i = args[k]!
        return [{ start: i.start, end: i.end, text: "-i ''" }]
      }),
  },
  {
    name: 'gitbash-clip-utf8',
    // Why: clip.exe from Git Bash reads stdin in the OEM code page and garbles UTF-8; Set-Clipboard via PowerShell keeps it.
    applies: f => f.isWindows && !f.isDarwin,
    edits: (words, command) =>
      words.flatMap(clip => {
        if (!clip.isCommand || clip.isQuoted || clip.hasExpansion || !CLIP_WORD.test(clip.raw)) return []
        // Only `... | clip` with no argument or redirect after clip.
        if (words.some(w => w.segment === clip.segment && w !== clip)) return []
        const before = command.slice(0, clip.start).trimEnd()
        if (!before.endsWith('|') || before.endsWith('||')) return []
        // `cat <file> | clip`: the file form, which reads the file as UTF-8 directly.
        const prev = words.filter(w => w.segment === clip.segment - 1)
        const cat = prev[0]
        if (
          prev.length === 2 && cat?.isCommand && cat.raw === 'cat' &&
          !prev[1]!.isQuoted && !prev[1]!.hasExpansion && !prev[1]!.isRedirectTarget && PS_PLAIN_FILE.test(prev[1]!.raw) &&
          /^[ \t]*\|[ \t]*$/.test(command.slice(prev[1]!.end, clip.start))
        ) return [{ start: cat.start, end: clip.end, text: setClipboardFile(prev[1]!.raw) }]
        return [{ start: clip.start, end: clip.end, text: SET_CLIPBOARD_STDIN }]
      }),
  },
  {
    name: 'mac-open-browser',
    // Why: some terminals replace bare `open` with a shim that opens a pane of their own; pages go to the app the macOpenApp option names.
    applies: f => f.isDarwin && typeof f.macOpenApp === 'string' && f.macOpenApp.trim() !== '',
    edits: (words, _command, f) =>
      words.flatMap(cmd => {
        if (!cmd.isCommand || cmd.raw !== 'open') return []
        const args = commandArgs(words, cmd)
        // Bare: no flags (-a, -R, -e ... already say where it goes), and
        // every argument a web or file URL or an .html page.
        if (!args.length || args.some(a => a.hasExpansion || /^['"]?-/.test(a.raw) || !PAGE_WORD.test(a.raw))) return []
        return [{ start: cmd.start, end: cmd.end, text: macOpen(f!.macOpenApp!.trim()) }]
      }),
  },
  {
    name: 'sed-range-comma',
    // Why: sed addresses a line range as N,M; `sed -n 1-40p` fails "invalid command code -" in every sed.
    applies: () => true,
    edits: words =>
      words.flatMap(cmd => {
        if (!cmd.isCommand || cmd.raw !== 'sed') return []
        return commandArgs(words, cmd).flatMap(a => {
          const m = /^(['"]?)(\d+)-(\d+)([pd])\1$/.exec(a.raw)
          return m ? [{ start: a.start, end: a.end, text: `${m[1]}${m[2]},${m[3]}${m[4]}${m[1]}` }] : []
        })
      }),
  },
]

/**
 * Commands that delete, push, kill or force are never rewritten, whatever
 * they hold.
 */
const DESTRUCTIVE =
  /(^|[^A-Za-z0-9_.-])(rm|rmdir|unlink|shred|truncate|dd|mkfs[.\w]*|kill|pkill|killall|reboot|shutdown|launchctl|diskutil|chmod|chown|sudo|mv)(?![A-Za-z0-9_.-])|\bgit(?:\.exe)?\s+(?:(?:-C|-c|--git-dir|--work-tree|--namespace)\s+(?:"[^"]*"|'[^']*'|[^\s"'])+\s+|-(?!(?:C|c|-git-dir|-work-tree|-namespace)\s)\S+\s+)*(push|reset|clean|rebase|filter-branch|filter-repo|update-ref|branch\s+-[dD]|checkout\s+(--|-f)|restore|stash\s+(drop|clear)|gc|prune|rm)\b|\s-delete\b|--force\b|>\s*\/dev\/(?!null)/

// The same acts as a subcommand of any tool: `docker push`, `gh repo delete`, `kubectl delete pod`.
const DESTRUCTIVE_COMMAND = /^(?:taskkill|tskill|remove-item|stop-process|del|erase|rd|rimraf)(?:\.exe)?$/
const DESTRUCTIVE_ARG =
  /^(?:push|delete|del|destroy|drop|erase|kill|prune|purge|remove|rimraf|rmi|terminate|uninstall)$|^(?:delete|destroy|kill|purge|remove|terminate)-[a-z-]+$|^(?:-x|--request=)delete$|^--(?:delete|kill|prune|purge|remove)/
// Commands that only read or print their arguments, and words that open a list: `grep delete f` deletes nothing.
const PLAIN_ARGS = new Set(
  ('echo printf grep egrep fgrep rg ag cat head tail sed awk gawk jq sort uniq wc ls tree diff cmp test [ [[ cd which type file stat '
    + 'basename dirname cut tr less more man mkdir touch cp for foreach select case').split(' '),
)
const GIT_PLAIN_ARGS = new Set(['add', 'blame', 'commit', 'diff', 'grep', 'log', 'show', 'status'])
const RUNS_TEXT = /^(?:sh|bash|zsh|dash|eval|ssh|cmd|powershell|pwsh)(?:\.exe)?$/

/** The commands inside $( ) and backticks in a word; `skipEscaped` leaves out an escaped backtick or $, which is plain text at this level. */
const innerCommands = (raw: string, skipEscaped = false): string[] => {
  const found: string[] = []
  for (let i = 0; i < raw.length; i++) {
    if (skipEscaped && raw[i] === '\\') {
      i += 1
      continue
    }
    const isTick = raw[i] === '`'
    if (!isTick && !raw.startsWith('$(', i)) continue
    const from = i + (isTick ? 1 : 2)
    i = skipSpan(raw, from, isTick ? '`' : '(', isTick ? '`' : ')') - 1
    found.push(raw.slice(from, i))
  }
  return found
}

const hasDestructiveCall = (command: string, depth = 0): boolean => {
  if (depth > 4) return true
  let name = ''
  let isPlain = false
  for (const w of lex(command).words) {
    if (innerCommands(w.raw).some(c => hasDestructiveCall(c, depth + 1))) return true
    const text = w.raw.replace(/^(['"])(.*)\1$/s, '$2')
    const word = text.toLowerCase()
    if (w.isCommand) {
      name = word.split('/').pop()!
      isPlain = KEEP_COMMAND_POSITION.has(name) || PLAIN_ARGS.has(name)
      if (DESTRUCTIVE_COMMAND.test(name)) return true
      continue
    }
    if (isPlain || w.isAssignment || w.isRedirectTarget) continue
    if (name === 'git' && GIT_PLAIN_ARGS.has(word)) isPlain = true
    else if (DESTRUCTIVE_ARG.test(word)) return true
    else if (w.isQuoted && RUNS_TEXT.test(name) && hasDestructiveCall(text, depth + 1)) return true
  }
  return false
}

export const isDestructive = (command: string) => DESTRUCTIVE.test(command) || hasDestructiveCall(command)

// ---- setup inlining: `S=/x; mkdir -p $S/a`, `for u in a b; do curl $u; done`
//
// Fewer permission prompts. A permission rule is matched
// per command after a split on ; && | and newlines, and an allow rule does not match past an
// assignment or into a loop the way it matches a plain command. So a command whose setup is a
// one-off variable or a for loop is rewritten into plain commands with the values written out.
// Only when the rewrite is exact; otherwise the reason goes back to the model as one line.

type Ref = { name: string | undefined; start: number; end: number; dq: boolean; plain: boolean }

/** The text between two backticks, and whether they sit in double quotes. */
type Tick = { start: number; end: number; dq: boolean }

/** Every $NAME and ${...} outside single quotes, with whether it sits in double quotes, and the outermost backticks. Stops at a heredoc. */
const scanRefs = (s: string): { refs: Ref[]; ticks: Tick[]; complete: boolean } => {
  const refs: Ref[] = []
  const ticks: Tick[] = []
  const stack: ('top' | 'dq' | 'cmd' | 'paren' | 'bt')[] = ['top']
  let i = 0
  while (i < s.length) {
    const ctx = stack[stack.length - 1]!
    const c = s[i]!
    if (c === '\\') {
      i += 2
      continue
    }
    if (c === '$' && s[i + 1] === '$') {
      i += 2 // the process id: a name after it is plain text
      continue
    }
    if (ctx === 'dq') {
      if (c === '"') {
        stack.pop()
        i += 1
        continue
      }
    } else {
      if (c === '$' && s[i + 1] === "'") {
        i = skipAnsi(s, i + 2)
        continue
      }
      if (c === "'") {
        const k = s.indexOf("'", i + 1)
        i = k < 0 ? s.length : k + 1
        continue
      }
      if (c === '"') {
        stack.push('dq')
        i += 1
        continue
      }
      if (c === '#' && (i === 0 || /[\s;&|(]/.test(s[i - 1]!))) {
        const k = s.indexOf('\n', i)
        i = k < 0 ? s.length : k
        continue
      }
      if (c === '<' && s[i + 1] === '<' && s[i + 2] !== '<') return { refs, ticks, complete: false }
      if (c === '(') {
        stack.push('paren')
        i += 1
        continue
      }
      if (c === ')') {
        if (ctx === 'cmd' || ctx === 'paren') stack.pop()
        i += 1
        continue
      }
    }
    if (c === '`') {
      if (ctx === 'bt') stack.pop()
      else {
        if (!stack.includes('bt')) ticks.push({ start: i + 1, end: skipSpan(s, i + 1, '`', '`') - 1, dq: ctx === 'dq' })
        stack.push('bt')
      }
      i += 1
      continue
    }
    if (c === '$') {
      if (s[i + 1] === '(') {
        if (s[i + 2] === '(') return { refs, ticks, complete: false } // arithmetic names variables without $
        stack.push('cmd')
        i += 2
        continue
      }
      if (s[i + 1] === '{') {
        const k = skipSpan(s, i + 2, '{', '}') - 1
        if (s[k] !== '}') return { refs, ticks, complete: false }
        const inner = s.slice(i + 2, k)
        // ${x#$P} and ${x:-$P} use P too: a use that cannot be written out in place.
        for (const m of inner.matchAll(/\$\{?[#!=~^+]*([A-Za-z_][A-Za-z0-9_]*)/g))
          refs.push({ name: m[1], start: i + 2 + m.index, end: i + 2 + m.index + m[0].length, dq: ctx === 'dq', plain: false })
        const plain = /^[A-Za-z_][A-Za-z0-9_]*$/.test(inner)
        refs.push({ name: /^[#!]?([A-Za-z_][A-Za-z0-9_]*)/.exec(inner)?.[1], start: i, end: k + 1, dq: ctx === 'dq', plain })
        if (/\$\{?[#!]?\?/.test(inner)) refs.push({ name: '?', start: i, end: k + 1, dq: ctx === 'dq', plain: false })
        i = k + 1
        continue
      }
      const m = /^([#=~^+]*)([A-Za-z_][A-Za-z0-9_]*)/.exec(s.slice(i + 1))
      if (m) {
        const end = i + 1 + m[0].length
        // zsh reads $S[1] as a subscript, $S:h as a modifier and $#S as a length: not a plain use.
        const plain = m[1] === '' && !/^(\[|:[A-Za-z])/.test(s.slice(end))
        refs.push({ name: m[2], start: i, end, dq: ctx === 'dq', plain })
        i = end
        continue
      }
      if (s[i + 1] === '?') {
        refs.push({ name: '?', start: i, end: i + 2, dq: ctx === 'dq', plain: true })
        i += 2
        continue
      }
    }
    i += 1
  }
  return { refs, ticks, complete: stack.length === 1 }
}

/** The command the shell runs for the text between backticks: a backslash before $, \ or a backtick goes, and before " inside double quotes. */
const unescapeTicks = (body: string, dq: boolean): string => body.replace(dq ? /\\([$`\\"])/g : /\\([$`\\])/g, '$1')

/** Is `name` used anywhere in the text, as $NAME, ${NAME...} or ${#NAME}, escaped and quoted uses included? */
const usesName = (text: string, name: string): boolean => {
  const use = new RegExp(`\\$\\{?[#!=~^+]*${name}\\b`)
  if (use.test(text.replace(/(\\[\s\S])|\$\$/g, (_, escaped?: string) => escaped ?? ' '))) return true // $$ is the process id
  const inner = text.includes('`') ? unescapeTicks(text, false) : text
  return inner !== text && usesName(inner, name)
}

/** Text that is run or expanded a second time: ${p@P}, compgen -W, mapfile -C. */
const EXPANDS_TEXT = /@P\}|\bcompgen\b|\b(?:mapfile|readarray)\b[^;|&\n]*[ \t]-C/
/** Does the text expand a quoted or escaped use of `name` again? The shell also expands a quoted subscript: unset 'a[$S]', let 'n=a[$S]'. */
const expandsLater = (text: string, name: string): boolean => {
  if (!usesName(text, name)) return false
  const subscript = `[A-Za-z0-9_]\\[[^\\]\\n]*\\$\\{?${name}\\b`
  return EXPANDS_TEXT.test(text)
    || new RegExp(`\\b(?:let|unset|read)\\b[^;|&\\n]*${subscript}`).test(text)
    || (/\[\[|\(\(|\$\[|\$\{!|(?:\[|\btest|\bprintf)[ \t]+-v\b/.test(text) && new RegExp(subscript).test(text))
}

const SAFE_BARE = /^[A-Za-z0-9_.\/:@%+,=-]+$/

/** The text that stands in for one use of a value, or undefined when no exact form exists. */
const inlineText = (value: string, dq: boolean, isZsh: boolean): string | undefined => {
  if (dq) return /["$`\\!]/.test(value) ? undefined : value
  if (value === '' || /\s/.test(value)) return undefined // word splitting differs between bash and zsh
  if (!isZsh && /[*?[]|[+@!]\(/.test(value)) return undefined // bash expands a glob held in $P; zsh does not
  if (SAFE_BARE.test(value) && !value.startsWith('=')) return value
  return value.includes("'") ? undefined : `'${value}'`
}

/** The value an assignment gives its variable, tilde expanded; undefined when not plain. */
const plainValue = (raw: string, home: string | undefined): { name: string; value: string } | undefined => {
  const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(raw)
  if (!m) return undefined
  const [, name, v] = m as unknown as [string, string, string]
  if (/^"[^"\\$`]*"$/.test(v) || /^'[^']*'$/.test(v)) return { name, value: v.slice(1, -1) }
  if (/["'\\$`]/.test(v)) return undefined
  if (!v.includes('~')) return { name, value: v }
  // An assignment expands ~ at the start (and after a colon); only ~ and ~/... with a known home.
  if (home === undefined || !/^~(\/|$)/.test(v) || v.indexOf('~', 1) >= 0) return undefined
  return { name, value: home + v.slice(1) }
}

/** The text with every plain use of `name` replaced by `value`; undefined when one cannot be. */
/** Would an unquoted value, written in between `pre` and `post`, be a brace range or list ({1..$N}), a home folder
 *  (~$U) or an assignment (a first word a=b)? bash expands braces and tildes before variables. */
const becomesSyntax = (value: string, pre: string, post: string, ref: string): boolean => {
  // The shell word the use sits in: what stands before it and after it.
  const w = lex(pre + ref + post).words.find(x => x.start <= pre.length && pre.length + ref.length <= x.end)
  const before = w ? pre.slice(w.start) : ''
  const after = w ? post.slice(0, w.end - pre.length - ref.length) : ''
  const bare = before.replace(/"(?:[^"\\]|\\.)*"|'[^']*'|\\.|\$\{[^}]*\}/g, '')
  const open = (bare.match(/\{/g)?.length ?? 0) - (bare.match(/\}/g)?.length ?? 0)
  return open > 0 || // in a brace group of its word, also past a quoted space or a nested group
  (/^\$[A-Za-z_]/.test(ref) && /^\{\w/.test(after)) || // $P{1,2}: the braces expand first, then bash reads $P1 and $P2
  /(?:^|[:=])~[^\/:]*$/.test(before) ||
  (/\{[^\s{}]*$/.test(pre) && /^[^\s{}]*\}/.test(post)) ||
  /(?:^|[\s;&|(:=<>])~[\w.+-]*$/.test(pre) ||
  (/^[A-Za-z_]\w*(?:\[.*\])?\+?=/.test(value) && /(?:^|[;&|(){}\n!]|\b(?:then|do|else|elif|if|while|until|time))[ \t]*(?:[A-Za-z_]\w*=\S*[ \t]+)*$/.test(pre))
}

const substitute = (text: string, name: string, value: string, isZsh: boolean): string | undefined => {
  const { refs, ticks, complete } = scanRefs(text)
  // Backticks drop a level of backslashes before the inner command runs: the edit has to be right in that command too.
  for (const t of ticks) {
    const body = text.slice(t.start, t.end)
    const inner = unescapeTicks(body, t.dq)
    if (!usesName(body, name) && !usesName(inner, name)) continue
    const written = substitute(body, name, value, isZsh)
    if (written === undefined || (written !== body && value.includes('`'))) return undefined
    if (unescapeTicks(written, t.dq) !== substitute(inner, name, value, isZsh)) return undefined
  }
  if (!complete && usesName(text.slice(refs.length ? refs[refs.length - 1]!.end : 0), name)) return undefined
  let out = ''
  let at = 0
  for (const [n, r] of refs.entries()) {
    if (r.name === undefined && !r.plain) return undefined // ${(P)v} and the like: could name anything
    if (r.name !== name) continue
    if (!r.plain) return undefined
    const t = inlineText(value, r.dq, isZsh)
    if (t === undefined) return undefined
    // `[[ a =~ $RE ]]`: quoted, the regex would match as plain text.
    if (!r.dq && t.startsWith("'") && /=~[ \t]+[^ \t]*$/.test(text.slice(0, r.start))) return undefined
    // `[[ x == $P ]]`, `case x in $P)`: quoted, a backslash in the pattern is plain text.
    if (!r.dq && value.includes('\\') && /\[\[|\bcase\b/.test(text)) return undefined
    // Written in, the value would turn into syntax the shell never read in the variable.
    if (!r.dq && becomesSyntax(value, text.slice(0, r.start), text.slice(r.end), text.slice(r.start, r.end))) return undefined
    // `$A$S` with S=x would read `$Ax`: one longer name.
    const p = refs[n - 1]
    if (p?.end === r.start && p.name !== name && /^\$[A-Za-z_]/.test(text.slice(p.start, p.end)) && (isZsh ? /^[A-Za-z0-9_[:]/ : /^[A-Za-z0-9_[]/).test(t)) return undefined
    // `echo $N>f` with N=2: a bare 2> would redirect stderr, so the number is quoted.
    const isFd = !r.dq && /^\d+$/.test(value) && /^\d*[<>]/.test(text.slice(r.end))
    out += text.slice(at, r.start) + (isFd ? `'${t}'` : t)
    at = r.end
  }
  out += text.slice(at)
  return expandsLater(out, name) ? undefined : out
}

/** `name` used as a bare word (export S, unset S, read S, for S in, [ -v S ], [[ S -eq 3 ]]): its value may change or be read. */
const namedBare = (text: string, name: string): boolean =>
  new RegExp(`(^|[^A-Za-z0-9_$\\-./{])${name}(?![A-Za-z0-9_])`).test(text) || namedInArithmetic(text, name)

/** `name` without a $ in a text that does arithmetic, where 10-N and 100/N read N. */
const ARITHMETIC = /\(\(|\$\[|\blet\b|\[\[|[A-Za-z0-9_]\[|\$\{[A-Za-z_][A-Za-z0-9_]*:[^-=+?]/
const namedInArithmetic = (text: string, name: string): boolean =>
  ARITHMETIC.test(text) && new RegExp(`(^|[^A-Za-z0-9_$\{])${name}(?![A-Za-z0-9_])`).test(text)

/** Variables the shell or the programs it starts read without a $NAME in the command. */
const READ_UNNAMED =
  /^(HOME|PATH|IFS|PWD|OLDPWD|CDPATH|SHELL|USER|LOGNAME|HOSTNAME|TERM|COLUMNS|LINES|NO_COLOR|FORCE_COLOR|LANG|LANGUAGE|TZ|TMP|TEMP|TMPDIR|USERPROFILE|APPDATA|LOCALAPPDATA|EDITOR|VISUAL|PAGER|BROWSER|DISPLAY|ENV|BASH_ENV|ZDOTDIR|POSIXLY_CORRECT|RANDOM|SECONDS|REPLY|CI|DEBUG|PORT|CC|CXX|CFLAGS|CXXFLAGS|LDFLAGS|MAKEFLAGS|GOPATH|GOROOT|GOFLAGS|GOOS|GOARCH|VIRTUAL_ENV|DATABASE_URL|(?:https?|all|no|ftp)_proxy|(?:HTTPS?|ALL|NO|FTP)_PROXY|PS\d|(?:LC|LD|DYLD|XDG|GIT|GH|GITHUB|SSH|NODE|NPM|npm|PYTHON|PIP|UV|VIRTUALENV|CONDA|JAVA|MAVEN|GRADLE|CARGO|RUST|RUBY|GEM|BUNDLE|DOCKER|COMPOSE|KUBE|HELM|AWS|AZURE|GOOGLE|CLOUDSDK|ANTHROPIC|CLAUDE|OPENAI|MYSQL|MSYS|MSYS2|BASH|ZSH)_[A-Za-z0-9_]+|MSYS|LESS|JAVA_HOME|HIST[A-Z]+|PG[A-Z]+)$/
/** Variables the shell sets, or reads for its own work. */
const SHELL_OWNED =
  /^(_|S?RANDOM|LINENO|FPATH|SHELLOPTS|SHLVL|USERNAME|TMPPREFIX|PROMPT_[A-Z]+|(?:BASH|ZSH|ZLE)[0-9A-Z_]*|COMP_[A-Z]+|COMPREPLY|COPROC|EPOCH[A-Z]+|OPT(?:ARG|ERR|IND)|MAPFILE|FUNCNAME|FUNCNEST|GROUPS|E?UID|E?GID|PPID|DIRSTACK|PIPESTATUS|GLOBIGNORE|EXECIGNORE|FIGNORE|IGNOREEOF|INPUTRC|CHILD_MAX|MAIL|MAILCHECK|MAILPATH|TIMEFORMAT|TMOUT|HOST(?:FILE|TYPE)|OSTYPE|MACHTYPE|READLINE_[A-Z]+)$/
/** zsh ties or reserves these too (path is PATH). */
const ZSH_OWNED =
  /^(HOST|R?PROMPT[0-9]?|RPS[0-9]|SAVEHIST|TIMEFMT|WORDCHARS|NULLCMD|READNULLCMD|KEYTIMEOUT|STTY|ARGC|MATCH|MBEGIN|MEND|path|cdpath|fpath|manpath|mailpath|module_path|fignore|prompt|psvar|watch|status|pipestatus|argv|signals|match|mbegin|mend|options|commands|functions|aliases|parameters|history|dirstack)$/
/** May something read `name` that the text does not show? Then its assignment has to stay. */
const readUnnamed = (name: string, facts: Facts): boolean =>
  READ_UNNAMED.test(name) || SHELL_OWNED.test(name) || (facts.isZsh && ZSH_OWNED.test(name)) || facts.exported?.has(name) === true
/** Commands that read or export the shell's variables without writing $NAME: `source x.sh`, `eval`, `set -a`. */
const READS_VARIABLES =
  /(?:^|[;&|(){}`\n!]|\b(?:then|do|else|elif|if|while|until|time|command|builtin))[ \t]*(?:[A-Za-z_][A-Za-z0-9_]*=\S*[ \t]+)*(?:(?:command|builtin)[ \t]+)?\\?(?:source|\.|eval|trap|set|setopt|declare|typeset)(?=[\s;&|)]|$)/

const READER = /^(?:source|\.|eval|trap|set|setopt|declare|typeset)$/
/** Is one of those run, also when quoted or after a prefix (`"eval"`, `2>f eval`, `A="a b" eval`, `command -p eval`), or is every variable exported? */
const readsVariables = (command: string, depth = 0): boolean => {
  if (READS_VARIABLES.test(command) || /\ballexport\b/.test(command)) return true
  let isNext = false // the word after `command`, `builtin` or `time`, past its options
  for (const w of lex(command).words) {
    if (depth < 4 && innerCommands(w.raw, true).some(c => readsVariables(c, depth + 1))) return true
    if (w.isRedirectTarget || w.isAssignment || !(w.isCommand || isNext)) continue
    const word = w.raw.replace(/["'\\]/g, '')
    if (READER.test(word)) return true
    isNext = /^(?:command|builtin|time)$/.test(word) || (isNext && word.startsWith('-'))
  }
  return false
}

const OPENERS = new Set(['for', 'while', 'until', 'if', 'case', 'select', 'function', '{', 'do', 'then', 'else', 'elif', 'coproc', 'repeat', 'foreach'])

/** The operator text between two offsets, outside words: `;`, `&&`, a newline, or '' at the start. */
const opBetween = (command: string, from: number, to: number) => command.slice(from, to).replace(/[ \t]+/g, '')

/** Is the statement at word index k at the top level (no loop, if, group or subshell open before it)? */
const atTopLevel = (words: Word[], command: string, k: number): boolean => {
  for (let j = 0; j < k; j++) {
    const w = words[j]!
    if (w.isCommand && OPENERS.has(w.raw)) return false
    if (j > 0 && /[({]/.test(command.slice(words[j - 1]!.end, w.start))) return false
  }
  return k === 0 || !/[({]/.test(command.slice(words[k - 1]!.end, words[k]!.start))
}

const COMPOUND_CLOSE: Readonly<Record<string, string>> = { for: 'done', while: 'done', until: 'done', select: 'done', if: 'fi', case: 'esac', '{': '}' }

/**
 * Where the && chain holding word k ends, and at what: the next `;`, newline, `||` or `&`. A pipe goes
 * on, and a loop, an if, a case, a group or a subshell is one step. What does not balance reads as ended
 * in the background right after word k, so a use after it keeps the assignment.
 * `pastOr`: go on past `||` too, to the end of the whole list.
 */
const chainEnd = (words: Word[], command: string, k: number, pastOr = false): { at: number; op: string } => {
  const unknown = { at: words[k]!.end, op: '&' }
  const open: string[] = [] // what closes each compound that is open
  for (let j = k + 1; j <= words.length; j++) {
    const at = words[j - 1]!.end
    const w = words[j]
    const gap = command.slice(at, w?.start ?? command.length).replace(/\\\n/g, ' ').replace(/#[^\n]*/g, '')
    for (const [t] of gap.matchAll(/(?:&&|\|\||\|&?)\s*|&>|[<>]&|[;&\n()]/g)) {
      if (t === '(') open.push(')')
      else if (t === ')') {
        if (open[open.length - 1] === ')') open.pop()
        else if (open[open.length - 1] !== 'esac') return unknown // in a case it ends a pattern
      } else if (open.length > 0) continue
      else if (!pastOr && t.startsWith('||')) return { at, op: '||' }
      else if (/^[;&\n]$/.test(t)) return { at, op: t }
    }
    if (!w) break
    // A function body and the first step after a case pattern follow a `)`.
    const isReserved = w.isCommand || /\)\s*$/.test(gap)
    if (!isReserved && w.raw !== '{') continue
    if (!isReserved || /^(?:function|coproc|foreach|repeat)$/.test(w.raw)) return unknown
    if (Object.hasOwn(COMPOUND_CLOSE, w.raw)) open.push(COMPOUND_CLOSE[w.raw]!)
    else if (/^(?:done|fi|esac|\})$/.test(w.raw) && open.pop() !== w.raw) return unknown
  }
  return open.length === 0 ? { at: command.length, op: '' } : unknown
}

const STATUS_TEXT = /\$\{?[#!]?\?|\$\{?status\b/
const RESET_TEXT = /\b(?:PIPESTATUS|pipestatus)\b|\$\{?_\b/
/** `exit` or `return` with no number: it hands on the status before it. */
const BARE_EXIT = /(?:^|[\s;&|({`])(?:exit|return)\s*(?:$|[;&|)}`\n#]|\d*[<>])/

/**
 * Does a step read what the assignment at word k resets, before a command sets it again? An assignment
 * sets $? to 0, PIPESTATUS to one 0 and $_ to nothing. `isZero`: $? was 0 without it. Read up to the end
 * of the next pipeline; a for loop goes on to the first step of its body, a case to its esac.
 */
const readsReset = (words: Word[], command: string, k: number, isZero: boolean, isZsh: boolean): boolean => {
  let to = command.length
  let inHeader = false
  let isCompound = false
  let isPlain = true
  for (let j = k + 1; j < words.length; j++) {
    const w = words[j]!
    if (w.isCommand && w.raw === 'case') {
      isCompound = true
      to = words.findLast(x => x.raw === 'esac')?.end ?? to
      break
    }
    if (w.isCommand && /^(?:for|select|foreach)$/.test(w.raw)) inHeader = true
    else if (w.isCommand && w.raw === 'do') inHeader = false
    const gap = command.slice(w.end, words[j + 1]?.start ?? command.length).replace(/\\\n/g, ' ').replace(/#[^\n]*/g, '')
    isCompound ||= (w.isCommand && /^(?:for|select|if|while|until|\{)$/.test(w.raw)) || gap.includes('(')
    if (w.raw === '[[' || /(?<!\|)\|(?!\|)/.test(gap)) isPlain = false
    // A single & goes on: it leaves PIPESTATUS and $_ as they were.
    if (!inHeader && /&&|\|\||[;\n]/.test(gap.replace(/(?<!\|)\|(?!\|)&?\s*/g, ''))) {
      to = w.end
      break
    }
  }
  const from = words[k + 1]!.start
  // The far side of `{ a; } | b` starts from the same status; a heredoc body sits past the last word.
  if (isCompound && /(?:[)}]|\b(?:fi|done|esac))[^|;&\n]*\|(?!\|)/.test(command.slice(from))) to = command.length
  if (/(?:^|[^<])<<(?!<)/.test(command.slice(from, to))) to = command.length
  const text = command.slice(from, to)
  if (!isZero && BARE_EXIT.test(text)) return true
  const { refs, complete } = scanRefs(text)
  // Only a plain command surely sets PIPESTATUS and $_ again: [[ ]], a pipeline or a function definition may not.
  if ((isCompound || !isPlain || !complete || text.includes('`')) && RESET_TEXT.test(command.slice(from))) return true
  if (!complete || text.includes('`')) return !isZero && STATUS_TEXT.test(text)
  const names = ['PIPESTATUS', '_', ...(isZsh ? ['pipestatus'] : []), ...(isZero ? [] : isZsh ? ['?', 'status'] : ['?'])]
  return refs.some(r => r.name !== undefined && names.includes(r.name))
}

export type SetupResult = { command: string; changes: Change[] }

/** One standalone `NAME=value` statement, inlined into its uses and removed. */
const inlineOneAssignment = (command: string, facts: Facts): SetupResult | undefined => {
  const { home, isZsh } = facts
  const { words } = lex(command)
  for (let k = 0; k < words.length; k++) {
    const w = words[k]!
    if (!w.isAssignment) continue
    const seg = words.filter(x => x.segment === w.segment)
    if (seg[0] !== w || seg.length !== 1) continue // NAME=x cmd, or several: a prefix, not a statement
    const a = plainValue(w.raw, home)
    if (!a || readUnnamed(a.name, facts)) continue
    if (!atTopLevel(words, command, k)) continue
    const prevEnd = k > 0 ? words[k - 1]!.end : 0
    const before = opBetween(command, prevEnd, w.start)
    const nextWord = words[k + 1]
    if (!nextWord) continue // the last statement: its exit status would change
    const after = opBetween(command, w.end, nextWord.start)
    if (!['', ';', '\n', '&&', ';\n', '\n\n'].includes(before) || !['&&', ';', '\n', ';\n', '\n\n'].includes(after)) continue
    // `test && S=x && b $S; c $S`: when the test fails, c runs with S unset, so the value is not written in.
    if (before === '&&' && usesName(command.slice(chainEnd(words, command, k).at), a.name)) continue
    // `S=x && b $S & c $S`: the & runs the whole list as a background job, so S is never set for c.
    const list = chainEnd(words, command, k, true)
    if (after === '&&' && list.op === '&' && usesName(command.slice(list.at), a.name)) continue
    // `a; S=x; echo $?`: without the assignment, $? is a's.
    if (readsReset(words, command, k, k === 0 || before === '&&', facts.isZsh)) continue
    const rest = command.slice(w.end)
    if (namedBare(command.slice(0, w.start), a.name) || namedBare(rest, a.name)) continue
    if (usesName(command.slice(0, w.start), a.name)) continue // used before it is set
    const replaced = substitute(rest, a.name, a.value, isZsh)
    if (replaced === undefined || replaced === rest) continue // no use in sight: a child may read it, so it stays
    const afterSep = /^[ \t]*(&&|;|\n)[ \t]*/.exec(rest)![0].length
    const out = command.slice(0, w.start) + replaced.slice(afterSep)
    return { command: out, changes: [{ rule: 'inline-shell-var', before: `$${a.name}`, after: a.value }] }
  }
  return undefined
}

const PLAIN_ITEM = /^[A-Za-z0-9_.\/:@%+,=-]+$/
const itemValue = (w: Word): string | undefined => {
  if (w.hasExpansion) return undefined
  if (/^"[^"\\$`]*"$/.test(w.raw) || /^'[^']*'$/.test(w.raw)) return w.raw.slice(1, -1)
  return PLAIN_ITEM.test(w.raw) && !w.raw.startsWith('=') ? w.raw : undefined
}

/** `for v in a b; do body; done` as `body[a]; body[b]`, when that is exact. */
const unrollOneLoop = (command: string, facts: Facts): SetupResult | undefined => {
  const { words, complete } = lex(command)
  for (let k = 0; k < words.length; k++) {
    const f = words[k]!
    if (!f.isCommand || f.raw !== 'for' || !atTopLevel(words, command, k)) continue
    const before = opBetween(command, k > 0 ? words[k - 1]!.end : 0, f.start)
    if (!['', ';', '\n', ';\n', '\n\n'].includes(before) || (before === '' && k > 0)) continue // `time for`, `! for`: about the whole loop
    const name = words[k + 1]
    if (!name || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name.raw) || words[k + 2]?.raw !== 'in') continue
    if (readUnnamed(name.raw, facts)) continue
    const items = words.slice(k + 3).filter(x => x.segment === f.segment)
    const doW = words[k + 3 + items.length]
    if (!doW || !doW.isCommand || doW.raw !== 'do' || items.length === 0 || items.length > 20) continue
    if (![';', '\n', ';\n'].includes(opBetween(command, items[items.length - 1]!.end, doW.start))) continue
    const values = items.map(itemValue)
    if (values.some(v => v === undefined)) continue
    const bodyWords: Word[] = []
    let doneW: Word | undefined
    let nested = false
    for (const x of words.slice(k + 4 + items.length)) {
      if (x.isCommand && x.raw === 'done') {
        doneW = x
        break
      }
      if (x.isCommand && (OPENERS.has(x.raw) || x.raw === 'break' || x.raw === 'continue')) nested = true
      bodyWords.push(x)
    }
    if (!doneW || nested || bodyWords.length === 0) continue
    const tailWord = words[words.indexOf(doneW) + 1]
    const after = tailWord ? opBetween(command, doneW.end, tailWord.start) : opBetween(command, doneW.end, command.length)
    if (!['', ';', '\n', ';\n', '\n\n'].includes(after) || (!tailWord && !complete)) continue
    const body = command.slice(doW.end, doneW.start).trim().replace(/;\s*$/, '').trim()
    if (body === '' || /(^|\s)#/.test(body) || !scanRefs(body).complete) continue
    if (/(^|[^\\])&$/.test(body)) continue // a parallel loop: `cmd &; cmd &` does not parse
    // The loop leaves its last item in the variable: a later step that reads it, with or without a $, needs the loop.
    const later = command.slice(doneW.end)
    if (namedBare(body, name.raw) || usesName(later, name.raw) || namedBare(later, name.raw)) continue
    // Text set before the loop and expanded in it, or a name exported before it: the loop variable is read there.
    const earlier = command.slice(0, f.start)
    if (usesName(earlier, name.raw) && expandsLater(earlier + body, name.raw)) continue
    if (new RegExp(`\\bexport\\b[^;&|\\n]*[ \\t"']${name.raw}(?=[\\s=;&|"']|$)`).test(earlier)) continue
    const runs = values.map(v => substitute(body, name.raw, v!, facts.isZsh))
    if (runs.some(r => r === undefined)) continue
    const unrolled = runs.join('; ')
    const out = command.slice(0, f.start) + unrolled + command.slice(doneW.end)
    if (out.length > 20_000) continue
    return {
      command: out,
      changes: [{ rule: 'unroll-for-loop', before: `for ${name.raw} in ${items.map(i => i.raw).join(' ')}; do …; done`, after: `${runs.length} command${runs.length === 1 ? '' : 's'}` }],
    }
  }
  return undefined
}

/** The setup rewrites by rule name: they exist only so allow rules can match a plain command. */
export const SETUP_RULES: ReadonlySet<string> = new Set(['inline-shell-var', 'unroll-for-loop'])

/** Inline standalone assignments and unroll simple for loops, until nothing more applies. `setup` names the ones to run. */
export const inlineSetup = (command: string, facts: Facts, setup: ReadonlySet<string> = SETUP_RULES): SetupResult => {
  if (/\bIFS\b/.test(command) || readsVariables(command)) return { command, changes: [] } // IFS changes how every $VAR splits
  let out = command
  const changes: Change[] = []
  for (let n = 0; n < 12; n++) {
    const r = (setup.has('inline-shell-var') ? inlineOneAssignment(out, facts) : undefined)
      ?? (setup.has('unroll-for-loop') ? unrollOneLoop(out, facts) : undefined)
    if (!r) break
    out = r.command
    changes.push(...r.changes)
  }
  if (changes.length && readsVariables(out)) return { command, changes: [] } // `E=eval; $E "echo \$S"`
  return { command: out, changes }
}

/**
 * Why a command that opens with setup (an assignment, export, set or a for loop) was left as
 * written, for the model: no allow rule matches past it, so it can cost the user a prompt.
 */
export const setupWarning = (command: string): string | undefined => {
  const head = /^\s*(?:cd\s+\S+\s*(?:&&|;)\s*)?(\S+)/.exec(command)?.[1] ?? ''
  const tag = '[setup-prefix]'
  if (/^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(head)) {
    return `command-fixes: this command opens with the assignment \`${head.slice(0, 60)}\` and was not rewritten (its value is not plain, it is set only when a step before it succeeds or only in a background job, the next step reads the exit status it sets, it changes later, the shell or a program may read it, written out it would read as a pattern, a brace list, a home folder or an assignment, or a delete, push or kill is in the command). No allow rule matches past a one-off variable, so write the value out in each command next time ${tag}`
  }
  if (head === 'export') {
    return `command-fixes: \`export\` changes the environment of every later step, so it is not inlined. No allow rule matches it; next time call the tool by its full path (for example ~/.local/.../bin/pnpm) instead of exporting PATH ${tag}`
  }
  if (head === 'set') {
    return `command-fixes: \`set -e\` changes how a failure stops the command, so it is not rewritten. No allow rule matches it; next time drop it and chain the steps with && ${tag}`
  }
  if (head === 'for') {
    return `command-fixes: this for loop was not unrolled (an item or the body is not plain, or it nests). An allow rule cannot see into a loop the way it matches a plain command; next time write one command per item ${tag}`
  }
  return undefined
}

export type FixResult = { command: string; changes: Change[] }

/**
 * The command with every rule in `rules` applied, after the setup rewrites `setupRules` names
 * (none in auto mode, where a command runs on its own review, not on allow rules).
 */
export const fixCommand = (command: string, facts: Facts, rules: readonly Rule[] = RULES, setupRules: ReadonlySet<string> = SETUP_RULES): FixResult => {
  if (typeof command !== 'string' || command.length === 0 || command.length > 100_000) return { command, changes: [] }
  if (isDestructive(command)) return { command, changes: [] }
  const setup = setupRules.size ? inlineSetup(command, facts, setupRules) : { command, changes: [] }
  if (setup.changes.length) {
    if (isDestructive(setup.command)) return { command, changes: [] } // `A=push; docker $A x`
    const rest = fixCommand(setup.command, facts, rules, new Set())
    return { command: rest.command, changes: [...setup.changes, ...rest.changes] }
  }
  const { words } = lex(command)
  const edits: (Edit & { rule: string })[] = []
  for (const rule of rules) {
    if (!rule.applies(facts)) continue
    for (const e of rule.edits(words, command, facts)) {
      // first rule to claim a span wins; overlapping edits are dropped
      if (edits.some(x => e.start < x.end && x.start < e.end)) continue
      edits.push({ ...e, rule: rule.name })
    }
  }
  if (edits.length === 0) return { command, changes: [] }
  edits.sort((a, b) => a.start - b.start)
  let out = ''
  let at = 0
  const changes: Change[] = []
  for (const e of edits) {
    out += command.slice(at, e.start) + e.text
    changes.push({ rule: e.rule, before: command.slice(e.start, e.end), after: e.text })
    at = e.end
  }
  out += command.slice(at)
  return out === command ? { command, changes: [] } : { command: out, changes }
}

/**
 * Warnings for commands that run but may not do what they say; nothing is
 * rewritten. Two-repo pushes: use `git -C <path>` for both repos; a `cd`
 * persists across `&&` and the second commit silently no-ops.
 */
export const warnings = (command: string): string[] => {
  if (typeof command !== 'string' || command.length > 100_000) return []
  const { words } = lex(command)
  const steps: ('cd' | 'git')[] = []
  for (const cmd of words) {
    if (!cmd.isCommand) continue
    if (cmd.raw === 'cd' || cmd.raw === 'pushd' || cmd.raw === 'popd') steps.push('cd')
    if (cmd.raw !== 'git') continue
    const args = commandArgs(words, cmd).map(a => a.raw)
    let i = 0
    let hasC = false
    while (i < args.length && args[i]!.startsWith('-')) {
      if (args[i] === '-C') hasC = true
      i += /^(-C|-c|--git-dir|--work-tree)$/.test(args[i]!) ? 2 : 1
    }
    if (!hasC && (args[i] === 'commit' || args[i] === 'push')) steps.push('git')
  }
  const first = steps.indexOf('git')
  const last = steps.lastIndexOf('git')
  const gits = steps.filter(s => s === 'git').length
  if (gits < 2 || !steps.slice(first, last).includes('cd')) return []
  return [
    `command-fixes: this command runs git commit or push ${gits} times with a cd between them and no -C; a cd carries over, so a later commit can land in the wrong repo or do nothing. Check each repo's git log, and use \`git -C <path>\` per repo next time [two-repo-commit]`,
  ]
}

/** The one line the model reads after the result. */
export const contextLine = (changes: Change[]): string => {
  const shown = changes.slice(0, 6).map(c => `\`${c.before}\` → \`${c.after}\``)
  const more = changes.length > 6 ? ` (+${changes.length - 6} more)` : ''
  const rules = [...new Set(changes.map(c => c.rule))].join(', ')
  return `command-fixes: rewrote ${shown.join(', ')}${more} before running [${rules}]`
}

// ---- scratch-rm: a delete in the scratchpad, or of a temp file
//
// With `Bash(rm *)` on the ask list, every rm prompts the user; most rm prompts are
// cleanup: `rm -rf $S/...` in a session scratchpad, temp files like ./x.tmp.mjs or ~/out.bin,
// and .before.md backups. The command is never rewritten or blocked (rm is never
// rewritten, see DESTRUCTIVE); the model gets one line on the habit that needs no delete.

/**
 * A session scratchpad. Group 1 is its root.
 *   Mac:     /private/tmp/claude-<uid>/<project>/<session>/scratchpad
 *   Windows: C:/Users/<me>/AppData/Local/Temp/claude/<project>/<session>/scratchpad, also as
 *            /c/Users/... (Git Bash) or with backslashes
 */
const SCRATCH_ROOT = /((?:\/private)?\/tmp\/claude-[^/\s'"]+\/[^/\s'"]+\/[^/\s'"]+\/scratchpad|(?:[A-Za-z]:|\/[A-Za-z](?=\/))?(?:[\\/][^\\/\s'"]+)*?[\\/]Temp[\\/]claude[\\/][^\\/\s'"]+[\\/][^\\/\s'"]+[\\/]scratchpad)(?=[\\/]|$|[\s'"])/i
/** Throwaway names: x.tmp.mjs, a.tmp, notes.before.md, out.bin, tmp.json, temp-1.txt. */
const TEMP_NAME = /(^|\.)tmp(\.|$)|\.before\.md$|^(out|tmp|temp)([._-][^/]*)?$/i
/** System temp folders: /tmp, /var/folders on the Mac, AppData/Local/Temp on Windows. */
const TEMP_DIR = /^(\/private)?\/tmp\/|^\/var\/folders\/|^(?:[A-Za-z]:|\/[A-Za-z])?\/(?:[^/]+\/)*AppData\/Local\/Temp\//i
/** An absolute path: /x, ~/x, or a Windows drive C:/x. */
const isAbsolute = (p: string): boolean => p.startsWith('/') || p.startsWith('~') || /^[A-Za-z]:[\\/]/.test(p)

/** The first scratchpad root a text names, or undefined. */
export const scratchRoot = (text: string): string | undefined => SCRATCH_ROOT.exec(text)?.[1]

/** A word as the shell would read it, with known variables and ~ written out; undefined when unknown. */
const resolveWord = (raw: string, vars: Map<string, string>, home: string | undefined): string | undefined => {
  let s = raw
  if (/^"[^"\\`]*"$/.test(s)) s = s.slice(1, -1)
  else if (/^'[^']*'$/.test(s)) return s.slice(1, -1)
  else if (/["'\\`]/.test(s)) return undefined
  s = s.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (m, a, b) => vars.get(a ?? b) ?? m)
  if (s.includes('$')) return undefined // a variable set outside this command
  if (/^~(\/|$)/.test(s)) {
    if (home === undefined) return /^~\/[^/]+$/.test(s) ? s : undefined
    s = home + s.slice(1)
  }
  return s
}

const isScratchOrTemp = (raw: string): boolean => {
  const path = raw.replace(/\\/g, '/')
  if (scratchRoot(path) !== undefined || TEMP_DIR.test(path)) return true
  const base = path.replace(/\/+$/, '').split('/').pop() ?? ''
  return base !== '' && base !== '.' && base !== '..' && TEMP_NAME.test(base)
}

/**
 * The note, with the scratchpad path inlined when one is known.
 */
export const scratchRmNote = (root: string | undefined): string => {
  const dir = (root ?? '<the scratchpad path in your system prompt>').replace(/\\/g, '/')
  return `command-fixes: do not delete in the scratchpad; write each run into a new subfolder (\`mktemp -d "${dir}/run.XXXX"\`) and leave old ones, and put temp files in the scratchpad, not in repos or home: every rm asks the user [scratch-rm]`
}

/**
 * The scratch-rm note when every rm in the command deletes only scratchpad paths or temp files;
 * undefined when there is no rm, or any target is something else or cannot be read.
 * `knownRoot`: a scratchpad root seen earlier in the session, for the note when the command names none.
 */
export const scratchRmWarning = (command: string, home?: string, knownRoot?: string): string | undefined => {
  if (typeof command !== 'string' || command.length > 100_000) return undefined
  const { words } = lex(command)
  const vars = new Map<string, string>()
  let cwd: string | undefined
  let rms = 0
  let root: string | undefined
  for (const w of words) {
    if (w.isAssignment) {
      const a = assignedValue(w.raw)
      if (a) vars.set(a.name, /^~(\/|$)/.test(a.value) && home ? home + a.value.slice(1) : a.value)
      continue
    }
    if (!w.isCommand) continue
    if (w.raw === 'cd') {
      const t = commandArgs(words, w)[0]
      const p = t ? resolveWord(t.raw, vars, home) : undefined
      cwd = p === undefined ? undefined : isAbsolute(p) ? p : cwd !== undefined ? `${cwd}/${p}` : undefined
      continue
    }
    if (!/^(\/bin\/|\/usr\/bin\/)?rm$/.test(w.raw)) continue
    let opts = true
    const targets: string[] = []
    for (const a of commandArgs(words, w)) {
      if (opts && a.raw === '--') {
        opts = false
        continue
      }
      if (opts && a.raw.startsWith('-')) continue
      const p = resolveWord(a.raw, vars, home)
      if (p === undefined) return undefined
      targets.push(isAbsolute(p) || cwd === undefined ? p : `${cwd}/${p}`)
    }
    if (targets.length === 0) continue
    if (!targets.every(isScratchOrTemp)) return undefined
    root ??= targets.map(scratchRoot).find(r => r !== undefined)
    rms += 1
  }
  if (rms === 0) return undefined
  return scratchRmNote(root ?? scratchRoot(command) ?? knownRoot)
}
