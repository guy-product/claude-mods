import { expect, test } from 'claude-code/testing'
import { fixCommand, lex, contextLine, warnings, setupWarning, scratchRmWarning, macOpen, TAILSCALE_APP, SET_CLIPBOARD_STDIN, setClipboardFile, type Facts } from '../hooks/rules'

const MAC: Facts = {
  isDarwin: true,
  isWindows: false,
  isZsh: true,
  hasPython: false,
  hasPython3: true,
  isBsdSed: true,
  hasTailscaleCli: false,
  hasTailscaleApp: true,
}
const GITBASH: Facts = {
  isDarwin: false,
  isWindows: true,
  isZsh: false,
  hasPython: true,
  hasPython3: true,
  isBsdSed: false,
  hasTailscaleCli: false,
  hasTailscaleApp: false,
}

const fix = (c: string, f: Facts = MAC) => fixCommand(c, f).command
const same = (c: string, f: Facts = MAC) => expect(fixCommand(c, f)).toEqual({ command: c, changes: [] })

// ---- zsh-include-glob
test('include glob: quoted on zsh', () => {
  expect(fix('grep -rn "X" --include=*.md . | head')).toBe(`grep -rn "X" --include='*.md' . | head`)
  expect(fix('grep -rl foo --include=*.md --include=*.py --exclude-dir=node_modules knowledge')).toBe(
    `grep -rl foo --include='*.md' --include='*.py' --exclude-dir=node_modules knowledge`,
  )
  expect(fix('grep -r x --exclude=*.min.js .')).toBe(`grep -r x --exclude='*.min.js' .`)
})
test('include glob near-misses stay', () => {
  same(`grep -rn x --include='*.md' .`)
  same('grep -rn x --include="*.md" .')
  same('grep -rn x --include=*.{ts,tsx} .') // brace expansion is meant
  same('grep -rn x --include=$PAT .')
  same('grep -rn x --exclude-dir=node_modules .') // no glob char
  same('echo "grep --include=*.md"') // inside quotes
  same('grep -rn x --include=*.md .', GITBASH) // bash passes it through already
})

// ---- zsh-equals-word
test('= words: quoted on zsh', () => {
  expect(fix('echo ====; ls')).toBe(`echo '===='; ls`)
  expect(fix('cat a; echo =====WORLD; cat b')).toBe(`cat a; echo '=====WORLD'; cat b`)
  expect(fix('sed -n 1,5p f; echo ==')).toBe(`sed -n 1,5p f; echo '=='`)
  expect(fix('[ "$a" == "$b" ] && echo same')).toBe(`[ "$a" '==' "$b" ] && echo same`)
})
test('= near-misses stay', () => {
  same(`echo '===='`)
  same('echo "===="')
  same('echo = done') // a lone = is no expansion
  same('[[ $a == b ]] && echo y')
  same('(( a == b )) && echo y')
  same('X==3 cmd') // assignment
  same('echo ====$x') // expansion inside
  same('awk -F= "{print $1}" f')
  same('echo ====', GITBASH)
  same("cat <<'EOF'\n====\nEOF") // heredoc body
  same('echo ok # ====') // comment
})

// ---- zsh-query-string
test('query string: quoted on zsh', () => {
  expect(fix('gh api repos/o/r/contents/Makefile?ref=main -H "Accept: x"')).toBe(
    `gh api 'repos/o/r/contents/Makefile?ref=main' -H "Accept: x"`,
  )
  expect(fix('gh api repos/o/r/git/trees/HEAD?recursive=1 -q .tree')).toBe(`gh api 'repos/o/r/git/trees/HEAD?recursive=1' -q .tree`)
})
test('query near-misses stay', () => {
  same('ls file?.txt') // a real glob, no =
  same('gh api "repos/o/r?ref=main"')
  same('gh api repos/o/r?ref=$SHA')
  same('gh api repos/o/r?ref=main', GITBASH)
})

// ---- zsh-split-command-var
test('$VAR as command: split on zsh', () => {
  expect(fix('G="git grep -n -i"; $G -l foo origin/main')).toBe('G="git grep -n -i"; ${=G} -l foo origin/main')
  expect(fix('cd x && G="grep -rn"; ${G} foo . | head')).toBe('cd x && G="grep -rn"; ${=G} foo . | head')
})
test('$VAR near-misses stay', () => {
  // One word: nothing to split; inline-shell-var writes the value out instead.
  expect(fix('G=grep; $G foo .')).toBe('grep foo .')
  same('G="grep -rn"; echo $G') // argument, not the command
  same('$G foo') // not assigned here
  expect(fix('G="grep -rn"; "$G" foo')).toBe('"grep -rn" foo') // quoted on purpose: kept quoted
  same('G="a b"; G=c; $G x') // reassigned to one word
  same('G="grep -rn"; $G foo', GITBASH)
})

