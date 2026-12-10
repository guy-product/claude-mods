// The part of a title rules file that goes to the title model. Pure, no imports, so a plain node run
// can check it against a real rules file.

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/

/** Where the section headed at `at` ends: the next heading of its level or higher, else the end. */
const sectionEnd = (lines: string[], at: number): number => {
  const level = HEADING.exec(lines[at]!)![1]!.length
  const rest = lines.slice(at + 1).findIndex(l => {
    const m = HEADING.exec(l)
    return m !== null && m[1]!.length <= level
  })
  return rest < 0 ? lines.length : at + 1 + rest
}

const headed = (lines: string[], name: string): number =>
  lines.findIndex(l => HEADING.exec(l)?.[2]?.toLowerCase() === name)

/**
 * The part of a title rules file the model reads: the section headed "Session title rules" (to the
 * next heading of its level or higher), else the whole file; front matter dropped. A "Session
 * title corrections" section outside the rules section (auto-title appends it at the end of the
 * file) is read too. Under an "Examples" heading only the last `kept` bullet lines stay
 * (undefined: all), since new examples are added at the bottom.
 */
export const titleRules = (text: string, kept?: number): string => {
  let lines = text.replace(/^﻿/, '').replace(/\r\n/g, '\n').split('\n')
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---')
    if (end > 0) lines = lines.slice(end + 1)
  }
  let corrections: string[] = []
  const start = headed(lines, 'session title rules')
  if (start >= 0) {
    const all = lines
    const end = sectionEnd(all, start)
    lines = all.slice(start, end)
    const at = headed(all, 'session title corrections')
    if (at >= 0 && (at < start || at >= end)) corrections = all.slice(at, sectionEnd(all, at))
  }
  if (kept !== undefined) {
    const at = lines.findIndex(l => /^examples\b/i.test(HEADING.exec(l)?.[2] ?? ''))
    if (at >= 0) {
      const end = sectionEnd(lines, at)
      const body = lines.slice(at + 1, end)
      const bullets = body.map((l, i) => (/^\s*[-*]\s/.test(l) ? i : -1)).filter(i => i >= 0)
      const drop = new Set(bullets.slice(0, Math.max(0, bullets.length - kept)))
      lines = [...lines.slice(0, at + 1), ...body.filter((_, i) => !drop.has(i)), ...lines.slice(end)]
    }
  }
  const out = lines.join('\n').trim()
  return corrections.length ? `${out}\n\n${corrections.join('\n').trim()}` : out
}
