import type { ModelCompleteResult, On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { DEFAULT_MODEL, isHarnessName, isHarnessTitle, localDate, readOptions } from '../hooks/register'
import { titleFeedback, withCorrection } from '../hooks/title-feedback'
import { titleRules } from '../hooks/title-rules'

// A made-up home; the rules file is the default one under it.
const HOME = '/Users/me'
const RULES_PATH = `${HOME}/.claude/auto-title/titles.md`
const RULES = '# Session title rules\n- Two or three words.'
const USAGE = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
// The Windows test engine hands fs handlers native paths (a drive letter and backslashes).
const norm = (p: string) => p.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '')

type World = {
  asks: { model: string; prompt: string }[]
  reads: string[]
  clock: ReturnType<typeof mock.clock>
  files: Record<string, string>
}

// The engine beneath the plugin: a home holding the rules file (none when `rules` is null), a
// classic UserPromptSubmit with no settings hook beneath, and the model answering `reply`
// (or failing), or `reply(n)` for the nth ask. `reads` lists every file read.
const world = (
  on: On,
  reply: ModelCompleteResult | ((n: number) => ModelCompleteResult),
  opts: { rules?: string | null; path?: string; env?: Record<string, string>; now?: number } = {},
): World => {
  const files: Record<string, string> = opts.rules === null ? {} : { [opts.path ?? RULES_PATH]: opts.rules ?? RULES }
  const w: World = { asks: [], reads: [], clock: opts.now === undefined ? mock.clock(on) : mock.clock(on, { now: opts.now }), files }
  mock.env(on, { HOME, ...opts.env })
  on('fs.exists', (_, e) => ({ value: norm(e.path) in files }))
  on('fs.write', (_, e) => {
    files[norm(e.path)] = e.text
    return { value: undefined }
  })
  on('fs.read', (_, e) => {
    const p = norm(e.path)
    w.reads.push(p)
    if (!(p in files)) throw new Error('ENOENT')
    return { value: files[p]! }
  })
  on('model.complete', (_, e) => {
    w.asks.push({ model: e.model, prompt: e.prompt })
    return { value: typeof reply === 'function' ? reply(w.asks.length - 1) : reply }
  })
  on('classic.UserPromptSubmit', () => ({}))
  return w
}

const answered = (text: string): ModelCompleteResult => ({ isAnswered: true, text, usage: USAGE })

test('first prompt titles at once with the first words, then the next prompt gets the model\'s title', async ($, on) => {
  const w = world(on, answered('"Pricing Review"\nextra line'))

  const first = await $.classic.UserPromptSubmit({ prompt: 'prep the pricing review tomorrow', source: 'user' })
  expect(first.sessionTitle).toBe('prep the pricing')
  expect(w.asks).toEqual([]) // the turn did not wait for the model

  await w.clock.settle()
  expect(w.asks.length).toBe(1)
  expect(w.asks[0]?.model).toBe('claude-haiku-5-5')
  expect(w.asks[0]?.prompt).toContain(RULES)
  expect(w.asks[0]?.prompt).toContain('prep the pricing review tomorrow')
  expect(w.reads).toEqual([RULES_PATH])

  const second = await $.classic.UserPromptSubmit({ prompt: 'and the deck', source: 'user', session_title: 'prep the pricing' })
  expect(second.sessionTitle).toBe('Pricing Review')

  // Done: a third prompt changes nothing.
  const third = await $.classic.UserPromptSubmit({ prompt: 'more', source: 'user', session_title: 'Pricing Review' })
  expect(third.sessionTitle).toBeUndefined()
})

test('a slash command is skipped', async ($, on) => {
  const w = world(on, answered('Nope'))
  expect((await $.classic.UserPromptSubmit({ prompt: '/compact', source: 'user' })).sessionTitle).toBeUndefined()
  expect((await $.classic.UserPromptSubmit({ prompt: '  /model', source: 'user' })).sessionTitle).toBeUndefined()
  await w.clock.settle()
  expect(w.asks).toEqual([])
})

test('a session that already has a title is left alone', async ($, on) => {
  const w = world(on, answered('Nope'))
  const res = await $.classic.UserPromptSubmit({ prompt: 'pull no-show numbers', source: 'user', session_title: 'My Name' })
  expect(res.sessionTitle).toBeUndefined()
  await w.clock.settle()
  expect(w.asks).toEqual([])
})

test('a rename before the next prompt wins over the model\'s title', async ($, on) => {
  const w = world(on, answered('No-show Pull'))
  await $.classic.UserPromptSubmit({ prompt: 'pull last week no-show numbers', source: 'user' })
  await w.clock.settle()
  const res = await $.classic.UserPromptSubmit({ prompt: 'go', source: 'user', session_title: 'Renamed By Hand' })
  expect(res.sessionTitle).toBeUndefined()
})

test('a model failure keeps the first-three-words fallback', async ($, on) => {
  const w = world(on, { isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage: USAGE })
  const first = await $.classic.UserPromptSubmit({ prompt: 'lets work on the sprint 12 deck', source: 'user' })
  expect(first.sessionTitle).toBe('lets work on')
  await w.clock.settle()
  expect(w.asks.length).toBe(1)
  const second = await $.classic.UserPromptSubmit({ prompt: 'next', source: 'user', session_title: 'lets work on' })
  expect(second.sessionTitle).toBeUndefined()
})