// ---- mac-python3
test('python → python3 on a Mac without python', () => {
  expect(fix('python script.py --x')).toBe('python3 script.py --x')
  expect(fix('cd d && python -c "print(1)" | head')).toBe('cd d && python3 -c "print(1)" | head')
  expect(fix('X=1 python a.py')).toBe('X=1 python3 a.py')
})
test('python near-misses stay', () => {
  same('python3 a.py')
  same('echo python a.py')
  same('which python')
  same('pythonx a.py')
  same('python a.py', { ...MAC, hasPython: true })
  same('python a.py', GITBASH)
})

// ---- mac-tailscale-app
test('tailscale → the app CLI', () => {
  expect(fix('tailscale status 2>&1 | head -3')).toBe(`${TAILSCALE_APP} status 2>&1 | head -3`)
})
test('tailscale near-misses stay', () => {
  same('tailscale status', { ...MAC, hasTailscaleCli: true })
  same('tailscale status', { ...MAC, hasTailscaleApp: false })
  same('echo tailscale status')
})

// ---- bsd-sed-inplace
test("sed -i gets '' on BSD", () => {
  expect(fix("sed -i 's/a/b/' f.txt")).toBe("sed -i '' 's/a/b/' f.txt")
  expect(fix('sed -i -e s/a/b/ f.txt')).toBe("sed -i '' -e s/a/b/ f.txt")
  expect(fix(`sed -i "s/a/b/g" f.txt && cat f.txt`)).toBe(`sed -i '' "s/a/b/g" f.txt && cat f.txt`)
})
test('sed -i near-misses stay', () => {
  same("sed -i '' 's/a/b/' f")
  same('sed -i "" "s/a/b/" f')
  same("sed -i .bak 's/a/b/' f")
  same("sed -i '.bak' 's/a/b/' f")
  for (const s of ["'1d'", "'s|foo|bar|g'", "'$d'"]) expect(fix(`sed -i ${s} /tmp/list.txt`)).toBe(`sed -i '' ${s} /tmp/list.txt`)
  for (const suffix of ["'bak'", "'~'", "'_old'", '"$BAK"']) same(`sed -i ${suffix} 's/a/b/' f`)
  expect(fix(`sed -i '1d' "my file.txt"`)).toBe(`sed -i '' '1d' "my file.txt"`)
  expect(fix(`sed -i "s/a/$B/" f`)).toBe(`sed -i '' "s/a/$B/" f`)
  same("sed -i.bak 's/a/b/' f")
  same("sed -n 's/a/b/p' f")
  same("echo sed -i 's/a/b/' f")
  same("sed -i 's/a/b/' f", { ...MAC, isBsdSed: false })
  same("sed -i 's/a/b/' f", GITBASH)
})

// ---- sed-range-comma
test('sed N-Mp → N,Mp', () => {
  expect(fix('sed -n 1-40p f.py; sed -n 140,200p f.py')).toBe('sed -n 1,40p f.py; sed -n 140,200p f.py')
  expect(fix("sed -n '1-6p' f.md", GITBASH)).toBe("sed -n '1,6p' f.md")
})
test('sed range near-misses stay', () => {
  same('sed -n 1,40p f')
  same('sed -n "${n},$((n+14))p" f')
  same('grep 1-40p f')
  same("sed 's/1-40p/x/' f")
})

