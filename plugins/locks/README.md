# locks

You list what Claude must ask you about, and what it may not do, in one small JSON file.

- Out of the box it refuses the git commands that destroy work, such as force pushes, `reset --hard` and `clean -f`
- It parses the command, so it catches `bash -c "git push -f"` and passes a commit message that says "push --force"
- Your own rows go in `~/.claude/locks.json`, or `.claude/locks.json` in a project

## Install

```bash
claude plugin install locks --marketplace guy-product/claude-mods
```

A lock can be worked around, so use Claude Code's sandboxing for real isolation.

[Writing rows, every block, options and limits](docs/guide.md)
