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

test('a value that would turn into syntax once written in stays', () => {
  same("RE='^(a|b)$'; [[ a =~ $RE ]] && echo yes")
  same('N=3; echo {1..$N}')
  same('P=img; echo $P{1,2}.png')
  same('for x in a b; do echo $x{1,2}; done')
  same('N=3; echo a{b,c}$N{d,e}')
  same('L=a,b; echo {"x y",$L}')
  same('L=d,e; echo {a,{b,c},$L}')
  same('P=/x; echo ~+$P')
  same('W=User; cat <~$W')
  same("P='a\\\\b'; [[ ab == $P ]] && echo m")
  same("P='a\\\\b'; case ab in $P) echo m;; esac")
  expect(fix('B=/r; ls $B{/one,/two}')).toBe('ls /r{/one,/two}')
  expect(fix('T=x; echo {1,2}$T')).toBe('echo {1,2}x')
  same('N=3; for i in {1..$N}; do echo "i=$i"; done')
  same('E=md,txt; echo file.{$E}')
  same('U=User; echo ~$U')
  same('C=a=b; $C 2>/dev/null; echo "$a"')
  expect(fix('N=3; echo $N {1..3}')).toBe('echo 3 {1..3}')
  expect(fix('C=a=b; echo $C')).toBe('echo a=b')
})

test('an assignment the shell or a program reads stays', () => {
  same('HOME=/tmp/fake; ls $HOME; echo ~')
  same('PATH=/opt/n/bin:/usr/bin; node -v; echo $PATH')
  same('IFS=,; read -r a b <<< "1,2"; echo "$a"')
  same('IFS=,; S=a,b; ls $S') // IFS splits every other variable too
  same('SECONDS=0; sleep 1; echo "took $SECONDS s"')
  same('LINENO=5; echo $LINENO')
  same('TMPDIR=/tmp/s; mktemp -d $TMPDIR/x')
  same('LC_ALL=C; sort names.txt; echo $LC_ALL')
  same('for TZ in UTC EST; do date; echo $TZ; done')
  same('path=/x; ls $path', ZSH)
  expect(fix('path=/x; ls $path')).toBe('ls /x')
  // No use in sight: a function or a script may read it.
  same('MODE=prod; ./deploy.sh')
  same("S=/a; ls '$S'")
  same('HOME=/tmp/fake; git config --global user.name x')
  same('LC_ALL=C; sort names.txt')
})

test('a command that reads variables without $NAME stays', () => {
  same('MODE=prod; echo $MODE; source ./deploy.sh')
  same('MODE=prod; echo $MODE && . ./deploy.sh')
  same('MODE=prod; echo $MODE; X=1 command source ./deploy.sh')
  same("S=/x; ls $S; eval 'echo $S'")
  same("S=/x; ls $S; trap 'echo $S' EXIT")
  same('set -a; S=/x; node y $S')
  same('S=/x; declare -x S; node y $S')
  same('for m in a b; do . ./env.sh; echo $m; done')
  expect(fix('S=/x; find . -name $S; ls . | head')).toBe('find . -name /x; ls . | head')
  expect(fix('S=/x; ls $S; echo set declare')).toBe('ls /x; echo set declare')
})

test('a name that is already exported stays; any other is written out', () => {
  const f = { ...BASH, exported: new Set(['API_URL']) }
  same('API_URL=http://h; echo $API_URL; node app.js', f)
  same('for API_URL in a b; do node app.js $API_URL; done', f)
  expect(fix('B_URL=http://h; echo $B_URL; node app.js', f)).toBe('echo http://h; node app.js')
})