test('machine-made turns and subagent prompts are skipped', async ($, on) => {
  const w = world(on, answered('Nope'))
  expect((await $.classic.UserPromptSubmit({ prompt: 'task finished', source: 'system' })).sessionTitle).toBeUndefined()
  expect((await $.classic.UserPromptSubmit({ prompt: 'do a thing', source: 'user', agent_id: 'a1' })).sessionTitle).toBeUndefined()
  await w.clock.settle()
  expect(w.asks).toEqual([])
})

test('a block beneath is passed through untouched', async ($, on) => {
  mock.clock(on)
  on('classic.UserPromptSubmit', () => ({ block: 'no' }))
  const res = await $.classic.UserPromptSubmit({ prompt: 'hello there friend', source: 'user' })
  expect(res).toEqual({ block: 'no' })
})


// the model answering each reply in turn, the last one repeating.
const replies = (on: On, texts: string[]): World =>
  world(on, n => answered(texts[Math.min(n, texts.length - 1)] ?? ''))

test('every 5 real prompts the model is asked again and the next prompt takes its new title', async ($, on) => {
  const w = replies(on, ['Pricing Review', 'Sprint 12 Deck'])
  await $.classic.UserPromptSubmit({ prompt: 'prep the pricing review tomorrow', source: 'user' })
  await w.clock.settle()
  expect((await $.classic.UserPromptSubmit({ prompt: 'two', source: 'user', session_title: 'prep the pricing' })).sessionTitle).toBe('Pricing Review')

  // Machine turns and slash commands do not count toward the 5.
  await $.classic.UserPromptSubmit({ prompt: 'task finished', source: 'system', session_title: 'Pricing Review' })
  await $.classic.UserPromptSubmit({ prompt: '/save', source: 'user', session_title: 'Pricing Review' })
  for (const p of ['three', 'four']) {
    expect((await $.classic.UserPromptSubmit({ prompt: p, source: 'user', session_title: 'Pricing Review' })).sessionTitle).toBeUndefined()
  }
  await w.clock.settle()
  expect(w.asks.length).toBe(1)

  const fifth = await $.classic.UserPromptSubmit({ prompt: 'now the sprint 12 deck', source: 'user', session_title: 'Pricing Review' })
  expect(fifth.sessionTitle).toBeUndefined() // the turn did not wait for the model
  await w.clock.settle()
  expect(w.asks.length).toBe(2)
  expect(w.asks[1]?.prompt).toContain('"Pricing Review"')
  expect(w.asks[1]?.prompt).toContain(RULES)
  expect(w.asks[1]?.prompt).toContain('5. now the sprint 12 deck')
  expect(w.asks[1]?.prompt).toContain('1. prep the pricing review tomorrow')
  expect(w.asks[1]?.prompt).not.toContain('task finished')

  const sixth = await $.classic.UserPromptSubmit({ prompt: 'six', source: 'user', session_title: 'Pricing Review' })
  expect(sixth.sessionTitle).toBe('Sprint 12 Deck')
  const seventh = await $.classic.UserPromptSubmit({ prompt: 'seven', source: 'user', session_title: 'Sprint 12 Deck' })
  expect(seventh.sessionTitle).toBeUndefined()

  // The next round, prompts 6 to 10, asks again on those five.
  for (const p of ['eight', 'nine', 'ten']) await $.classic.UserPromptSubmit({ prompt: p, source: 'user', session_title: 'Sprint 12 Deck' })
  await w.clock.settle()
  expect(w.asks.length).toBe(3)
  expect(w.asks[2]?.prompt).toContain('1. six')
  expect(w.asks[2]?.prompt).toContain('5. ten')
})

test('a retitle that returns the same title changes nothing', async ($, on) => {
  const w = replies(on, ['No-show Pull'])
  await $.classic.UserPromptSubmit({ prompt: 'pull last week no-show numbers', source: 'user' })
  await w.clock.settle()
  expect((await $.classic.UserPromptSubmit({ prompt: 'two', source: 'user', session_title: 'pull last week' })).sessionTitle).toBe('No-show Pull')
  for (const p of ['three', 'four', 'five']) await $.classic.UserPromptSubmit({ prompt: p, source: 'user', session_title: 'No-show Pull' })
  await w.clock.settle()
  expect(w.asks.length).toBe(2)
  const sixth = await $.classic.UserPromptSubmit({ prompt: 'six', source: 'user', session_title: 'No-show Pull' })
  expect(sixth.sessionTitle).toBeUndefined()
})

