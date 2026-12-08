import { readFileSync, writeFileSync } from 'fs'
import { isAbsolute, normalize, relative, sep } from 'path'
import { stripVTControlCharacters } from 'util'
import objectHash from 'object-hash'
import { isCodeFrameLine, matchPositionedError } from './diagnostics'

export const CURRENT_BASELINE_VERSION = 1

export interface ErrorSummary {
  code: string
  count: number
  file: string
  message?: string
}

export interface SpecificError {
  code: string
  column: number
  file: string
  line: number
  message: string
}

export interface OldBaselineFile {
  [hash: string]: ErrorSummary | SpecificError
}

export interface BaselineFile {
  meta: {
    baselineFileVersion: number
    exclude?: string[]
    ignoreMessages: boolean
  }
  // eslint-disable-next-line perfectionist/sort-interfaces
  errors: {
    [hash: string]: ErrorSummary
  }
}

export type SpecificErrorsMap = Map<string, SpecificError[]>
export type ErrorSummaryMap = Map<string, ErrorSummary>
export type GitLabErrorFormat = {
  check_name: string
  description: string
  fingerprint: string
  location: {
    lines: {
      begin: number
    }
    path: string
  }
  severity: string
}

export interface ParsingResult {
  errorSummaryMap: ErrorSummaryMap
  specificErrorsMap: SpecificErrorsMap
}

export enum ErrorFormat {
  GITLAB = 'gitlab',
  HUMAN = 'human'
}

type ErrorOptions = {
  exclude?: string[]
  ignoreMessages: boolean
  projectRoot?: string
}

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const patternToRegExp = (pattern: string): RegExp => {
  // `**` crosses path separators, a single `*` stays inside one segment. Only the
  // literal parts in between are escaped, so a pattern cannot inject a regex.
  const source = pattern
    .split('**')
    .map((part) => part.split('*').map(escapeRegExp).join('[^/]*'))
    .join('.*')

  return new RegExp(`^${source}$`, 's')
}

/**
 * Tells whether an error's file is covered by one of the exclusion patterns.
 *
 * - a pattern ending with `/` drops everything under that directory
 * - `*` matches within a path segment, `**` matches across segments
 * - anything else matches the path itself, or its trailing part, so a pattern
 *   works whether or not tsc reports paths from the repository root
 */
export const isFileExcluded = (file: string, patterns: string[]): boolean =>
  patterns.some((pattern) => {
    if (pattern.endsWith('/')) {
      return file.startsWith(pattern) || file.includes(`/${pattern}`)
    }

    if (pattern.includes('*')) {
      return patternToRegExp(pattern).test(file)
    }

    return file === pattern || file.endsWith(`/${pattern}`)
  })

/**
 * Rewrites the absolute paths tsc prints so they are relative to the project root.
 *
 * Both the file a diagnostic points at and the paths spelled out inside its
 * message feed the error hash. Left absolute, the same error hashes differently
 * depending on where the project is checked out, so a baseline only matches on
 * the machine that produced it. TS7016 is the common case: it names the module's
 * path in full.
 */
const toRelativePath = (file: string, projectRoot: string): string =>
  isAbsolute(file) ? relative(projectRoot, file) : file

const relativizeMessagePaths = (message: string, projectRoot: string): string =>
  message.split(`${projectRoot}${sep}`).join('')

// Hash just the error summary, not the count so that we can easily
// modify the count independently
const getErrorSummaryHash = (
  errorSummary: ErrorSummary,
  { ignoreMessages }: ErrorOptions
) => {
  const { code, file, message } = errorSummary
  if (ignoreMessages) {
    return objectHash({ code, file })
  }
  return objectHash({ code, file, message })
}

