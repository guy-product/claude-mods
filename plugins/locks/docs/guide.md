# locks: full guide

Put guard rails on Claude Code's tool calls with one small JSON file. Write a row that names a tool, a file path or a shell command, and say whether Claude must ask you first or is refused outright. Out of the box it also refuses the git commands that destroy work: force pushes, `reset --hard`, `clean -f`, dropped stashes and the rest.

What it adds over the `allow`, `ask` and `deny` lists in `settings.json`: its git blocks parse the command, so they catch a flag anywhere on the line, a command inside `bash -c` and each part of a chained command, and every refusal tells Claude why.

- A lock table in `~/.claude/locks.json` (yours, every project) and `<project>/.claude/locks.json` (per project)
- Hard blocks on destructive git, in every repo, each switchable off
- An optional log of the permission prompts that reach you, written as the rule each would need
- Commands are parsed, not grepped: `git commit -m "no more push --force"` passes, `bash -c "git push -f"` does not
- Bash and PowerShell, on macOS, Linux and Windows

## Install

```bash
claude plugin marketplace add guy-product/claude-mods
claude plugin install locks@claude-mods
```

Install prints "5 userConfig options not yet set". The defaults apply, so this is safe to ignore. Change options with `/plugin configure locks@claude-mods` or `claude plugin install locks@claude-mods --config KEY=VALUE`.

No rows are on until you write a `locks.json`. The hard blocks are on from the start.

## locks.json

```json
{
  "locks": [
    { "id": "no-env-files", "path": "**/.env*", "action": "deny",
      "reason": "Secrets stay out of the conversation." },
    { "id": "ssh-keys", "path": "~/.ssh/**", "action": "deny",
      "reason": "Never touch SSH keys." },
    { "id": "migrations", "tool": "Write|Edit", "path": "db/migrations/*.sql", "action": "ask",
      "reason": "Migrations are reviewed before they change." },
    { "id": "terraform-apply", "command": "\\bterraform\\s+apply\\b", "action": "ask",
      "reason": "Infrastructure changes need a look first." },
    { "id": "npm-publish", "command": "\\bnpm\\s+publish\\b", "action": "deny",
      "reason": "Releases go through CI." },
    { "id": "chat-sends", "tool": "mcp__.*[Ss]lack.*[Ss]end.*", "action": "ask",
      "reason": "Messages go out under your name." }
  ],
  "hardBlocks": { "branch-force-delete": false, "force-push": "ask" }
}
```

| Field | Meaning |
| --- | --- |
| `id` | A name for the row; shown as `locks [id]` in every ask or deny |
| `tool` | A regex on the tool name, anchored and case-sensitive: `Write\|Edit`, `mcp__github__.*`. Use `[Ss]lack` for either case |
| `path` | A glob on the call's file path (`file_path`, `notebook_path` or `path`). `*` stays in one folder, `**` crosses folders, `?` is one character. No `/`: matches the file name anywhere. Relative: matches under any folder. `~/` is your home. Case-insensitive |
| `command` | A regex on a Bash or PowerShell command, unanchored, case-insensitive |
| `action` | `ask` (a permission prompt) or `deny` (refused; Claude reads the reason) |
| `reason` | What you or Claude see when the row fires |

A row needs `id`, `action` and at least one of `tool`, `path`, `command` (`path` and `command` not together). With no `tool`, a `command` row covers Bash and PowerShell and a `path` row covers the file tools and MCP tools. A bad row is skipped and named in a toast.

The project file can only add rows: a project row whose `id` your user file already has is skipped, and `hardBlocks` is read from the user file only, so a cloned repo cannot loosen your locks.

When rows disagree, a deny wins; an ask still lets any other hook or settings rule deny.

## Hard blocks

| id | Blocks |
| --- | --- |
| `force-push` | `git push --force`, `-f`, `--force-with-lease`, `--mirror`, a `+ref` refspec |
| `push-delete` | `git push --delete`, `-d`, `--prune`, a `:ref` refspec |
| `reset-hard` | `git reset --hard` |
| `branch-force-delete` | `git branch -D`, `git branch -d --force` |
| `clean-force` | `git clean -f` (any flags with `f`) |
| `history-rewrite` | `git filter-branch`, `git filter-repo` |
| `reflog-expire` | `git reflog expire`, `git reflog delete` |
| `gc-prune` | `git gc --prune=now` |
| `prune` | `git prune` (not `--dry-run`) |
| `stash-drop` | `git stash drop`, `git stash clear` |
| `discard-all` | `git checkout` or `git restore` of the whole tree (`.`, `:/`, `*`), and `git checkout -f`, `git switch -f` or `--discard-changes` |
| `locks-file` | Write or Edit of a `.claude/locks.json` (asks, not denies) |