test('a manual rename is kept until the next 5-prompt mark, then replaced from context', async ($, on) => {
  const w = replies(on, ['No-show Pull', 'No-show Deck'])
  await $.classic.UserPromptSubmit({ prompt: 'pull last week no-show numbers', source: 'user' })
  await w.clock.settle()
  await $.classic.UserPromptSubmit({ prompt: 'two', source: 'user', session_title: 'pull last week' })
  // The user renames the session; the hand title stays until the mark.
  for (const p of ['three', 'four']) {
    expect((await $.classic.UserPromptSubmit({ prompt: p, source: 'user', session_title: 'Subagent Handback' })).sessionTitle).toBeUndefined()
  }
  await w.clock.settle()
  expect(w.asks.length).toBe(1)
  expect((await $.classic.UserPromptSubmit({ prompt: 'put the no-show numbers in the deck', source: 'user', session_title: 'Subagent Handback' })).sessionTitle).toBeUndefined()
  await w.clock.settle()
  expect(w.asks.length).toBe(2)
  // A fresh ask from the prompts, not anchored on the hand title.
  expect(w.asks[1]?.prompt).not.toContain('Subagent Handback')
  expect(w.asks[1]?.prompt).toContain('5. put the no-show numbers in the deck')
  expect(w.asks[1]?.prompt).toContain(RULES)
  expect((await $.classic.UserPromptSubmit({ prompt: 'six', source: 'user', session_title: 'Subagent Handback' })).sessionTitle).toBe('No-show Deck')
})

test('a rename while a retitle is running wins over its answer, and stays for good', async ($, on) => {
  const w = replies(on, ['No-show Pull', 'Other Title', 'No-show Deck'])
  await $.classic.UserPromptSubmit({ prompt: 'pull last week no-show numbers', source: 'user' })
  await w.clock.settle()
  await $.classic.UserPromptSubmit({ prompt: 'two', source: 'user', session_title: 'pull last week' })
  for (const p of ['three', 'four']) await $.classic.UserPromptSubmit({ prompt: p, source: 'user', session_title: 'No-show Pull' })
  // The fifth prompt starts the ask; the user renames before it lands.
  await $.classic.UserPromptSubmit({ prompt: 'five', source: 'user', session_title: 'No-show Pull' })
  const res = await $.classic.UserPromptSubmit({ prompt: 'six', source: 'user', session_title: 'Renamed By Hand' })
  expect(res.sessionTitle).toBeUndefined()
  await w.clock.settle()
  expect(w.asks.length).toBe(2)
  // The stale answer ('Other Title') never lands.
  for (const p of ['seven', 'eight', 'nine']) {
    expect((await $.classic.UserPromptSubmit({ prompt: p, source: 'user', session_title: 'Renamed By Hand' })).sessionTitle).toBeUndefined()
  }
  for (const p of ['ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen']) {
    expect((await $.classic.UserPromptSubmit({ prompt: p, source: 'user', session_title: 'Renamed By Hand' })).sessionTitle).toBeUndefined()
    await w.clock.settle()
  }
  expect(w.asks.length).toBe(2)
})

test('a session titled by hand before its first prompt keeps that title for good', async ($, on) => {
  const w = replies(on, ['GTM Ticket'])
  const titles: (string | undefined)[] = []
  const send = async (prompt: string, session_title: string) => {
    titles.push((await $.classic.UserPromptSubmit({ prompt, source: 'user', session_title })).sessionTitle)
    await w.clock.settle()
  }
  await send('plan the billing research', 'Billing Research')
  for (const p of ['two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven']) await send(p, 'Billing Research')
  // A title set by hand never changes.
  expect(w.asks.length).toBe(0)
  expect(titles.every(t => t === undefined)).toBe(true)
})

test('subagent, hand-back and notification turns do not count toward a harness hand title\'s mark', async ($, on) => {
  const w = replies(on, ['GTM Ticket'])
  await $.classic.UserPromptSubmit({ prompt: 'plan the GTM ticket', source: 'user', session_title: 'Agent Message' })
  for (let i = 0; i < 4; i++) {
    await $.classic.UserPromptSubmit({ prompt: 'do a thing', source: 'user', agent_id: 'a1', session_title: 'Agent Message' })
    await $.classic.UserPromptSubmit({ prompt: 'task finished', source: 'system', session_title: 'Agent Message' })
    await $.classic.UserPromptSubmit({ prompt: HANDBACK, source: 'user', session_title: 'Agent Message' })
    await $.classic.UserPromptSubmit({ prompt: '<task-notification>\n<status>completed</status>\n</task-notification>', source: 'user', session_title: 'Agent Message' })
  }
  await w.clock.settle()
  expect(w.asks).toEqual([])
  for (const p of ['two', 'three', 'four', 'five']) await $.classic.UserPromptSubmit({ prompt: p, source: 'user', session_title: 'Agent Message' })
  await w.clock.settle()
  expect(w.asks.length).toBe(1)
  expect(w.asks[0]?.prompt).not.toContain('Subagent')
  expect(w.asks[0]?.prompt).not.toContain('task-notification')
})

test('a the model title made of harness words is rejected and the title kept', async ($, on) => {
  const w = replies(on, ['Subagent Handback', 'Task Notification'])
  const first = await $.classic.UserPromptSubmit({ prompt: 'plan the GTM ticket', source: 'user' })
  expect(first.sessionTitle).toBe('plan the GTM')
  await w.clock.settle()
  expect((await $.classic.UserPromptSubmit({ prompt: 'two', source: 'user', session_title: 'plan the GTM' })).sessionTitle).toBeUndefined()
  for (const p of ['three', 'four', 'five']) await $.classic.UserPromptSubmit({ prompt: p, source: 'user', session_title: 'plan the GTM' })
  await w.clock.settle()
  expect(w.asks.length).toBe(2)
  expect(w.asks[1]?.prompt).toContain('Never use harness or tool words')
  expect((await $.classic.UserPromptSubmit({ prompt: 'six', source: 'user', session_title: 'plan the GTM' })).sessionTitle).toBeUndefined()
})

