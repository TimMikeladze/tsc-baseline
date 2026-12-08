import { describe, it, expect, beforeAll, afterAll } from 'vitest'

import fs from 'fs'
import { resolve } from 'path'
import {
  BaselineFile,
  parseTypeScriptErrors,
  ErrorSummary,
  writeTypeScriptErrorsToFile,
  readBaselineErrorsFile,
  getBaselineFileVersion,
  getErrorSummaryMap,
  getNewErrors,
  getTotalErrorsCount,
  filterErrorsByFiles,
  isFileExcluded,
  toHumanReadableText,
  toGitLabOutputFormat,
  addHashToBaseline,
  SpecificError,
  SpecificErrorsMap,
  ErrorSummaryMap,
  GitLabErrorFormat
} from '../src'
import { findUnreadErrors } from '../src/diagnostics'

const readFixture = (name: string) =>
  fs.readFileSync(resolve(__dirname, 'fixtures', name), 'utf-8')

describe('Utility Functions', () => {
  let tempDir: string

  beforeAll(() => {
    tempDir = fs.mkdtempSync('test-dir-')
  })

  afterAll(() => {
    fs.rmSync(tempDir, { recursive: true })
  })

  it('parseTypeScriptErrors correctly parses errors', () => {
    const errorLog = `warning package.json: License should be a valid SPDX license expression
error Command failed with exit code 2.
yarn run v1.22.19
$ /Users/tim/workspace/tsc-baseline/node_modules/.bin/tsc
src/util.ts(35,7): error TS1005: ',' expected.
src/util.ts(35,12): error TS1389: 'if' is not allowed as a variable declaration name.
src/util.ts(40,3): error TS1128: Declaration or statement expected.
src/util.ts(43,1): error TS1128: Declaration or statement expected.
src/util.ts(81,1): error TS1128: Declaration or statement expected.
src/somethingElse.ts(2,1): error TS1128: Declaration or statement expected.
info Visit https://yarnpkg.com/en/docs/cli/run for documentation about this command.`

    const { specificErrorsMap, errorSummaryMap } = parseTypeScriptErrors(
      errorLog,
      { ignoreMessages: false }
    )

    expect(specificErrorsMap.size).toBe(2)
    const utilFileErrors = specificErrorsMap.get('src/util.ts')
    if (!utilFileErrors)
      throw new Error(
        'Could not find the errors for the util.ts file in the fake test data.'
      )
    const firstError: SpecificError = utilFileErrors[0]
    if (!firstError) {
      throw new Error(
        'Could not find the first error for the util.ts file in the fake test data.'
      )
    }
    expect(firstError.code).toBe('TS1005')
    expect(firstError.message).toBe("',' expected.")
    expect(firstError.file).toBe('src/util.ts')
    expect(firstError.line).toBe(35)
    expect(firstError.column).toBe(7)

    const errorTs1128 = Array.from(errorSummaryMap.values()).find(
      (summary) => summary.code === 'TS1128'
    )
    if (!errorTs1128) {
      throw new Error('Could not find error TS1128 in the parsed result.')
    }
    expect(errorTs1128.message).toBe('Declaration or statement expected.')
    expect(errorTs1128.file).toBe('src/util.ts')
    expect(errorTs1128.count).toBe(3)
  })

  it('parseTypeScriptErrors includes the indented details of an error', () => {
    const errorLog = `src/a.ts(5,7): error TS2322: Type '(e: { kind: "b"; }) => void' is not assignable to type 'Handler'.
  Types of parameters 'e' and 'e' are incompatible.
    Type '{ kind: "a"; }' is not assignable to type '{ kind: "b"; }'.
      Types of property 'kind' are incompatible.
        Type '"a"' is not assignable to type '"b"'.
src/a.ts(8,7): error TS2739: Type '{ x: number; }' is missing the following properties from type 'Big': y, z`

    const { specificErrorsMap } = parseTypeScriptErrors(errorLog, {
      ignoreMessages: false
    })

    const errors = specificErrorsMap.get('src/a.ts')
    if (!errors) {
      throw new Error('Could not find the errors for src/a.ts.')
    }

    expect(errors[0].message).toBe(
      `Type '(e: { kind: "b"; }) => void' is not assignable to type 'Handler'.
  Types of parameters 'e' and 'e' are incompatible.
    Type '{ kind: "a"; }' is not assignable to type '{ kind: "b"; }'.
      Types of property 'kind' are incompatible.
        Type '"a"' is not assignable to type '"b"'.`
    )
    expect(errors[1].message).toBe(
      "Type '{ x: number; }' is missing the following properties from type 'Big': y, z"
    )
  })

  it('parseTypeScriptErrors keeps errors apart when only their details differ', () => {
    const errorLog = `src/a.ts(5,7): error TS2322: Type 'X' is not assignable to type 'Y'.
  Types of property 'a' are incompatible.
src/a.ts(9,7): error TS2322: Type 'X' is not assignable to type 'Y'.
  Types of property 'b' are incompatible.`

    const { errorSummaryMap } = parseTypeScriptErrors(errorLog, {
      ignoreMessages: false
    })

    // Both errors share a first line. Without their details they would collapse
    // into a single baseline entry, hiding one of the two.
    expect(errorSummaryMap.size).toBe(2)
    expect(getTotalErrorsCount(errorSummaryMap)).toBe(2)
  })

  it('parseTypeScriptErrors ignores unindented lines between errors', () => {
    const errorLog = `yarn run v1.22.19
$ tsc
src/a.ts(1,1): error TS1005: ',' expected.
  This detail belongs to the error above.
error Command failed with exit code 2.
info Visit https://yarnpkg.com/en/docs/cli/run for documentation about this command.`

    const { specificErrorsMap } = parseTypeScriptErrors(errorLog, {
      ignoreMessages: false
    })

    const errors = specificErrorsMap.get('src/a.ts')
    if (!errors) {
      throw new Error('Could not find the errors for src/a.ts.')
    }

    expect(errors[0].message).toBe(
      "',' expected.\n  This detail belongs to the error above."
    )
  })

  it.each(['\u2028', '\u2029'])(
    'parses positioned diagnostics with a Unicode line separator %j',
    (separator) => {
      const file = `src/odd${separator}name.ts`
      const message = `Type 'x${separator}y' is not assignable to type 'number'.`
      const output = `${file}(1,2): error TS2322: ${message}\r\n`
      const { specificErrorsMap } = parseTypeScriptErrors(output, {
        ignoreMessages: false
      })

      expect(specificErrorsMap.get(file)).toEqual([
        { file, message, code: 'TS2322', line: 1, column: 2 }
      ])
      expect(
        parseTypeScriptErrors(output, {
          ignoreMessages: false,
          exclude: ['src/**name.ts']
        }).errorSummaryMap.size
      ).toBe(0)
    }
  )

  describe('pretty compiler output', () => {
    // Both fixtures come from the same project, run through typescript 6.0.3
    // with --pretty false and --pretty true
    const plain = readFixture('tsc-plain.txt')
    const pretty = readFixture('tsc-pretty.txt')

    it('reads the same errors as the plain output', () => {
      const fromPlain = parseTypeScriptErrors(plain, { ignoreMessages: false })
      const fromPretty = parseTypeScriptErrors(pretty, {
        ignoreMessages: false
      })

      expect(getTotalErrorsCount(fromPretty.errorSummaryMap)).toBe(7)
      // Equal maps mean equal hashes, so a baseline saved from one form
      // matches a check run with the other
      expect(fromPretty.errorSummaryMap).toEqual(fromPlain.errorSummaryMap)
      expect(fromPretty.specificErrorsMap).toEqual(fromPlain.specificErrorsMap)
    })

    it('keeps the code frame and related information out of the message', () => {
      const { specificErrorsMap } = parseTypeScriptErrors(pretty, {
        ignoreMessages: false
      })

      expect(specificErrorsMap.get('src/c.ts')?.[0].message).toBe(
        `Type '(a: number) => void' is not assignable to type '(a: string) => void'.
  Types of parameters 'a' and 'a' are incompatible.
    Type 'string' is not assignable to type 'number'.`
      )
      expect(specificErrorsMap.get('src/a.ts')?.[1].message).toBe(
        "Type 'string' is not assignable to type 'number'."
      )
    })
  })

  describe('findUnreadErrors', () => {
    it('accepts plain and pretty output', () => {
      expect(findUnreadErrors(readFixture('tsc-plain.txt'))).toEqual([])
      expect(findUnreadErrors(readFixture('tsc-pretty.txt'))).toEqual([])
    })

    it('reports an error line in a format it cannot read', () => {
      expect(
        findUnreadErrors(
          "src/a.ts@1@7 error TS2322: Type 'string' is not assignable to type 'number'."
        )
      ).toEqual([
        "Unrecognized error line: src/a.ts@1@7 error TS2322: Type 'string' is not assignable to type 'number'."
      ])
    })

    it('reports a summary count that does not match the errors read', () => {
      expect(
        findUnreadErrors(
          "src/a.ts(1,7): error TS2322: Type 'string' is not assignable to type 'number'.\n\nFound 2 errors in the same file, starting at: src/a.ts:1"
        )
      ).toEqual(['tsc reported 2 errors, but tsc-baseline read 1.'])
    })

    it('skips error-shaped text inside a code frame', () => {
      const output = [
        "\x1b[96msrc/a.ts\x1b[0m:\x1b[93m1\x1b[0m:\x1b[93m7\x1b[0m - \x1b[91merror\x1b[0m\x1b[90m TS2322: \x1b[0mType 'string' is not assignable to type 'number'.",
        '',
        "\x1b[7m1\x1b[0m const a: number = 'x(1,1): error TS1005: nope'",
        '\x1b[7m \x1b[0m \x1b[91m      ~\x1b[0m',
        '',
        'Found 1 error in src/a.ts\x1b[90m:1\x1b[0m'
      ].join('\n')

      expect(findUnreadErrors(output)).toEqual([])
      expect(
        getTotalErrorsCount(
          parseTypeScriptErrors(output, { ignoreMessages: false })
            .errorSummaryMap
        )
      ).toBe(1)
    })
  })

  describe('isFileExcluded', () => {
    it('excludes everything under a directory pattern', () => {
      expect(isFileExcluded('src/generated/api.ts', ['src/generated/'])).toBe(
        true
      )
      expect(isFileExcluded('packages/web/dist/a.ts', ['dist/'])).toBe(true)
      expect(isFileExcluded('src/generated.ts', ['src/generated/'])).toBe(false)
    })

    it('matches a single star within a path segment only', () => {
      expect(isFileExcluded('src/a.gen.ts', ['src/*.gen.ts'])).toBe(true)
      expect(isFileExcluded('src/nested/a.gen.ts', ['src/*.gen.ts'])).toBe(
        false
      )
    })

    it('matches a double star across path segments', () => {
      expect(isFileExcluded('src/nested/a.gen.ts', ['src/**/*.gen.ts'])).toBe(
        true
      )
    })

    it('matches an exact path or its trailing part', () => {
      expect(isFileExcluded('src/a.ts', ['src/a.ts'])).toBe(true)
      expect(isFileExcluded('packages/web/src/a.ts', ['src/a.ts'])).toBe(true)
      expect(isFileExcluded('src/ab.ts', ['src/a.ts'])).toBe(false)
    })

    it('treats regex characters in a pattern literally', () => {
      expect(isFileExcluded('src/a+b.ts', ['src/a+b.ts'])).toBe(true)
      expect(isFileExcluded('src/axb.ts', ['src/a+b.ts'])).toBe(false)
      expect(isFileExcluded('src/axxb.ts', ['src/a.*b.ts'])).toBe(false)
    })

    it('excludes nothing when no pattern is given', () => {
      expect(isFileExcluded('src/a.ts', [])).toBe(false)
    })
  })

  it('parseTypeScriptErrors skips errors in excluded files', () => {
    const errorLog = `src/generated/api.ts(1,1): error TS2322: Type 'string' is not assignable to type 'number'.
src/util.ts(2,2): error TS1128: Declaration or statement expected.`

    const { specificErrorsMap, errorSummaryMap } = parseTypeScriptErrors(
      errorLog,
      { ignoreMessages: false, exclude: ['src/generated/'] }
    )

    expect(specificErrorsMap.size).toBe(1)
    expect(specificErrorsMap.has('src/generated/api.ts')).toBe(false)
    expect(getTotalErrorsCount(errorSummaryMap)).toBe(1)
  })

  it('drops the indented details of an excluded error', () => {
    const errorLog = `src/util.ts(1,1): error TS1128: Declaration or statement expected.
src/generated/api.ts(2,2): error TS2322: Type 'string' is not assignable to type 'number'.
  Types of property 'a' are incompatible.`

    const { specificErrorsMap } = parseTypeScriptErrors(errorLog, {
      ignoreMessages: false,
      exclude: ['src/generated/']
    })

    // The excluded error is gone, and its detail lines have not been appended
    // to the error printed above it
    expect(specificErrorsMap.has('src/generated/api.ts')).toBe(false)
    expect(specificErrorsMap.get('src/util.ts')?.[0].message).toBe(
      'Declaration or statement expected.'
    )
  })

  describe('absolute paths', () => {
    const projectRoot = resolve('/workspace/app')

    it('reports the file relative to the project root', () => {
      const errorLog = `${projectRoot}/src/util.ts(1,1): error TS1128: Declaration or statement expected.`

      const { specificErrorsMap } = parseTypeScriptErrors(errorLog, {
        ignoreMessages: false,
        projectRoot
      })

      expect(specificErrorsMap.has('src/util.ts')).toBe(true)
    })

    it('strips the project root from inside the message', () => {
      const errorLog = `src/api.ts(1,1): error TS7016: Could not find a declaration file for module 'x'. '${projectRoot}/node_modules/x/index.js' implicitly has an 'any' type.`

      const { specificErrorsMap } = parseTypeScriptErrors(errorLog, {
        ignoreMessages: false,
        projectRoot
      })

      expect(specificErrorsMap.get('src/api.ts')?.[0].message).toBe(
        "Could not find a declaration file for module 'x'. 'node_modules/x/index.js' implicitly has an 'any' type."
      )
    })

    it('strips the project root from the indented detail lines', () => {
      const errorLog = `src/api.ts(1,1): error TS2322: Type 'A' is not assignable to type 'B'.
  The types returned by '${projectRoot}/src/b.ts' differ.`

      const { specificErrorsMap } = parseTypeScriptErrors(errorLog, {
        ignoreMessages: false,
        projectRoot
      })

      expect(specificErrorsMap.get('src/api.ts')?.[0].message).toBe(
        `Type 'A' is not assignable to type 'B'.
  The types returned by 'src/b.ts' differ.`
      )
    })

    // The point of the whole thing: a baseline saved from one checkout has to
    // match the same error reported from another
    it('hashes an error identically whether tsc reports it absolutely or not', () => {
      const absolute = `${projectRoot}/src/api.ts(1,1): error TS7016: Could not find a declaration file for module 'x'. '${projectRoot}/node_modules/x/index.js' implicitly has an 'any' type.`
      const relative = `src/api.ts(1,1): error TS7016: Could not find a declaration file for module 'x'. 'node_modules/x/index.js' implicitly has an 'any' type.`

      const fromAbsolute = parseTypeScriptErrors(absolute, {
        ignoreMessages: false,
        projectRoot
      }).errorSummaryMap
      const fromRelative = parseTypeScriptErrors(relative, {
        ignoreMessages: false,
        projectRoot
      }).errorSummaryMap

      expect([...fromAbsolute.keys()]).toEqual([...fromRelative.keys()])
    })

    // A wildcard pattern is anchored on the whole path, so it only matches once
    // the leading project root is gone
    it('applies exclusion patterns to the relative path', () => {
      const errorLog = `${projectRoot}/src/generated/api.ts(1,1): error TS1128: Declaration or statement expected.`

      const { specificErrorsMap } = parseTypeScriptErrors(errorLog, {
        ignoreMessages: false,
        exclude: ['src/*/api.ts'],
        projectRoot
      })

      expect(specificErrorsMap.size).toBe(0)
    })
  })

  it('writeTypeScriptErrorsToFile correctly writes errors to a file', () => {
    const errorMap = new Map<string, ErrorSummary>()
    errorMap.set('8d4f5b0a6c282e236e4f437a50410d72', {
      code: 'error1234',
      message: 'An error message for TS1234',
      file: 'example.ts',
      count: 2
    })

    const filePath = resolve(tempDir, 'test-errors.json')
    writeTypeScriptErrorsToFile(errorMap, filePath, { ignoreMessages: false })

    const fileContent = fs.readFileSync(filePath, 'utf-8')
    const parsedContent = JSON.parse(fileContent)
    expect(parsedContent).toEqual({
      meta: {
        baselineFileVersion: 1,
        ignoreMessages: false
      },
      errors: {
        '8d4f5b0a6c282e236e4f437a50410d72': {
          code: 'error1234',
          message: 'An error message for TS1234',
          file: 'example.ts',
          count: 2
        }
      }
    })
  })

  it('getBaselineFileVersion assigns a version of 0 to versions before meta field in file', () => {
    const version = getBaselineFileVersion({
      '8d4f5b0a6c282e236e4f437a50410d72': {
        code: 'error1234',
        message: 'An error message for TS1234',
        file: 'example.ts',
        count: 2
      }
    })
    expect(version).toBe(0)
  })

  it('correctly reads errors from a baseline file with associated utilities', () => {
    const filePath = resolve(tempDir, 'test-errors.json')
    fs.writeFileSync(
      filePath,
      JSON.stringify(
        {
          meta: {
            baselineFileVersion: 1,
            ignoreMessages: false
          },
          errors: {
            '8d4f5b0a6c282e236e4f437a50410d72': {
              code: 'error1234',
              message: 'An error message for TS1234',
              file: 'example.ts',
              count: 2
            }
          }
        },
        null,
        2
      )
    )
    const baselineFile = readBaselineErrorsFile(filePath)
    const errorMap = getErrorSummaryMap(baselineFile as BaselineFile)
    expect(errorMap.size).toBe(1)
    const errorInfo = errorMap.get(
      '8d4f5b0a6c282e236e4f437a50410d72'
    ) as ErrorSummary
    expect(errorInfo.code).toBe('error1234')
    expect(errorInfo.message).toBe('An error message for TS1234')
    expect(errorInfo.file).toBe('example.ts')
    expect(errorInfo.count).toBe(2)
  })

  it('should return new errors', () => {
    const oldErrors = new Map<string, ErrorSummary>([
      [
        'error1',
        {
          code: 'error1',
          file: 'file1.ts',
          count: 2,
          message: 'Error 1'
        }
      ]
    ])

    const newErrors = new Map<string, ErrorSummary>([
      [
        'error1',
        {
          code: 'error1',
          file: 'file1.ts',
          count: 2,
          message: 'Error 1'
        }
      ],
      [
        'error2',
        {
          code: 'error2',
          file: 'file2.ts',
          count: 1,
          message: 'Error 2'
        }
      ],
      [
        'error3',
        {
          code: 'error3',
          file: 'file3.ts',
          count: 1,
          message: 'Error 3'
        }
      ]
    ])

    const result = getNewErrors(oldErrors, newErrors)

    expect(result.size).toBe(2) // error2 and error3 are new errors
    expect(result.get('error2')).toEqual(newErrors.get('error2'))
    expect(result.get('error3')).toEqual(newErrors.get('error3'))
  })

  it('should return a new error if the number of those errors has increased', () => {
    const oldErrors = new Map<string, ErrorSummary>([
      [
        'error1',
        {
          code: 'error1',
          file: 'file1.ts',
          count: 1,
          message: 'Error 1'
        }
      ]
    ])

    const newErrors = new Map<string, ErrorSummary>([
      [
        'error1',
        {
          code: 'error1',
          file: 'file1.ts',
          count: 5,
          message: 'Error 1'
        }
      ]
    ])

    const result = getNewErrors(oldErrors, newErrors)

    expect(result.size).toBe(1) // error2 and error3 are new errors
    expect(result.get('error1')).toEqual({
      code: 'error1',
      file: 'file1.ts',
      count: 4,
      message: 'Error 1'
    })
  })

  it('should return an empty map if there are no new errors', () => {
    const oldErrors = new Map<string, ErrorSummary>([
      [
        'error1',
        {
          code: 'error1',
          file: 'file1.ts',
          count: 1,
          message: 'Error 1'
        }
      ]
    ])

    const newErrors = new Map<string, ErrorSummary>([
      [
        'error1',
        {
          code: 'error1',
          file: 'file1.ts',
          count: 1,
          message: 'Error 1'
        }
      ]
    ])

    const result = getNewErrors(oldErrors, newErrors)

    expect(result.size).toBe(0) // No new errors
  })

  it('counts all errors properly', () => {
    const newErrors = new Map<string, ErrorSummary>([
      [
        'error1',
        {
          code: 'error1',
          file: 'file1.ts',
          count: 3,
          message: 'Error 1'
        }
      ],
      [
        'error2',
        {
          code: 'error2',
          file: 'file2.ts',
          count: 1,
          message: 'Error 2'
        }
      ],
      [
        'error3',
        {
          code: 'error3',
          file: 'file3.ts',
          count: 1,
          message: 'Error 3'
        }
      ]
    ])
    expect(getTotalErrorsCount(newErrors)).toBe(5)
  })

  describe('filterErrorsByFiles', () => {
    const errors = new Map<string, ErrorSummary>([
      [
        'error1',
        { code: 'error1', file: 'src/a.ts', count: 1, message: 'Error 1' }
      ],
      [
        'error2',
        { code: 'error2', file: 'src/b.ts', count: 2, message: 'Error 2' }
      ]
    ])

    it('keeps only the errors located in the given files', () => {
      const result = filterErrorsByFiles(errors, ['src/a.ts'])

      expect(Array.from(result.keys())).toEqual(['error1'])
    })

    it('matches when the changed path carries a directory prefix', () => {
      // `git diff --name-only` reports paths from the repo root, while tsc run
      // in a subdirectory reports them from that subdirectory.
      const result = filterErrorsByFiles(errors, ['packages/web/src/b.ts'])

      expect(Array.from(result.keys())).toEqual(['error2'])
    })

    it('returns an empty map when no file matches', () => {
      expect(filterErrorsByFiles(errors, ['src/other.ts']).size).toBe(0)
      expect(filterErrorsByFiles(errors, []).size).toBe(0)
    })

    it('does not match on a partial file name', () => {
      expect(filterErrorsByFiles(errors, ['src/aa.ts']).size).toBe(0)
    })
  })

  it('should format error map to human-readable text', () => {
    const specificErrorsMap: SpecificErrorsMap = new Map([
      [
        'file1.ts',
        [
          {
            code: 'E001',
            file: 'file1.ts',
            message: 'Syntax error',
            line: 1,
            column: 2
          },
          {
            code: 'E001',
            file: 'file1.ts',
            message: 'Syntax error',
            line: 3,
            column: 4
          }
        ]
      ],
      [
        'file2.ts',
        [
          {
            code: 'E002',
            file: 'file2.ts',
            message: 'Type mismatch',
            line: 5,
            column: 6
          }
        ]
      ]
    ])

    const errorSummaryMap: ErrorSummaryMap = new Map([
      [
        'f3f953ce4418dad07eb9aa5df5d846ffdf8f4b4d',
        {
          code: 'E001',
          file: 'file1.ts',
          message: 'Syntax error',
          count: 2
        }
      ],
      [
        '08f2382addc40a426eec5ac4f57c144143460680',
        {
          code: 'E002',
          file: 'file2.ts',
          message: 'Type mismatch',
          count: 1
        }
      ]
    ])

    const expectedOutput = `
File: file1.ts
Message: Syntax error
Code: E001
Hash: f3f953ce4418dad07eb9aa5df5d846ffdf8f4b4d
Count of new errors: 2
2 current errors:
file1.ts(1,2)
file1.ts(3,4)

File: file2.ts
Message: Type mismatch
Code: E002
Hash: 08f2382addc40a426eec5ac4f57c144143460680
Count of new errors: 1
1 current error:
file2.ts(5,6)
    `.trim() // Remove leading newline

    const result = toHumanReadableText(errorSummaryMap, specificErrorsMap, {
      ignoreMessages: false
    })
    expect(result).toBe(expectedOutput)
  })

  it('validate gitlab error-format', () => {
    const specificErrorsMap: SpecificErrorsMap = new Map([
      [
        'file1.ts',
        [
          {
            code: 'E001',
            file: 'file1.ts',
            message: 'Syntax error',
            line: 1,
            column: 2
          },
          {
            code: 'E001',
            file: 'file1.ts',
            message: 'Syntax error',
            line: 3,
            column: 4
          }
        ]
      ],
      [
        'file2.ts',
        [
          {
            code: 'E002',
            file: 'file2.ts',
            message: 'Type mismatch',
            line: 5,
            column: 6
          }
        ]
      ]
    ])

    const errorSummaryMap: ErrorSummaryMap = new Map([
      [
        'f3f953ce4418dad07eb9aa5df5d846ffdf8f4b4d',
        {
          code: 'E001',
          file: 'file1.ts',
          message: 'Syntax error',
          count: 2
        }
      ],
      [
        '08f2382addc40a426eec5ac4f57c144143460680',
        {
          code: 'E002',
          file: 'file2.ts',
          message: 'Type mismatch',
          count: 1
        }
      ]
    ])

    const result: GitLabErrorFormat[] = JSON.parse(
      toGitLabOutputFormat(errorSummaryMap, specificErrorsMap, {
        ignoreMessages: false
      })
    )

    expect(result).toEqual<GitLabErrorFormat[]>([
      {
        description: 'Syntax error',
        check_name: 'typescript-errors',
        fingerprint: 'f3f953ce4418dad07eb9aa5df5d846ffdf8f4b4d-0',
        severity: 'minor',
        location: {
          path: 'file1.ts',
          lines: {
            begin: 1
          }
        }
      },
      {
        description: 'Syntax error',
        check_name: 'typescript-errors',
        fingerprint: 'f3f953ce4418dad07eb9aa5df5d846ffdf8f4b4d-1',
        severity: 'minor',
        location: {
          path: 'file1.ts',
          lines: {
            begin: 3
          }
        }
      },
      {
        description: 'Type mismatch',
        check_name: 'typescript-errors',
        fingerprint: '08f2382addc40a426eec5ac4f57c144143460680-0',
        severity: 'minor',
        location: {
          path: 'file2.ts',
          lines: {
            begin: 5
          }
        }
      }
    ])
  })

  it('add hash to baseline', () => {
    const errorMap = new Map<string, ErrorSummary>()
    errorMap.set('8d4f5b0a6c282e236e4f437a50410d72', {
      code: 'error1234',
      message: 'An error message for TS1234',
      file: 'example.ts',
      count: 1
    })

    const filePath = resolve(tempDir, 'test-errors.json')
    writeTypeScriptErrorsToFile(errorMap, filePath, { ignoreMessages: false })

    addHashToBaseline('hash1234', filePath)

    const fileContent = fs.readFileSync(filePath, 'utf-8')
    const parsedContent = JSON.parse(fileContent)
    expect(parsedContent).toEqual({
      meta: {
        baselineFileVersion: 1,
        ignoreMessages: false
      },
      errors: {
        '8d4f5b0a6c282e236e4f437a50410d72': {
          code: 'error1234',
          message: 'An error message for TS1234',
          file: 'example.ts',
          count: 1
        },
        hash1234: {
          code: '0000',
          file: '0000',
          message: '0000',
          count: 1
        }
      }
    })
  })

  it('does not show errors that have simply moved as new errors', () => {
    const originalErrorLog = `warning package.json: License should be a valid SPDX license expression
error Command failed with exit code 2.
yarn run v1.22.19
$ /Users/tim/workspace/tsc-baseline/node_modules/.bin/tsc
src/util.ts(35,7): error TS1005: ',' expected.
src/util.ts(35,12): error TS1389: 'if' is not allowed as a variable declaration name.
src/util.ts(40,3): error TS1128: Declaration or statement expected.
src/util.ts(43,1): error TS1128: Declaration or statement expected.
src/util.ts(81,1): error TS1128: Declaration or statement expected.
info Visit https://yarnpkg.com/en/docs/cli/run for documentation about this command.`

    const originalErrorsParsingResult = parseTypeScriptErrors(
      originalErrorLog,
      { ignoreMessages: false }
    )

    const newErrorLog = `warning package.json: License should be a valid SPDX license expression
error Command failed with exit code 2.
yarn run v1.22.19
$ /Users/tim/workspace/tsc-baseline/node_modules/.bin/tsc
src/util.ts(35,7): error TS1005: ',' expected.
src/util.ts(35,22): error TS1389: 'if' is not allowed as a variable declaration name.
src/util.ts(42,3): error TS1128: Declaration or statement expected.
src/util.ts(43,1): error TS1128: Declaration or statement expected.
src/util.ts(181,1): error TS1128: Declaration or statement expected.
info Visit https://yarnpkg.com/en/docs/cli/run for documentation about this command.`

    const newErrorsParsingResult = parseTypeScriptErrors(newErrorLog, {
      ignoreMessages: false
    })

    const newErrors = getNewErrors(
      originalErrorsParsingResult.errorSummaryMap,
      newErrorsParsingResult.errorSummaryMap
    )

    expect(newErrors.size).toBe(0)
  })

  it('should properly count the number of new errors', () => {
    const originalErrorLog = `warning package.json: License should be a valid SPDX license expression
error Command failed with exit code 2.
yarn run v1.22.19
$ /Users/tim/workspace/tsc-baseline/node_modules/.bin/tsc
src/util.ts(35,12): error TS1389: 'if' is not allowed as a variable declaration name.
src/util.ts(40,3): error TS1128: Declaration or statement expected.
info Visit https://yarnpkg.com/en/docs/cli/run for documentation about this command.`

    const originalErrorsParsingResult = parseTypeScriptErrors(
      originalErrorLog,
      { ignoreMessages: false }
    )

    const newErrorLog = `warning package.json: License should be a valid SPDX license expression
error Command failed with exit code 2.
yarn run v1.22.19
$ /Users/tim/workspace/tsc-baseline/node_modules/.bin/tsc
src/util.ts(35,7): error TS1005: ',' expected.
src/util.ts(35,22): error TS1389: 'if' is not allowed as a variable declaration name.
src/util.ts(42,3): error TS1128: Declaration or statement expected.
src/util.ts(43,1): error TS1128: Declaration or statement expected.
src/util.ts(181,1): error TS1128: Declaration or statement expected.
info Visit https://yarnpkg.com/en/docs/cli/run for documentation about this command.`

    const newErrorsParsingResult = parseTypeScriptErrors(newErrorLog, {
      ignoreMessages: false
    })

    const newErrors = getNewErrors(
      originalErrorsParsingResult.errorSummaryMap,
      newErrorsParsingResult.errorSummaryMap
    )
    expect(newErrors.size).toBe(2)

    const newErrorValues = [...newErrors.values()]
    expect(newErrorValues[0].count).toBe(1) // TS1005 is a new error
    expect(newErrorValues[1].count).toBe(2) // There are 2 more TS1128 errors now
  })
})
