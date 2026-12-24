import { atom, read, update } from 'claude-code'
import type { EngineInterface, PluginOptions, Register } from 'claude-code'

import type { AutoTitlePending } from '../types'
import { isMachinePrompt, LEAD_REMINDERS } from './shared/prompt'
import { titleFeedback, withCorrection } from './title-feedback'
import { titleRules } from './title-rules'
import { DEFAULT_RULES_FILE, SEED_RULES } from './title-seed'

// plugin.json userConfig (all optional):
//   model                the model that writes titles (default DEFAULT_MODEL)
//   learnFromComments    a prompt that comments on the title is saved to the rules file (default on)
//   rulesFile            the title rules file: absolute, `~/...`, or relative to home
//                        (default DEFAULT_RULES_FILE under home; the seed rules until it exists)
//   examplesKept         how many example lines of the rules go to the model, newest kept (0: all)
//
// The only title API the engine has is the `sessionTitle` field of a
// UserPromptSubmit (or SessionStart) result, read when that hook returns. So
// the turn is never held for the model:
//   1. first real prompt of an untitled session: title it at once with the
//      prompt's first three words, and start the model on a timer, off the turn;
//   2. the model's title is kept in $.state;
//   3. the next prompt, if the session still carries the last title we set
//      (nobody renamed it), swaps it for the model's title;
//   4. every 5 real prompts, the model is asked again, off the turn, on the last 5
//      prompts and the current title; the next prompt applies its answer if it
//      differs.
//   5. a title we did not set (a rename by the user or by Claude, or a session that
//      already had a title) is never changed again, unless the whole title is a harness
//      name ("Subagent Handback").
//   6. a model answer made of harness words ("Subagent Handback") is dropped.
//   7. a prompt that comments on the title ("the title should be X", "bad title", "keep the
//      title") is appended verbatim, with the date, to the rules file. "Should be X" sets X now
//      and keeps it; "keep" keeps the current title; any other comment asks the model again. Such a
//      prompt does not count toward the 5.

export const DEFAULT_MODEL = 'claude-haiku-5-5'
const TIMEOUT_MS = 15_000
const MAX_TITLE = 60
const EVERY = 5
const KEPT_CHARS = 1000
const STALE_MS = 60_000
// Rules plus a long tail of corrections: keep the rules at the top and the newest corrections.
const RULES_CAP = 12_000

const pending = atom({ plugin: 'auto-title', key: 'pending' } as const, null)

/** Prompt sources that a person wrote; the rest are machine-made turns. */
const REAL_SOURCES = new Set([undefined, 'user', 'sdk'])

export type Options = { model: string; learnFromComments: boolean; rulesFile: string; examplesKept: number }

/** The plugin's userConfig values, with bad or missing ones set to defaults. */
export const readOptions = (o: PluginOptions | undefined): Options => {
  const model = typeof o?.model === 'string' ? o.model.trim() : ''
  const learn = o?.learnFromComments
  const file = typeof o?.rulesFile === 'string' ? o.rulesFile.trim().replace(/\\/g, '/') : ''
  const kept = Math.floor(Number(o?.examplesKept ?? 0))
  return {
    model: model === '' ? DEFAULT_MODEL : model,
    learnFromComments: !(learn === false || (typeof learn === 'string' && /^(false|0|no|off)$/i.test(learn.trim()))),
    rulesFile: file === '' ? `~/${DEFAULT_RULES_FILE}` : file,
    examplesKept: Number.isFinite(kept) && kept > 0 ? kept : 0,
  }
}

export const firstWords = (prompt: string): string =>
  prompt.split(/\s+/).filter(Boolean).slice(0, 3).join(' ')

const isMachineLine = (line: string): boolean => {
  const t = line.trimStart()
  return t !== '' && isMachinePrompt(t)
}

/**
 * The user's own words in a prompt. Leading `<system-reminder>` blocks are dropped,
 * then everything from the first line that starts with a machine marker, so an
 * appended hand-back or reminder is cut and the text before it kept. A prompt
 * that opens with any other machine marker gives ''. A marker mid-line is the user's
 * text and stays.
 */
export const ownWords = (prompt: string): string => {
  const lines = prompt.trim().replace(LEAD_REMINDERS, '').split('\n')
  const cut = lines.findIndex(isMachineLine)
  return (cut === -1 ? lines : lines.slice(0, cut)).join('\n').trim()
}

