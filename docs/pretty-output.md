# Reading pretty tsc output

Issue: `tsc --pretty true | tsc-baseline check` exited 0 with "0 new errors found".
`tsc` switches to pretty output whenever stdout is a terminal or `FORCE_COLOR` is
set, which `concurrently` does. The parser only knew the plain `file(line,col): error`
form, so every pretty error was dropped. `save` had the same hole and wrote an empty
baseline.

## Parsing

- ANSI escapes are stripped from every line before matching.
- A second header form is accepted: `file:line:col - error TSxxxx: message`.
- A blank line ends the current message. Pretty output puts the code frame and
  related information after a blank line, and both are indented, so without this
  the squiggle and `'x' is declared here` lines would end up in the message hash.
- Indented lines directly under the header stay part of the message, same as plain
  output. A pretty error therefore hashes the same as its plain twin, and a baseline
  saved from one form matches a check run with the other.

## Guard

Runs in `readCompilerOutput`, so both `save` and `check` refuse the input and exit 1
without touching the baseline:

- a non-indented line containing `error TSxxxx:` that neither header form matched.
  Code frame lines (raw line starts with the `\x1b[7m` gutter) are skipped, since
  source code can contain that text.
- `Found N errors` summary lines (pretty and `--build` output) that add up to a
  different number than the headers read.

Unknown lines without an error marker are still ignored, because `npm run` and
`yarn` banners end up on stdout.
