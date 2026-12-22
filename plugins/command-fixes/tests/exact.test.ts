import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import { resetFacts, resetModes } from '../hooks/register'
import { fixCommand, type Facts } from '../hooks/rules'

// A setup rewrite runs only when it means the same thing. Each block holds commands that must stay
// as written, and controls that are still rewritten.

const BASH: Facts = {
  isDarwin: false,
  isWindows: false,
  isZsh: false,
  hasPython: true,
  hasPython3: true,
  isBsdSed: false,
  hasTailscaleCli: true,
  hasTailscaleApp: false,
}
const ZSH: Facts = { ...BASH, isZsh: true }
const fix = (c: string, f: Facts = BASH) => fixCommand(c, f).command
const same = (c: string, f: Facts = BASH) => expect(fixCommand(c, f)).toEqual({ command: c, changes: [] })

test('a loop whose body ends in & stays', () => {
  same('for i in 1 2; do sleep $i & done; wait')
  same('for u in a b\ndo\n  curl -s $u &\ndone\nwait')
  expect(fix('for i in 1 2; do sleep $i & wait; done')).toBe('sleep 1 & wait; sleep 2 & wait')
})

test('a variable set only when a test passes stays; one gated the same way as its use is written out', () => {
  same('[ -f package-lock.json ] && PM=npm; echo "pm=$PM"')
  same('[ -f package-lock.json ] && PM=npm\necho "pm=$PM"')
  same('grep -q x a.md && FOUND=yes;\necho "found=$FOUND"')
  expect(fix('[ -f a ] && PM=npm && echo "pm=$PM"')).toBe('[ -f a ] && echo "pm=npm"')
  expect(fix('PM=npm; echo "pm=$PM"')).toBe('echo "pm=npm"')
  expect(fix('[ -f a ]; PM=npm; echo "pm=$PM"')).toBe('[ -f a ]; echo "pm=npm"')
})

test('a conditional variable used past the end of its && chain stays; one used only inside it is written out', () => {
  same('a && S=x && b $S; c $S')
  same('a && S=x && b $S\nc $S')
  same('a && S=x && b $S || c $S')
  same('a && S=x && b $S & c $S')
  same('a && S=x && b; c "${S}"')
  same('a && S=x && T=y; c $S $T')
  expect(fix('a && S=x && b $S && c $S')).toBe('a && b x && c x')
  expect(fix('a && S=x && b $S 2>&1 | c $S &&\nd $S; e')).toBe('a && b x 2>&1 | c x &&\nd x; e')
  expect(fix('S=x; b $S; c $S')).toBe('b x; c x')
  expect(fix('S=x && b $S; c $S')).toBe('b x; c x')
})

test('a variable set in a background job stays when it is used after the &; one used only inside the job is written out', () => {
  same('S=x && b $S & c $S')
  same('S=x && b & c $S')
  same('S=x && b $S || d & c $S')
  same('S=x && b $S | d & c "${S}"')
  same('a; S=x &&\nb $S & c $S')
  expect(fix('S=x && b $S & c')).toBe('b x & c')
  expect(fix('S=x && b $S && c $S &')).toBe('b x && c x &')
  expect(fix('S=x; b $S & c $S')).toBe('b x & c x')
  expect(fix('S=x && b $S; c $S & d $S')).toBe('b x; c x & d x')
  expect(fix('S=x && b $S &>f; c $S')).toBe('b x &>f; c x')
})

test('a loop whose variable is read after it, with or without a $, stays', () => {
  // Each one printed something else in bash when the loop was written out: the first gave 5, not 2.
  const loop = 'for i in 1 2 3; do echo "item $i"; done'
  for (const later of [
    'echo $((5-i))', 'echo $((10/i))', 'echo "$((5-i)) left"', 'let x=5-i; echo $x', 'echo $[5-i]', 'echo "${s:4-i}"', 'echo "${s:0:i}"', 'echo "${a[4-i]}"',
    '[[ 5-i -eq 2 ]] && echo two', '[ -v i ] && echo set', 'export i; printenv i', 'echo $(echo $((5-i)))', 'n=i; echo ${!n}',
    'while ((i<5)); do ((i++)); done', 'for k in 3 4; do echo $((k-i)); done',
  ]) {
    same(`${loop}; ${later}`)
    same(`${loop}\n${later}`)
  }
  // Controls: nothing reads it, so the loop is written out.
  const out = 'echo "item 1"; echo "item 2"; echo "item 3"'
  for (const later of ['echo done', 'echo $((1+2))', 'ls -i .', 'echo a-i.txt']) expect(fix(`${loop}; ${later}`)).toBe(`${out}; ${later}`)
})

