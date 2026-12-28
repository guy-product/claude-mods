# command-fixes

Fixes shell commands Claude keeps getting wrong, before they run.

- It covers zsh, macOS and Git Bash. On a Mac that only has `python3`, `python` becomes `python3`
- It replaces one-off variables and simple loops with the full commands, so your allow rules match
- It never rewrites a command that deletes, pushes, kills or forces

## Install

```bash
claude plugin install command-fixes --marketplace guy-product/claude-mods
```

[Every rule, options and limits](docs/guide.md)
