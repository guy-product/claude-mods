// A small, quote-aware reading of a Bash command: the simple commands it
// runs (split on ; && || | & newlines and subshell parens), each with
// its words, leading VAR=value assignments, output redirect targets, input
// redirect targets (`inputs`: the file of `< file`, never a here-string or a
// descriptor), the command substitutions in its words (`subs`: the text of
// each $( ), ` `, <( ) and >( ), quoted or not; the word keeps them as written,
// and single-quoted or escaped ones are only text), and the subshell
// it runs in (`group`: a path of ( ) groups, '' at top level, '?' after a `)` with no `(`, as in a case pattern). Here-doc bodies
// and # comments are skipped, so their text is never read as commands or quotes, but bash runs the
// substitutions in the body of a here-doc whose delimiter has no quote or backslash: those join the
// `subs` of the command it feeds. `before` and
// `after` are the operators between a command and its neighbours (`;`, `\n`,
// `&&`, `||`, `|`, `&`, `(`, `)`, `{`, `}`), so a reader can
// tell whether a command's success gates the next.
// `starts` is where each word begins in the text, `from` the first of them with
// assignments counted, and `end` where the last word ends, so a reader can quote the
// command as it was written.
// It never throws on odd input; what it cannot read it leaves as words.

export type Simple = {
  words: string[]
  assigns: Record<string, string>
  redirects: string[]
  inputs: string[]
  subs: string[]
  group: string
  before: string[]
  after: string[]
  starts: number[]
  from: number
  end: number
}

// A here-doc whose body is still to come. live: its delimiter has no quote or backslash, so the
// substitutions in the body run, for `owner`, the command it feeds.
type Doc = { delim: string; live: boolean; owner?: Simple }