for (const title of ['Tool Call Parser', 'Slack Task Notification Fix', 'Handback Review', 'Final Report', 'Agent Tools'])
  test(`a hand title with harness words in it is never replaced: ${title}`, async ($, on) => {
    const w = replies(on, ['Model Title'])
    for (const p of ['one', 'two', 'three', 'four', 'five', 'six', 'seven']) {
      expect((await $.classic.UserPromptSubmit({ prompt: p, source: 'user', session_title: title })).sessionTitle).toBeUndefined()
      await w.clock.settle()
    }
    expect(w.asks.length).toBe(0)
  })

test('a title the user names in a prompt is kept with harness words in it', async ($, on) => {
  const w = replies(on, ['Model Title'])
  expect((await $.classic.UserPromptSubmit({ prompt: 'the title should be "Tool Call Parser"', source: 'user', session_title: 'Old Name' })).sessionTitle).toBe('Tool Call Parser')
  for (const p of ['one', 'two', 'three', 'four', 'five', 'six']) {
    expect((await $.classic.UserPromptSubmit({ prompt: p, source: 'user', session_title: 'Tool Call Parser' })).sessionTitle).toBeUndefined()
    await w.clock.settle()
  }
  expect(w.asks.length).toBe(0)
})

test('only a whole harness name counts as one for a hand title', () => {
  for (const bad of ['Subagent Handback', 'subagent hand-back', 'Task Notification', 'TaskNotification', 'Tool Result', 'Agent Message']) expect(isHarnessName(bad)).toBe(true)
  for (const good of ['Tool Call Parser', 'Final Report', 'System Messages', 'Billing Report', '\u{1F680}']) expect(isHarnessName(good)).toBe(false)
  // Model answers keep the wide list.
  for (const t of ['Tool Call Parser', 'Final Report']) expect(isHarnessTitle(t)).toBe(true)
})

test('harness-word titles are spotted; subject titles pass', () => {
  for (const bad of ['Subagent Handback', 'subagent hand-back', 'Handback Review', 'Task Notification', 'TaskNotification', 'Tool Result', 'Agent Message', 'Agent Messages', 'System Reminder', 'Subagent Report', '']) {
    expect(isHarnessTitle(bad)).toBe(true)
  }
  for (const good of ['Pricing Review', 'Sprint 12 Deck', 'Agents Pane', 'Subagent Colors', 'Slack Notifications', 'Auto Title', 'No-show Pull']) {
    expect(isHarnessTitle(good)).toBe(false)
  }
})

// Machine-made shapes as they reach UserPromptSubmit, as they arrive in a session
// (ids below are placeholders). The source may be missing or 'user' while that field rolls out.
const HANDBACK = '<agent-message from="a1b2c3d4e5f6a7b8c">\n[Subagent hand-back] The text below is the final report of a subagent.\n  Checked 4 templates; 1 needs a new date field.\n</agent-message>'
const MACHINE: Record<string, string> = {
  'hand-back': HANDBACK,
  'framed hand-back': `Another Claude session sent a message:\n${HANDBACK}\n\nThat "other Claude session" is an agent working inside this same session.`,
  'bare hand-back frame': '[Subagent hand-back] The text below is the final report of a subagent.',
  'task notification': '<task-notification>\n<task-id>a1b2c3d4e5f6a7b8c</task-id>\n<status>completed</status>\n</task-notification>',
  'system notification': '[SYSTEM NOTIFICATION - NOT USER INPUT]\nThis is an automated background-task event, NOT a message from the user.',
  'system reminder': '<system-reminder>\n<tools-used-before-summary>SubagentHandback</tools-used-before-summary>\n</system-reminder>',
  'local-command caveat': '<local-command-caveat>The command below was run directly in Claude Code, not sent to you as a request.</local-command-caveat>',
  'local-command stdout': '<local-command-stdout>Theme set to dark-ansi</local-command-stdout>',
  'command record': '<command-name>/reload-plugins</command-name>\n            <command-message>reload-plugins</command-message>\n            <command-args></command-args>',
  'indented hand-back': `  \n\n  ${HANDBACK}`,
}

for (const [name, prompt] of Object.entries(MACHINE)) {
  for (const source of [undefined, 'user'] as const) {
    test(`a ${name} with source ${source ?? 'missing'} never titles the session`, async ($, on) => {
      const w = world(on, answered('Subagent Handback'))
      expect((await $.classic.UserPromptSubmit({ prompt, source })).sessionTitle).toBeUndefined()
      await w.clock.settle()
      expect(w.asks).toEqual([])
      // The user's first prompt after it still titles the session.
      expect((await $.classic.UserPromptSubmit({ prompt: 'plan the GTM ticket', source: 'user' })).sessionTitle).toBe('plan the GTM')
    })
  }
}