// ---- gitbash-clip-utf8
test('| clip → Set-Clipboard on Git Bash', () => {
  expect(fix('echo hi | clip', GITBASH)).toBe(`echo hi | ${SET_CLIPBOARD_STDIN}`)
  expect(fix('cat f | clip.exe', GITBASH)).toBe(setClipboardFile('f'))
  expect(fix('cat drafts/post.txt | clip', GITBASH)).toBe(
    "powershell.exe -NoProfile -Command 'Get-Content drafts/post.txt -Raw -Encoding UTF8 | Set-Clipboard'",
  )
  expect(fix('cd d && cat f.txt|CLIP.EXE && echo ok', GITBASH)).toBe(`cd d && ${setClipboardFile('f.txt')} && echo ok`)
  expect(fix('printf "%s" "$x" | clip', GITBASH)).toBe(`printf "%s" "$x" | ${SET_CLIPBOARD_STDIN}`)
  expect(fix('cat /c/Users/user/notes.txt | clip', GITBASH)).toBe(`cat /c/Users/user/notes.txt | ${SET_CLIPBOARD_STDIN}`) // MSYS path: stdin form
  expect(fix('cat a b | clip', GITBASH)).toBe(`cat a b | ${SET_CLIPBOARD_STDIN}`)
  expect(fixCommand('echo hi | clip', GITBASH).changes).toEqual([{ rule: 'gitbash-clip-utf8', before: 'clip', after: SET_CLIPBOARD_STDIN }])
})
test('clip near-misses stay', () => {
  same('cat clipboard.txt', GITBASH)
  same('echo hi > clipboard.txt', GITBASH)
  same('cat clipboard.txt | head', GITBASH)
  same('clipboard --help | head', GITBASH)
  same('echo hi | clipper', GITBASH)
  same('clip < f.txt', GITBASH) // not a pipe
  same('echo hi | clip /?', GITBASH) // an argument
  same('false || clip', GITBASH)
  same('echo "a | clip"', GITBASH)
  same('echo hi | clip') // Mac: never
  same('cat f | clip.exe') // Mac: never
  same('echo hi | clip', { ...GITBASH, isWindows: false })
})

// ---- destructive commands are never touched
test('destructive commands stay whole', () => {
  same('rm -rf build; echo ====')
  same('git push origin main; echo ====')
  same('git reset --hard; python a.py')
  same("find . -name x -delete; grep -r y --include=*.md .")
  same('pkill -f foo; tailscale status')
  same("sed -i 's/a/b/' f; mv f g")
})

// ---- lexer and message
test('lexer: command positions and heredocs', () => {
  const { words, complete } = lex('A=1 B="x y" cmd arg | other "q" > out\nthird')
  expect(words.filter(w => w.isCommand).map(w => w.raw)).toEqual(['cmd', 'other', 'third'])
  expect(words.filter(w => w.isAssignment).map(w => w.raw)).toEqual(['A=1', 'B="x y"'])
  expect(words.filter(w => w.isRedirectTarget).map(w => w.raw)).toEqual(['out'])
  expect(complete).toBe(true)
  const h = lex("python3 - <<'EOF'\nprint(1)\nEOF\necho ====")
  expect(h.complete).toBe(false)
  expect(h.words.map(w => w.raw)).toEqual(['python3', '-', "'EOF'"])
})
test('several fixes in one command, one line of context', () => {
  const r = fixCommand('echo ====; grep -rn x --include=*.md . ; python a.py', MAC)
  expect(r.command).toBe(`echo '===='; grep -rn x --include='*.md' . ; python3 a.py`)
  expect(contextLine(r.changes)).toBe(
    "command-fixes: rewrote `====` → `'===='`, `--include=*.md` → `--include='*.md'`, `python` → `python3` before running [zsh-equals-word, zsh-include-glob, mac-python3]",
  )
})

// ---- mac-open-browser (option macOpenApp)
const CHROME_OPEN = macOpen('Google Chrome')
const MAC_OPEN: Facts = { ...MAC, macOpenApp: 'Google Chrome' }
test('bare open of a URL or an .html page goes to the macOpenApp browser on the Mac', () => {
  expect(fix('open https://example.github.io/site/', MAC_OPEN)).toBe(`${CHROME_OPEN} https://example.github.io/site/`)
  expect(fix('open http://127.0.0.1:4181', MAC_OPEN)).toBe(`${CHROME_OPEN} http://127.0.0.1:4181`)
  expect(fix('open dist/index.html', MAC_OPEN)).toBe(`${CHROME_OPEN} dist/index.html`)
  expect(fix("cd site && open 'out/page one.html' 'out/b.htm#x'", MAC_OPEN)).toBe(`cd site && ${CHROME_OPEN} 'out/page one.html' 'out/b.htm#x'`)
  expect(fix('open file:///tmp/x.html', MAC_OPEN)).toBe(`${CHROME_OPEN} file:///tmp/x.html`)
})
test('open near-misses stay', () => {
  same('open -a "Google Chrome" https://x.io', MAC_OPEN)
  same('/usr/bin/open -a "Google Chrome" dist/index.html', MAC_OPEN)
  same('open -R dist/index.html', MAC_OPEN)
  same('open .', MAC_OPEN)
  same('open README.md', MAC_OPEN)
  same('open ~/Downloads/report.pdf', MAC_OPEN)
  same('open "$URL"', MAC_OPEN)
  same('open https://x.io notes.txt', MAC_OPEN)
  same('echo open https://x.io', MAC_OPEN)
  same('open https://x.io', GITBASH)
})
test('no macOpenApp: a bare open stays', () => {
  same('open dist/index.html')
  same('open https://x.io')
})