test('a variable stays when the next step reads what its assignment resets: $?, PIPESTATUS or $_', () => {
  same('false; S=x; echo "$? $S"')
  same('a\nS=x\necho "$? $S"')
  same('a; S=x && echo "$? $S"')
  same('a; S=x; echo "${A:-$?} $S"')
  same('a; S=x; T=$(echo $?); echo "$T $S"')
  same('a; S=x; echo `echo \\$?` $S')
  same('a; S=x; echo $(( $? + 1 )) $S')
  same('a; S=x; b $S | echo $?')
  same('a; S=x; b $S |\necho $?')
  same('a; S=x; { b $S; } | { echo $?; }')
  same('a; S=x; if [ $? = 0 ]; then b $S; fi')
  same('a; S=x; for f in *.md; do echo $? $S; done')
  same('a; S=x; for ((j=0;j<2;j++)); do echo $? $S; done')
  same('a; S=x; case $S in x) echo $?;; esac')
  same('a; S=x; cat $S <<E\n$?\nE')
  same('a; S=x; exit; b $S')
  same('a; S=x; { return; b $S; }')
  same('a; S=x; T=$(exit); echo $? $S')
  same('a | b; S=x; echo "${PIPESTATUS[@]} $S"')
  same('S=x; echo "${#PIPESTATUS[@]} $S"')
  same('! a && S=x && echo "${PIPESTATUS[0]} $S"')
  same('a | b; S=x; c $S & echo ${PIPESTATUS[0]}')
  same('a b; S=x; echo $_ $S')
  same('a; S=x; echo $status $S', ZSH)
  // [[ ]], a pipeline, a group and a function definition leave $_ or PIPESTATUS as they were.
  same('a b; S=x; [[ -n $S ]] && echo $_ $S')
  same('a b; S=x; c | d $S; echo $_')
  same('a b; S=x; f() { c $S; }; echo $_')
  same('a | b; S=x; f() { c $S; }; echo ${PIPESTATUS[@]}')
  // T is the last to reset it, so only T stays.
  expect(fix('a; S=x; T=y; echo "$? $S $T"')).toBe('a; T=y; echo "$? x $T"')
})

test('a variable is written out when a step in between sets the exit status, or it was 0 already', () => {
  expect(fix('S=x; echo "$? $S"')).toBe('echo "$? x"')
  expect(fix('a && S=x && echo "$? $S"')).toBe('a && echo "$? x"')
  expect(fix('a; S=x; b $S; echo $?')).toBe('a; b x; echo $?')
  expect(fix('a; S=x; b $S && echo $?')).toBe('a; b x && echo $?')
  expect(fix('a; S=x; { b $S; echo $?; }')).toBe('a; { b x; echo $?; }')
  expect(fix('a; S=x; if b $S; then echo $?; fi')).toBe('a; if b x; then echo $?; fi')
  expect(fix('a; S=x; for f in $S/*; do b $f; echo $?; done')).toBe('a; for f in x/*; do b $f; echo $?; done')
  expect(fix('a; S=x; case $S in x) b;; esac; echo $?')).toBe('a; case x in x) b;; esac; echo $?')
  expect(fix('a; S=x; [[ -n $S ]]; echo $?')).toBe('a; [[ -n x ]]; echo $?')
  expect(fix('a; S=x; b $S | c; echo $?')).toBe('a; b x | c; echo $?')
  expect(fix("a; S=x; b $S 'echo $?'")).toBe("a; b x 'echo $?'")
  expect(fix('a; S=x; b $S; exit')).toBe('a; b x; exit')
  expect(fix('a; S=3; exit $S')).toBe('a; exit 3')
  expect(fix('S=x; mkdir $S && cd $_')).toBe('mkdir x && cd $_')
})

test('$$ is the process id: a name after it is plain text', () => {
  same('S=x; echo $$S')
  same('S=x; echo $${S}')
  same('S=x; echo "$$S" $$$$S')
  expect(fix('S=x; echo $$S $S')).toBe('echo $$S x')
  expect(fix('S=x; echo "$$S $${S} $S"')).toBe('echo "$$S $${S} x"')
  // An odd run ends in a use.
  expect(fix('S=x; echo $$$S $$${S} $$$$$S')).toBe('echo $$x $$x $$$$x')
  expect(fix('for i in 1 2; do echo $i $$i; done')).toBe('echo 1 $$i; echo 2 $$i')
  expect(fix('for i in 1 2; do echo $i; done; echo $$i')).toBe('echo 1; echo 2; echo $$i')
  expect(fix('echo $$S; S=x; b $S')).toBe('echo $$S; b x')
  same('echo \\$$S; S=x; b $S') // an escaped $, then a use before it is set
  // No $'...' and no $( ) right after it.
  expect(fix("S=x; echo $$'a\\' $S")).toBe("echo $$'a\\' x")
  expect(fix('S=x; echo "$$(" $S')).toBe('echo "$$(" x')
})