test('machine-made messages do not count toward the 5 or reach the model as recent prompts', async ($, on) => {
  const w = replies(on, ['Pricing Review', 'Sprint 12 Deck'])
  await $.classic.UserPromptSubmit({ prompt: 'prep the pricing review tomorrow', source: 'user' })
  await w.clock.settle()
  await $.classic.UserPromptSubmit({ prompt: 'two', source: 'user', session_title: 'prep the pricing' })
  for (const prompt of Object.values(MACHINE)) {
    await $.classic.UserPromptSubmit({ prompt, source: 'user', session_title: 'Pricing Review' })
  }
  await w.clock.settle()
  expect(w.asks.length).toBe(1)
  for (const p of ['three', 'four', 'five']) await $.classic.UserPromptSubmit({ prompt: p, source: 'user', session_title: 'Pricing Review' })
  await w.clock.settle()
  expect(w.asks.length).toBe(2)
  for (const bad of ['agent-message', 'Subagent', 'task-notification', 'system-reminder', 'SYSTEM NOTIFICATION', 'command-name', 'local-command']) {
    expect(w.asks[1]?.prompt).not.toContain(bad)
  }
})

test('a human prompt that mentions agent-message mid-text is real and kept whole', async ($, on) => {
  const w = world(on, answered('Title Mod Fix'))
  const prompt = 'why did the <agent-message from= text end up in my title, and what is a <task-notification anyway'
  const res = await $.classic.UserPromptSubmit({ prompt, source: 'user' })
  expect(res.sessionTitle).toBe('why did the')
  await w.clock.settle()
  expect(w.asks.length).toBe(1)
  expect(w.asks[0]?.prompt).toContain(prompt)
})

test('a hand-back appended to a human prompt is cut and the user\'s words kept', async ($, on) => {
  const w = world(on, answered('GTM Ticket'))
  const prompt = `open a ticket for my GTM plan\n\nAnother Claude session sent a message:\n${HANDBACK}`
  const res = await $.classic.UserPromptSubmit({ prompt, source: 'user' })
  expect(res.sessionTitle).toBe('open a ticket')
  await w.clock.settle()
  expect(w.asks[0]?.prompt).toContain('open a ticket for my GTM plan')
  expect(w.asks[0]?.prompt).not.toContain('agent-message')
  expect(w.asks[0]?.prompt).not.toContain('Another Claude session')
})

test('a system reminder before or after a human prompt is cut and the user\'s words kept', async ($, on) => {
  const w = world(on, answered('Font Size'))
  const reminder = '<system-reminder>\nThe user named this session "research".\n</system-reminder>'
  const res = await $.classic.UserPromptSubmit({ prompt: `${reminder}\ncan you increase the font size\n${reminder}`, source: 'user' })
  expect(res.sessionTitle).toBe('can you increase')
  await w.clock.settle()
  expect(w.asks[0]?.prompt).toContain('can you increase the font size')
  expect(w.asks[0]?.prompt).not.toContain('system-reminder')
})

test('a lost model ask (timer dropped by a reload) does not freeze the title: the next 5-prompt mark asks again', async ($, on) => {
  const clock = mock.clock(on)
  mock.env(on, { HOME })
  on('fs.read', () => ({ value: RULES }))
  const asks: string[] = []
  on('model.complete', (_, e) => {
    asks.push(e.prompt)
    // The second ask never answers, as when a reload drops its timer.
    if (asks.length === 2) return new Promise<never>(() => {})
    return { value: answered(asks.length === 1 ? 'Title A' : 'Title C') }
  })
  on('classic.UserPromptSubmit', () => ({}))

  await $.classic.UserPromptSubmit({ prompt: 'one two three four', source: 'user' })
  await clock.settle()
  expect((await $.classic.UserPromptSubmit({ prompt: 'p2', source: 'user', session_title: 'one two three' })).sessionTitle).toBe('Title A')
  for (const p of ['p3', 'p4', 'p5']) await $.classic.UserPromptSubmit({ prompt: p, source: 'user', session_title: 'Title A' })
  await clock.settle()
  expect(asks.length).toBe(2)

  await clock.advance(61_000)
  for (const p of ['p6', 'p7', 'p8', 'p9', 'p10']) await $.classic.UserPromptSubmit({ prompt: p, source: 'user', session_title: 'Title A' })
  await clock.settle()
  expect(asks.length).toBe(3)
  expect((await $.classic.UserPromptSubmit({ prompt: 'p11', source: 'user', session_title: 'Title A' })).sessionTitle).toBe('Title C')
})

// ---- the rules file

// A rules file with front matter and other sections around the rules section.
const MERGED = [
  '---',
  'tags:',
  '  - titles',
  '---',
  '',
  '## Notes',
  'a pointer',
  '',
  '## Title rules',
  '',
  '### Session title rules',
  '',
  '#### Rules',
  '- Two or three words.',
  '',
  '#### Examples (prompt → good title)',
  ...Array.from({ length: 25 }, (_, i) => `- "prompt ${i + 1}" → Title ${i + 1}`),
  '',
  '#### Lessons',
  'date | step',
  '',
  '## Other steps',
  '1. a skill step the model never needs',
].join('\n')

