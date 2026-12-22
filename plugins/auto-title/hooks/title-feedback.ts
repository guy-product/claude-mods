// Comments on the session title, and where they are kept. Pure, no imports, so a plain node run
// can check it.
//
// A prompt that comments on the title ("the title should be X", "bad title", "keep the title",
// "rename the session to X") is appended verbatim, with the date, to the title rules file under
// CORRECTIONS_HEADING, so every later ask reads it.

export type TitleFeedback =
  | { kind: 'name'; title: string } // set this title now and keep it
  | { kind: 'keep' } // keep the current title for good
  | { kind: 'judge' } // the title is wrong: ask the model again

export const CORRECTIONS_HEADING = '## Session title corrections'

// A comment about the title itself. A bare "too long" is about the reply and is not caught, nor is
// a bare "name" ("the name is wrong" is often about code): the comment has to say title, session
// title or tab name.
const TITLE_NOUN = String.raw`(?:(?:session|tab|chat)\s+(?:title|name)|titles?|tab\s+names?)`

// "title should be X", "rename the session to X", "call this session X". A bare "rename it to X"
// is often about code, so it is not caught.
const NAME_IT = new RegExp(
  String.raw`(?:\b(?<noun>${TITLE_NOUN})\s+(?:should|must|needs\s+to|has\s+to|could)\s+(?<verb>be|say|read)\b`
  + String.raw`|\brename\s+(?:(?:the|this|my)\s+)?(?:session|tab|chat)\s+(?:to|as)\b`
  + String.raw`|\bcall\s+(?<call>the|this)\s+(?:session|tab|chat)\b)\s*:?\s*(?<rest>.+)$`,
  'is',
)

// "keep the title", "the title should not change", "stop changing the title".
const KEEP_IT = new RegExp(
  String.raw`\b(?:keep|don't\s+change|do\s+not\s+change|stop\s+changing|never\s+change|leave)\s+(?:the|this|my)\s+${TITLE_NOUN}\b`
  + String.raw`|\b${TITLE_NOUN}\s+(?:should(?:\s+not|n't)|must\s+not|shouldn't)\s+change\b`
  + String.raw`|\b${TITLE_NOUN}\s+keeps\s+changing\b`,
  'i',
)

const JUDGED = new RegExp(
  String.raw`\b(?:bad|wrong|weird|confusing|odd|useless|vague|generic|meaningless|ugly|terrible|awful)\s+${TITLE_NOUN}\b`
  + String.raw`|\b${TITLE_NOUN}\s+(?:is|was|looks|sounds|feels|seems|makes|are)\b[^.\n]{0,40}?`
  + String.raw`\b(?:bad|wrong|weird|confusing|off|too\s+long|too\s+short|long|short|vague|generic|no\s+sense|unclear|odd|useless)\b`
  + String.raw`|\b${TITLE_NOUN}\s+(?:too\s+long|too\s+short)\b`
  + String.raw`|\b${TITLE_NOUN}\s+should\b`
  + String.raw`|\brename\s+(?:the|this)\s+(?:session|tab|chat)\b`
  + String.raw`|\bthe\s+session\s+is\s+called\b`,
  'i',
)