test('a one-character parameter ends before the name that follows it', () => {
  for (const p of ['$?', '$!', '$#', '$@', '$*']) {
    same(`S=x; echo ${p}S`)
    same(`S=x; echo $S ${p}S`) // the plain S after it is read as a possible use
    expect(fix(`S=x; echo ${p}$S`)).toBe(`echo ${p}x`)
  }
  for (const p of ['$-', '$0', '$1']) {
    same(`S=x; echo ${p}S`)
    expect(fix(`S=x; echo $S ${p}S ${p}$S`)).toBe(`echo x ${p}S ${p}x`)
  }
})

test('a value is not written out against a $NAME, which would read it as more of the name', () => {
  same('A=$(b); S=x; echo $A$S')
  same('A=$(b); S=x; echo "$A$S"')
  same('A=$(b); for i in 1 2; do echo $A$i; done')
  expect(fix('A=$(b); S=x; echo ${A}$S $A-$S')).toBe('A=$(b); echo ${A}x $A-x')
  expect(fix('A=$(b); S=/x; echo $A$S')).toBe('A=$(b); echo $A/x')
  expect(fix('S=x; A=y; echo $A$S$S')).toBe('echo yxx')
})

test('a function defined in a background job is one step of the && chain', () => {
  same('S=x && f() { b $S; c; } & d $S')
  same('S=x && f() if b; then c $S; fi & d $S')
  same('S=x && function f { b $S; c; } & d $S')
  same('S=x && coproc { b $S; c; } & d $S')
  same('a && S=x && f() { b $S; c; }; d $S')
  expect(fix('S=x && f() { b $S; c; } & d')).toBe('f() { b x; c; } & d')
  expect(fix('S=x && f() { b $S; c; }; d $S')).toBe('f() { b x; c; }; d x')
})

