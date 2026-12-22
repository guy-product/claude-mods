import { expect, test } from 'claude-code/testing'
import { gitBlocks } from '../hooks/git-blocks'
import { denied, engine, passes } from './engine'

// How the hard blocks read shell text: what runs is blocked, what is only text passes.

type Case = [name: string, command: string, ids: string[]]
const ids = (command: string, shell: 'Bash' | 'PowerShell') => gitBlocks(command, shell).map(h => h.id)
const commit = (body: string, end = '\nEOF\n)"') => 'git commit -m "$(cat <<\'EOF\'\n' + body + end

const BASH: Case[] = [
  ['comment: an apostrophe does not hide the next line', "# Don't keep the local changes\ngit reset --hard", ['reset-hard']],
  ['comment: after a command', "echo a # it's\ngit push -f", ['force-push']],
  ['comment: after a subshell', "(echo a)# don't\ngit reset --hard", ['reset-hard']],
  ['comment: text in it is not a command', 'git status # then; git reset --hard', []],
  ['comment: a flag in it is not a flag', 'git push origin main # not --force', []],
  ['control: # inside a word or quotes is no comment', 'echo a#b "# c" $(date)#; git reset --hard', ['reset-hard']],
  ['quotes: backticks in single quotes are text', "git commit -m 'docs: `git push --force` is blocked now'", []],
  ['quotes: escaped backticks are text', 'git commit -m "docs: \\`git push --force\\` is blocked"', []],
  ['quotes: $( ) in single quotes is text', "echo 'run $(git push -f)'", []],
  ['control: $( ) in double quotes runs', 'echo "$(git stash clear)"', ['stash-drop']],
  ['control: backticks in double quotes run', 'echo "`git stash clear`"', ['stash-drop']],
  ['control: single quotes given to bash -c run', "bash -c 'echo $(git stash clear)'", ['stash-drop']],
  ['control: deeply nested $( ) runs', 'echo "$(echo "$(echo "$(echo "$(git reset --hard)")")")"', ['reset-hard']],
  ["quotes: an escaped apostrophe in $'...'", "echo $'it\\'s'; git reset --hard", ['reset-hard']],
  ['here-doc commit: an unbalanced ) is text', commit('Fix :) and block `git push --force`\n1) block `git reset --hard`'), []],
  ['here-doc commit: a quoted phrase is text', commit('Block "force push" by default\n\n`git push --force` is now denied.'), []],
  ['here-doc commit: a push chained after a quoted phrase', commit('Fix the "don\'t care" case') + ' && git push --force', ['force-push']],
  ['control: a push chained after EOF)', commit("it's", '\nEOF)"') + ' && git push --force', ['force-push']],
  ['here-doc: a backslash-quoted delimiter ends', 'cat <<\\EOF > a.txt\nhi\nEOF\ngit reset --hard', ['reset-hard']],
  ['here-doc: the body of a backslash-quoted one is text', 'cat <<\\EOF > a.txt\ngit reset --hard\nEOF', []],
  ['arithmetic: $((1<<2)) is no here-doc', 'echo $((1<<2))\ngit reset --hard', ['reset-hard']],
  ['arithmetic: ((x = 1 << 2)) is no here-doc', '((x = 1 << 2))\ngit reset --hard', ['reset-hard']],
  ['arithmetic: a shift in "$( )"', 'echo "$(echo $((1<<2))\n)"\ngit reset --hard', ['reset-hard']],
  ['wrapper: sudo -u', 'sudo -u deploy git reset --hard', ['reset-hard']],
  ['wrapper: sudo --user', 'sudo -n --user deploy git push -f', ['force-push']],
  ['wrapper: nice -n', 'nice -n 10 git clean -fd', ['clean-force']],
  ['wrapper: env -u', 'env -u FOO A=b git push -f', ['force-push']],
  ['wrapper: xargs short flags together', 'ls | xargs -0n 1 git push -f', ['force-push']],
  ['control: a value joined to its option', 'sudo -uroot git reset --hard; nice -10 git clean -f', ['reset-hard', 'clean-force']],
  ['control: a harmless git behind a wrapper', 'sudo -u deploy git status && nice -n 10 git gc', []],
  ['substitution: a flag after $( )', 'git push origin $(git branch --show-current) --force', ['force-push']],
  ['substitution: a flag after backticks', 'git push origin `git branch --show-current` --force', ['force-push']],
  ['substitution: reset', 'git reset $(git rev-parse HEAD~1) --hard', ['reset-hard']],
  ['substitution: clean', 'git clean $(pwd) -fd', ['clean-force']],
  ['substitution: branch', 'git branch $(echo old) -D', ['branch-force-delete']],
  ['substitution: push delete', 'git push $(git remote) --delete old', ['push-delete']],
  ['substitution: a refspec', 'git push $(git remote) +main', ['force-push']],
  ['substitution: checkout', 'git checkout $(git merge-base a b) -- .', ['discard-all']],
  ['substitution: stash', 'git -C $(pwd) stash clear', ['stash-drop']],
  ['substitution: gc', 'git -C $(pwd) gc --prune=now', ['gc-prune']],
  ['substitution: prune', 'git -C $(pwd) prune', ['prune']],
  ['substitution: reflog', 'git -C $(pwd) reflog expire --all', ['reflog-expire']],
  ['substitution: history rewrite', 'git -C $(pwd) filter-branch HEAD', ['history-rewrite']],
  ['control: a push with $( ) and no force', 'git push origin $(git branch --show-current)', []],
  ['control: a flag of another command', 'echo $(git status) --force', []],
  ['substitution: words after it in an echo are text', 'echo $(date) git reset --hard', []],
  ['control: a git inside an unquoted $( )', 'echo $(git stash clear) x; out=$(git reset --hard)', ['stash-drop', 'reset-hard']],
  ['control: wrappers with a $( ) value', 'env $(cat .env) git push -f; sudo -u $(whoami) git reset --hard; timeout $(cat t) git clean -f', ['force-push', 'reset-hard', 'clean-force']],
  ['control: a $( ) joined to a flag or to git', 'git push -f$(true); $(true)git reset --hard; git stash clear$(true)', ['force-push', 'reset-hard', 'stash-drop']],
  ['control: a $( ) in a refspec is no deletion', 'git push origin $(git branch --show-current):refs/heads/x', []],
  ['case in "$( )": a git command in it', 'echo "$(case x in x) echo "hi"; git reset --hard;; esac)"', ['reset-hard']],
  ['case in $( ): a flag after it', 'git push origin $(case x in (a|b) echo a;; *) echo b;; esac) --force', ['force-push']],
  ['case: a command after one in "$( )"', 'echo "$(case x in x) echo "it\'s";; esac)"; git reset --hard', ['reset-hard']],
  ['control: a harmless case', 'echo "$(case x in x) git status;; esac)" --force', []],
  ['control: case as a plain word', 'echo "$(echo case a)"; git reset --hard', ['reset-hard']],
]
const PS: Case[] = [
  ['substitution: a flag after $( )', 'git push origin $(git branch --show-current) --force', ['force-push']],
  ['substitution: a flag after ( )', 'git push origin (git branch --show-current) --force', ['force-push']],
  ['control: ( ) and no force', 'git push origin (git branch --show-current)', []],
  ['control: a flag of another command', 'echo (git status) --force', []],
  ['control: a git in a condition', 'if (git reset --hard) {git status}', ['reset-hard']],

  ['comment: an apostrophe does not hide the next line', "# Don't keep the local changes\ngit reset --hard", ['reset-hard']],
  ['comment: a block comment', "<# don't #> git reset --hard", ['reset-hard']],
  ['comment: text in it is not a command', 'git status # then; git reset --hard', []],
  ['control: # inside a word is no comment', 'echo a#b a<#c; git reset --hard', ['reset-hard']],
  ['quotes: backticks in single quotes are text', "git commit -m 'docs: `git push --force` is blocked'", []],
  ['quotes: $( ) in single quotes is text', "echo '$(git reset --hard)'", []],
  ['control: $( ) in double quotes runs', 'echo "$(git reset --hard)"', ['reset-hard']],
  ['quotes: a backtick-escaped quote', 'Write-Host "5`" pipe"; git reset --hard', ['reset-hard']],
  ['quotes: a doubled quote', 'Write-Host "a""b"; git reset --hard', ['reset-hard']],
  ['call operator: a quoted path with spaces', '& "C:\\Program Files\\Git\\cmd\\git.exe" reset --hard', ['reset-hard']],
  ['call operator: a harmless git by that path', "& 'C:\\Program Files\\Git\\cmd\\git.exe' status", []],
  ['line continuation (LF)', 'git push origin main `\n  --force', ['force-push']],
  ['line continuation (CRLF)', 'git push origin main `\r\n  --force', ['force-push']],
  ['control: a plain newline still separates', 'git push origin main\necho --force', []],
  ["here-string: an apostrophe in @' '@", "git commit -m @'\nDon't cache tokens\n'@\ngit push --force", ['force-push']],
  ['here-string: quotes in @" "@', 'git commit -m @"\nDon\'t "cache\n"@\ngit push --force', ['force-push']],
  ['here-string: its text is no command', "git commit -m @'\nBlock `git push --force`\ngit reset --hard\n'@", []],
  ['control: $( ) in @" "@ runs', 'echo @"\n$(git reset --hard)\n"@', ['reset-hard']],
  ['assignment: $r =', '$r = git push --force 2>&1', ['force-push']],
  ['assignment: $null =', '$null = git reset --hard', ['reset-hard']],
  ['assignment: typed, chained, in parens', '([string]$a = $b=git reset --hard)', ['reset-hard']],
  ['assignment: a string is text', '$r = "git push --force"', []],
  ['assignment: a harmless git', '$r = git status', []],
  ['background: an assignment after &', 'git status & $r = git reset --hard', ['reset-hard']],
  ['control: a stray backtick at the start', '` git reset --hard', ['reset-hard']],
  ['control: a stray backtick at the end', 'git reset --hard` ', ['reset-hard']],
  ['block: no space after {', 'if ($?) {git reset --hard}', ['reset-hard']],
  ['block: no space before it either', 'if ($?){git status}else{git reset --hard}', ['reset-hard']],
  ['control: a harmless block', 'if ($?) {git status}', []],
]
for (const [name, command, want] of BASH) test('Bash ' + name, () => expect(ids(command, 'Bash')).toEqual(want))
for (const [name, command, want] of PS) test('PowerShell ' + name, () => expect(ids(command, 'PowerShell')).toEqual(want))

test('through the plugin: a comment with an apostrophe does not switch the blocks off', async ($, on) => {
  await denied($, engine(on), { tool: 'Bash', command: "# Don't keep the local changes\ngit reset --hard" }, 'reset-hard')
})
test('through the plugin: a commit message that mentions a blocked command runs', async ($, on) => {
  await passes($, engine(on), { tool: 'Bash', command: "git commit -m 'docs: `git push --force` is blocked now'" })
})
