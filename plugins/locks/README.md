# locks

Guard rails on Claude's tool calls: one small JSON file says what Claude must ask about and what it is refused.

- Refuses the git commands that destroy work from the start: force pushes, `reset --hard`, `clean -f` and the rest
- Reads the command, so it catches `bash -c "git push -f"` and lets a commit message that says "push --force" pass
- Your own rows go in `~/.claude/locks.json`, or `.claude/locks.json` in a project

## Install

```bash
claude plugin install locks --marketplace guy-product/claude-mods
```

It is a guard rail, not a sandbox.

[Writing rows, every block, options and limits](docs/guide.md)
