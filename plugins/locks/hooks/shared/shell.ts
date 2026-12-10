// A small, quote-aware reading of a Bash command: the simple commands it
// runs (split on ; && || | & newlines, $( ) and subshell parens), each with
// its words, leading VAR=value assignments, output redirect targets, input
// redirect targets (`inputs`: the file of `< file`, never a here-string or a
// descriptor), and the subshell
// it runs in (`group`: a path of ( ), $( ) and backtick groups, '' at top
// level, '?' after a `)` with no `(`, as in a case pattern). Here-doc bodies
// are skipped, so their lines are never read as commands. `before` and
// `after` are the operators between a command and its neighbours (`;`, `\n`,
// `&&`, `||`, `|`, `&`, `(`, `)`, `$(`, backtick, `{`, `}`), so a reader can
// tell whether a command's success gates the next.
// It never throws on odd input; what it cannot read it leaves as words.

export type Simple = {
  words: string[]
  assigns: Record<string, string>
  redirects: string[]
  inputs: string[]
  group: string
  before: string[]
  after: string[]
}

export function parse(cmd: string): Simple[] {
  const out: Simple[] = []
  let words: string[] = []
  let redirects: string[] = []
  let inputs: string[] = []
  let word = ''
  let hasWord = false
  let wantRedirect = false
  let wantInput = false
  let skipNextWord = false
  const groups: number[] = []
  let gid = 0
  let odd = false
  let tick = false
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
    if (words.length || redirects.length || inputs.length) {
      const assigns: Record<string, string> = {}
      while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0] ?? '')) {
        const w = words.shift() ?? ''
        const eq = w.indexOf('=')
        assigns[w.slice(0, eq)] = w.slice(eq + 1)
      }
      const prev = out.at(-1)
      if (prev) prev.after = ops
      out.push({ words, assigns, redirects, inputs, group: odd ? '?' : groups.join('.'), before: ops, after: [] })
      ops = []
    }
    words = []
    redirects = []
    inputs = []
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
    if (c === '"') {
      let j = i + 1
      while (j < cmd.length && cmd[j] !== '"') {
        // In double quotes a backslash escapes only $ ` " \ and a newline, as
        // in bash; before anything else it stays ("C:\Temp" keeps its slashes).
        if (cmd[j] === '\\' && j + 1 < cmd.length && '$`"\\\n'.includes(cmd[j + 1] ?? '')) {
          if (cmd[j + 1] !== '\n') word += cmd[j + 1]
          j += 2
        } else word += cmd[j++]
      }
      hasWord = true
      i = j + 1
      continue
    }
    if (c === '\n') {
      endSimple()
      op('\n')
      i++
      // Skip each pending here-doc body, up to its delimiter line.
      while (heredocs.length) {
        const delim = heredocs.shift() ?? ''
        while (i < cmd.length) {
          const nl = cmd.indexOf('\n', i)
          const line = cmd.slice(i, nl < 0 ? cmd.length : nl)
          i = nl < 0 ? cmd.length : nl + 1
          if (line.replace(/^\t+/, '').trim() === delim) break
        }
      }
      continue
    }
    if (c === ' ' || c === '\t') {
      endWord()
      i++
      continue
    }
    if (c === '$' && cmd[i + 1] === '(') {
      endSimple()
      op('$(')
      open()
      i += 2
      continue
    }
    if (c === '`') {
      endSimple()
      op('`')
      if (tick) close()
      else open()
      tick = !tick
      i++
      continue
    }
    if (c === ';' || c === '(' || c === ')') {
      endSimple()
      op(c)
      if (c === '(') open()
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
      if (cmd[i + 1] === '<' && cmd[i + 2] !== '<') {
        i += 2
        if (cmd[i] === '-') i++
        while (cmd[i] === ' ') i++
        const m = /^(['"]?)([^\s'";|&<>]+)\1/.exec(cmd.slice(i))
        if (m) {
          heredocs.push(m[2] ?? '')
          i += m[0].length
        }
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
      // <( ): process substitution, read by the parens that follow
      if (cmd[i + 1] === '(') {
        i++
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
const PREFIX = new Set(['sudo', 'env', 'command', 'nohup', 'time', 'exec', 'nice', 'caffeinate', 'builtin'])
// Shell keywords that put a command after them: `do rm x`, `then git push`.
const KEYWORD = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', '!'])
const XARGS_ARG = new Set(['-I', '-n', '-L', '-P', '-s', '-d', '-E', '-J'])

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
      while (w.length && ((w[0] ?? '').startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0] ?? ''))) w = w.slice(1)
      continue
    }
    if (head === 'xargs') {
      w = w.slice(1)
      while (w.length && (w[0] ?? '').startsWith('-')) w = w.slice(XARGS_ARG.has(w[0] ?? '') ? 2 : 1)
      continue
    }
    break
  }
  return w
}