export const parseTypeScriptErrors = (
  errorLog: string,
  { ignoreMessages, exclude = [], projectRoot = process.cwd() }: ErrorOptions
): ParsingResult => {
  const lines = errorLog.split(/\r?\n/)
  const specificErrorsMap: SpecificErrorsMap = new Map<
    string,
    SpecificError[]
  >()
  const errorSummaryMap: ErrorSummaryMap = new Map<string, ErrorSummary>()

  const addSpecificErrorToMap = (
    filePathName: string,
    error: SpecificError
  ) => {
    const existingFile = specificErrorsMap.get(filePathName)
    if (existingFile) {
      existingFile.push(error)
    } else {
      specificErrorsMap.set(filePathName, [error])
    }
  }

  const addErrorToSummary = (error: SpecificError) => {
    const { file, code, message } = error
    let errorSummary: ErrorSummary = {
      file,
      code,
      count: 1
    }
    if (!ignoreMessages) {
      errorSummary.message = message
    }
    const key = getErrorSummaryHash(errorSummary, { ignoreMessages })

    const existingError = errorSummaryMap.get(key)
    if (existingError) {
      errorSummary = { ...existingError }
      errorSummary.count += 1
    }
    errorSummaryMap.set(key, errorSummary)
  }

  // tsc prints the details of an error on indented lines below it. They are part
  // of the message: without them, two errors sharing a first line hash to the
  // same entry, so adding one to the baseline silently hides the other.
  const errors: SpecificError[] = []
  let currentError: SpecificError | null = null

  for (const rawLine of lines) {
    const line = stripVTControlCharacters(rawLine)
    const match = isCodeFrameLine(rawLine) ? null : matchPositionedError(line)

    if (!match) {
      // Pretty output follows the message with a blank line, then an indented
      // code frame and related information. Those are not part of the message,
      // and plain output never prints them, so stop at the blank line.
      if (line.trim() === '') {
        currentError = null
      } else if (currentError && /^\s+\S/.test(line)) {
        currentError.message += `\n${relativizeMessagePaths(
          line.trimEnd(),
          projectRoot
        )}`
      }
      continue
    }

    const {
      file: reportedFile,
      line: lineStr,
      column: columnStr,
      code,
      message
    } = match

    // Reset first, so that the detail lines of an excluded error are dropped
    // with it rather than appended to the error above
    currentError = null

    // Relativized before the exclusion test, so a pattern written against the
    // project root still matches when tsc reports absolute paths
    const file = toRelativePath(reportedFile, projectRoot)

    if (isFileExcluded(file, exclude)) {
      continue
    }

    currentError = {
      file,
      code,
      message: relativizeMessagePaths(message, projectRoot),
      line: parseInt(lineStr),
      column: parseInt(columnStr)
    }
    errors.push(currentError)
  }

  // Summaries are built once every message is complete, as the hash depends on it
  for (const error of errors) {
    addSpecificErrorToMap(error.file, error)
    addErrorToSummary(error)
  }

  return { specificErrorsMap, errorSummaryMap }
}

export const writeTypeScriptErrorsToFile = (
  map: ErrorSummaryMap,
  filepath: string,
  errorOptions: ErrorOptions
): void => {
  const newBaselineFile: BaselineFile = {
    meta: {
      baselineFileVersion: CURRENT_BASELINE_VERSION,
      // Recorded so that `check` applies the same exclusions as `save` did,
      // and only written when set, to leave existing baseline files untouched
      ...(errorOptions.exclude?.length
        ? { exclude: errorOptions.exclude }
        : {}),
      ignoreMessages: errorOptions.ignoreMessages
    },
    errors: Object.fromEntries(map)
  }
  writeFileSync(filepath, JSON.stringify(newBaselineFile, null, 2))
}

export const readBaselineErrorsFile = (
  filepath: string
): BaselineFile | OldBaselineFile => {
  const text = readFileSync(filepath, {
    encoding: 'utf-8'
  })
  return JSON.parse(text)
}

export const getBaselineFileVersion = (
  baselineFile: BaselineFile | OldBaselineFile
) => {
  if (
    typeof baselineFile?.meta === 'object' &&
    'baselineFileVersion' in baselineFile?.meta
  ) {
    return baselineFile?.meta?.baselineFileVersion
  }
  return 0
}

export const isBaselineVersionCurrent = (
  baselineFile: BaselineFile | OldBaselineFile
): baselineFile is BaselineFile => {
  return getBaselineFileVersion(baselineFile) === CURRENT_BASELINE_VERSION
}

export const getErrorSummaryMap = (baselineFile: BaselineFile) => {
  return new Map(Object.entries(baselineFile.errors))
}

export const getNewErrors = (
  oldErrors: ErrorSummaryMap,
  newErrors: ErrorSummaryMap
): ErrorSummaryMap => {
  const result = new Map<string, ErrorSummary>()

  for (const [id, error] of newErrors) {
    if (!oldErrors.has(id)) {
      result.set(id, error)
    } else {
      const oldErrCount = oldErrors.get(id)?.count ?? 0
      const newErrCount = newErrors.get(id)?.count ?? 0
      if (oldErrCount < newErrCount) {
        const newErrors = { ...error, count: newErrCount - oldErrCount }
        result.set(id, newErrors)
      }
    }
  }

  return result
}

export const readChangedFilesFile = (filepath: string): string[] =>
  readFileSync(filepath, { encoding: 'utf-8' })
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