// `/review`, `/plugin:skill` or a folder's `/apps/web:deploy`; `/Users/me/a.ts fails` is a path.
const SLASH_COMMAND = /^\/(?:[^\s/]*|[\w-]+(?:\/[\w-]+)*:[\w:-]+)(?:\s|$)/

/** True for a prompt that never names a session: machine-made, empty, or a slash command. */
export const isSkipped = (prompt: string): boolean => {
  const own = ownWords(prompt)
  return own === '' || SLASH_COMMAND.test(own)
}

/**
 * Harness and tool words that never make a title. A model answer holding one of these phrases, or
 * made only of harness words, is rejected. A hand title is judged by `isHarnessName` instead.
 */
const HARNESS_PHRASES = [
  'subagent handback', 'subagent hand back', 'handback', 'task notification', 'tool result', 'tool use', 'tool call',
  'agent message', 'system reminder', 'system notification', 'local command', 'command message',
]
const HARNESS_WORDS = new Set([
  'subagent', 'subagents', 'agent', 'agents', 'hand', 'back', 'handback', 'handbacks', 'task', 'tasks',
  'notification', 'notifications', 'tool', 'tools', 'result', 'results', 'message', 'messages',
  'system', 'reminder', 'reminders', 'report', 'final', 'session', 'sent',
])

export const isHarnessTitle = (title: string): boolean => {
  const words = title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean)
  if (words.length === 0) return true
  const spaced = ` ${words.join(' ')} `
  // A phrase as spaced words, or run together as one word ("TaskNotification").
  if (HARNESS_PHRASES.some(p => spaced.includes(` ${p} `) || words.includes(p.replaceAll(' ', '')))) return true
  return words.every(w => HARNESS_WORDS.has(w))
}

/**
 * A hand title that is only a harness name ("Subagent Handback", "TaskNotification"), so it may be
 * replaced. The phrase must be the whole title: "Tool Call Parser" and "Final Report" name a subject.
 */
export const isHarnessName = (title: string): boolean => {
  const name = title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  return HARNESS_PHRASES.some(p => name === p || name === p.replaceAll(' ', ''))
}

/** The model's reply as a title: first line, no quotes, 60 chars. */
export const cleanTitle = (text: string): string =>
  (text.trim().split('\n')[0] ?? '').replaceAll('"', '').slice(0, MAX_TITLE).trim()

const isWindows = async ($: EngineInterface): Promise<boolean> => {
  try {
    return (await $.session.info())?.platform === 'windows'
  } catch {
    return (await $.env.get('OS')) === 'Windows_NT'
  }
}

/** A folder path with forward slashes and no trailing slash; on Windows `/c/...` reads as `C:/...`. */
const folder = (p: string, win: boolean): string => {
  const v = p.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  return win ? v.replace(/^\/([A-Za-z])(?=\/|$)/, (_m, d: string) => `${d.toUpperCase()}:`) : v
}

/** The home folder, forward slashes; on Windows a Git Bash `/c/...` HOME reads as `C:/...`. */
const homeOf = async ($: EngineInterface): Promise<string> => {
  const win = await isWindows($)
  const profile = (await $.env.get('USERPROFILE')) || ''
  const posix = (await $.env.get('HOME')) || ''
  return folder(win ? profile || posix : posix || profile, win)
}

