// A PowerShell command line, rewritten as the Bash line it amounts to, so the
// Bash parser in shell.ts reads both shells the same way. Git and most CLIs are
// the same text in both shells; this changes what differs for that reading:
//   - backslash paths become forward slashes (Bash reads \ as an escape)
//   - the backtick escape keeps the next character as written, and joins lines
//   - strings and here-strings become Bash strings with the same text, where
//     only a live $( ) still runs
//   - comments are dropped
//   - an assignment in front of a command ($r = git ...) is dropped
//   - the braces of a script block stand alone, as Bash needs
//   - a ( ) given as an argument becomes $( ), so the words after it stay arguments
//   - the & and . call operators are dropped
//   - pwsh / powershell -Command "x" becomes bash -c "x", rewritten too
// A word the rewrite cannot place stays as it was.

// A word as Bash text (`b`) and as its plain value (`v`), or a separator.
type Tok = { b: string; v: string; sep?: boolean }

const single = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`

// The text of a double-quoted string or here-string (`here`) starting at `i`:
// the Bash text, the plain value, and the index after the closing quote.
// `skim`: only the index is wanted.
function double(s: string, i: number, here: boolean, skim: boolean): { b: string; v: string; end: number } {
  let b = ''
  let v = ''
  const lit = (ch: string) => {
    v += ch
    b += /["$`\\]/.test(ch) ? `\\${ch}` : ch
  }
  while (i < s.length) {
    const c = s[i] as string
    if (c === '"' && !here) {
      if (s[i + 1] !== '"') break
      lit(c)
      i += 2
    } else if (c === '`' && i + 1 < s.length) {
      lit(s[i + 1] as string)
      i += 2
    } else if (c === '$' && s[i + 1] === '(') {
      const j = closeParen(s, i + 2)
      if (!skim) b += `$(${toBash(s.slice(i + 2, j))})`
      v += s.slice(i, j + 1)
      i = j + 1
    } else {
      lit(c)
      i++
    }
  }
  return { b: `"${b}"`, v, end: i + 1 }
}

// The string or here-string that starts at `i`, or undefined.
function quoted(s: string, i: number, skim = false): { b: string; v: string; end: number } | undefined {
  const c = s[i]
  if (c === '@' && (s[i + 1] === "'" || s[i + 1] === '"')) {
    const head = /^[ \t]*\r?(?=\n)/.exec(s.slice(i + 2))
    if (!head) return undefined
    const from = i + 2 + head[0].length
    const close = s.indexOf(`\n${s[i + 1]}@`, from)
    if (close < 0) return undefined
    const body = s.slice(from + 1, close)
    const q = s[i + 1] === "'" ? { b: single(body), v: body } : double(body, 0, true, skim)
    return { b: q.b, v: q.v, end: close + 3 }
  }
  if (c === '"') return double(s, i + 1, false, skim)
  if (c !== "'") return undefined
  let v = ''
  let j = i + 1
  while (j < s.length && (s[j] !== "'" || s[j + 1] === "'")) {
    v += s[j]
    j += s[j] === "'" ? 2 : 1
  }
  return { b: single(v), v, end: j + 1 }
}

// The index after the comment that starts at `i`, or `i` when none does.
// `atWord`: a new word could start here.
function comment(s: string, i: number, atWord: boolean): number {
  if (!atWord && !/[(),]/.test(s[i - 1] ?? '')) return i
  if (s[i] === '<' && s[i + 1] === '#') {
    const j = s.indexOf('#>', i + 2)
    return j < 0 ? s.length : j + 2
  }
  if (s[i] !== '#') return i
  const nl = s.indexOf('\n', i)
  return nl < 0 ? s.length : nl
}

// The index of the `)` that closes a $( whose text starts at `i`.
function closeParen(s: string, i: number): number {
  let depth = 0
  let atWord = true
  while (i < s.length) {
    const c = s[i] as string
    const past = comment(s, i, atWord)
    const q = quoted(s, i, true)
    if (past > i) i = past
    else if (q) {
      i = q.end
      atWord = false
    } else if (c === ')' && depth === 0) return i
    else {
      depth += c === '(' ? 1 : c === ')' ? -1 : 0
      atWord = /[\s;|&{}]/.test(c)
      i += c === '`' ? 2 : 1
    }
  }
  return s.length
}