/**
 * Keeps only the errors located in one of the given files.
 *
 * A changed file matches an error when both paths are equal, or when the changed
 * path ends with the error path. The second case covers the common setup where
 * the file list comes from `git diff --name-only` (paths relative to the repo)
 * while tsc ran in a subdirectory and reports paths relative to that directory.
 */
export const filterErrorsByFiles = (
  errors: ErrorSummaryMap,
  changedFiles: string[]
): ErrorSummaryMap => {
  const normalized = changedFiles.map((file) => normalize(file))

  const isChanged = (errorFile: string): boolean => {
    const file = normalize(errorFile)
    return normalized.some(
      (changed) => changed === file || changed.endsWith(`/${file}`)
    )
  }

  return new Map(
    Array.from(errors).filter(([, error]) => isChanged(error.file))
  )
}

export const getTotalErrorsCount = (errorMap: ErrorSummaryMap): number =>
  // NOTE: Previously, this was written with an array spread, but there was a bug
  // with the previous bundler (microbundle) that was incorrectly compiling that
  // (see: https://github.com/TimMikeladze/tsc-baseline/issues/21). Kept as-is since
  // Array.from is equally clear.
  Array.from(errorMap.values()).reduce((sum, info) => sum + info.count, 0)

export const toHumanReadableText = (
  errorSummaryMap: ErrorSummaryMap,
  specificErrorMap: SpecificErrorsMap,
  errorOptions: ErrorOptions,
  isReportingUnmatchedErrors = false
): string => {
  let log = ''

  for (const [key, error] of errorSummaryMap) {
    const specificErrors = getSpecificErrorsMatchingSummary(
      error,
      specificErrorMap,
      errorOptions
    )

    log += `File: ${error.file}\n`
    if (error.message) {
      log += `Message: ${error.message}\n`
    }
    log += `Code: ${error.code}\n`
    log += `Hash: ${key}\n`

    if (!isReportingUnmatchedErrors) {
      log += `Count of new errors: ${error.count}\n`
      log += `${specificErrors.length} current error${
        specificErrors.length === 1 ? '' : 's'
      }:\n`

      log += specificErrors
        .map(
          (specificError) =>
            `${specificError.file}(${specificError.line},${specificError.column})`
        )
        .join('\n')
    }

    log += '\n\n'
  }

  return log.trim()
}

export const getSpecificErrorsMatchingSummary = (
  errorSummary: ErrorSummary,
  specificErrorsMap: SpecificErrorsMap,
  errorOptions: ErrorOptions
): SpecificError[] => {
  return (
    specificErrorsMap
      .get(errorSummary.file)
      ?.filter(
        (specificError) =>
          specificError.file === errorSummary.file &&
          (errorOptions.ignoreMessages
            ? true
            : specificError.message === errorSummary.message) &&
          specificError.code === errorSummary.code
      ) || []
  )
}

export const addHashToBaseline = (hash: string, filepath: string): void => {
  const baselineErrorsFile = readBaselineErrorsFile(filepath)
  if (!isBaselineVersionCurrent(baselineErrorsFile)) {
    throw new Error(
      'The .tsc-baseline.json is not current. Please make sure your packages are up to date and save a new baseline file'
    )
  }

  const oldErrors = getErrorSummaryMap(baselineErrorsFile)
  const newErrors = new Map<string, ErrorSummary>()

  for (const [key, error] of oldErrors) {
    newErrors.set(key, error)
  }

  newErrors.set(hash, {
    code: '0000',
    file: '0000',
    message: '0000',
    count: 1
  })

  writeTypeScriptErrorsToFile(newErrors, filepath, {
    ignoreMessages: baselineErrorsFile.meta.ignoreMessages
  })
}

export const toGitLabOutputFormat = (
  errorSummaryMap: ErrorSummaryMap,
  specificErrorMap: SpecificErrorsMap,
  errorOptions: ErrorOptions
): string => {
  const result: GitLabErrorFormat[] = []

  for (const [key, error] of errorSummaryMap.entries()) {
    const specificErrors: SpecificError[] = getSpecificErrorsMatchingSummary(
      error,
      specificErrorMap,
      errorOptions
    )

    specificErrors.forEach((specificError: SpecificError, index: number) => {
      result.push(<GitLabErrorFormat>{
        description: specificError.message,
        check_name: 'typescript-errors',
        fingerprint: `${key}-${index}`,
        severity: 'minor',
        location: {
          path: specificError.file,
          lines: {
            begin: specificError.line
          }
        }
      })
    })
  }

  return JSON.stringify(result, null, 2)
}
