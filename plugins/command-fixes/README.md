# command-fixes

Rewrites shell commands Claude keeps getting wrong before they run, so it skips the error and the retry.

- Fixes for zsh, macOS and Git Bash, such as `python` on a Mac that only has `python3`
- Writes out one-off variables and simple loops, so your allow rules match each command
- Commands that delete, push, kill or force are never rewritten

## Install

```bash
claude plugin install command-fixes --marketplace guy-product/claude-mods
```

[Every rule, options and limits](docs/guide.md)