// The here-doc delimiter at `i` (just past `<<`), quotes and backslashes off, whether its body is
// live, and the index after it.
function heredocAt(cmd: string, i: number): { delim: string; live: boolean; end: number } | undefined {
  if (cmd[i] === '-') i++
  while (cmd[i] === ' ' || cmd[i] === '\t') i++
  const start = i
  let delim = ''
  while (i < cmd.length && !/[\s;|&<>()]/.test(cmd[i] ?? '')) {
    const c = cmd[i] ?? ''
    if (c === "'" || c === '"') {
      const j = cmd.indexOf(c, i + 1)
      const end = j < 0 ? cmd.length : j
      delim += cmd.slice(i + 1, end)
      i = end + 1
    } else {
      if (c === '\\') i++
      delim += cmd[i++] ?? ''
    }
  }
  return i > start ? { delim, live: !/['"\\]/.test(cmd.slice(start, i)), end: i } : undefined
}

// The index after the pending here-doc bodies that start at `i`. Inside $( )
// the delimiter may share its line with the closing paren, as in bash. `onBody` gets each live body.
function skipBodies(cmd: string, i: number, heredocs: Doc[], inSub: boolean, onBody?: (doc: Doc, body: string) => void): number {
  for (let doc = heredocs.shift(); doc; doc = heredocs.shift()) {
    const delim = doc.delim.trim()
    const from = i
    let to = cmd.length
    let joined = false // a live body's line that ends in a backslash takes the next one, delimiter or not
    while (i < cmd.length) {
      const nl = cmd.indexOf('\n', i)
      const line = cmd.slice(i, nl < 0 ? cmd.length : nl)
      const bare = line.replace(/^\t+/, '')
      if (!joined && inSub && delim && bare.startsWith(delim) && /^\s*\)/.test(bare.slice(delim.length))) {
        to = i
        i += line.length - bare.length + delim.length
        break
      }
      if (!joined && bare.trim() === delim) to = i
      joined = doc.live && /(?:^|[^\\])(?:\\\\)*\\$/.test(line)
      i = nl < 0 ? cmd.length : nl + 1
      if (to < cmd.length) break
    }
    if (doc.live) onBody?.(doc, cmd.slice(from, to))
  }
  return i
}

// The index after the `))` that closes the `((` at `i`, or -1 when it is not arithmetic.
function arithEnd(cmd: string, i: number): number {
  let depth = 0
  for (let j = i; j < cmd.length; j++) {
    if (cmd[j] === '(') depth++
    else if (cmd[j] === ')' && --depth === 1) return cmd[j + 1] === ')' ? j + 2 : -1
  }
  return -1
}

// The index of the quote that ends the $'...' text starting at `i`.
function ansiEnd(cmd: string, i: number): number {
  while (i < cmd.length && cmd[i] !== "'") i += cmd[i] === '\\' ? 2 : 1
  return Math.min(i, cmd.length)
}

// The index of the `)` that closes a $( whose text starts at `i`, reading
// quotes, comments, here-docs, nested parens and case patterns (`a)`) on the
// way. A case with no esac is read again with its parens as plain ones.
const CASE_WORD = /[^\s;&|()<>'"`\\#$]+/y
const BEFORE_COMMAND = /^(do|then|else|elif|if|while|until|!|\{|time|in)$/
function closeParen(cmd: string, i: number, readCase = true): number {
  const start = i
  const heredocs: Doc[] = []
  const cases: number[] = [] // the paren depth of each open case
  let atCommand = true
  const parens: boolean[] = [] // true: a $( ), <( ) or >( ), which is part of a word
  let wordParen = false
  let escaped = -1 // the index after a backslash pair: a # there is not a comment
  let arith = cmd[i] === '(' ? arithEnd(cmd, i - 1) : -1
  while (i < cmd.length) {
    const c = cmd[i] ?? ''
    const prev = cmd[i - 1] ?? ''
    CASE_WORD.lastIndex = i
    const w = CASE_WORD.exec(cmd)?.[0]
    if (w) {
      i += w.length
      if (atCommand && readCase && w === 'case' && /\s/.test(cmd[i] ?? '')) cases.push(parens.length)
      else if (atCommand && w === 'esac' && cases.at(-1) === parens.length) cases.pop()
      atCommand = atCommand ? BEFORE_COMMAND.test(w) : w === 'in' && cases.length > 0
      continue
    }
    if (/[;&|()\n]/.test(c)) atCommand = true
    else if (!/\s/.test(c)) atCommand = false
    if (c === '\\') {
      i += 2
      if (cmd[i - 1] !== '\n') escaped = i
    } else if (c === "'") {
      const j = prev === '$' ? ansiEnd(cmd, i + 1) : cmd.indexOf("'", i + 1)
      i = j < 0 ? cmd.length : j + 1
    } else if (c === '"') i = readDouble(cmd, i + 1).end
    else if (c === '`') i = closeTick(cmd, i + 1) + 1
    else if (c === '#' && i !== escaped && (i === start || /[\s;&|(<>]/.test(prev) || (prev === ')' && !wordParen))) {
      const nl = cmd.indexOf('\n', i)
      i = nl < 0 ? cmd.length : nl
    } else if (c === '\n') i = skipBodies(cmd, i + 1, heredocs, true)
    else if (cmd.startsWith('<<<', i)) i += 3
    else if (cmd.startsWith('<<', i) && i >= arith) {
      const h = heredocAt(cmd, i + 2)
      if (h) heredocs.push(h)
      i = h ? h.end : i + 2
    } else if (c === '(') {
      if (cmd[i + 1] === '(' && i >= arith) arith = arithEnd(cmd, i)
      parens.push(/[$<>]/.test(prev))
      i++
    } else if (c === ')') {
      if (cases.at(-1) === parens.length) {
        wordParen = false
        i++
        continue
      }
      if (!parens.length) return i
      wordParen = parens.pop() ?? false
      i++
    } else i++
  }
  return cases.length ? closeParen(cmd, start, false) : cmd.length
}

// The $( ), <( ) or >( ) at `i`: the commands in it, and the index after it.
// Arithmetic keeps its own parens, so a shift in it is still read as one.
function subAt(cmd: string, i: number): { sub: string; end: number } {
  const j = closeParen(cmd, i + 2)
  const arith = cmd[i] === '$' && cmd[i + 2] === '(' && arithEnd(cmd, i + 1) >= 0
  return { sub: arith ? cmd.slice(i + 1, j + 1) : cmd.slice(i + 2, j), end: j + 1 }
}

// The index of the backtick that closes one whose text starts at `i`.
function closeTick(cmd: string, i: number): number {
  while (i < cmd.length && cmd[i] !== '`') i += cmd[i] === '\\' ? 2 : 1
  return Math.min(i, cmd.length)
}

/** A word with its substitutions taken as empty: `-f$(x)` is `-f`. */
export function bare(w: string): string {
  let out = ''
  for (let i = 0; i < w.length; ) {
    if (w[i] === '$' && w[i + 1] === '(') i = subAt(w, i).end
    else if (w[i] === '`') i = closeTick(w, i + 1) + 1
    else out += w[i++]
  }
  return out
}

// The substitutions that run in a live here-doc body: it reads like double-quoted text, but a " in
// it is a plain character, and a backslash newline is gone before anything else is read.
const bodySubs = (body: string): string[] => readDouble(body.replace(/\\([\s\S])/g, (m, c: string) => (c === '\n' ? '' : m)), 0, true).subs

// The double-quoted text starting at `i`: its value, the command
// substitutions in it, and the index after the closing quote. `body`: a here-doc body, read to its end.
function readDouble(cmd: string, i: number, body = false): { text: string; subs: string[]; end: number } {
  let text = ''
  const subs: string[] = []
  while (i < cmd.length && (body || cmd[i] !== '"')) {
    // In double quotes a backslash escapes only $ ` " \ and a newline, as
    // in bash; before anything else it stays ("C:\Temp" keeps its slashes).
    if (cmd[i] === '\\' && i + 1 < cmd.length && '$`"\\\n'.includes(cmd[i + 1] ?? '')) {
      if (cmd[i + 1] !== '\n') text += cmd[i + 1]
      i += 2
    } else if (cmd[i] === '$' && cmd[i + 1] === '(') {
      const s = subAt(cmd, i)
      subs.push(s.sub)
      text += cmd.slice(i, s.end)
      i = s.end
    } else if (cmd[i] === '`') {
      const j = closeTick(cmd, i + 1)
      subs.push(cmd.slice(i + 1, j).replace(body ? /\\([$`\\])/g : /\\([$`"\\])/g, '$1'))
      text += cmd.slice(i, j + 1)
      i = j + 1
    } else text += cmd[i++]
  }
  return { text, subs, end: i + 1 }
}

export function parse(cmd: string): Simple[] {
  const out: Simple[] = []
  let words: string[] = []
  let redirects: string[] = []
  let inputs: string[] = []
  let subs: string[] = []
  let word = ''
  let hasWord = false
  let wantRedirect = false
  let wantInput = false
  let skipNextWord = false
  const groups: number[] = []
  let gid = 0
  let odd = false
  let arith = -1
  const open = () => groups.push(++gid)
  const close = () => {
    if (groups.length) groups.pop()
    else odd = true
  }
  const heredocs: Doc[] = []
  let ops: string[] = []
  const op = (t: string) => ops.push(t)
  let i = 0
  let starts: number[] = []
  let wordAt = 0
  let end = 0

  const endWord = () => {
    if (!hasWord) return
    if (wantRedirect) {
      if (!word.startsWith('&')) redirects.push(word)
      wantRedirect = false
    } else if (wantInput) {
      inputs.push(word)
      wantInput = false
    } else if (skipNextWord) {
      skipNextWord = false
    } else {
      words.push(word)
      starts.push(wordAt)
      end = i
    }
    word = ''
    hasWord = false
  }
  const endSimple = () => {
    endWord()
    wantRedirect = false
    wantInput = false
    skipNextWord = false
    if (words.length || redirects.length || inputs.length || subs.length) {
      const assigns: Record<string, string> = {}
      const from = starts[0] ?? i
      while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0] ?? '')) {
        const w = words.shift() ?? ''
        starts.shift()
        const eq = w.indexOf('=')
        assigns[w.slice(0, eq)] = w.slice(eq + 1)
      }
      const prev = out.at(-1)
      if (prev) prev.after = ops
      out.push({ words, assigns, redirects, inputs, subs, group: odd ? '?' : groups.join('.'), before: ops, after: [], starts, from, end: Math.max(from, end) })
      for (const d of heredocs) d.owner ??= out.at(-1)
      ops = []
    }
    words = []
    starts = []
    redirects = []
    inputs = []
    subs = []
  }

  while (i < cmd.length) {
    const c = cmd[i] ?? ''
    if (!hasWord) wordAt = i
    if (c === '\\' && i + 1 < cmd.length) {
      if (cmd[i + 1] !== '\n') {
        word += cmd[i + 1]
        hasWord = true
      }
      i += 2
      continue
    }
    if (c === "'") {
      const j = cmd.indexOf("'", i + 1)
      const end = j < 0 ? cmd.length : j
      word += cmd.slice(i + 1, end)
      hasWord = true
      i = end + 1
      continue
    }
    if (c === '$' && cmd[i + 1] === "'") {
      const end = ansiEnd(cmd, i + 2)
      word += cmd.slice(i + 2, end).replace(/\\([\s\S])/g, '$1')
      hasWord = true
      i = end + 1
      continue
    }
    if (c === '"') {
      const q = readDouble(cmd, i + 1)
      word += q.text
      subs.push(...q.subs)
      hasWord = true
      i = q.end
      continue
    }
    if (c === '#' && !hasWord) {
      // A comment starts only where a word could: `$(x)#` goes on with the word.
      if (/[\s;&|()<>]/.test(cmd[i - 1] ?? '\n')) {
        while (i < cmd.length && cmd[i] !== '\n') i++
        continue
      }
    }
    if (c === '\n') {
      endSimple()
      op('\n')
      i++
      // Skip each pending here-doc body, up to its delimiter line, but for the substitutions that run.
      i = skipBodies(cmd, i, heredocs, false, (doc, body) => {
        const owner = doc.owner ?? out.at(-1)
        if (owner) owner.subs.push(...bodySubs(body))
        else subs.push(...bodySubs(body))
      })
      continue
    }
    if (c === ' ' || c === '\t') {
      endWord()
      i++
      continue
    }
    if ((c === '$' || c === '<' || c === '>') && cmd[i + 1] === '(') {
      const s = subAt(cmd, i)
      subs.push(s.sub)
      word += cmd.slice(i, s.end)
      hasWord = true
      i = s.end
      continue
    }
    if (c === '`') {
      const j = closeTick(cmd, i + 1)
      subs.push(cmd.slice(i + 1, j).replace(/\\([$`\\])/g, '$1'))
      word += cmd.slice(i, j + 1)
      hasWord = true
      i = j + 1
      continue
    }
    if (c === ';' || c === '(' || c === ')') {
      endSimple()
      op(c)
      if (c === '(') {
        if (cmd[i + 1] === '(') arith = Math.max(arith, arithEnd(cmd, i))
        open()
      }
      if (c === ')') close()
      i++
      continue
    }
    if ((c === '{' || c === '}') && !hasWord && /[\s;]|^$/.test(cmd[i + 1] ?? '')) {
      endSimple()
      op(c)
      i++
      continue
    }
    if (c === '|') {
      endSimple()
      op(cmd[i + 1] === '|' ? '||' : '|')
      i += cmd[i + 1] === '|' ? 2 : 1
      continue
    }
    if (c === '&') {
      if (cmd[i + 1] === '&') {
        endSimple()
        op('&&')
        i += 2
        continue
      }
      if (cmd[i + 1] === '>') {
        // &> or &>> : redirect of both streams
        endWord()
        i += cmd[i + 2] === '>' ? 3 : 2
        wantRedirect = true
        continue
      }
      if (hasWord && word.endsWith('>')) {
        word += c
        i++
        continue
      }
      endSimple()
      op('&')
      i++
      continue
    }
    if (c === '>') {
      // A file-descriptor number right before it belongs to the operator.
      if (hasWord && /^\d+$/.test(word)) {
        word = ''
        hasWord = false
      } else endWord()
      i += cmd[i + 1] === '>' ? 2 : 1
      if (cmd[i] === '|') i++
      if (cmd[i] === '&') {
        // >&2, 2>&1: a descriptor, not a file
        i++
        while (i < cmd.length && /[0-9-]/.test(cmd[i] ?? '')) i++
        continue
      }
      wantRedirect = true
      continue
    }
    if (c === '<') {
      if (hasWord && /^\d+$/.test(word)) {
        word = ''
        hasWord = false
      } else endWord()
      if (cmd[i + 1] === '<' && i < arith) {
        i += 2 // a shift inside (( )), not a here-doc
        continue
      }
      if (cmd[i + 1] === '<' && cmd[i + 2] !== '<') {
        const h = heredocAt(cmd, i + 2)
        if (h) heredocs.push(h)
        i = h ? h.end : i + 2
        continue
      }
      if (cmd[i + 1] === '<') {
        // <<< string: a here-string, not a file
        i += 3
        skipNextWord = true
        continue
      }
      if (cmd[i + 1] === '&') {
        // <&3, <&-: a descriptor, not a file
        i += 2
        while (i < cmd.length && /[0-9-]/.test(cmd[i] ?? '')) i++
        continue
      }
      i += cmd[i + 1] === '>' ? 2 : 1 // < file, or <> file
      wantInput = true
      continue
    }
    word += c
    hasWord = true
    i++
  }
  endSimple()
  const last = out.at(-1)
  if (last) last.after = ops
  return out
}

/** A program's name with its folder and .exe taken off: `/usr/bin/git` is `git`. */
export const headOf = (w: string | undefined): string => (w ?? '').replace(/\\/g, '/').replace(/^.*\//, '').toLowerCase().replace(/\.(exe|cmd|bat)$/, '')

// Shell keywords that put a command after them: `do rm x`, `then git push`.
const KEYWORD = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', '!'])

// One row per program that runs the command given to it. A new one is a new row here.
//   takes    options whose value is the next word: short letters, then long names
//   skip     words of its own before the command: `timeout 60 cmd`, `flock file cmd`
//   string   options whose value is a command line a shell reads: `su -c "cmd"`
//   text     the command's words are joined and read by a shell: `watch "git status"`
//   actions  options that start a command, which ends at `;` or `+`: `find -exec cmd \;`
//   lists    `:::` ends the command and starts its arguments (parallel)
type Runner = {
  takes?: [string, RegExp?]
  skip?: number | ((w: string[]) => number)
  string?: [string, RegExp]
  text?: true
  actions?: RegExp
  lists?: true
}
const COMMAND: [string, RegExp] = ['c', /^--(command|session-command)$/]
const PLAIN: Runner = {}
const ROWS: Record<string, Runner> = {
  sudo: { takes: ['ughpCTrtDRU', /^--(user|group|host|prompt|close-from|command-timeout|role|type|chdir|chroot|other-user)$/] },
  doas: { takes: ['uC'] },
  pkexec: { takes: ['', /^--user$/] },
  env: { takes: ['uCPa', /^--(unset|chdir|argv0)$/], string: ['S', /^--split-string$/] },
  nice: { takes: ['n', /^--adjustment$/] },
  exec: { takes: ['a'] },
  time: { takes: ['fo', /^--(format|output)$/] },
  caffeinate: { takes: ['tw'] },
  timeout: { takes: ['ks', /^--(kill-after|signal)$/], skip: 1 },
  xargs: { takes: ['InLPsdEJRSa', /^--(arg-file|delimiter|max-args|max-chars|max-procs)$/] },
  command: PLAIN, nohup: PLAIN, builtin: PLAIN, noglob: PLAIN, nocorrect: PLAIN, coproc: PLAIN,
  setsid: PLAIN, chronic: PLAIN, unbuffer: PLAIN, fakeroot: PLAIN, winpty: PLAIN, busybox: PLAIN, toybox: PLAIN,
  stdbuf: { takes: ['ioe', /^--(input|output|error)$/] },
  ionice: { takes: ['cnpPu', /^--(class|classdata|pid|pgid|uid)$/] },
  chrt: { takes: ['TPD', /^--sched-(runtime|period|deadline)$/], skip: 1 },
  taskset: { skip: 1 },
  chroot: { takes: ['', /^--(userspec|groups)$/], skip: 1 },
  strace: { takes: ['abeEIoOpPsSuUX', /^--(output|attach|user|env|trace|string-limit)$/] },
  ltrace: { takes: ['aAeFlnopsuxX', /^--(output|library)$/] },
  flock: { takes: ['wE', /^--(wait|timeout|conflict-exit-code)$/], skip: 1, string: COMMAND },
  script: { takes: ['tTIOBEmo', /^--(log-in|log-out|log-io|log-timing|logging-format|output-limit|echo)$/], skip: 1, string: COMMAND },
  su: { takes: ['gGswT', /^--(group|supp-group|shell|whitelist-environment)$/], skip: () => Infinity, string: COMMAND },
  runuser: {
    takes: ['ugGswT', /^--(user|group|supp-group|shell|whitelist-environment)$/],
    skip: w => (w.some(a => /^(-u|--user\b)/.test(a)) ? 0 : Infinity),
    string: COMMAND,
  },
  watch: { takes: ['nqs', /^--(interval|equexit|shotsdir)$/], text: true },
  entr: { text: true },
  parallel: {
    takes: ['jPaIdnNLlSsEC', /^--(jobs|max-procs|arg-file|arg-sep|colsep|delay|timeout|joblog|results|retries|tmpdir|tempdir|workdir|wd|sshlogin|sshloginfile|slf|max-args|max-replace-args|max-lines|max-chars|halt|load|memfree|nice|tagstring|env|basefile|bf|return|profile|delimiter|block|recstart|recend|shebang-wrap|progress-file)$/],
    text: true, lists: true,
  },
  sem: { takes: ['j', /^--(jobs|id|semaphorename|semaphoretimeout|st|timeout)$/], text: true },
  find: { actions: /^-(exec|execdir|ok|okdir)$/ },
  fd: { actions: /^(-x|-X|--exec|--exec-batch)$/ },
}
const RUNNERS = new Map(Object.entries(ROWS))
const ALIASES: Record<string, string> = { gtimeout: 'timeout', gnice: 'nice', genv: 'env', gtime: 'time', gstdbuf: 'stdbuf', gxargs: 'xargs', gfind: 'find', fdfind: 'fd', bfs: 'find' }
const runnerOf = (word: string): Runner | undefined => {
  const h = headOf(word)
  return RUNNERS.get(ALIASES[h] || h)
}
/** True for a program that runs the command after it (`sudo`, `flock`), not for `find`. */
export const isRunner = (word: string): boolean => runnerOf(word) !== undefined && !runnerOf(word)?.actions

// The option's value and how many words it uses, when `flag` is one of these options.
function valueOf(flag: string, next: string | undefined, [letters, long]: [string, RegExp?]): { value: string; words: number } | undefined {
  if (flag.startsWith('--')) {
    const eq = flag.indexOf('=')
    if (!long?.test(eq < 0 ? flag : flag.slice(0, eq))) return undefined
    return eq < 0 ? { value: next ?? '', words: 2 } : { value: flag.slice(eq + 1), words: 1 }
  }
  const at = [...flag].findIndex((l, i) => i > 0 && letters.includes(l))
  if (at < 0) return undefined
  return at === flag.length - 1 ? { value: next ?? '', words: 2 } : { value: flag.slice(at + 1), words: 1 }
}

/** What a runner runs: the words of a command (`rest`), more such commands, and lines a shell reads. */
export type Opened = { rest: string[]; commands: string[][]; texts: string[] }

/** One runner taken off the front of a command, or undefined when it does not start with one. */
export function openRunner(w: string[]): Opened | undefined {
  const row = runnerOf(w[0] ?? '')
  if (!row) return undefined
  const out: Opened = { rest: [], commands: [], texts: [] }
  if (row.actions) {
    for (let i = 1; i < w.length; i++) {
      if (!row.actions.test(w[i] ?? '')) continue
      const from = i + 1
      while (++i < w.length && w[i] !== ';' && !(w[i] === '+' && w[i - 1] === '{}')) {}
      out.commands.push(w.slice(from, i))
    }
    return out
  }
  let skip = typeof row.skip === 'function' ? row.skip(w) : row.skip ?? 0
  let i = 1
  while (i < w.length) {
    const a = w[i] ?? ''
    if (a.startsWith('-')) {
      const line = row.string && valueOf(a, w[i + 1], row.string)
      const own = row.takes && valueOf(a, w[i + 1], row.takes)
      if (line) out.texts.push(line.value)
      i += (line ?? own)?.words ?? 1
    } else if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(a)) i++
    else if (skip > 0) {
      skip--
      i++
    } else break
  }
  let rest = w.slice(i)
  if (row.lists) {
    const at = rest.findIndex(a => /^:::/.test(a))
    if (at === 0) out.texts.push(...rest.filter(a => !/^:::/.test(a))) // each argument is a command
    else if (at > 0) {
      // The first argument of each list may finish the command: `parallel git push ::: --force`.
      for (const a of rest.slice(at).filter(x => !/^:::/.test(x))) {
        const head = rest.slice(0, at).join(' ')
        out.texts.push(/\{\}/.test(head) ? head.replace(/\{\}/g, a) : `${head} ${a}`)
      }
      out.texts.push(rest.slice(0, at).join(' '))
    }
    if (at >= 0) rest = []
  }
  if (row.text) {
    if (rest.length) out.texts.push(rest.join(' '))
  } else out.rest = rest
  return out
}

/** Shell keywords and an empty substitution taken off the front: `then $(x) git push` is `git push`. */
export function lead(words: string[]): string[] {
  let w = words
  while (w.length) {
    const head = w[0] ?? ''
    // A substitution in front may be empty or name a wrapper: `env $(cat .env) git push`.
    const plain = bare(head)
    if (KEYWORD.has(head) || (plain !== head && !plain)) w = w.slice(1)
    else if (plain !== head) w = [plain, ...w.slice(1)]
    else break
  }
  return w
}

/**
 * The words of the command actually run, runners taken off. It stops at one that hands its
 * command to a shell or runs several (`watch`, `su -c`, `find -exec`): read those with openRunner.
 */
export function unwrap(words: string[]): string[] {
  let w = lead(words)
  for (;;) {
    const o = openRunner(w)
    if (!o || o.texts.length || o.commands.length || runnerOf(w[0] ?? '')?.actions || runnerOf(w[0] ?? '')?.text) return w
    w = lead(o.rest)
  }
}