// Words that describe a title rather than give one: "the title should be shorter".
const DESCRIBES = new RegExp(
  String.raw`^(?:a\s+bit\s+|much\s+|way\s+|more\s+|less\s+|a\s+lot\s+)?`
  + String.raw`(?:shorter|longer|clearer|better|simpler|specific|different|clear|short|long|about\b|more\b|less\b`
  + String.raw`|the\s+(?:project|feature|topic|subject|work|overall)\b|what\b|something\b|based\b|(?:title|sentence)\s+case\b)`,
  'i',
)
// Words that style a title on a page: "the title should be bold". Lowercase only: "Dark Mode" is a name.
const STYLES = new RegExp(
  String.raw`^(?:(?:also|always|all|not|more|a\s+bit|slightly|vertically|horizontally|left|right)[\s-]+)*`
  + String.raw`(?:bold|italic|underlined|center(?:ed)?|centred?|aligned|align|(?:in|on|at|to|above|below|under|inside|next)\b|top|bottom|left|right|sticky|fixed`
  + String.raw`|visible|hidden|shown|displayed|removed|clickable|editable|optional|required|responsive|translated|truncated|wrapped|escaped`
  + String.raw`|(?:big|small|larg|dark|light|thick|thin|wid|narrow)(?:e|er|ger)?|uppercase|lowercase|capitalized|(?:upper|lower|all)[\s-]+(?:case|caps)`
  + String.raw`|black|white|gray|grey|red|green|blue|yellow|orange|purple|pink|\d+\s*(?:px|r?em|pt)|h[1-6])\b`,
)
// What follows "call this chat ..." when it is code being called, not a session being named.
const CALLED = new RegExp(
  String.raw`^(?:(?:apis?|endpoints?|function|method|handler|hook|route|url`
  + String.raw`|with|without|from|in|on|at|to|for|by|via|using|when|if|once|until|after|before|and|or|then|again|twice|directly|is|was|it)\b`
  + String.raw`|(?:Completions?\s+)?(?:API|SDK|URL)s?\b(?!\s+\p{Lu})|Completions?\b(?!\s+\p{Lu}))`,
  'u',
)
// A title rather than a description: "Search Revamp", "iOS Crash", "2026 Roadmap", or a script with no capitals.
const LOOKS_NAMED = /^(?:\p{Ll}?\p{Lu}|\p{Lo}|\p{N}.*\p{Lu})/u
// A quote opens and closes at a word's edge, so the apostrophes in "the project's name" are none.
const QUOTED = /(?<![\p{L}\p{N}])["“`']([^"”`']{2,60})["”`'](?![\p{L}\p{N}])/u
const STOP_AT = /\s+(?:instead|please|thanks|because|since|not|so\s+that)\b|[.!?;,]\s|[.!?;]$/i

// "the page title is wrong" is about a page, not this session.
const OTHER_TITLES = new Set(
  ('page post issue pr ticket email mail doc document slide deck chart graph column window html meta '
    + 'section job book song video card blog article product file report table figure plot app site').split(' '),
)

/** False when the title word in the match belongs to another thing ("page title"). */
const aboutSession = (own: string, m: RegExpExecArray | null): boolean => {
  if (m === null) return false
  const before = own.slice(0, m.index).split(/\s+/).filter(Boolean)
  const words = [...before.slice(-1), ...m[0].split(/\s+/).filter(Boolean)]
  for (let i = 1; i < words.length; i++) {
    if (/^(?:titles?|names?)\b/i.test(words[i]!) && OTHER_TITLES.has(words[i - 1]!.replace(/\W/g, '').toLowerCase())) return false
  }
  return true
}

const trimChars = (s: string, chars: string): string => {
  let a = 0
  let b = s.length
  while (a < b && chars.includes(s[a]!)) a++
  while (b > a && chars.includes(s[b - 1]!)) b--
  return s.slice(a, b)
}

/** Is "call the chat ..." about code? After "the", only a quoted or a capitalized title names the session. */
const isCode = (call: string | undefined, rest: string): boolean =>
  call !== undefined && (CALLED.test(rest) || (call.toLowerCase() === 'the' && !/^["“`']/.test(rest) && !LOOKS_NAMED.test(rest)))

/** What a prompt says about the session title, or undefined when it says nothing about it. */
export const titleFeedback = (own: string): TitleFeedback | undefined => {
  if (!own || own.length > 600) return undefined
  if (aboutSession(own, KEEP_IT.exec(own))) return { kind: 'keep' }
  const m = NAME_IT.exec(own)
  if (m !== null && !aboutSession(own, m)) return undefined
  const rest = (m?.groups?.rest ?? '').trim()
  if (m !== null && !isCode(m.groups?.call, rest)) {
    const noun = m.groups?.noun
    // A bare "title" being styled is one on a page; "the session title should be bold" is not.
    if (noun !== undefined && /^titles?$/i.test(noun) && STYLES.test(rest) && !DESCRIBES.test(rest)) return undefined
    const q = QUOTED.exec(rest)
    if (q !== null) return { kind: 'name', title: q[1]!.trim() }
    const verb = m.groups?.verb
    if (verb !== undefined && verb.toLowerCase() !== 'be') return { kind: 'judge' } // "should say the project": a direction
    const line = rest.split('\n')[0] ?? ''
    const cut = STOP_AT.exec(line)
    const title = trimChars((cut === null ? line : line.slice(0, cut.index)).trim(), '"\'`*.,:;!?() ').trim()
    // After "should be" a lowercase phrase is as likely a description ("two words"): only a capital names.
    const isName = noun === undefined || LOOKS_NAMED.test(title)
    if (isName && title !== '' && title.split(/\s+/).length <= 6 && !DESCRIBES.test(title)) return { kind: 'name', title }
    return { kind: 'judge' }
  }
  if (aboutSession(own, JUDGED.exec(own))) return { kind: 'judge' }
  return undefined
}

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/

/**
 * The rules file with one correction appended at the end of its corrections section, found as
 * titleRules finds it (a new CORRECTIONS_HEADING section at the end of the file when missing): the
 * date, the title it was about, then the comment quoted verbatim. Undefined when the same comment is
 * already the last entry.
 */
export const withCorrection = (text: string, own: string, current: string, date: string): string | undefined => {
  const quoted = own.split('\n').map(l => `  > ${l}`).join('\n')
  const lines = text.split('\n')
  const levels = lines.map(l => HEADING.exec(l)?.[1]?.length ?? 0)
  const at = lines.findIndex(l => HEADING.exec(l)?.[2]?.toLowerCase() === CORRECTIONS_HEADING.slice(3).toLowerCase())
  // The section ends at the next heading of its level or higher.
  const next = at < 0 ? -1 : levels.findIndex((n, i) => i > at && n > 0 && n <= levels[at]!)
  const section = next < 0 ? text : lines.slice(0, next).join('\n')
  if (section.trimEnd().endsWith(quoted.trimEnd())) return undefined
  const entry = `- ${date}${current ? `, title was "${current}"` : ''}:\n${quoted}\n`
  if (next >= 0) {
    const isEmpty = lines.slice(at + 1, next).every(l => l.trim() === '')
    return `${section.trimEnd()}\n${isEmpty ? '\n' : ''}${entry}\n${lines.slice(next).join('\n')}`
  }
  let add = ''
  if (at < 0) {
    add += (text !== '' && !text.endsWith('\n\n') ? (text.endsWith('\n') ? '\n' : '\n\n') : '') + `${CORRECTIONS_HEADING}\n\n`
  } else if (!text.endsWith('\n')) {
    add += '\n'
  }
  return `${text}${add}${entry}`
}