// ---- two-repo-commit warning
test('two commits or pushes with a cd between them and no -C warn', () => {
  for (const c of [
    'cd ~/Projects/notes && git commit -m a && cd ~/Projects/other && git commit -m b',
    'git add x && git commit -m a && cd ../other && git push',
    'cd a && git commit -m x; cd b; git commit -m y; git push',
  ]) {
    const w = warnings(c)
    expect(w).toHaveLength(1)
    expect(w[0]).toContain('git -C <path>')
    expect(w[0]).toContain('[two-repo-commit]')
  }
})
test('two-repo-commit near-misses stay quiet', () => {
  for (const c of [
    'git -C ~/Projects/notes commit -m a && git -C ~/Projects/other commit -m b',
    'cd ~/Projects/notes && git commit -m a && git push',
    'git commit -m a && git push',
    'cd a && git commit -m x',
    'git commit -m "cd b && git commit" && echo cd',
    'cd a && git status && cd b && git log',
  ])
    expect(warnings(c)).toEqual([])
})

// ---- inline-shell-var and unroll-for-loop: fewer permission prompts
const SP = '/private/tmp/claude-501/-Users-me/00000000-0000-4000-8000-000000000001/scratchpad'
const HOMED: Facts = { ...MAC, home: '/Users/me' }
test('a one-off variable is written out and its assignment dropped', () => {
  expect(fix(`S=${SP}; mkdir -p $S/th && ls $S`)).toBe(`mkdir -p ${SP}/th && ls ${SP}`)
  expect(fix(`S=${SP} && mkdir -p "$S/a" "\${S}/b"`)).toBe(`mkdir -p "${SP}/a" "${SP}/b"`)
  expect(fix('cd ~/x && D=drafts/a/visuals && mkdir -p $D && file $D/x.png')).toBe('cd ~/x && mkdir -p drafts/a/visuals && file drafts/a/visuals/x.png')
  expect(fix('a; S=/q; b $S')).toBe('a; b /q')
  // Several, one after another; a newline separates statements too.
  expect(fix('W=/w/look; B=/w/flags\ngit -C $W log -1 && git -C $B log -1')).toBe('git -C /w/look log -1 && git -C /w/flags log -1')
  // ~ as the assignment expands it.
  expect(fix('SRC=~/Projects/app; git -C $SRC log -1', HOMED)).toBe('git -C /Users/me/Projects/app log -1')
  // A value that needs quoting, used bare, goes in single quotes.
  expect(fix('U="https://h/a?b=1&c=2"; curl -s -o x.png $U')).toBe(`curl -s -o x.png 'https://h/a?b=1&c=2'`)
  const r = fixCommand(`S=${SP}; ls $S`, MAC)
  expect(r.changes).toEqual([{ rule: 'inline-shell-var', before: '$S', after: SP }])
})
test('inline-shell-var near-misses stay', () => {
  same('SRC=~/Projects/app; git -C $SRC log -1') // home unknown
  same('S=$(mktemp -d); ls $S') // not a plain value
  same('S="a b"; ls $S') // splitting differs between bash and zsh
  same('S=/a; S=/b; ls $S') // set twice
  same('S=/a; export S; env') // a child reads it
  same('S=/a; ls ${S%/a}') // a modifier
  same('S=/a; ls $S[1]') // a zsh subscript
  same('ls $S; S=/a; ls $S') // used before it is set
  same('S=/a') // nothing after
  same('S=/a; ls $S; echo ${(P)v}') // an indirect use could name it
  same('while x; do S=/a; done; ls $S') // inside a loop
  same('(S=/a; ls $S)') // inside a subshell
  same('a || S=/a; ls $S') // after ||
  same('cd ~/x && S=/a/b; ls $S') // set only when the cd works
  same('S=/a FOO=1 cmd $S') // a prefix, not a statement
  same("S=/a; cat <<EOF\n$S\nEOF") // used in a heredoc
  same(`S=${SP}; rm -rf $S/new`) // destructive: never rewritten
})
test('a simple for loop becomes one command per item', () => {
  expect(fix('for u in "https://h/a.png" "https://h/b.png"; do curl -s -O "$u"; done')).toBe('curl -s -O "https://h/a.png"; curl -s -O "https://h/b.png"')
  expect(fix('for c in a b c; do echo $c; done; ls')).toBe('echo a; echo b; echo c; ls')
  expect(fix('for f in x.md y.md\ndo\n  wc -l $f\ndone')).toBe('wc -l x.md; wc -l y.md')
  expect(fixCommand('for c in a b; do echo $c; done', MAC).changes[0]?.rule).toBe('unroll-for-loop')
  // A loop that only sets a variable unrolls, then the variable is written out.
  expect(fix('for f in a; do S=/a; done; ls $S')).toBe('ls /a')
})
test('unroll-for-loop near-misses stay', () => {
  same('for f in *.md; do wc -l $f; done') // a glob
  same('for f in $LIST; do wc -l $f; done') // an expansion
  same('for v in A B; do [ -n "${(P)v}" ] && echo $v; done') // an indirect use
  same('for f in a b; do if [ -f $f ]; then echo $f; fi; done') // nested
  same('for f in a b; do echo $f; break; done') // break
  same('x && for f in a b; do echo $f; done') // after &&
  same('for f in a b; do echo $f; done | sort') // piped
  same('for f in a b; do echo $f; done; echo $f') // used after the loop
  same('for f in a b; do cat <<EOF\n$f\nEOF\ndone') // a heredoc in the body
})
test('setup that cannot be rewritten gives the reason', () => {
  expect(setupWarning('export PATH=/n/bin:$PATH && pnpm build')).toContain('[setup-prefix]')
  expect(setupWarning('cd ~/x && export PATH=/n/bin:$PATH && pnpm build')).toContain('full path')
  expect(setupWarning('set -e; cp a b')).toContain('&&')
  expect(setupWarning('S=$(mktemp -d); ls $S')).toContain('write the value out')
  expect(setupWarning('for f in *.md; do wc -l $f; done')).toContain('one command per item')
  expect(setupWarning('ls -la')).toBeUndefined()
  expect(setupWarning('FOO=1 npm test')).toContain('[setup-prefix]')
})