test('titleRules: the Session title rules section only, front matter and other sections dropped', () => {
  const r = titleRules(MERGED)
  expect(r.startsWith('### Session title rules')).toBe(true)
  expect(r).toContain('- Two or three words.')
  expect(r).toContain('#### Lessons')
  expect(r).not.toContain('tags:')
  expect(r).not.toContain('a pointer')
  expect(r).not.toContain('skill step')
  expect(r.split('\n').filter(l => l.includes('→ Title'))).toHaveLength(25)
})

test('titleRules: examplesKept keeps the newest (last) example lines', () => {
  const ex = titleRules(MERGED, 20).split('\n').filter(l => l.includes('→ Title'))
  expect(ex).toHaveLength(20)
  expect(ex[0]).toBe('- "prompt 6" → Title 6')
  expect(ex[19]).toBe('- "prompt 25" → Title 25')
})

test('titleRules: a file with no Session title rules heading goes whole, minus front matter', () => {
  expect(titleRules('---\na: 1\n---\n- Two words.\n')).toBe('- Two words.')
  expect(titleRules(RULES)).toBe(RULES)
})

const CUSTOM = '/Users/me/notes/titles.md'

test('the model reads the file the rulesFile option names, cut to examplesKept', { options: { rulesFile: CUSTOM, examplesKept: 20 } }, async ($, on) => {
  const w = world(on, answered('Title Here'), { rules: MERGED, path: CUSTOM })
  await $.classic.UserPromptSubmit({ prompt: 'research the billing page', source: 'user' })
  await w.clock.settle()
  expect(w.reads).toEqual([CUSTOM])
  const prompt = w.asks[0]!.prompt
  expect(prompt).toContain('### Session title rules')
  expect(prompt).not.toContain('- "prompt 5" → Title 5')
  expect(prompt).toContain('- "prompt 25" → Title 25')
  expect(prompt).not.toContain('skill step')
})

test('no rules file yet: the session is still titled, the model gets the seed rules', async ($, on) => {
  const w = world(on, answered('Title Here'), { rules: null })
  const first = await $.classic.UserPromptSubmit({ prompt: 'research the billing page', source: 'user' })
  expect(first.sessionTitle).toBe('research the billing')
  await w.clock.settle()
  expect(w.reads).toEqual([RULES_PATH])
  expect(w.asks[0]!.prompt).toContain('# Session title rules')
  expect(w.asks[0]!.prompt).toContain('Vector DB Research')
  expect((await $.classic.UserPromptSubmit({ prompt: 'next', source: 'user', session_title: 'research the billing' })).sessionTitle).toBe('Title Here')
})

// ---- options and comments on the title

const DEFAULTS = { model: DEFAULT_MODEL, learnFromComments: true, rulesFile: '~/.claude/auto-title/titles.md', examplesKept: 0 }

test('readOptions: unset, blank or bad values fall back to the defaults', () => {
  expect(readOptions(undefined)).toEqual(DEFAULTS)
  expect(readOptions({})).toEqual(DEFAULTS)
  expect(readOptions({ model: '  ', learnFromComments: 'off', rulesFile: ' ', examplesKept: -3 })).toEqual({ ...DEFAULTS, learnFromComments: false })
  expect(readOptions({ model: 'claude-sonnet-x', learnFromComments: false })).toEqual({ ...DEFAULTS, model: 'claude-sonnet-x', learnFromComments: false })
  expect(readOptions({ examplesKept: '12' }).examplesKept).toBe(12)
  expect(readOptions({ examplesKept: 'many' }).examplesKept).toBe(0)
  expect(readOptions({ rulesFile: 'E:\\data\\titles.md' }).rulesFile).toBe('E:/data/titles.md')
  expect(DEFAULT_MODEL).toBe('claude-haiku-5-5')
})

test('default options: comment learning is on and the rules file is under home', async ($, on) => {
  const w = world(on, answered('Title Here'))
  await $.classic.UserPromptSubmit({ prompt: 'research the billing page', source: 'user' })
  await w.clock.settle()
  expect(w.asks.map(a => a.model)).toEqual([DEFAULT_MODEL])
  expect(w.reads).toEqual([RULES_PATH])
  await $.classic.UserPromptSubmit({ prompt: 'bad title', source: 'user', session_title: 'research the billing' })
  expect(w.files[RULES_PATH]).toContain('  > bad title\n')
})

test('a rulesFile under home, as ~/ or relative, is read from there', { options: { rulesFile: '~/notes/my-titles.md' } }, async ($, on) => {
  const path = `${HOME}/notes/my-titles.md`
  const w = world(on, answered('Title Here'), { rules: '# Session title rules\n- Mine.', path })
  await $.classic.UserPromptSubmit({ prompt: 'research the billing page', source: 'user' })
  await w.clock.settle()
  expect(w.reads).toEqual([path])
  expect(w.asks[0]!.prompt).toContain('- Mine.')
})

test('a relative rulesFile is under home', { options: { rulesFile: 'notes/my-titles.md' } }, async ($, on) => {
  const path = `${HOME}/notes/my-titles.md`
  const w = world(on, answered('Title Here'), { rules: '- Mine.', path })
  await $.classic.UserPromptSubmit({ prompt: 'research the billing page', source: 'user' })
  await w.clock.settle()
  expect(w.reads).toEqual([path])
})

