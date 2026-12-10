// A PowerShell command line, rewritten as the Bash line it amounts to, so the
// Bash parser in shell.ts reads both shells the same way. Git and most CLIs are
// the same text in both shells; this changes what differs for that reading:
//   - backslash paths become forward slashes (Bash reads \ as an escape)
//   - the backtick escape keeps the next character as written
//   - the & and . call operators are dropped
//   - pwsh / powershell -Command "x" becomes bash -c "x", rewritten too
// A word the rewrite cannot place stays as it was.

const SEP = /^(;|\|\||&&|\||\n)$/

// Words and separators, quotes kept on the word.
function lex(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let q: string | null = null
  const push = () => {
    if (cur) out.push(cur)
    cur = ''
  }
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] as string
    if (q) {
      cur += ch
      if (ch === q) q = null
      continue
    }
    if (ch === "'" || ch === '"') {
      q = ch
      cur += ch
      continue
    }
    if (ch === '`' && i + 1 < line.length) {
      cur += line[i + 1]
      i++
      continue
    }
    const two = line.slice(i, i + 2)
    if (two === '&&' || two === '||') {
      push()
      out.push(two)
      i++
      continue
    }
    if (ch === ';' || ch === '|' || ch === '\n') {
      push()
      out.push(ch)
      continue
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      push()
      continue
    }
    cur += ch
  }
  push()
  return out
}

const unq = (w: string) => w.replace(/^(['"])(.*)\1$/s, '$2')

function segment(ws: string[]): string[] {
  if (ws[0] === '&' || ws[0] === '.') ws = ws.slice(1)
  const head = unq(ws[0] ?? '').replace(/\.exe$/i, '')
  const args = ws.slice(1)
  if (/^(pwsh|powershell)$/i.test(head)) {
    const ci = args.findIndex(a => /^-(c|command|co|com|comm|comma|comman)$/i.test(a))
    if (ci >= 0) {
      const inner = unq(args.slice(ci + 1).join(' '))
      return ['bash', '-c', `'${toBash(inner).replace(/'/g, `'\\''`)}'`]
    }
  }
  return [head, ...args]
}

export function toBash(command: string): string {
  const t = command.replace(/\\/g, '/')
  const out: string[] = []
  let seg: string[] = []
  const flush = () => {
    if (seg.length) out.push(segment(seg).join(' '))
    seg = []
  }
  for (const w of lex(t)) {
    if (SEP.test(w)) {
      flush()
      out.push(w === '\n' ? ';' : w)
    } else seg.push(w)
  }
  flush()
  return out.join(' ')
}
