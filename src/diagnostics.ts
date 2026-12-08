import { existsSync } from 'fs'
import { stripVTControlCharacters } from 'util'

export const positionedErrorPattern =
  /^(.+)\((\d+),(\d+)\): error (\w+): (.+)$/s

// What tsc prints with --pretty, which it turns on by itself for a terminal or
// when FORCE_COLOR is set (concurrently does that)
export const prettyErrorPattern = /^(.+):(\d+):(\d+) - error (TS\d+): (.+)$/s

// Pretty code frames start with the inverted line-number gutter. Source code
// can contain anything, including text shaped like an error.
export const isCodeFrameLine = (rawLine: string): boolean =>
  rawLine.trimStart().startsWith('\u001b[7m')

export interface PositionedErrorMatch {
  code: string
  column: string
  file: string
  line: string
  message: string
}

/**
 * Reads the header line of an error with a source position, in either the plain
 * `file(1,2): error TS1: msg` or the pretty `file:1:2 - error TS1: msg` form.
 * Expects a line with the ANSI escapes already stripped.
 */
export const matchPositionedError = (
  line: string
): PositionedErrorMatch | null => {
  const match =
    line.match(positionedErrorPattern) ?? line.match(prettyErrorPattern)
  if (!match) {
    return null
  }
  const [, file, lineNumber, column, code, message] = match
  return { file, line: lineNumber, column, code, message }
}

export const findPositionlessDiagnostics = (output: string): string[] => {
  const diagnostics: string[] = []
  let inDiagnostic = false

  for (const rawLine of output.split(/\r?\n/)) {
    const line = stripVTControlCharacters(rawLine)
    if (/^error TS\d+: /.test(line)) {
      // A filename can start with the same prefix. Prefer the positioned form
      // when the apparent file exists, otherwise report the compiler error.
      const positioned = matchPositionedError(line)
      inDiagnostic = !positioned || !existsSync(positioned.file)
    } else if (!/^[ \t]+\S/.test(line)) {
      inDiagnostic = false
    }

    if (inDiagnostic) {
      diagnostics.push(line)
    }
  }

  return diagnostics
}

/**
 * Finds compiler output that looks like errors but would not be read as errors.
 * Run after findPositionlessDiagnostics, which owns lines starting with `error TS`.
 *
 * Without this, an output format the parser does not know produces an empty
 * result, and `check` passes with "0 new errors found".
 */
export const findUnreadErrors = (output: string): string[] => {
  const problems: string[] = []
  let headers = 0
  let reported: number | null = null

  for (const rawLine of output.split(/\r?\n/)) {
    if (isCodeFrameLine(rawLine)) {
      continue
    }
    const line = stripVTControlCharacters(rawLine)

    if (matchPositionedError(line)) {
      headers += 1
      continue
    }

    const found = line.match(/^Found (\d+) errors?\b/)
    if (found) {
      reported = (reported ?? 0) + parseInt(found[1])
      continue
    }

    // Indented lines are message details or related information
    if (/^\s/.test(line)) {
      continue
    }

    if (/\berror TS\d+:/.test(line)) {
      problems.push(`Unrecognized error line: ${line}`)
    }
  }

  if (reported !== null && reported !== headers) {
    problems.push(
      `tsc reported ${reported} error${reported === 1 ? '' : 's'}, but tsc-baseline read ${headers}.`
    )
  }

  return problems
}