test('option model reaches the ask', { options: { model: 'claude-other-1' } }, async ($, on) => {
  const w = world(on, answered('Title Here'))
  await $.classic.UserPromptSubmit({ prompt: 'research the billing page', source: 'user' })
  await w.clock.settle()
  expect(w.asks.map(a => a.model)).toEqual(['claude-other-1'])
})

test('titleFeedback: names, keeps and judgements of the session title; other titles and code are not caught', () => {
  expect(titleFeedback('the title should be Search Revamp')).toEqual({ kind: 'name', title: 'Search Revamp' })
  expect(titleFeedback('rename the session to "Billing Fix" please')).toEqual({ kind: 'name', title: 'Billing Fix' })
  expect(titleFeedback('title should be Search Revamp, not ranking')).toEqual({ kind: 'name', title: 'Search Revamp' })
  expect(titleFeedback('keep the title')).toEqual({ kind: 'keep' })
  expect(titleFeedback('the title keeps changing')).toEqual({ kind: 'keep' })
  expect(titleFeedback('bad title, it should name the search feature')).toEqual({ kind: 'judge' })
  expect(titleFeedback('the title should be shorter')).toEqual({ kind: 'judge' })
  expect(titleFeedback('the title should say the project')).toEqual({ kind: 'judge' })
  expect(titleFeedback('the title is too long')).toEqual({ kind: 'judge' })
  expect(titleFeedback('the page title is wrong')).toBeUndefined()
  expect(titleFeedback('the name is wrong in config.ts')).toBeUndefined()
  expect(titleFeedback('this reply is too long')).toBeUndefined()
  expect(titleFeedback('rename it to fooBar')).toBeUndefined()
})

test('withCorrection: adds the heading once, quotes the comment verbatim, skips a repeat', () => {
  const one = withCorrection('# Session title rules\n- Two words.\n', 'bad title\nreally', 'Old', '2026-12-09')!
  expect(one).toBe('# Session title rules\n- Two words.\n\n## Session title corrections\n\n- 2026-12-09, title was "Old":\n  > bad title\n  > really\n')
  expect(withCorrection(one, 'bad title\nreally', 'Old', '2026-12-10')).toBeUndefined()
  const two = withCorrection(one, 'keep the title', '', '2026-12-10')!
  expect(two).toBe(`${one}- 2026-12-10:\n  > keep the title\n`)
})

test('titleRules: a corrections section after the rules section is read too', () => {
  const text = '## Other\nx\n\n## Session title rules\n- Two words.\n\n## Unrelated\ny\n\n## Session title corrections\n\n- 2026-12-09:\n  > bad title\n'
  expect(titleRules(text)).toBe('## Session title rules\n- Two words.\n\n## Session title corrections\n\n- 2026-12-09:\n  > bad title')
})