// ---- scratch-rm: cleanup deletes
const REPO = '/Users/me/Projects/notes'
test('an rm in the scratchpad or of a temp file gets the note, with the scratchpad path inlined', () => {
  const n = scratchRmWarning(`rm -rf ${SP}/thumbs`)!
  expect(n).toContain('[scratch-rm]')
  expect(n).toContain(`mktemp -d "${SP}/run.XXXX"`)
  expect(scratchRmWarning(`S=${SP}; rm -rf $S/a "$S/b"`)).toContain(`"${SP}/run.XXXX"`)
  expect(scratchRmWarning(`cd ${SP} && rm -rf old run.1`)).toContain('[scratch-rm]')
  expect(scratchRmWarning(`rm -f ${SP.replace('/private', '')}/x.json`)).toContain('[scratch-rm]')
  // Temp files in a repo or home: the note, and the path from earlier in the session.
  expect(scratchRmWarning(`cd ${REPO} && rm ./x.tmp.mjs`, '/Users/me', SP)).toContain(`"${SP}/run.XXXX"`)
  expect(scratchRmWarning('rm ~/out.bin', '/Users/me')).toContain('[scratch-rm]')
  expect(scratchRmWarning(`rm ${REPO}/drafts/deck/slides.before.md`)).toContain('[scratch-rm]')
  expect(scratchRmWarning('rm -f a.tmp b.tmp.json /tmp/q.txt')).toContain('<the scratchpad path in your system prompt>')
})
test('an rm of anything else gets no note', () => {
  expect(scratchRmWarning(`rm ${REPO}/knowledge/org/foo.md`)).toBeUndefined()
  expect(scratchRmWarning(`cd ${REPO} && rm drafts/deck/slides.md`)).toBeUndefined()
  expect(scratchRmWarning(`rm -rf ${SP}/a ${REPO}/notes/x.md`)).toBeUndefined() // one target is not scratch
  expect(scratchRmWarning(`rm ${SP}/a.tmp; rm ${REPO}/x.md`)).toBeUndefined() // a second rm is not
  expect(scratchRmWarning('rm -rf $S/x')).toBeUndefined() // a variable set outside the command
  expect(scratchRmWarning('rm -rf *')).toBeUndefined()
  expect(scratchRmWarning(`ls ${SP}`)).toBeUndefined() // no rm
  expect(scratchRmWarning('rm -rf ~/Projects', '/Users/me')).toBeUndefined()
  // The command itself is never rewritten.
  expect(fixCommand(`rm -rf ${SP}/thumbs`, MAC).changes).toEqual([])
})