// `$r =`, `[string]$r +=`, `$a, $b[0] =` in front of a command.
const VAR = String.raw`\$(?:\{[^}]*\}|[\w:?]+)(?:\.\w+|\[[^\](]*\])*`
const ASSIGN = new RegExp(String.raw`(?:\[[\w.\[\], ]+\]\s*)*${VAR}(?:\s*,\s*${VAR})*\s*(?:[-+*/%]|\?\?)?=(?!=)\s*`, 'y')

// Words and separators.
function lex(line: string): Tok[] {
  const out: Tok[] = []
  let b = ''
  let v = ''
  const braces: boolean[] = [] // true: a script block; false: ${x}, @{x} or part of a word
  const push = () => {
    if (b) out.push({ b, v })
    b = v = ''
  }
  const sep = (t: string) => {
    push()
    out.push({ b: t, v: t, sep: true })
  }
  const first = () => !out.length || !!out.at(-1)?.sep
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] as string
    if ((ch === '$' || ch === '[') && first() && /^([$@]?\(+)?$/.test(b)) {
      ASSIGN.lastIndex = i
      const m = ASSIGN.exec(line)
      if (m) {
        i += m[0].length - 1
        continue
      }
    }
    const past = comment(line, i, !b)
    if (past > i) {
      i = past - 1
      continue
    }
    const q = quoted(line, i)
    if (q) {
      b += q.b
      v += q.v
      i = q.end - 1
      continue
    }
    if (ch === '`' && i + 1 < line.length) {
      const nl = /^\r?\n/.exec(line.slice(i + 1))
      if (nl) {
        push()
        i += nl[0].length
        continue
      }
      // A stray backtick before a space, at the start or end of a word, hides no command or flag.
      if (/^[ \t](\s|$)/.test(line.slice(i + 1)) || (!b && /[ \t]/.test(line[i + 1] ?? ''))) continue
      b += `\\${line[i + 1]}`
      v += line[i + 1]
      i++
      continue
    }
    const two = line.slice(i, i + 2)
    if (two === '&&' || two === '||') {
      sep(two)
      i++
      continue
    }
    if (ch === ';' || ch === '|' || ch === '\n') {
      sep(ch === '\n' ? ';' : ch)
      continue
    }
    if (ch === '&' && line[i - 1] !== '>' && (b || !first())) {
      sep(ch) // the background operator; at the start of a command it is the call operator
      continue
    }
    if (ch === '{') {
      const block = !b || line[i - 1] === ')' || (first() && !/[$@]$/.test(b))
      braces.push(block)
      if (block) {
        sep(ch)
        continue
      }
    } else if (ch === '}' && braces.pop()) {
      sep(ch)
      continue
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      push()
      continue
    }
    if (ch === '(' && !/[$(]$/.test(b) && (b || !first())) b += '$'
    b += ch === '#' || ch === '<' ? `\\${ch}` : ch // plain text here, a comment or redirect in Bash
    v += ch
  }
  push()
  return out
}

function segment(ws: Tok[]): string[] {
  if (ws[0]?.b === '&' || ws[0]?.b === '.') ws = ws.slice(1)
  const args = ws.slice(1)
  if (/^(pwsh|powershell)(\.exe)?$/i.test(ws[0]?.v ?? '')) {
    const ci = args.findIndex(a => /^-(c|command|co|com|comm|comma|comman)$/i.test(a.v))
    if (ci >= 0) return ['bash', '-c', single(toBash(args.slice(ci + 1).map(a => a.v).join(' ')))]
  }
  return ws.map(w => w.b)
}

export function toBash(command: string): string {
  const t = command.replace(/\\/g, '/')
  const out: string[] = []
  let seg: Tok[] = []
  const flush = () => {
    if (seg.length) out.push(segment(seg).join(' '))
    seg = []
  }
  for (const w of lex(t)) {
    if (w.sep) {
      flush()
      out.push(w.b)
    } else seg.push(w)
  }
  flush()
  return out.join(' ')
}
