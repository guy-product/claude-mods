# auto-title: full guide

Names an untitled Claude Code session from its first real prompt, then swaps in a short title written by a small model.
Every 5 prompts it asks again and renames the session only when the overall work moved on.
A title you set by hand is never changed, unless it is only a harness name such as "Subagent Handback". Tell it "the title should be X", "keep the title" or "bad title" and it acts on the comment and remembers it.

## Install

```bash
claude plugin marketplace add guy-product/claude-mods
claude plugin install auto-title@claude-mods
```

Install prints "4 userConfig options not yet set". The defaults apply, so this is safe to ignore. Change options with `/plugin configure auto-title@claude-mods` or `claude plugin install auto-title@claude-mods --config KEY=VALUE`.

## Options

All optional; set them as the Install section shows.

| Option | Default | What it does |
|---|---|---|
| `model` | `claude-haiku-5-5` | The model id that writes titles |
| `learnFromComments` | `true` | Save comments on the title to the rules file and act on them |
| `rulesFile` | `~/.claude/auto-title/titles.md` | The title rules the model reads: absolute, or a path under home. With `CLAUDE_CONFIG_DIR` set, the default is `$CLAUDE_CONFIG_DIR/auto-title/titles.md` |
| `examplesKept` | `0` (all) | How many example lines of the rules go to the model, newest kept |

## How it works

- First real prompt: the session is titled at once with its first three words, and the model is asked off the turn, so you never wait.
- Next prompt: the model's title replaces those words, unless you renamed the session in between.
- Every 5 real prompts the model sees the last 5 and the current title, and keeps it unless the work changed.
- Machine turns (subagent hand-backs, task notifications, system reminders, slash commands) never title a session or count toward the 5.
- A model answer made of harness words ("Subagent Handback", "Task Notification") is dropped. A hand title is replaced, at the next 5-prompt mark, only when the whole title is such a name; "Tool Call Parser" and "Final Report" stay.
- Rules: the bundled seed rules until the rules file exists. Your first comment on a title writes the seed to the rules file, then appends the comment verbatim with the local date under "Session title corrections". Edit the file freely. If it exists but cannot be read, the comment is not saved and the file is left alone. If it has a "Session title rules" heading, only that section (plus the corrections) is sent.

## Limits

- The title only changes when you send a prompt: the engine has no other way to set it, so the model's title shows one prompt late.
- Comment detection is English-only and pattern based; "rename it to X" alone is ignored, since that is usually about code. "The title should be X" sets X when it is quoted or starts with a capital; a lowercase X asks the model again, and a style ("bold", "centered") is taken as a page's title and ignored. A direction ("should be shorter", "keep the title short", "don't keep the title") asks the model again. A comment that names another thing's title ("in the PRD, the title should be X", "the titles on slides 3 and 4", "add a modal, the title should be X"), or a part of a page ("keep the title bar visible"), is ignored; both go by lists of common words, so an unusual way to ask ("put together a modal, the title should be X") still sets X. Say "the session title" when a prompt also asks for such a thing. "Call the session X" needs the same quotes or capitals.
- Each title ask is one small model call (about one per 5 prompts) on your Claude Code account.
- Works on Windows, macOS and Linux.

## Tests

Run these from the root of a clone of this repo (`git clone https://github.com/guy-product/claude-mods`):

```bash
claude plugin validate --strict plugins/auto-title
claude plugin test plugins/auto-title
```
