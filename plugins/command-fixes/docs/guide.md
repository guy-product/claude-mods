# command-fixes: full guide

Claude keeps sending shell commands that fail the same way: zsh globbing a `--include=*.md`, `python` on a Mac that only has `python3`, `| clip` garbling UTF-8 in Git Bash.
This mod rewrites those commands before they run, so Claude skips the error and the retry.
It also writes out one-off variables and simple `for` loops, so your permission allow rules can match each command.

## Install

```bash
claude plugin marketplace add guy-product/claude-mods
claude plugin install command-fixes@claude-mods
```

Install prints "5 userConfig options not yet set". The defaults apply, so this is safe to ignore. Change options with `/plugin configure command-fixes@claude-mods` or `claude plugin install command-fixes@claude-mods --config KEY=VALUE`.

## Rules

Each rule checks the machine once per session (OS, shell, `python`, `sed`) and only fires where it applies. Commands that delete, push, kill or force are never rewritten, in any tool (`docker push`, `gh repo delete`, `curl -XDELETE`).
A variable or loop is written out only when that means the same thing. It stays as written when the variable is one the shell, the environment or a common program uses (`HOME`, `PATH`, `IFS`, `PORT`, `GIT_DIR`), when nothing in the command shows its use, when escaped or quoted text that is run or expanded later reads it (`` echo `echo \$S` ``, `unset 'a[$S]'`), when it is set after `&&` and used past the end of that `&&` chain (`test && S=x; ls $S`), when it is set in a background job and used after its `&` (`S=x && a $S & b $S`), when the next step reads the exit status it sets (`a; S=x; echo $? $S`), when the command runs `source`, `eval`, `trap`, `set` or `declare`, when a loop body ends in `&`, or when bash would expand a glob in the value. A number written out right before a redirect is quoted (`N=2; echo $N>f` becomes `echo '2'>f`), so the shell does not read it as a file descriptor.

| Rule | Where | What it does |
| --- | --- | --- |
| `zsh-include-glob` | zsh | Quotes `--include=*.md` and similar flags so zsh does not abort with "no matches found" |
| `zsh-equals-word` | zsh | Quotes words starting with `=` (`echo ====`), which zsh reads as a command lookup |
| `zsh-query-string` | zsh | Quotes `path?key=value` arguments, which zsh reads as a glob |
| `zsh-split-command-var` | zsh | Runs `G="grep -rn"; $G x` as `${=G}`, since zsh does not word-split |
| `mac-python3` | macOS | `python` becomes `python3` when only `python3` is installed |
| `mac-tailscale-app` | macOS | `tailscale` becomes the app bundle CLI when it is not on PATH |
| `bsd-sed-inplace` | macOS | `sed -i 's/a/b/' f` becomes `sed -i '' ...` for BSD sed |
| `mac-open-browser` | macOS | A bare `open <url or .html>` goes to the app in `macOpenApp`; off until set |
| `gitbash-clip-utf8` | Windows | `... \| clip` becomes PowerShell `Set-Clipboard`, which keeps UTF-8 |
| `sed-range-comma` | all | `sed -n 1-40p` becomes `sed -n 1,40p` |
| `inline-shell-var` | all | `S=/x; ls $S` becomes `ls /x`, so allow rules match |
| `unroll-for-loop` | all | `for f in a b; do wc $f; done` becomes `wc a; wc b`, so allow rules match |

Notes, added after the command runs as written:

| Note | What it says |
| --- | --- |
| `two-repo-commit` | Two `git commit` or `push` with a `cd` between them and no `git -C`: the second may land in the wrong repo |
| `setup-prefix` | A command opening with `export`, `set -e` or a variable that could not be written out: no allow rule matches it |
| `scratch-rm` | Off by default. An `rm` of only scratchpad or temp files: write each run to a new folder instead |

In auto mode, or before the permission mode is known, a fix is not applied in place: the call is stopped and Claude gets the fixed command to send, so auto mode reviews the command that runs. Variable and loop rewrites are skipped in auto mode, since it does not use allow rules.

## Options

All optional; set them as the Install section shows.

| Option | Default | Effect |
| --- | --- | --- |
| `disabledRules` | none | Rule names or note tags never to apply |
| `rewriteInPlace` | on | Off: always hand the fixed command back instead of running it |
| `warnTwoRepoCommit` | on | The `two-repo-commit` note |
| `scratchRmNote` | off | The `scratch-rm` note |
| `macOpenApp` | empty | macOS app for a bare `open` of a page, for example `Google Chrome` |

## Limits

- Bash tool only; PowerShell tool commands are not touched.
- The shell is read from `$SHELL`, or is Git Bash on Windows, with one interactive probe at session start; a slow `.zshrc` delays the first command up to 15 seconds.
- Commands with a heredoc are only fixed before the heredoc starts.
- A rewritten command adds one line to Claude's context naming the rule.

## Test

Run these from the root of a clone of this repo (`git clone https://github.com/guy-product/claude-mods`):

```bash
claude plugin validate --strict plugins/command-fixes
claude plugin test plugins/command-fixes
```