test('"the title should be X": X is set now, kept for good, saved to the rules file, not counted toward the 5', async ($, on) => {
  const w = replies(on, ['Ranking Look', 'Other Title'])
  await $.classic.UserPromptSubmit({ prompt: 'look into the search results ranking', source: 'user' })
  await w.clock.settle()
  expect((await $.classic.UserPromptSubmit({ prompt: 'check scores', source: 'user', session_title: 'look into the' })).sessionTitle).toBe('Ranking Look')
  const res = await $.classic.UserPromptSubmit({ prompt: 'the title should be Search Revamp', source: 'user', session_title: 'Ranking Look' })
  expect(res.sessionTitle).toBe('Search Revamp')
  expect(w.files[RULES_PATH]).toMatch(/\n## Session title corrections\n\n- \d{4}-\d\d-\d\d, title was "Ranking Look":\n {2}> the title should be Search Revamp\n$/)
  for (const p of ['p3', 'p4', 'p5']) await $.classic.UserPromptSubmit({ prompt: p, source: 'user', session_title: 'Search Revamp' })
  await w.clock.settle()
  expect(w.asks.length).toBe(1) // the comment did not count: no 5-prompt ask, and the hand title is locked
  expect((await $.classic.UserPromptSubmit({ prompt: 'p6', source: 'user', session_title: 'Search Revamp' })).sessionTitle).toBeUndefined()
})

test('a judged title asks the model again for a different title, with the saved comment in the rules', async ($, on) => {
  const w = replies(on, ['Ranking Look', 'Search Ranking Research'])
  await $.classic.UserPromptSubmit({ prompt: 'look into the search results ranking', source: 'user' })
  await w.clock.settle()
  await $.classic.UserPromptSubmit({ prompt: 'check scores', source: 'user', session_title: 'look into the' })
  const res = await $.classic.UserPromptSubmit({ prompt: 'bad title, it should name the search feature', source: 'user', session_title: 'Ranking Look' })
  expect(res.sessionTitle).toBeUndefined()
  await w.clock.settle()
  expect(w.asks.length).toBe(2)
  expect(w.asks[1]!.prompt).toContain('The user rejected the title "Ranking Look"')
  expect(w.asks[1]!.prompt).toContain('> bad title, it should name the search feature')
  expect((await $.classic.UserPromptSubmit({ prompt: 'go on', source: 'user', session_title: 'Ranking Look' })).sessionTitle).toBe('Search Ranking Research')
})

test('"keep the title" locks a title the mod set: the 5-prompt mark asks nothing', async ($, on) => {
  const w = replies(on, ['Title A', 'Title B'])
  await $.classic.UserPromptSubmit({ prompt: 'one two three four', source: 'user' })
  await w.clock.settle()
  await $.classic.UserPromptSubmit({ prompt: 'p2', source: 'user', session_title: 'one two three' })
  await $.classic.UserPromptSubmit({ prompt: 'keep the title', source: 'user', session_title: 'Title A' })
  for (const p of ['p3', 'p4', 'p5']) await $.classic.UserPromptSubmit({ prompt: p, source: 'user', session_title: 'Title A' })
  await w.clock.settle()
  expect(w.asks.length).toBe(1)
  expect(w.files[RULES_PATH]).toContain('  > keep the title')
})

test('no rules file yet: a comment starts the default rules file from the seed', async ($, on) => {
  const w = world(on, answered('Title Here'), { rules: null })
  await $.classic.UserPromptSubmit({ prompt: 'research the billing page', source: 'user' })
  await w.clock.settle()
  await $.classic.UserPromptSubmit({ prompt: 'the title should be Billing Research', source: 'user', session_title: 'research the billing' })
  expect(w.files[RULES_PATH]).toContain('Vector DB Research')
  expect(w.files[RULES_PATH]).toContain('## Session title corrections\n\n')
  expect(w.files[RULES_PATH]).toContain('  > the title should be Billing Research\n')
})

test('learnFromComments off: a comment on the title is an ordinary prompt and nothing is written', { options: { learnFromComments: false } }, async ($, on) => {
  const w = replies(on, ['Ranking Look'])
  await $.classic.UserPromptSubmit({ prompt: 'look into the search results ranking', source: 'user' })
  await w.clock.settle()
  await $.classic.UserPromptSubmit({ prompt: 'check scores', source: 'user', session_title: 'look into the' })
  const res = await $.classic.UserPromptSubmit({ prompt: 'the title should be Search Revamp', source: 'user', session_title: 'Ranking Look' })
  expect(res.sessionTitle).toBeUndefined()
  expect(w.files[RULES_PATH]).toBe(RULES)
})

test('CLAUDE_CONFIG_DIR set: the default rules file is read and written under it, not ~/.claude', async ($, on) => {
  const cfgRules = '/cfg/claude/auto-title/titles.md'
  const w = world(on, answered('Title Here'), { rules: null, env: { CLAUDE_CONFIG_DIR: '/cfg/claude/' } })
  await $.classic.UserPromptSubmit({ prompt: 'research the billing page', source: 'user' })
  await w.clock.settle()
  expect(w.reads).toContain(cfgRules)
  await $.classic.UserPromptSubmit({ prompt: 'the title should be Billing Research', source: 'user', session_title: 'research the billing' })
  expect(w.files[cfgRules]).toContain('  > the title should be Billing Research\n')
  expect(w.files[RULES_PATH]).toBeUndefined()
})

test('a rulesFile set by hand wins over CLAUDE_CONFIG_DIR', { options: { rulesFile: '~/notes/titles.md' } }, async ($, on) => {
  const w = world(on, answered('Title Here'), { path: '/Users/me/notes/titles.md', env: { CLAUDE_CONFIG_DIR: '/cfg/claude' } })
  await $.classic.UserPromptSubmit({ prompt: 'research the billing page', source: 'user' })
  await w.clock.settle()
  expect(w.reads).toContain('/Users/me/notes/titles.md')
  expect(w.reads.some(p => p.startsWith('/cfg/'))).toBe(false)
})

test('localDate: the local calendar day, not the UTC one', () => {
  expect(localDate(new Date(2026, 11, 31, 23, 59).getTime())).toBe('2026-12-31')
  expect(localDate(new Date(2027, 0, 1, 0, 1).getTime())).toBe('2027-01-01')
  expect(localDate(new Date(2026, 2, 5, 12, 0).getTime())).toBe('2026-03-05')
})

test('a saved title comment carries the local date', async ($, on) => {
  // Just after local midnight: in any zone east of UTC this is still the day before in UTC.
  const w = world(on, answered('Title Here'), { rules: null, now: new Date(2027, 0, 1, 0, 5).getTime() })
  await $.classic.UserPromptSubmit({ prompt: 'research the billing page', source: 'user' })
  await w.clock.settle()
  await $.classic.UserPromptSubmit({ prompt: 'the title should be Billing Research', source: 'user', session_title: 'research the billing' })
  expect(w.files[RULES_PATH]).toContain('- 2027-01-01, title was')
})

test('a rules file that is there but cannot be read is never overwritten by a comment', async ($, on) => {
  const w = world(on, answered('X'))
  const written: string[] = []
  Object.defineProperty(w.files, RULES_PATH, {
    get: () => {
      throw new Error('EBUSY')
    },
    set: (text: string) => void written.push(text),
  })
  await $.classic.UserPromptSubmit({ prompt: 'bad title', source: 'user', session_title: 'Billing Fix' })
  await w.clock.settle()
  expect(written).toEqual([])
})
