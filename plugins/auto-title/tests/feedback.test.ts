import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { isSkipped } from '../hooks/register'
import { titleFeedback, withCorrection } from '../hooks/title-feedback'
import { titleRules } from '../hooks/title-rules'

const name = (title: string) => ({ kind: 'name', title })
const JUDGE = { kind: 'judge' }

test('"the title should be <style>" is about a page: not a comment on the session', () => {
  for (const c of [
    'make the card header blue, the title should be bold',
    'the title should be centered',
    'the title should be centered on mobile',
    'the title should be fixed at the top',
    'the title should be left of the save button',
    'the title should be a bit bigger',
    'the title should be 24px',
  ]) expect(titleFeedback(c)).toBeUndefined()
})

test('a lowercase description after "should be" is judged, never set as the title', () => {
  for (const c of [
    'the session title should be changed',
    'session title should be two words',
    'session title should be 2 words',
    'the session title should be bold',
    'the title should be shorter',
    'the title should be a bit shorter',
    'the title should be billing fix',
  ]) expect(titleFeedback(c)).toEqual(JUDGE)
})

test('a title after "should be" is still set when it is quoted or capitalized', () => {
  expect(titleFeedback('the title should be Search Revamp')).toEqual(name('Search Revamp'))
  expect(titleFeedback('the title should be Dark Mode')).toEqual(name('Dark Mode'))
  expect(titleFeedback('the title should be iOS Crash Fix')).toEqual(name('iOS Crash Fix'))
  expect(titleFeedback('session title should be 2026 Roadmap')).toEqual(name('2026 Roadmap'))
  expect(titleFeedback('the title should be "billing fix"')).toEqual(name('billing fix'))
  expect(titleFeedback('rename the session to billing fix')).toEqual(name('billing fix'))
})

test('"call the chat ..." in a coding prompt is not a comment on the title', () => {
  for (const c of [
    'call the chat API from the backend',
    'when I call the chat with an empty body it crashes',
    'call the session endpoint with a bad token and check the 401',
    'call the chat Completions API with streaming on',
    'call this session handler twice',
    'call the tab refresh before the save',
  ]) expect(titleFeedback(c)).toBeUndefined()
  // A complaint beside it is still heard.
  expect(titleFeedback('I call the chat with a body, and the session title is wrong')).toEqual(JUDGE)
})

test('"call the session X" still names it', () => {
  expect(titleFeedback('call this session Billing Fix')).toEqual(name('Billing Fix'))
  expect(titleFeedback('call this session billing fix')).toEqual(name('billing fix'))
  expect(titleFeedback('call the session Billing cleanup')).toEqual(name('Billing cleanup'))
  expect(titleFeedback('call the chat API Cleanup')).toEqual(name('API Cleanup'))
  expect(titleFeedback('call the session "billing fix"')).toEqual(name('billing fix'))
})

test('a lowercase name that opens like a style or a call still counts as a comment on the title', () => {
  for (const name of ['top 10 customers', 'dark mode fix', 'big query migration', 'small fixes', 'in-app billing', 'on-call rota'])
    expect(titleFeedback(`the title should be ${name}`)).toEqual({ kind: 'judge' })
  for (const look of ['bold', 'in the header', 'hidden on mobile']) expect(titleFeedback(`the title should be ${look}`)).toBeUndefined()
  expect(titleFeedback('call this session API cleanup')).toEqual({ kind: 'name', title: 'API cleanup' })
  expect(titleFeedback('call this session hook cleanup')).toEqual({ kind: 'name', title: 'hook cleanup' })
  expect(titleFeedback('call this chat API with the new key')).toBeUndefined()
})

test('a comment that repeats only the last line of the entry before it is saved', () => {
  const one = withCorrection('# Session title rules\n', 'the title is bad\nkeep the title short', 'A', '2026-12-22')!
  const two = withCorrection(one, 'keep the title short', 'B', '2026-12-23')!
  expect(two).toContain('2026-12-23')
  expect(withCorrection(two, 'keep the title short', 'B', '2026-12-23')).toBeUndefined()
})

