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

// "don't keep the title" rejects it, "keep the title short" says how it should look.
const NOT_KEPT = new RegExp(String.raw`\b(?:don['’]?t|do\s+not|never|shouldn['’]?t|should\s+not|can['’]?t|cannot)\s+(?:keep|leave)\s+(?:the|this|my)\s+${TITLE_NOUN}\b`, 'i')
const NUMBER = String.raw`(?:\d+|one|two|three|four|five|six|seven|eight)`
const KEEP_HOW = new RegExp(
  String.raw`\b(?:keep|leave)\s+(?:the|this|my)\s+${TITLE_NOUN}\s+(?:(?:a\s+bit|much|way|very|really|nice\s+and)\s+)?`
  + String.raw`(?:short|long|brief|concise|simple|simpler|clear|specific|generic|different|descriptive|plain|under|below|within|about|more|less|at\s+most|max`
  + String.raw`|(?:to|at)\s+(?:at\s+most\s+|under\s+|max\s+)?${NUMBER}|${NUMBER}\s+words?)`,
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
// More of them, only when nothing that could be a name follows: "should be updated", "should be
// two words", but not "should be Updated Pricing".
const DIRECTS = new RegExp(
  String.raw`^(?:(?:always|automatically|just|only|really|at\s+most|max|maximum|up\s+to|no\s+more\s+than|under|below|around)\s+)*`
  + String.raw`(?:updated|changed|fixed|renamed|removed|improved|reworded|rewritten|shortened|reset|refreshed|kept|set|descriptive|concise|brief|accurate|correct|right|good|nicer|catchier|readable|meaningful|relevant|unique|consistent|capitalized|lowercase|uppercase|(?:in\s+)?(?:title|sentence)\s+case|in\s+(?:english|lowercase|uppercase|caps)`
  + String.raw`|${NUMBER}(?:\s*(?:-|to|or)\s*${NUMBER})?\s*(?:words?|chars?|characters?|letters?)(?:\s+(?:long|max|or\s+(?:less|fewer)|at\s+most))?)`
  + String.raw`(?=\s*(?:$|[.,;:!?\n])|\s+(?:and|or|but|to|by|with|when|after|every|again|now|too|so|if|for|enough|than|please|instead)\b)`,
  'i',
)
// Words that style a title on a page: "the title should be bold". Lowercase only: "Dark Mode" is a name.
const STYLES = new RegExp(
  String.raw`^(?:(?:also|always|all|not|more|a\s+bit|slightly|vertically|horizontally|left|right)[\s-]+)*`
  + String.raw`(?:bold|italic|underlined|center(?:ed)?|centred?|aligned|align|(?:in|on|at|to|above|below|under|inside|next)\b(?!-)|top|bottom|left|right|sticky|fixed`
  + String.raw`|visible|hidden|shown|displayed|removed|clickable|editable|optional|required|responsive|translated|truncated|wrapped|escaped`
  + String.raw`|(?:big|small|larg|dark|light|thick|thin|wid|narrow)(?:e|er|ger)?|uppercase|lowercase|capitalized|(?:upper|lower|all)[\s-]+(?:case|caps)`
  + String.raw`|black|white|gray|grey|red|green|blue|yellow|orange|purple|pink|\d+\s*(?:px|r?em|pt)|h[1-6])\b`
  + String.raw`(?<=\b(?:in|on|at|to|above|below|under|inside|next)|(?=\s*(?:$|[.,;:!?])|\s+(?:of|with|from|in|on|at|to|for|by|when|if|after|before|and|or|but|like|than)\b))`,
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
// A quoted span; an apostrophe inside a word opens or closes none.
const QUOTED = /"([^"\n]{2,60})"|“([^”\n]{2,60})”|`([^`\n]{2,60})`|(?<!\w)'([^\n]{2,60}?)'(?!\w)/
// What may stand between a description and the title it gives: 'shorter, like "Billing Fix"'.
const INTRODUCES = /(?:[:,]|\blike|\bsuch\s+as|\be\.g\.|\bmaybe|\bso)\s*$/i
const STOP_AT = /\s+(?:instead|please|thanks|because|since|not|so\s+that)\b|[.!?;,]\s|[.!?;]$/i

// "the page title is wrong" is about a page, not this session.
const OTHER_TITLES = new Set(
  ('page post issue pr ticket email mail doc document slide deck chart graph column window html meta '
    + 'prd spec readme presentation dashboard modal dialog form memo paper '
    + 'hero banner popup section job book song video card blog article product file report table figure plot app site').split(' '),
)

