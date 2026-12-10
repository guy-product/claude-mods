# claude-mods

Small standalone mods for Claude Code. Each one works on its own right after install, with no setup.

## Install

```
claude plugin marketplace add guyproductmanagement-lab/claude-mods
claude plugin install <name>@claude-mods
```

## Mods

| Mod | What it does |
| --- | --- |
| [locks](plugins/locks/README.md) | A lock table in locks.json that asks or denies matching tool calls, hard blocks on destructive git commands, and an optional log of the permission prompts you see. |
| [command-fixes](plugins/command-fixes/README.md) | Rewrites known-bad Bash commands for zsh, macOS and Git Bash before they run, and writes out one-off variables and simple loops so allow rules match. |
| [auto-title](plugins/auto-title/README.md) | Names an untitled session from its first real prompt and renames it as the work moves on, never over a title set by hand. |

## License

MIT, see [LICENSE](LICENSE).