test('apostrophes are not quotes around a title', () => {
  expect(titleFeedback("the title should be the project's name, not the task's")).toEqual(JUDGE)
  expect(titleFeedback("the title should be the team's name, not the repo's name")).toEqual(JUDGE)
  expect(titleFeedback("the title should be Bob's Fix")).toEqual(name("Bob's Fix"))
  expect(titleFeedback("the title should be 'Billing Fix', not the task's")).toEqual(name('Billing Fix'))
})

test('a direction about the title is a judgement, never the title itself', () => {
  for (const p of [
    'the session title should be updated',
    'the title should be two words',
    'the session title should be Sentence Case',
    'the title should be shorter, not "Quarterly Pricing Review Notes"',
    "the title should be shorter, it's Bob's project",
  ])
    expect([p, titleFeedback(p)]).toEqual([p, { kind: 'judge' }])
  // Names stay names, and a quoted title counts where one is given.
  expect(titleFeedback('the title should be Updated Pricing')).toEqual({ kind: 'name', title: 'Updated Pricing' })
  expect(titleFeedback('the title should be shorter, like "Billing Fix"')).toEqual({ kind: 'name', title: 'Billing Fix' })
  expect(titleFeedback('the title should be Billing Fix, not "Old One"')).toEqual({ kind: 'name', title: 'Billing Fix' })
})

test('a comment on the title of another thing named in the sentence is not caught', () => {
  for (const p of [
    'In the PRD, the title should be Billing v2',
    'the titles are too long on slides 3 and 4, shorten them',
    'make the chart titles shorter, the titles are too long',
  ])
    expect([p, titleFeedback(p)]).toEqual([p, undefined])
  expect(titleFeedback('the session title should be Report Fix, I am in the doc now')).toEqual({ kind: 'name', title: 'Report Fix' })
  expect(titleFeedback('the title should be Report Builder')).toEqual({ kind: 'name', title: 'Report Builder' })
})

test("don't keep the title asks again", () => {
  expect(titleFeedback("don't keep the title, it's bad")).toEqual({ kind: 'judge' })
  expect(titleFeedback('do not keep this title')).toEqual({ kind: 'judge' })
  expect(titleFeedback("don't change the title")).toEqual({ kind: 'keep' })
})

test('keep the title short asks for a shorter one, it does not lock the current one', () => {
  for (const p of ['keep the title short', 'keep the title under four words', 'leave the title shorter next time'])
    expect([p, titleFeedback(p)]).toEqual([p, { kind: 'judge' }])
  expect(titleFeedback('keep the title as is')).toEqual({ kind: 'keep' })
})

test('withCorrection: the entry goes under the corrections heading, before the next section', () => {
  const text = '## Session title rules\n- Two words.\n\n## Session title corrections\n\n- old\n\n## Notes\nmine\n'
  const one = withCorrection(text, 'NEW', 'Old', '2026-12-22')!
  expect(one).toBe('## Session title rules\n- Two words.\n\n## Session title corrections\n\n- old\n- 2026-12-22, title was "Old":\n  > NEW\n\n## Notes\nmine\n')
  expect(titleRules(one)).toContain('> NEW')
  expect(withCorrection(one, 'NEW', 'Old', '2026-12-23')).toBeUndefined()
  // An empty section, and a heading of another level: found as titleRules finds it.
  const empty = withCorrection('# Session title rules\n- Two.\n# Session Title Corrections\n# Notes\nx', 'NEW', '', '2026-12-22')!
  expect(empty).toBe('# Session title rules\n- Two.\n# Session Title Corrections\n- 2026-12-22:\n  > NEW\n\n# Notes\nx')
  expect(titleRules(empty)).toContain('> NEW')
  // The section runs to the next heading of its level or higher, so a deeper one stays in it.
  const deep = withCorrection('# Session title rules\n- Two.\n\n### Session title corrections\n\n#### Old\n- old\n\n### Notes\nx', 'NEW', '', '2026-12-22')!
  expect(deep).toContain('- old\n- 2026-12-22:\n  > NEW\n\n### Notes\nx')
})