// ---- Linux with bash: only the rules every shell shares
const LINUX: Facts = {
  isDarwin: false,
  isWindows: false,
  isZsh: false,
  hasPython: false,
  hasPython3: true,
  isBsdSed: false,
  hasTailscaleCli: true,
  hasTailscaleApp: false,
}
test('Linux bash: zsh, Mac and Windows rules stay off; sed ranges and setup still apply', () => {
  same('echo ====; python a.py; grep -r x --include=*.md .; echo hi | clip', LINUX)
  same("sed -i 's/a/b/' f; open https://x.io", LINUX)
  expect(fix('sed -n 1-40p f', LINUX)).toBe('sed -n 1,40p f')
  expect(fix('for c in a b; do echo $c; done', LINUX)).toBe('echo a; echo b')
})
test('Linux scratchpad path gets the scratch-rm note', () => {
  expect(scratchRmWarning('rm -rf /tmp/claude-1000/-home-me-app/0a1b/scratchpad/run1')).toContain('mktemp -d "/tmp/claude-1000/-home-me-app/0a1b/scratchpad/run.XXXX"')
})

// ---- setup rewrites that would change what the command does
test('setup: an assignment something reads without naming it stays', () => {
  for (const c of [
    'HOME=/tmp/fake; git config --global user.name x',
    'PATH=/opt/a:/usr/bin; which node',
    'PATH=/opt/a; echo $PATH; which node',
    'NODE_ENV=production; npm run build',
    'PORT=3000; echo $PORT; npm start',
    'GIT_DIR=/x; git log; echo $GIT_DIR',
    'IFS=,; read -r a b <<< "1,2"; echo $a',
    'S=/x; source ./env.sh',
    'S=/x; ls $S; . ./env.sh',
    "DEMO=new; sh -c 'echo $DEMO'",
    "for i in 1 2; do eval 'echo $i'; done",
  ])
    same(c, GITBASH)
})
test('setup: a glob value used unquoted stays in bash, is quoted in zsh', () => {
  same('G=*.md; ls $G', GITBASH)
  same('for f in "*.md"; do ls $f; done', GITBASH)
  expect(fix('G=*.md; ls "$G"', GITBASH)).toBe('ls "*.md"')
  expect(fix('G=*.md; ls $G')).toBe("ls '*.md'")
})
test('setup: a variable used inside another expansion keeps its assignment', () => {
  same('D=main; echo ${B:-$D}', GITBASH)
  same('for n in 1 2; do echo ${x#$n}; done', GITBASH)
  same('D=main; echo ${B:-${D}}', GITBASH)
  same('P=/tmp/x; for f in $P/1; do echo ${f#$P/}; done', GITBASH)
})
test('setup: a variable read by arithmetic keeps its assignment', () => {
  same('N=3; echo $((10-N))', GITBASH)
  same('N=3; echo $((100/N))', GITBASH)
  same('N=3; let x=10-N; echo $x', GITBASH)
  same('for i in 1 2; do echo $i; done; echo $((5-i))', GITBASH)
  expect(fix('S=/a; ls $S; echo $((1+2))', GITBASH)).toBe('ls /a; echo $((1+2))')
})
test('setup: a number right before a redirect is quoted, so it is no file descriptor', () => {
  expect(fix('N=2; echo $N>out.txt', GITBASH)).toBe("echo '2'>out.txt")
  expect(fix('for i in 1 2; do echo $i>f$i.txt; done', GITBASH)).toBe("echo '1'>f1.txt; echo '2'>f2.txt")
  expect(fix('N=2; echo $N > out.txt', GITBASH)).toBe('echo 2 > out.txt')
})
test('setup: a loop that runs its body in the background stays', () => {
  same('for u in a b; do curl -s $u & done; wait', GITBASH)
  expect(fix('for u in a b; do x $u && y; done', GITBASH)).toBe('x a && y; x b && y')
})
