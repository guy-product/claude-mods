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
  String.raw`(?:\b${TITLE_NOUN}\s+(?:should|must|needs\s+to|has\s+to|could)\s+(?<verb>be|say|read)\b`
  + String.raw`|\brename\s+(?:(?:the|this|my)\s+)?(?:session|tab|chat)\s+(?:to|as)\b`
  + String.raw`|\bcall\s+(?:the|this)\s+(?:session|tab|chat)\b)\s*:?\s*(?<rest>.+)$`,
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
  + String.raw`|the\s+(?:project|feature|topic|subject|work|overall)\b|what\b|something\b|based\b)`,
  'i',
)
const QUOTED = /["“`']([^"”`']{2,60})["”`']/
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

/** What a prompt says about the session title, or undefined when it says nothing about it. */
export const titleFeedback = (own: string): TitleFeedback | undefined => {
  if (!own || own.length > 600) return undefined
  if (aboutSession(own, KEEP_IT.exec(own))) return { kind: 'keep' }
  const m = NAME_IT.exec(own)
  if (m !== null && !aboutSession(own, m)) return undefined
  if (m !== null) {
    const rest = (m.groups?.rest ?? '').trim()
    const q = QUOTED.exec(rest)
    if (q !== null) return { kind: 'name', title: q[1]!.trim() }
    const verb = m.groups?.verb
    if (verb !== undefined && verb.toLowerCase() !== 'be') return { kind: 'judge' } // "should say the project": a direction
    const line = rest.split('\n')[0] ?? ''
    const cut = STOP_AT.exec(line)
    const title = trimChars((cut === null ? line : line.slice(0, cut.index)).trim(), '"\'`*.,:;!?() ').trim()
    if (title !== '' && title.split(/\s+/).length <= 6 && !DESCRIBES.test(title)) return { kind: 'name', title }
    return { kind: 'judge' }
  }
  if (aboutSession(own, JUDGED.exec(own))) return { kind: 'judge' }
  return undefined
}

/**
 * The rules file with one correction appended under CORRECTIONS_HEADING (added at the end when
 * missing): the date, the title it was about, then the comment quoted verbatim. Undefined when the
 * same comment is already the last entry.
 */
export const withCorrection = (text: string, own: string, current: string, date: string): string | undefined => {
  const quoted = own.split('\n').map(l => `  > ${l}`).join('\n')
  if (text.replace(/\n+$/, '').endsWith(quoted)) return undefined
  const head = `- ${date}${current ? `, title was "${current}"` : ''}:`
  let add = ''
  if (!text.split('\n').some(l => l.trim() === CORRECTIONS_HEADING)) {
    add += (text !== '' && !text.endsWith('\n\n') ? (text.endsWith('\n') ? '\n' : '\n\n') : '') + `${CORRECTIONS_HEADING}\n\n`
  } else if (!text.endsWith('\n')) {
    add += '\n'
  }
  return `${text}${add}${head}\n${quoted}\n`
}