test('withCorrection: with a section after the corrections, the entry goes above it, where the ask reads it', () => {
  const file = '## Session title rules\n- short\n\n## Session title corrections\n\n- old\n\n## Agent naming\n- other\n'
  const next = withCorrection(file, 'bad title', 'X', '2026-12-22')!
  expect(titleRules(next)).toContain('bad title')
  expect(next.endsWith('\n\n## Agent naming\n- other\n')).toBe(true)
  expect(withCorrection(next, 'bad title', 'X', '2026-12-22')).toBeUndefined()
})

test('isSkipped: slash commands, not paths', () => {
  for (const c of ['/review', '/review the diff', '/plugin:skill x', '/apps/web:deploy', '/mcp__a__b', '/']) expect(isSkipped(c)).toBe(true)
  for (const c of ['/Users/me/app/src/auth.ts throws on login, fix it', '/home/me/shot.png why is the button cut off?', '/a/b.ts:12 fails']) {
    expect(isSkipped(c)).toBe(false)
  }
})

const world = (on: On) => {
  const clock = mock.clock(on)
  const files: Record<string, string> = {}
  let asks = 0
  mock.env(on, { HOME: '/Users/me' })
  on('fs.read', () => {
    throw new Error('ENOENT')
  })
  on('fs.write', (_, e) => {
    files[e.path] = e.text
    return { value: undefined }
  })
  on('model.complete', () => {
    asks += 1
    return { value: { isAnswered: true, text: 'Model Title', usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }
  })
  on('classic.UserPromptSubmit', () => ({}))
  return { clock, files, asks: () => asks }
}

test('a coding or styling prompt renames nothing and is not saved', async ($, on) => {
  const w = world(on)
  for (const prompt of ['call the chat API from the backend', 'make the card header blue, the title should be bold']) {
    expect((await $.classic.UserPromptSubmit({ prompt, source: 'user', session_title: 'Backend Work' })).sessionTitle).toBeUndefined()
  }
  await w.clock.settle()
  expect(w.files).toEqual({})
  expect(w.asks()).toBe(0)
})

test('a first prompt that opens with a path titles the session', async ($, on) => {
  const w = world(on)
  const res = await $.classic.UserPromptSubmit({ prompt: '/Users/me/auth.ts throws on login, fix it', source: 'user' })
  expect(res.sessionTitle).toBe('/Users/me/auth.ts throws on')
  await w.clock.settle()
  expect(w.asks()).toBe(1)
})

test('titleFeedback: the title of a thing the prompt asks to work on is not the session title', () => {
  for (const p of [
    'add a modal, the title should be Confirm Delete',
    'make a bar chart. the title should be Monthly Signups',
    'open an issue, the title should be Crash on empty cart',
    'build the landing hero: the title should be "Ship faster", subtitle below it',
    'keep the title bar visible when scrolling',
    'leave the title field as it is',
    'update the deck. the title is wrong',
  ]) expect([p, titleFeedback(p)]).toEqual([p, undefined])
  expect(titleFeedback('the title should be Billing Migration')).toEqual({ kind: 'name', title: 'Billing Migration' })
  expect(titleFeedback('fix the login bug. the title should be Login Fix')).toEqual({ kind: 'name', title: 'Login Fix' })
  expect(titleFeedback('please keep the title')).toEqual({ kind: 'keep' })
  // Work on an app, a file or a window says nothing about a title; an earlier title of another thing hides no later comment.
  for (const p of ['fix the app crash on login. stop changing the title', 'open the file and read it. keep the title', 'keep the title bar visible. Also keep the session title']) expect([p, titleFeedback(p)]).toEqual([p, { kind: 'keep' }])
  expect(titleFeedback('in this session the title should be Modal Work')).toEqual({ kind: 'name', title: 'Modal Work' })
  expect(titleFeedback('add a modal, and rename the session to Modal Work')).toEqual({ kind: 'name', title: 'Modal Work' })
})