const isOther = (word: string): boolean => {
  const w = word.replace(/\W/g, '').toLowerCase()
  return OTHER_TITLES.has(w) || OTHER_TITLES.has(w.replace(/s$/, ''))
}
// What the prompt asks to work on: "add a modal", "make a bar chart", "build the landing hero".
const WORKED_ON = /\b(?:add|make|build|create|open|write|draft|design|redesign|update|fix|change|edit|redo|insert|generate|render|draw|plot|show|file|need|want)\s+(?:me\s+|us\s+)?(?:(?:a|an|the|this|that|another|my|our)\s+)?((?:[\w-]+\s+){0,3}[\w-]+)/gi
// Work on these says nothing about a title: "fix the app", "open the file", "change the window".
const NO_TITLE_OF_ITS_OWN = new Set('app site file job window column product html meta'.split(' '))
const isTitled = (word: string): boolean => isOther(word) && !NO_TITLE_OF_ITS_OWN.has(word.replace(/\W/g, '').toLowerCase().replace(/s$/, ''))
// "stop changing the title", "the title keeps changing": only the session's title changes by itself.
const CHANGES_ITSELF = /\b(?:stop\s+changing|never\s+change|keeps\s+changing)\b|\b(?:should(?:\s+not|n't)|shouldn't|must\s+not)\s+change\b/i
const THIS_SESSION = /\b(?:this|the|my)\s+(?:session|tab|chat)\b/i
// "keep the title bar visible": a part of a page, not the session's title.
const TITLE_PART = /^\s+(?:bar|case|tag|attribute|field|prop)s?\b/i
const OWN_NOUN = /\b(?:session|tab|chat)\b/i
const PLACED = /\b(?:in|on|of|for|from|inside|at)\s+(?:(?:the|this|that|these|those|my|our|your|a|an|each|every|all|both)\s+)?(?:[\w-]+\s+)?([\w-]+)/gi

/** Does the sentence around the match name another titled thing: "in the PRD", "on slides 3 and 4", "chart titles"? */
const otherNamed = (own: string, m: RegExpExecArray): boolean => {
  if (OWN_NOUN.test(m[0].slice(0, m[0].length - (m.groups?.rest ?? '').length))) return false
  const from = Math.max(...['. ', '! ', '? ', '\n'].map(s => own.lastIndexOf(s, m.index))) + 1
  const end = own.slice(m.index).search(/[.!?]\s|\n/)
  const sentence = own.slice(from, end < 0 ? own.length : m.index + end).replace(new RegExp(QUOTED.source, 'g'), ' ')
  for (const p of sentence.matchAll(PLACED)) if (p[0].split(/\s+/).slice(1).some(isOther)) return true
  return [...sentence.matchAll(/([\w-]+)\s+(?:titles?|names?)\b/gi)].some(x => isOther(x[1]!))
}

/** Does the prompt first ask for work on another titled thing ("add a modal, the title should be X")? */
const workedOn = (own: string, m: RegExpExecArray): boolean => {
  if (OWN_NOUN.test(m[0].slice(0, m[0].length - (m.groups?.rest ?? '').length))) return false
  if (CHANGES_ITSELF.test(m[0])) return false
  const before = own.slice(0, m.index).replace(new RegExp(QUOTED.source, 'g'), ' ')
  if (THIS_SESSION.test(before.slice(Math.max(...['. ', '! ', '? ', '\n'].map(s => before.lastIndexOf(s))) + 1))) return false
  return [...before.matchAll(WORKED_ON)].some(x => x[1]!.split(/\s+/).some(isTitled))
}

/** False when the title word in the match belongs to another thing ("page title"). */
const aboutSession = (own: string, m: RegExpExecArray | null): boolean => {
  if (m === null || otherNamed(own, m) || workedOn(own, m)) return false
  if (/\btitles?$/i.test(m[0]) && TITLE_PART.test(own.slice(m.index + m[0].length))) return false
  const before = own.slice(0, m.index).split(/\s+/).filter(Boolean)
  const words = [...before.slice(-1), ...m[0].split(/\s+/).filter(Boolean)]
  for (let i = 1; i < words.length; i++) {
    if (/^(?:titles?|names?)\b/i.test(words[i]!) && isOther(words[i - 1]!)) return false
  }
  return true
}

/** The first match that is about the session: an earlier one about another thing does not hide it. */
const find = (re: RegExp, own: string): RegExpExecArray | null => {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`)
  for (let m = g.exec(own); m !== null; m = g.exec(own)) {
    if (aboutSession(own, m)) return m
    g.lastIndex = m.index + 1
  }
  return null
}

const trimChars = (s: string, chars: string): string => {
  let a = 0
  let b = s.length
  while (a < b && chars.includes(s[a]!)) a++
  while (b > a && chars.includes(s[b - 1]!)) b--
  return s.slice(a, b)
}

// After "this", API, hook or route is code only when the words after it read as a call, not as a name.
const ENDS = /^[\w-]+(?=\s*(?:$|[.,;:!?(])|\s+(?:of|with|without|from|in|on|at|to|for|by|via|using|when|if|once|until|after|before|and|or|but|then|again|twice|directly|is|was|it)\b)/i
const PREP = /^(?:with|without|from|in|on|at|to|for|by|via|using|when|if|once|until|after|before|and|or|then|again|twice|directly|is|was|it)\s/
/** Is "call the chat ..." about code? After "the", only a quoted or a capitalized title names the session. */
const isCode = (call: string | undefined, rest: string): boolean =>
  call !== undefined && ((CALLED.test(rest) && (call.toLowerCase() === 'the' || PREP.test(rest) || ENDS.test(rest) || /^Completions? API/.test(rest))) || (call.toLowerCase() === 'the' && !/^["“`']/.test(rest) && !LOOKS_NAMED.test(rest)))

/** What a prompt says about the session title, or undefined when it says nothing about it. */
export const titleFeedback = (own: string): TitleFeedback | undefined => {
  if (!own || own.length > 600) return undefined
  if (find(NOT_KEPT, own) !== null || find(KEEP_HOW, own) !== null) return { kind: 'judge' }
  if (find(KEEP_IT, own) !== null) return { kind: 'keep' }
  const m = find(NAME_IT, own)
  const rest = (m?.groups?.rest ?? '').trim()
  if (m !== null && !isCode(m.groups?.call, rest)) {
    const describes = DESCRIBES.test(rest) || DIRECTS.test(rest)
    const noun = m.groups?.noun
    // A bare "title" being styled is one on a page; "the session title should be bold" is not.
    if (noun !== undefined && /^titles?$/i.test(noun) && !describes && STYLES.test(rest)) return undefined
    // A quoted title counts at the start, inside the name, or introduced after a description; one
    // after "not" or in a later clause is the title being rejected or something else.
    const q = QUOTED.exec(rest)
    if (q !== null) {
      const lead = rest.slice(0, q.index)
      if (lead.trim() === '' || (describes ? INTRODUCES.test(lead) : !STOP_AT.test(lead)))
        return { kind: 'name', title: (q[1] ?? q[2] ?? q[3] ?? q[4])!.trim() }
    }
    if (describes) return { kind: 'judge' }
    const verb = m.groups?.verb
    if (verb !== undefined && verb.toLowerCase() !== 'be') return { kind: 'judge' } // "should say the project": a direction
    const line = rest.split('\n')[0] ?? ''
    const cut = STOP_AT.exec(line)
    const title = trimChars((cut === null ? line : line.slice(0, cut.index)).trim(), '"\'`*.,:;!?() ').trim()
    // After "should be" a lowercase phrase is as likely a description: only a capital names.
    const isName = noun === undefined || LOOKS_NAMED.test(title)
    if (isName && title !== '' && title.split(/\s+/).length <= 6 && !DESCRIBES.test(title)) return { kind: 'name', title }
    return { kind: 'judge' }
  }
  if (find(JUDGED, own) !== null) return { kind: 'judge' }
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
  // The section ends at the next heading of its level or higher: the entry goes above it, where
  // later asks read it.
  const next = at < 0 ? -1 : levels.findIndex((n, i) => i > at && n > 0 && n <= levels[at]!)
  if (next >= 0) {
    const above = withCorrection(`${lines.slice(0, next).join('\n').replace(/\s+$/, '')}\n`, own, current, date)
    return above === undefined ? undefined : `${above}\n${lines.slice(next).join('\n')}`
  }
  // The whole last entry, not the last line of a longer one.
  const kept = text.replace(/\n+$/, '')
  if (kept.endsWith(quoted) && !/(?:^|\n)  > [^\n]*\n$/.test(kept.slice(0, -quoted.length))) return undefined
  const head = `- ${date}${current ? `, title was "${current}"` : ''}:`
  let add = ''
  if (at < 0) {
    add += (text !== '' && !text.endsWith('\n\n') ? (text.endsWith('\n') ? '\n' : '\n\n') : '') + `${CORRECTIONS_HEADING}\n\n`
  } else if (!text.endsWith('\n')) {
    add += '\n'
  }
  return `${text}${add}${head}\n${quoted}\n`
}