/** A date as YYYY-MM-DD in the local time zone, not UTC. */
export const localDate = (ms: number): string => {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * The rules file from the `rulesFile` option: absolute as is, `~/...` and relative paths under
 * home. The default file sits under CLAUDE_CONFIG_DIR when that is set, else under ~/.claude.
 * Its text is the seed rules until it exists. Undefined: no home to put it in.
 */
const rulesPath = async ($: EngineInterface, file: string): Promise<string | undefined> => {
  if (/^([A-Za-z]:)?\//.test(file)) return file
  try {
    if (file === `~/${DEFAULT_RULES_FILE}`) {
      const configDir = folder((await $.env.get('CLAUDE_CONFIG_DIR')) || '', await isWindows($))
      if (configDir !== '') return `${configDir}/${DEFAULT_RULES_FILE.replace(/^\.claude\//, '')}`
    }
    const home = await homeOf($)
    return home === '' ? undefined : `${home}/${file.replace(/^~(\/|$)/, '').replace(/^\.\//, '')}`
  } catch {
    return undefined
  }
}

/** The text of the rules file; the seed rules when it is missing or unreadable. */
const rulesText = async ($: EngineInterface, path: string | undefined): Promise<string> => {
  if (path === undefined) return SEED_RULES
  try {
    return String(await $.fs.read(path))
  } catch {
    return SEED_RULES
  }
}

/** The rules text the model reads, cut by `titleRules` and RULES_CAP. */
const readRules = async ($: EngineInterface, opts: Options): Promise<string> => {
  const text = await rulesText($, await rulesPath($, opts.rulesFile))
  const rules = titleRules(text, opts.examplesKept > 0 ? opts.examplesKept : undefined)
  if (rules.length <= RULES_CAP) return rules
  const half = RULES_CAP / 2
  return `${rules.slice(0, half)}\n[...]\n${rules.slice(-half)}`
}

/** Appends a title comment to the rules file. True when written, false for a repeat. Never throws. */
const saveCorrection = async ($: EngineInterface, opts: Options, own: string, current: string): Promise<boolean> => {
  try {
    const path = await rulesPath($, opts.rulesFile)
    if (path === undefined) return false
    let text: string
    try {
      text = String(await $.fs.read(path))
    } catch {
      // A file that is there but cannot be read now stays as it is: writing would drop its rules.
      if (await $.fs.exists(path)) return false
      text = SEED_RULES
    }
    const date = localDate(await $.clock.now())
    const next = withCorrection(text, own, current, date)
    if (next === undefined) return false
    await $.fs.write(path, next)
    return true
  } catch {
    return false
  }
}

const TAIL = ' Follow these rules, examples and corrections exactly. Output only the title, no quotes or punctuation.'

const firstAsk = (prompt: string): string =>
  `Write a title for a work session that starts with the message below.${TAIL}

{RULES}

Message:
${prompt.slice(0, 2000)}`

const NO_HARNESS = ' Never use harness or tool words such as subagent handback, task notification, tool result or agent message,'
  + ' even if they appear in the messages: name the subject the messages are about.'

const retitleAsk = (current: string, recent: string[]): string =>
  `A work session is titled "${current}". Below are its last ${recent.length} messages.`
  + ` Keep the current title if it still names the overall work of the session.`
  + ` Write a new title only when the overall work changed, for example from research to a prototype.`
  + ` A new question inside the same work keeps the title.`
  + NO_HARNESS
  + `${TAIL}

{RULES}

Messages:
${recent.map((m, i) => `${i + 1}. ${m}`).join('\n')}`

/**
 * A fresh title from the recent prompts only: for a hand title that is a harness name, since that
 * title says nothing, and after a comment that judged the title `avoid`.
 */
const contextAsk = (recent: string[], avoid?: string): string =>
  `Write a title for a work session from its last ${recent.length} messages below: the overall work they are about.`
  + (avoid ? ` The user rejected the title "${avoid}"; write a different one.` : '')
  + NO_HARNESS
  + `${TAIL}

{RULES}

Messages:
${recent.map((m, i) => `${i + 1}. ${m}`).join('\n')}`

const askModel = async ($: EngineInterface, opts: Options, ask: string): Promise<string | undefined> => {
  const rules = await readRules($, opts)
  const r = await $.model.complete({
    model: opts.model,
    timeoutMs: TIMEOUT_MS,
    maxTokens: 30,
    prompt: ask.replace('{RULES}', () => rules),
  })
  if (!r.isAnswered) return undefined
  const title = cleanTitle(r.text)
  if (title === '') return undefined
  return isHarnessTitle(title) ? undefined : title
}

/** Ask the model off the turn; its answer (or `base` on failure) waits in $.state for the next prompt. */
const startAsk = ($: EngineInterface, opts: Options, sessionId: string, round: number, base: string, ask: string): void => {
  $.clock.after(0, () => {
    void (async () => {
      let title = base
      try {
        title = (await askModel($, opts, ask)) ?? base
      } catch {
        // a refused request: keep the title we have
      }
      // A rename since the ask started a new round: this answer is stale.
      await update($, pending, p => (p?.sessionId === sessionId && (p.round ?? 0) === round ? { ...p, title, asking: false } : p))
    })()
  })
}

export const register: Register = (on, options) => {
  const opts = readOptions(options)
  on('classic.UserPromptSubmit', async ($, e, next) => {
    const res = await next(e)
    if (res.block !== undefined || res.sessionTitle !== undefined || e.agent_id !== undefined) return res

    const current = (e.session_title ?? '').trim()
    const held = await read($, pending)
    const mine: AutoTitlePending | null = held?.sessionId === e.session_id ? held : null
    const real = REAL_SOURCES.has(e.source) && !isSkipped(e.prompt)
    const own = ownWords(e.prompt)

    // A comment on the title: save it to the rules file and act on it. It is not a prompt about
    // the work, so it does not count toward the 5.
    const fb = real && opts.learnFromComments ? titleFeedback(own) : undefined
    if (fb !== undefined) {
      await saveCorrection($, opts, own, current)
      const base: AutoTitlePending = mine ?? { sessionId: e.session_id, fallback: current, count: 0, recent: [] }
      // A new round drops any model answer asked before the comment.
      const round = (base.round ?? 0) + 1
      let state: AutoTitlePending = { ...base, title: undefined, asking: false, round }
      let out = res
      if (fb.kind === 'name') {
        const title = fb.title.slice(0, MAX_TITLE).trim()
        if (title !== current) out = { ...res, sessionTitle: title }
        state = { ...state, fallback: title, hand: true }
      } else if (fb.kind === 'keep') {
        state = { ...state, fallback: current || base.fallback, hand: true }
      } else {
        const fallback = current || base.fallback
        const recent = state.recent?.length ? state.recent : [own.slice(0, KEPT_CHARS)]
        state = { ...state, fallback, hand: false, asking: true, askedAt: await $.clock.now() }
        startAsk($, opts, state.sessionId, round, fallback, contextAsk(recent, current || undefined))
      }
      const next2 = state
      await update($, pending, () => next2)
      return out
    }

    // Later prompt: apply the model's title, and every 5 real prompts ask again.
    // A title we did not set was set by hand: keep it for good, unless it is a harness name.
    if (mine !== null && current !== '') {
      let state: AutoTitlePending = mine
      let out = res
      if (current !== mine.fallback) {
        state = { ...state, fallback: current, title: undefined, asking: false, hand: true, round: (mine.round ?? 0) + 1 }
      } else if (mine.title !== undefined) {
        if (mine.title !== current) out = { ...res, sessionTitle: mine.title }
        state = { ...state, fallback: mine.title, title: undefined, hand: false }
      }
      if (real) {
        const count = (state.count ?? 1) + 1
        const recent = [...(state.recent ?? []), own.slice(0, KEPT_CHARS)].slice(-EVERY)
        state = { ...state, count, recent }
        // A reload or restart drops the timer that clears `asking`; without
        // this, one lost ask froze the title for the rest of the session.
        const now = await $.clock.now()
        const alive = state.asking === true && now - (state.askedAt ?? 0) < STALE_MS
        // A title set by hand stays for good unless it is a harness name.
        const locked = state.hand === true && !isHarnessName(state.fallback)
        if (count % EVERY === 0 && !alive && !locked) {
          state = { ...state, asking: true, askedAt: now }
          const ask = isHarnessTitle(state.fallback) ? contextAsk(recent) : retitleAsk(state.fallback, recent)
          startAsk($, opts, mine.sessionId, state.round ?? 0, state.fallback, ask)
        }
      }
      const saved = state
      await update($, pending, () => saved)
      return out
    }

    if (!real) return res

    // First real prompt of a session titled by hand: keep the title for good
    // (rule 5); the count runs only so a harness-name title is replaced at
    // the 5-prompt mark.
    if (current !== '') {
      const sessionId = e.session_id
      await update($, pending, () => ({
        sessionId, fallback: current, hand: true, count: 1, recent: [own.slice(0, KEPT_CHARS)],
      }))
      return res
    }

    // First real prompt of an untitled session.

    const fallback = firstWords(own)
    const sessionId = e.session_id
    await update($, pending, () => ({
      sessionId, fallback, asking: true, count: 1, recent: [own.slice(0, KEPT_CHARS)],
    }))
    startAsk($, opts, sessionId, 0, fallback, firstAsk(own))

    return { ...res, sessionTitle: fallback }
  }).catch(($, e, next) => next(e))
}