test('a variable that arithmetic reads without a $ keeps its assignment and its loop', () => {
  same('N=3; echo $N $((10-N))')
  same('N=3; echo $N; echo $((100/N))')
  same('N=3; echo $N; let x=10-N; echo $x')
  same('N=3; echo $N; [[ 10-N -eq 7 ]] && echo seven')
  same('N=3; echo $N; echo $[10-N]')
  same('N=2; echo $N; echo "${a[3-N]}"')
  same('N=3; echo $N "${s:5-N}"')
  same('for i in 1 2; do echo $i "${s:5-i}"; done')
  same('for i in 1 2; do echo $i; [[ 3-i -eq 1 ]] && echo y; done')
  expect(fix('N=3; echo $N $((1+2))')).toBe('echo 3 $((1+2))')
  expect(fix('N=/tmp; echo $N; echo x-N')).toBe('echo /tmp; echo x-N')
})

test('a glob held in a variable or an item stays in bash, which expands it', () => {
  same("P='*.md'; wc -l $P")
  same('F=src/*.ts; wc -l $F')
  same("for f in '*.ts' '*.js'; do ls $f; done")
  same("P='a?[bc]'; ls $P")
  // In double quotes bash does not expand it either; zsh never expands it.
  expect(fix(`P='*.md'; find . -name "$P"`)).toBe('find . -name "*.md"')
  expect(fix("P='*.md'; wc -l $P", ZSH)).toBe("wc -l '*.md'")
  expect(fix("U='https://h/a&c=2'; curl $U")).toBe("curl 'https://h/a&c=2'")
})

test('an assignment the shell or a program reads stays', () => {
  same('HOME=/tmp/fake; git config --global user.name x')
  same('HOME=/tmp/fake; ls $HOME; echo ~')
  same('PATH=/opt/n/bin:/usr/bin; node -v; echo $PATH')
  same('IFS=,; read -r a b <<< "1,2"; echo "$a"')
  same('IFS=,; S=a,b; ls $S') // IFS splits every other variable too
  same('SECONDS=0; sleep 1; echo "took $SECONDS s"')
  same('TMPDIR=/tmp/s; mktemp -d $TMPDIR/x')
  same('LC_ALL=C; sort names.txt')
  same('for TZ in UTC EST; do date; echo $TZ; done')
  same('path=/x; ls $path', ZSH)
  // No use in sight: a function or a script may read it.
  same('MODE=prod; ./deploy.sh')
  same("S=/a; ls '$S'")
})

test('a command that reads variables without $NAME stays', () => {
  same('MODE=prod; echo $MODE; source ./deploy.sh')
  same('MODE=prod; echo $MODE && . ./deploy.sh')
  same("S=/x; ls $S; eval 'echo $S'")
  same("S=/x; ls $S; trap 'echo $S' EXIT")
  same('set -a; S=/x; node y $S')
  same('for m in a b; do . ./env.sh; echo $m; done')
  expect(fix('S=/x; find . -name $S; ls . | head')).toBe('find . -name /x; ls . | head')
})

test('a name that is already exported stays; any other is written out', () => {
  const f = { ...BASH, exported: new Set(['API_URL']) }
  same('API_URL=http://h; echo $API_URL; node app.js', f)
  same('for API_URL in a b; do node app.js $API_URL; done', f)
  expect(fix('B_URL=http://h; echo $B_URL; node app.js', f)).toBe('echo http://h; node app.js')
})

test('a use inside another ${...} keeps the assignment and the loop', () => {
  same('D=dist; ls ${OUT:-$D}')
  same('D=dist; ls ${OUT:-${D}}')
  same('D=dist; ls "${OUT:-$D}" $D')
  same('for f in a b; do echo ${X:-$f}; done')
  same('for f in a b; do echo $f; done; echo ${#f}')
  same('S=abc; echo $S $#S', ZSH)
  expect(fix('EXT=ts; f=a.ts; echo ${f%.$EXT}')).toBe('EXT=ts; f=a.ts; echo ${f%.$EXT}')
  expect(fix('D=dist; ls ${OUT:-x} $D')).toBe('ls ${OUT:-x} dist')
})

test("an escaped quote in $'...' does not hide what follows", () => {
  expect(fix("S=/x; echo $'it\\'s' $S")).toBe("echo $'it\\'s' /x")
  expect(fix("echo $'it\\'s' ====", ZSH)).toBe("echo $'it\\'s' '===='")
  expect(fix("S=/x; echo $(printf $'\\')' ) $S")).toBe("echo $(printf $'\\')' ) /x")
  expect(fix("S=/x; echo 'plain' $S")).toBe("echo 'plain' /x")
})

