// A small, quote-aware reading of a Bash command: the simple commands it
// runs (split on ; && || | & newlines and subshell parens), each with
// its words, leading VAR=value assignments, output redirect targets, input
// redirect targets (`inputs`: the file of `< file`, never a here-string or a
// descriptor), the command substitutions in its words (`subs`: the text of
// each $( ), ` `, <( ) and >( ), quoted or not; the word keeps them as written,
// and single-quoted or escaped ones are only text), and the subshell
// it runs in (`group`: a path of ( ) groups, '' at top level, '?' after a `)` with no `(`, as in a case pattern). Here-doc bodies
// and # comments are skipped, so their text is never read as commands or quotes. `before` and
// `after` are the operators between a command and its neighbours (`;`, `\n`,
// `&&`, `||`, `|`, `&`, `(`, `)`, `{`, `}`), so a reader can
// tell whether a command's success gates the next.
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
}

// The here-doc delimiter at `i` (just past `<<`), quotes and backslashes off,
// and the index after it.
function heredocAt(cmd: string, i: number): { delim: string; end: number } | undefined {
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
  return i > start ? { delim, end: i } : undefined
}

// The index after the pending here-doc bodies that start at `i`. Inside $( )
// the delimiter may share its line with the closing paren, as in bash.
function skipBodies(cmd: string, i: number, heredocs: string[], inSub: boolean): number {
  while (heredocs.length) {
    const delim = (heredocs.shift() ?? '').trim()
    while (i < cmd.length) {
      const nl = cmd.indexOf('\n', i)
      const line = cmd.slice(i, nl < 0 ? cmd.length : nl)
      const bare = line.replace(/^\t+/, '')
      if (inSub && delim && bare.startsWith(delim) && /^\s*\)/.test(bare.slice(delim.length))) {
        i += line.length - bare.length + delim.length
        break
      }
      i = nl < 0 ? cmd.length : nl + 1
      if (bare.trim() === delim) break
    }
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
  const heredocs: string[] = []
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
      if (h) heredocs.push(h.delim)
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

// The double-quoted text starting at `i`: its value, the command
// substitutions in it, and the index after the closing quote.
function readDouble(cmd: string, i: number): { text: string; subs: string[]; end: number } {
  let text = ''
  const subs: string[] = []
  while (i < cmd.length && cmd[i] !== '"') {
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
      subs.push(cmd.slice(i + 1, j).replace(/\\([$`"\\])/g, '$1'))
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
  const heredocs: string[] = []
  let ops: string[] = []
  const op = (t: string) => ops.push(t)
  let i = 0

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
    } else words.push(word)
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
      while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0] ?? '')) {
        const w = words.shift() ?? ''
        const eq = w.indexOf('=')
        assigns[w.slice(0, eq)] = w.slice(eq + 1)
      }
      const prev = out.at(-1)
      if (prev) prev.after = ops
      out.push({ words, assigns, redirects, inputs, subs, group: odd ? '?' : groups.join('.'), before: ops, after: [] })
      ops = []
    }
    words = []
    redirects = []
    inputs = []
    subs = []
  }

  while (i < cmd.length) {
    const c = cmd[i] ?? ''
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
      // Skip each pending here-doc body, up to its delimiter line.
      i = skipBodies(cmd, i, heredocs, false)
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
        if (h) heredocs.push(h.delim)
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

// Wrappers that run the command after them.
const PREFIX = new Set(['sudo', 'env', 'command', 'nohup', 'time', 'exec', 'nice', 'caffeinate', 'builtin', 'timeout'])
// Shell keywords that put a command after them: `do rm x`, `then git push`.
const KEYWORD = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', '!'])
// The wrapper options whose value is the next word: short letters, long names.
const TAKES: Record<string, [string, RegExp]> = {
  sudo: ['ughpCTrtDRU', /^--(user|group|host|prompt|close-from|command-timeout|role|type|chdir|chroot|other-user)$/],
  env: ['uCPa', /^--(unset|chdir|argv0)$/],
  nice: ['n', /^--adjustment$/],
  exec: ['a', /^$/],
  time: ['fo', /^--(format|output)$/],
  caffeinate: ['tw', /^$/],
  timeout: ['ks', /^--(kill-after|signal)$/],
  xargs: ['InLPsdEJRSa', /^--(arg-file|delimiter|max-args|max-chars|max-procs)$/],
}

/** How many words the wrapper option `flag` takes: 2 when its value is the next word (`-u me`, not `-ume`). */
function flagWords(wrapper: string, flag: string): number {
  const [letters, long] = TAKES[wrapper] ?? ['', /^$/]
  if (!flag.startsWith('-')) return 1
  if (flag.startsWith('--')) return long.test(flag) ? 2 : 1
  const at = [...flag.slice(1)].findIndex(l => letters.includes(l))
  return at >= 0 && at === flag.length - 2 ? 2 : 1
}

// The words of the command actually run, wrappers taken off.
export function unwrap(words: string[]): string[] {
  let w = words
  for (let guard = 0; guard < 8 && w.length; guard++) {
    const head = w[0] ?? ''
    if (KEYWORD.has(head)) {
      w = w.slice(1)
      continue
    }
    if (PREFIX.has(head)) {
      w = w.slice(1)
      while (w.length && ((w[0] ?? '').startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0] ?? ''))) w = w.slice(flagWords(head, w[0] ?? ''))
      if (head === 'timeout') w = w.slice(1) // the duration
      continue
    }
    // A substitution in front may be empty or name a wrapper: `env $(cat .env) git push`.
    const plain = bare(head)
    if (plain !== head) {
      w = plain ? [plain, ...w.slice(1)] : w.slice(1)
      continue
    }
    if (head === 'xargs') {
      w = w.slice(1)
      while (w.length && (w[0] ?? '').startsWith('-')) w = w.slice(flagWords(head, w[0] ?? ''))
      continue
    }
    break
  }
  return w
}