Each denies by default, except `locks-file`, which asks. Programs that run the command given to them are opened up:

- shells: `bash -c`, a script on stdin (`bash <<EOF`, `cat <<EOF | bash`, `bash <<< "..."`), `eval`, `$( )`, `trap`, `cmd /c`, `pwsh -Command`, `Invoke-Expression`, `Start-Process`
- in front of a command: `sudo`, `doas`, `env`, `timeout`, `nice`, `nohup`, `time`, `stdbuf`, `setsid`, `flock`, `ionice`, `taskset`, `chronic`, `unbuffer`, `strace`, `winpty`, `busybox` and similar
- given a command line: `su -c`, `runuser`, `script -c`, `flock -c`, `watch`
- run once per item: `xargs`, `parallel`, `find -exec` (`-execdir`, `-ok`, `-okdir`), `fd -x`
- git itself: `git submodule foreach`, `git rebase --exec`, `git bisect run`

The words as plain text still pass: `grep "git push --force"`, `find . -exec grep "git push --force" {} \;`.

Switch one off in `~/.claude/locks.json` with `"hardBlocks": { "<id>": false }`, or make it a prompt with `"ask"`. Or use the options below.

## Options

Set them as the Install section shows, or in `settings.json` under `pluginConfigs["locks@claude-mods"].options`.

| Option | Default | What it does |
| --- | --- | --- |
| `hard_blocks` | `true` | Off: no hard block runs |
| `hard_blocks_off` | empty | Comma-separated ids to switch off, or `all` |
| `project_locks` | `true` | Read `<project>/.claude/locks.json` too |
| `permission_log` | `false` | Log each permission prompt that reaches you |
| `permission_log_path` | `~/.claude/locks/permission-log.jsonl` | Where the log goes; past 3 MiB it goes on in `permission-log-2.jsonl` |

A log line looks like `{"date":"...","session":"...","pattern":"Bash(npm run:*)","tool":"Bash"}`. The pattern is the narrowest allow rule that would stop that prompt, by the way [Claude Code matches rules](https://code.claude.com/docs/en/permissions#bash):

| Command | Logged as |
| --- | --- |
| `git -C /x status` | `Bash(git -C /x status:*)`: a prefix, with what comes before the subcommand as written |
| `python3 x.py`, `bash -c "ls -la"`, `docker run ...`, `npm install x` | the exact text, `Bash(python3 x.py)`: a prefix would let any code run |
| `FOO=1 npm test`, `setsid npm test`, `find build -delete` | the exact text: no shorter rule is sure to match |
| `bash -c "rm *.log"`, `echo x \| sh`, `bash -c "$CMD"` | the command alone, with `"detail":"no rule"`: `*` is a wildcard in every rule, and piped or variable code can be anything |

Comments, loop and `if` keywords, `cd` and lines that only set a variable are read past. Every command in a chain needs its own rule, so a chain is logged under its riskiest command that your user and project settings do not allow yet. A prompt raised by an `ask` rule in your user or project settings is logged under that rule. The plugin never writes your settings.

## Limits

- A `path` row sees the file tools' paths only. A shell command that writes the same file (`echo x > .env`) needs a `command` row too.
- `~/.ssh/**` also stops a Grep or Glob on `~/.ssh` itself, but not one on a folder above it.
- `command` rows are plain regexes on the raw text, so they can match quoted text and miss a command assembled from variables. The hard blocks parse the command and are harder to fool, but not impossible (an alias, a script file, `git` under another name, text piped into a shell, a command sent to another machine or container with `ssh` or `docker exec`).
- The hard blocks apply in every repo, including scratch ones. Switch one off rather than working around it.
- `force-push` covers `--force-with-lease` too. Switch it to `"ask"` if you force-push feature branches.
- The permission log holds one rule per prompt, so a chain can prompt again for its next command. Read a rule before you add it: a prefix rule covers every use of that command (`Bash(rm:*)`), and an exact one such as `Bash(python3 x.py)` runs whatever the file holds that day. The log knows the common programs that run code, not every one. Some prompts no allow rule stops, such as an `ask` row in `locks.json` or a file outside the project.
- The permission log keeps command text, so an exact rule can hold a secret typed on the command line (`TOKEN=... npm publish`). It stays on your machine.
- The project file is the session's working folder `.claude/locks.json`, not a parent folder's.
- If a check itself fails, the call is denied (fail closed); a broken `locks.json` is skipped with a toast and the hard blocks still run.
- This is a guard rail, not a sandbox. Use Claude Code's permission settings and sandboxing for real isolation.