test('a loop whose variable is read after it, with or without a $, stays', () => {
  const loop = 'for i in 1 2 3; do echo "item $i"; done'
  for (const later of [
    'echo $((5-i))', 'echo $((10/i))', 'echo "$((5-i)) left"', 'echo "${s:0:i}"', 'let x=5-i; echo $x', 'echo $[5-i]', 'echo "${s:4-i}"', 'echo "${a[4-i]}"',
    '[[ i -eq 3 ]] && echo three', '[[ 5-i -eq 2 ]] && echo two', '[ -v i ] && echo set', 'test -v i && echo set', 'export i; printenv i',
    'declare -p i', 'n=i; echo ${!n}', 'echo $(echo $((5-i)))', 'while ((i<5)); do ((i++)); done', 'for k in 3 4; do echo $((k-i)); done',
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
  same('N=3; echo $N; let x=10-N; echo $x')
  same('N=3; echo $N; [[ 10-N -eq 7 ]] && echo seven')
  same('N=2; echo $N; echo "${a[3-N]}"')
  same('N=2; echo $N; echo "${a_[3-N]}"')
  same('N=3; echo $N "${s:5-N}"')
  same('for i in 1 2; do echo $i "${s:5-i}"; done')
  same('for i in 1 2; do echo $i; [[ 3-i -eq 1 ]] && echo y; done')
  expect(fix('N=3; echo $N $((1+2))')).toBe('echo 3 $((1+2))')
  expect(fix('N=/tmp; echo $N; echo x-N')).toBe('echo /tmp; echo x-N')
  same('N=3; echo $N; echo $((100/N))')
  same('N=3; echo $N; echo $[10-N]')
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
  same('a && S=x && b; c "${S}"')
  same('a && S=x && T=y; c $S $T')
  same('a && S=x && { b $S; c; }; d $S')
  same('a && S=x && for f in *.md; do b $S; done; d $S')
  expect(fix('a && S=x && b $S && c $S')).toBe('a && b x && c x')
  expect(fix('a && S=x && b $S 2>&1 | c $S &&\nd $S; e')).toBe('a && b x 2>&1 | c x &&\nd x; e')
  // A group, a subshell or a loop is one step of the chain.
  expect(fix('a && S=x && { b $S; c $S; }; d')).toBe('a && { b x; c x; }; d')
  expect(fix('a && S=x && b $S && (c $S; d); e')).toBe('a && b x && (c x; d); e')
  expect(fix('a && S=x && for f in *.md; do b $S/$f; done; d')).toBe('a && for f in *.md; do b x/$f; done; d')
  expect(fix('S=x; b $S; c $S')).toBe('b x; c x')
  expect(fix('S=x && b $S; c $S')).toBe('b x; c x')
  same('a && S=x && b $S & c $S')
})

test('a variable set in a background job stays when it is used after the &; one used only inside the job is written out', () => {
  same('S=x && b $S & c $S')
  same('S=x && b & c $S')
  same('S=x && b $S || d & c $S')
  same('S=x && b $S | d & c "${S}"')
  same('a; S=x && b $S & c $S')
  same('S=x && { b $S; d; } & c $S')
  same('S=x && (b $S; d) & c $S')
  same('S=x && for f in *.md; do b $S; done & c $S')
  same('S=x && if b; then d $S; fi & c $S')
  same('S=x && case a in a) b $S;; esac & c $S')
  expect(fix('S=x && b $S & c')).toBe('b x & c')
  expect(fix('S=x && b $S && c $S &')).toBe('b x && c x &')
  expect(fix('S=x; b $S & c $S')).toBe('b x & c x')
  expect(fix('S=x && b $S; c $S & d $S')).toBe('b x; c x & d x')
  expect(fix('S=x && b $S &>f; c $S')).toBe('b x &>f; c x')
  expect(fix('S=x && for f in *.md; do b $S & done; c $S')).toBe('for f in *.md; do b x & done; c x')
  expect(fix('S=x && b $S # d & e\nc $S')).toBe('b x # d & e\nc x')
  same('a; S=x &&\nb $S & c $S')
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
  same('U=http://h/1; curl -XDELETE $U')
  same('U=http://h/1; curl --request=DELETE $U')
  same('S=a; rsync -a --delete $S/ b/')
  same('D=/r; find $D -name x -exec docker rmi {} +')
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

test('`time for` and `! for` stay: they are about the whole loop', () => {
  same('time for i in 1 2; do sleep $i; done')
  same('! for i in 1 2; do test $i; done')
  same('ls; time for i in 1 2; do sleep $i; done')
  expect(fix('for i in 1 2; do time sleep $i; done')).toBe('time sleep 1; time sleep 2')
})

test("an escaped quote in $'...' does not hide what follows", () => {
  expect(fix("S=/x; echo $'it\\'s' $S")).toBe("echo $'it\\'s' /x")
  expect(fix("S=/x; echo $'a\\'b' $S \"'\" $S")).toBe("echo $'a\\'b' /x \"'\" /x")
  expect(fix("S=/x; echo $'a\\'b' '$S' $S")).toBe("echo $'a\\'b' '$S' /x")
  expect(fix("echo $'it\\'s' ====", ZSH)).toBe("echo $'it\\'s' '===='")
  expect(fix("S=/x; echo $(printf $'\\')' ) $S")).toBe("echo $(printf $'\\')' ) /x")
  expect(fix("S=/x; echo \"$'\" $S")).toBe("echo \"$'\" /x") // no $'...' inside double quotes
  expect(fix("S=/x; echo 'plain' $S")).toBe("echo 'plain' /x")
})

test('a use inside another ${...}, or as a length or a name, keeps the assignment and the loop', () => {
  same('D=dist; ls ${OUT:-$D}')
  same('D=dist; ls ${OUT:-${D}}')
  same('D=dist; ls "${OUT:-$D}" $D')
  same('for f in a b; do echo ${X:-$f}; done')
  same('for f in a b; do echo $f; done; echo ${#f}')
  same('for f in a b; do echo $f; done; echo ${!f}')
  same('a && S=x && b $S; echo ${#S}')
  same('S=x && b $S & echo ${#S}')
  same('echo ${#S}; S=abc; echo $S')
  same('S=abc; echo $S $#S', ZSH)
  same('f=a.ts; EXT=ts; echo ${f%.$EXT}')
  expect(fix('D=dist; ls ${OUT:-x} $D')).toBe('ls ${OUT:-x} dist')
  expect(fix('EXT=ts; f=a.ts; echo ${f%.$EXT}')).toBe('EXT=ts; f=a.ts; echo ${f%.$EXT}')
})

test('backticks: an escaped use that the inner command reads keeps the assignment and the loop', () => {
  same('S=x; echo $S `echo \\$S`')
  same('S=x; echo $S `echo \\${S}`')
  same('S=x; echo $S "`echo "\\$S"`"')
  same('S=x; echo $S "`echo \\"\\$S\\"`"')
  same('S=x; echo $S $(echo `echo \\$S`)')
  same('S=x; echo $S `echo \\`echo \\\\\\$S\\``')
  same('for i in 1 2; do echo $i `echo \\$i`; done')
  same('for i in 1 2; do echo $i; done; echo `echo \\\\$$i`')
  // The outer text shows a use; the inner command reads plain text, or the value in other quotes.
  same('S=x; echo `echo \\\\$S`')
  same('S=x; echo $S `echo \\\\$$S`')
  same('S=x; echo $S `echo \\$S \\\\$S`')
  same('S=x; echo $S `echo \\$$S`')
  same('S="a;b"; echo "`echo \\"$S\\"`"')
  same("S='a`b'; echo `echo $S`")
  expect(fix('S=x; echo "`echo $S`" $S')).toBe('echo "`echo x`" x')
  expect(fix("S=x; echo $S `echo '\\$S'`")).toBe("echo x `echo '\\$S'`")
  expect(fix("S=x; echo $S `awk '{print \\$1}' f`")).toBe("echo x `awk '{print \\$1}' f`")
  expect(fix('S=x; echo `echo \\`echo $S\\``')).toBe('echo `echo \\`echo x\\``')
  expect(fix('S=x; echo `echo \\\\\\\\$S`')).toBe('echo `echo \\\\\\\\x`')
  expect(fix("S=x; echo '`echo \\$S`' $S")).toBe("echo '`echo \\$S`' x")
  expect(fix("S=x; echo '$S' \"\\$S\" \\$S $(echo \\$S) $S")).toBe("echo '$S' \"\\$S\" \\$S $(echo \\$S) x")
})

test('eval, trap and source keep every variable, however they are written', () => {
  for (const run of ['"eval"', "'eval'", 'ev\\al', 'A="a b" eval', '2>/dev/null eval', '2> f eval', 'command -p eval', 'builtin -- eval', 'time -p eval']) {
    same(`S=x; echo $S; ${run} "echo \\$S"`)
    same(`for i in 1 2; do echo $i; ${run} "echo \\$i"; done`)
  }
  same("S=x; echo $S; 'trap' 'echo $S' EXIT")
  same("S=x; echo $S $('eval' 'echo $S')")
  // The word itself comes from a variable or a loop.
  same('E=eval; S=x; $E "echo \\$S $S"')
  same('S=x; for c in eval; do $c "echo \\$S $S"; done')
  expect(fix('S=x; echo eval "\\$S" $S')).toBe('echo eval "\\$S" x')
  expect(fix("S=x; python3 -c 'print(\"set\")' $S")).toBe("python3 -c 'print(\"set\")' x")
  expect(fix('S=x; echo "in \\`a\\` (b)." $S')).toBe('echo "in \\`a\\` (b)." x')
  expect(fix('E=eval; echo $E')).toBe('echo eval')
})

test('quoted text that is run or expanded later keeps the variable it names', () => {
  same("export i; for i in 1 2; do bash -c 'echo $i' $i; done")
  same("shopt -so allexport; S=x; echo $S; bash -c 'echo $S'")
  same("S=1; echo $S; a=(5 6); unset 'a[$S]'")
  same('S=1; echo $S; a=(5 6); unset "a[\\$S]"')
  same("S=1; echo $S; a=(5 6); let 'n=a[$S]'")
  same("S=1; echo $S; a=(5 6); printf -v 'a[$S]' z")
  same("a[1]=6; n='a[$i]'; for i in 0 1; do echo $i ${!n}; done")
  same("S=x; echo $S; p='$S'; echo \"${p@P}\"")
  same("p='$i'; for i in 1 2; do echo $i \"${p@P}\"; done")
  same("S=x; echo $S; compgen -W '$S'")
  same("S=x; echo $S; mapfile -c 1 -C 'echo $S' a < f")
  expect(fix("S=x; bash -c 'echo $S' $S")).toBe("bash -c 'echo $S' x")
  expect(fix("S=x; echo 'a[$S]' $S")).toBe("echo 'a[$S]' x")
  expect(fix("export A='C:\\\\i\\\\b'; for i in 1 2; do echo $i; done")).toBe("export A='C:\\\\i\\\\b'; echo 1; echo 2")
  expect(fix('echo i; for i in 1 2; do echo $i; done')).toBe('echo i; echo 1; echo 2')
})

test('a loop whose body ends in & stays', () => {
  same('for i in 1 2; do sleep $i & done; wait')
  same('for u in a b\ndo\n  curl -s $u &\ndone\nwait')
  expect(fix('for i in 1 2; do sleep $i & wait; done')).toBe('sleep 1 & wait; sleep 2 & wait')
})

test('a loop, an if, a case, a group, a function or a test is one step of the && chain', () => {
  for (const step of [
    'for f in *.md; do b $S; done', 'for ((j=0;j<2;j++)); do b $S; done', 'while b $S; do c; done', 'until b $S; do c; done', 'if b; then c $S; fi',
    'case a in a) b $S;; (c) d;; esac', '{ b $S; c; }', '(b $S; c)', '[[ -n $S && -n a ]]', '[[ -z $S || -n a ]]', '(( 1 & 1 )) && b $S', 'f() { b $S; c; }',
    'if b; then for f in *.md; do { (c $S; d); }; done; fi', 'case a in a) if b; then c $S; fi;; esac', '{ b $S; c; } || d', 'b $S | while read -r l; do c; done',
  ]) {
    same(`S=x && ${step} & d $S`)
    same(`a && S=x && ${step}; d $S`)
  }
  for (const step of ['for f in *.md; do b $S; done', 'while b $S; do c; done', 'if b; then c $S; fi', 'case a in a) b $S;; (c) d;; esac', '{ b $S; c; }', '[[ -n $S && -n a ]]', 'f() { b $S; c; }']) {
    const out = step.replace('$S', 'x')
    expect(fix(`S=x && ${step} & d`)).toBe(`${out} & d`)
    expect(fix(`S=x && ${step}; d $S`)).toBe(`${out}; d x`)
    expect(fix(`a && S=x && ${step}; d`)).toBe(`a && ${out}; d`)
  }
  expect(fix('S=x && for f in *.md; do b $S & done; c $S')).toBe('for f in *.md; do b x & done; c x')
  expect(fix('S=x && b $S # d & e\nc $S')).toBe('b x # d & e\nc x')
  same('S=x && function f { b $S; c; } & d $S')
  same('S=x && coproc { b $S; c; } & d $S')
})

test('a glob held in a variable or an item stays in bash, which expands it', () => {
  same("P='*.md'; wc -l $P")
  same('F=src/*.ts; wc -l $F')
  same("for f in '*.ts' '*.js'; do ls $f; done")
  same("P='a?[bc]'; ls $P")
  same("P='@(a|b)'; ls $P") // read as a glob when extglob is on
  // In double quotes bash does not expand it either; zsh never expands it.
  expect(fix(`P='*.md'; find . -name "$P"`)).toBe('find . -name "*.md"')
  expect(fix("P='*.md'; wc -l $P", ZSH)).toBe("wc -l '*.md'")
  expect(fix("U='https://h/a&c=2'; curl $U")).toBe("curl 'https://h/a&c=2'")
})

test('a digit written out against a redirection is quoted, so it is no file descriptor', () => {
  expect(fix('for i in 1 2; do echo $i>>log; done')).toBe("echo '1'>>log; echo '2'>>log")
  expect(fix('N=1; echo $N>out.txt')).toBe("echo '1'>out.txt")
  expect(fix('N=1; cat $N<in.txt')).toBe("cat '1'<in.txt")
  expect(fix('N=1; echo $N > out.txt')).toBe('echo 1 > out.txt')
  expect(fix('N=1; echo "$N">out.txt')).toBe('echo "1">out.txt')
  expect(fix('N=a; echo $N>out.txt')).toBe('echo a>out.txt')
  expect(fix('N=1; echo v$N>out.txt')).toBe("echo v'1'>out.txt")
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
