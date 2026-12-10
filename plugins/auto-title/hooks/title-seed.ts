// The title rules the model reads until the rules file exists. The first comment on a title
// writes them to the rules file (default DEFAULT_RULES_FILE under home), where they can be
// edited; comments on titles land there under "Session title corrections".

export const DEFAULT_RULES_FILE = '.claude/auto-title/titles.md'

export const SEED_RULES = `# Session title rules

auto-title sends this file to the model with every title ask. Edit it freely.
Comments you make on a title land under Session title corrections, verbatim with the date.

## Rules
- Two to four words: the project or feature the session works on, then the kind of work: Billing Bug Fix, Search Page Prototype, Release Notes, Vector DB Research.
- Name the overall work of the session, not the detail of one prompt. A file, field or single question goes in the title only when the whole session is about it.
- A bare kind of work ("Research", "Fix", "Review") names nothing: say what it is about.
- Title Case, words separated by spaces, no quotes, no trailing punctuation, no emoji.
- Never a harness or tool word: Subagent Handback, Task Notification, Tool Result, Agent Message, System Reminder. Name the work the prompts are about.
- Never a number, name or version the prompts did not say.
- A new question inside the same work keeps the title; it changes only when the work changes, for example from research to a build.
- Corrections below win over the rules above.

## Examples (prompt -> good title)
- "why does the login page time out on slow networks" -> Login Timeout Debug (not "Why Does The Login")
- "write the release notes for this week's changes" -> Release Notes
- "add a dark mode toggle to the settings page" -> Settings Dark Mode
- "compare three vector databases for our search feature" -> Vector DB Research (not "Research")
- "the CI build fails on Windows only, can you look" -> Windows CI Fix
`