test('a digit is not written out against a redirection', () => {
  same('for i in 1 2; do echo $i>>log; done')
  same('N=1; echo $N>out.txt')
  same('N=1; cat $N<in.txt')
  expect(fix('N=1; echo $N > out.txt')).toBe('echo 1 > out.txt')
  expect(fix('N=1; echo "$N">out.txt')).toBe('echo "1">out.txt')
  expect(fix('N=a; echo $N>out.txt')).toBe('echo a>out.txt')
  expect(fix('N=1; echo v$N>out.txt')).toBe('echo v1>out.txt')
})

test('`time for` and `! for` stay: they are about the whole loop', () => {
  same('time for i in 1 2; do sleep $i; done')
  same('! for i in 1 2; do test $i; done')
  expect(fix('for i in 1 2; do time sleep $i; done')).toBe('time sleep 1; time sleep 2')
})

// ---- through the hook: the shell probe lists the exported names
const world = (on: On, shell: string | undefined) => {
  resetFacts('linux')
  resetModes()
  const w = { ran: [] as string[], probe: '' }
  on('env.get', (_, e) => ({ value: e.name === 'SHELL' ? shell : undefined }))
  on('process.run', (_, e) => {
    w.probe = JSON.stringify(e)
    return { value: { exitCode: 0, stdout: 'CF_OS=Linux\nCF_ENV=HOME\nCF_ENV=API_URL\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('classic.UserPromptSubmit', () => ({}))
  on('tool.call', (_, e) => {
    if (e.tool === 'Bash') w.ran.push(e.command)
    return { result: 'ok' }
  })
  return w
}
const EXPORTED = 'API_URL=http://h; echo $API_URL; node app.js'
const PRIVATE = 'B_URL=http://h; echo $B_URL; node app.js'
test('an exported variable stays, a private one is written out', async ($, on) => {
  const w = world(on, '/bin/bash')
  await $.classic.UserPromptSubmit({ prompt: 'go', permission_mode: 'default' })
  for (const command of [EXPORTED, PRIVATE]) await $.tool.call({ tool: 'Bash', command })
  expect(w.probe).toContain('CF_ENV=')
  expect(w.ran).toEqual([EXPORTED, 'echo http://h; node app.js'])
})
test('no shell to probe: the exported names are unknown, so every variable stays', async ($, on) => {
  const w = world(on, undefined)
  await $.classic.UserPromptSubmit({ prompt: 'go', permission_mode: 'default' })
  await $.tool.call({ tool: 'Bash', command: PRIVATE })
  expect(w.ran).toEqual([PRIVATE])
})

// ---- commands that delete, push or kill are never rewritten
test('push, delete and kill stay whole in any tool', () => {
  same('S=img; docker push $S')
  same('B=main; git -c a=b push origin $B')
  same('B=main; git -C /r -c user.name="a b" --no-pager push origin $B')
  same('D=/r; git --git-dir $D reset --hard')
  same('N=x; gh repo delete $N')
  same('N=x; kubectl delete pod $N')
  same('P=123; taskkill //PID $P //F')
  same('P=123; taskkill.exe //PID $P //F')
  same('I=i-1; aws ec2 terminate-instances --instance-ids $I')
  same('U=http://h/1; curl -X DELETE $U')
  same('S=a; rsync -a --delete $S/ b/')
  same('S=img; X="$(docker push $S)"; echo ok')
  same('S=img; echo `docker push $S`')
  same('S=img; bash -c "docker push $S"')
  same('for n in a b; do gh repo delete $n; done')
  same('gh repo delete x; echo ====', ZSH)
  // The word itself comes from the variable.
  same('A=push; docker $A img')
  same('for v in pull push; do docker $v img; done')
})
test('push, delete and kill as plain text do not stop a rewrite', () => {
  expect(fix('grep -rn delete --include=*.md .', ZSH)).toBe("grep -rn delete --include='*.md' .")
  expect(fix('S=/x; git -C $S log --oneline && echo push')).toBe('git -C /x log --oneline && echo push')
  expect(fix('S=/x; git -C $S grep -n delete')).toBe('git -C /x grep -n delete')
  expect(fix('for v in push pull; do echo $v; done')).toBe('echo push; echo pull')
  expect(fix('S=/x; if grep -q delete $S; then echo remove; fi')).toBe('if grep -q delete /x; then echo remove; fi')
  expect(fix('S=/x; docker pull $S > delete')).toBe('docker pull /x > delete')
})
