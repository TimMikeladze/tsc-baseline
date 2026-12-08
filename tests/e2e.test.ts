import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'

import fs from 'fs'
import path from 'path'
import { ExecException, exec, spawnSync } from 'child_process'
import { stripVTControlCharacters } from 'util'
import { ErrorFormat } from '../src'

/**
 * NOTE: This is the compiled CLI for this package to test that everything works end-to-end
 * and avoid bugs like this: https://github.com/TimMikeladze/tsc-baseline/issues/21
 *
 * You'll need to compile the CLI with `yarn build` and make sure it successfully compiles the
 * latest changes to be able to test them here.
 */
const CLI_PATH = path.resolve(__dirname, '../dist/cli.js')

let tempDir: string

const getBaselinePath = () => path.resolve(tempDir, '.tsc-baseline.json')

type CliOutput = {
  code: number
  error: ExecException | null
  stderr: string
  stdout: string
}

/**
 * A utility function for running the compiled CLI.
 *
 * @param input The CLI input command and arguments
 * @param stdin The string input passed to stdin for the CLI
 * @param cwd The directory to run the command from
 * @returns The output of the CLI including exit code, output error, stdout, and stderr
 *
 * Tips for using this:
 * - The input piped to stdin from the TypeScript output is not the same as what is
 *   seen in the terminal. To get this value on mac use `yarn type-check | pbcopy`
 * - Make sure the CLI has properly compiled and is up-to-date before running tests
 *   in this file.
 * - Logging in the CLI won't show up in the test, it will only show up in the
 *   returned `stdout`/`stderr` from this function
 */
const cli = (
  input: string,
  stdin: string | null = null,
  cwd = tempDir
): Promise<CliOutput> =>
  new Promise((resolve) => {
    const cliProcess = exec(
      `node ${CLI_PATH} ${input}`,
      { cwd },
      (error, stdout, stderr) => {
        resolve({
          code: error && error.code ? error.code : 0,
          error,
          stdout,
          stderr
        })
      }
    )
    // An empty string closes the pipe without writing any bytes.
    if (stdin !== null) {
      cliProcess.stdin?.write(stdin)
      cliProcess.stdin?.end()
    }
  })

/**
 * Utility function to remove leading indentation from a multi-line template string
 *
 * NOTE: This currently doesn't support string template expression variables
 */
const removeIndent = (strings: TemplateStringsArray) => {
  const lines = strings[0].split('\n')
  const firstActualLine = lines[1]
  if (!firstActualLine) {
    throw new Error('removeIndent expects more than 1 line of a string')
  }
  const leftPadding = firstActualLine.match(/\s+/)?.[0] ?? ''
  return lines.map((line) => line.substring(leftPadding.length)).join('\n')
}

const basicTsErrorOutput = `yarn run v1.22.22
$ tsc
src/util.ts(134,7): error TS2322: Type 'number' is not assignable to type 'string'.
info Visit https://yarnpkg.com/en/docs/cli/run for documentation about this command.`

describe('End-to-end tests', () => {
  beforeAll(() => {
    tempDir = fs.mkdtempSync('test-dir-')

    const builtOutputExists = fs.existsSync(CLI_PATH)
    if (!builtOutputExists) {
      throw new Error(
        [
          'The end-to-end tests require that this package is built.',
          '',
          'Run "yarn build" to build the package into the dist/ directory.'
        ].join('\n')
      )
    }
  })

  afterAll(() => {
    fs.rmSync(tempDir, { recursive: true })
  })

  afterEach(() => {
    if (fs.existsSync(getBaselinePath())) {
      fs.rmSync(getBaselinePath())
    }
  })

  it('has the expected output description and options when no arguments are passed', async () => {
    const output = await cli('')
    expect(output.stderr).toMatchInlineSnapshot(`
      "Usage: tsc-baseline [options] [command]

      Save a baseline of TypeScript errors and compare new errors against it.Useful
      for type-safe feature development in TypeScript projects that have a lot of
      errors. This tool will filter out errors that are already in the baseline and
      only show new errors.

      Options:
        -p --path <path>           Path to file to save baseline errors to. Defaults
                                   to .tsc-baseline.json
        --ignoreMessages           Ignores specific type error messages and only
                                   counts errors by code.
        --exclude <pattern>        Ignores errors in files matching this pattern.
                                   Repeat the flag for several patterns. A trailing
                                   "/" excludes a whole directory, "*" matches within
                                   a path segment and "**" across segments.
        -h, --help                 display help for command

      Commands:
        save [message]
        add [hash]
        check [options] [message]
        clear
        help [command]             display help for command
      "
    `)
  })

  describe('save', () => {
    it('replaces the baseline with no recorded errors when the pipe is empty', async () => {
      expect((await cli('save', basicTsErrorOutput)).code).toBe(0)
      const output = await cli('save', '')

      expect(output.error).toBeNull()
      expect(output.code).toBe(0)
      expect(output.stdout).toMatch(
        new RegExp(`Saved baseline errors to '${getBaselinePath()}'`)
      )
      expect(fs.existsSync(getBaselinePath())).toBe(true)
      expect(fs.readFileSync(getBaselinePath(), 'utf-8'))
        .toMatchInlineSnapshot(`
          "{
            "meta": {
              "baselineFileVersion": 1,
              "ignoreMessages": false
            },
            "errors": {}
          }"
        `)
    })

    it('leaves the baseline alone when stdin is disconnected', async () => {
      expect((await cli('save', basicTsErrorOutput)).code).toBe(0)
      const baseline = fs.readFileSync(getBaselinePath(), 'utf-8')

      const output = spawnSync(process.execPath, [CLI_PATH, 'save'], {
        cwd: tempDir,
        stdio: ['ignore', 'pipe', 'pipe']
      })

      expect(output.status).toBe(0)
      expect(fs.readFileSync(getBaselinePath(), 'utf-8')).toBe(baseline)
    })

    it('saves errors on separate lines so that it works well with version control', async () => {
      const saveOutput = await cli('save', basicTsErrorOutput)
      expect(saveOutput.code).toBe(0)
      expect(fs.existsSync(getBaselinePath())).toBe(true)
      const baselineFileContent = fs.readFileSync(getBaselinePath(), 'utf-8')
      expect(baselineFileContent.split('\n').length).toBeGreaterThan(6)
      expect(baselineFileContent).toMatchInlineSnapshot(`
        "{
          "meta": {
            "baselineFileVersion": 1,
            "ignoreMessages": false
          },
          "errors": {
            "74fbc5bc3645b575167c6eca966b224014ff7e42": {
              "file": "src/util.ts",
              "code": "TS2322",
              "count": 1,
              "message": "Type 'number' is not assignable to type 'string'."
            }
          }
        }"
      `)
    })

    it('properly handles a flag to ignore error messages', async () => {
      const saveOutput = await cli('save --ignoreMessages', basicTsErrorOutput)
      expect(saveOutput.code).toBe(0)
      expect(fs.existsSync(getBaselinePath())).toBe(true)
      const baselineFileContent = fs.readFileSync(getBaselinePath(), 'utf-8')
      expect(baselineFileContent).toMatchInlineSnapshot(`
        "{
          "meta": {
            "baselineFileVersion": 1,
            "ignoreMessages": true
          },
          "errors": {
            "4ea57c4c703d8b1df2807230c82ed3a0610c013f": {
              "file": "src/util.ts",
              "code": "TS2322",
              "count": 1
            }
          }
        }"
      `)
    })
  })

  describe('check', () => {
    it('reports a stale entry when the compiler pipe is empty', async () => {
      expect((await cli('save', basicTsErrorOutput)).code).toBe(0)

      const output = await cli('check --reportUnmatchedIgnoredErrors', '')

      expect(output.code).toBe(1)
      expect(output.stderr).toContain('0 new errors found.')
      expect(output.stderr).toContain('Count of unmatched ignored errors: 1')
    })

    it('prints an empty GitLab report for an empty pipe and baseline', async () => {
      expect((await cli('save', ' ')).code).toBe(0)

      const output = await cli('check --error-format gitlab', '')

      expect(output.code).toBe(0)
      expect(JSON.parse(output.stderr)).toEqual([])
    })

    it('does not show errors if all the errors already exist', async () => {
      await cli('save', basicTsErrorOutput)
      const checkOutput = await cli('check', basicTsErrorOutput)
      expect(checkOutput.code).toBe(0)
      expect(checkOutput.stderr).toMatchInlineSnapshot(`
        "


        0 new errors found. 1 error already in baseline.
        "
      `)
    })

    it('fails if there were no errors previously and now there is one', async () => {
      await cli('save', ' ')
      const checkOutput = await cli('check', basicTsErrorOutput)
      expect(checkOutput.code).toBe(1)
      expect(checkOutput.stderr).toMatchInlineSnapshot(`
        "
        New errors found:
        File: src/util.ts
        Message: Type 'number' is not assignable to type 'string'.
        Code: TS2322
        Hash: 74fbc5bc3645b575167c6eca966b224014ff7e42
        Count of new errors: 1
        1 current error:
        src/util.ts(134,7)

        1 new error found. 0 errors already in baseline.
        "
      `)
    })

    it('only shows new errors', async () => {
      const originalErrors = removeIndent`
        > tsc-baseline@1.4.0 type-check
        > tsc

        src/util.ts(13,17): error TS2322: Type 'number' is not assignable to type 'string'.
      `
      await cli('save', originalErrors)

      const newErrors = removeIndent`
        > tsc-baseline@1.4.0 type-check
        > tsc

        src/util.ts(133,7): error TS2322: Type 'number' is not assignable to type 'string'.
        src/util.ts(135,7): error TS2322: Type '{ invalid: number; }' is not assignable to type 'number'.
      `
      const checkOutput = await cli('check', newErrors)

      expect(checkOutput.code).toBe(1)
      expect(checkOutput.stderr).toMatchInlineSnapshot(`
        "
        New errors found:
        File: src/util.ts
        Message: Type '{ invalid: number; }' is not assignable to type 'number'.
        Code: TS2322
        Hash: c1b4ab07321ca58aac93307f3be23bc0a8592ee7
        Count of new errors: 1
        1 current error:
        src/util.ts(135,7)

        1 new error found. 1 error already in baseline.
        "
      `)
    })

    describe('--changedFiles', () => {
      const newErrors = removeIndent`
        src/util.ts(133,7): error TS2322: Type 'number' is not assignable to type 'string'.
        src/other.ts(4,2): error TS2322: Type '{ invalid: number; }' is not assignable to type 'number'.
      `

      const writeChangedFiles = (contents: string): string => {
        const changedFilesPath = path.resolve(tempDir, 'changed-files.txt')
        fs.writeFileSync(changedFilesPath, contents)
        return changedFilesPath
      }

      it('fails on a new error inside a changed file', async () => {
        await cli('save', ' ')
        const changedFilesPath = writeChangedFiles('src/util.ts\n')

        const checkOutput = await cli(
          `check --changedFiles ${changedFilesPath}`,
          newErrors
        )

        expect(checkOutput.code).toBe(1)
        expect(checkOutput.stderr).toContain(
          '1 new error found in the changed files, 1 elsewhere'
        )
      })

      it('passes when the new errors are all outside the changed files', async () => {
        await cli('save', ' ')
        const changedFilesPath = writeChangedFiles('src/untouched.ts\n')

        const checkOutput = await cli(
          `check --changedFiles ${changedFilesPath}`,
          newErrors
        )

        expect(checkOutput.code).toBe(0)
        expect(checkOutput.stderr).toContain(
          '0 new errors found in the changed files, 2 elsewhere'
        )
      })

      it('still reports the errors found outside the changed files', async () => {
        await cli('save', ' ')
        const changedFilesPath = writeChangedFiles('src/untouched.ts\n')

        const checkOutput = await cli(
          `check --changedFiles ${changedFilesPath}`,
          newErrors
        )

        expect(checkOutput.stderr).toContain('src/other.ts')
      })
    })

    describe('--exclude', () => {
      const errorsInGeneratedCode = removeIndent`
        src/generated/api.ts(1,1): error TS2322: Type 'number' is not assignable to type 'string'.
        src/util.ts(134,7): error TS2322: Type 'number' is not assignable to type 'string'.
      `

      it('records the exclusions in the baseline file', async () => {
        await cli('save --exclude src/generated/', errorsInGeneratedCode)

        const baseline = JSON.parse(fs.readFileSync(getBaselinePath(), 'utf-8'))
        expect(baseline.meta.exclude).toEqual(['src/generated/'])
        expect(JSON.stringify(baseline.errors)).not.toContain('src/generated')
      })

      it('reuses the exclusions of the baseline on check', async () => {
        await cli('save --exclude src/generated/', ' ')

        // The excluded error would otherwise count as new
        const checkOutput = await cli('check', errorsInGeneratedCode)

        expect(checkOutput.code).toBe(1)
        expect(checkOutput.stderr).toContain('1 new error found')
        expect(checkOutput.stderr).not.toContain('src/generated')
      })

      it('accepts the flag several times', async () => {
        await cli(
          'save --exclude src/generated/ --exclude **/*.gen.ts',
          errorsInGeneratedCode
        )

        const baseline = JSON.parse(fs.readFileSync(getBaselinePath(), 'utf-8'))
        expect(baseline.meta.exclude).toEqual(['src/generated/', '**/*.gen.ts'])
      })
    })

    describe('absolute paths', () => {
      // The CLI takes the project root from its working directory, and the test
      // helper runs it from tempDir. removeIndent does not support template
      // expressions, so these strings are built plainly.
      const errorFrom = (root: string) =>
        `${root}/src/api.ts(1,1): error TS7016: Could not find a declaration file for module 'x'. '${root}/node_modules/x/index.js' implicitly has an 'any' type.\n`

      it('stores paths relative to the working directory', async () => {
        await cli('save', errorFrom(path.resolve(tempDir)))

        const baseline = JSON.parse(fs.readFileSync(getBaselinePath(), 'utf-8'))
        const [error] = Object.values(baseline.errors) as {
          file: string
          message: string
        }[]

        expect(error.file).toBe('src/api.ts')
        expect(error.message).toContain("'node_modules/x/index.js'")
        expect(JSON.stringify(baseline)).not.toContain(path.resolve(tempDir))
      })

      it('matches a baseline saved from another directory', async () => {
        await cli('save', errorFrom(path.resolve(tempDir)))

        const otherDir = fs.mkdtempSync('test-dir-')
        try {
          // The same error, as tsc would report it from a different checkout
          const checkOutput = await cli(
            `check -p ${getBaselinePath()}`,
            errorFrom(path.resolve(otherDir)),
            otherDir
          )

          expect(checkOutput.code).toBe(0)
          expect(checkOutput.stderr).toContain('0 new errors found')
        } finally {
          fs.rmSync(otherDir, { recursive: true })
        }
      })
    })

    describe('baseline file validation', () => {
      it('gives a helpful error if no baseline file is found', async () => {
        const checkOutput = await cli('check', ' ')

        expect(checkOutput.code).toBe(1)
        expect(checkOutput.stderr).toMatch(
          new RegExp(
            `Unable to read the .tsc-baseline.json file at "${getBaselinePath()}".`
          )
        )
        expect(checkOutput.stderr).toMatch(
          /Has the baseline file been properly saved with the 'save' command\?/
        )
      })

      it('fails if using an earlier version of the baseline errors file that does not have metadata', async () => {
        fs.writeFileSync(getBaselinePath(), '{}')

        const checkOutput = await cli('check', ' ')

        expect(checkOutput.code).toBe(1)
        expect(checkOutput.stderr).toMatch(
          new RegExp(
            `The .tsc-baseline.json file at "${getBaselinePath()}"\nis out of date for this version of tsc-baseline.`
          )
        )
        expect(checkOutput.stderr).toMatch(
          /Please update the baseline file using the 'save' command./
        )
      })

      it('warns about being the wrong package version if the baseline file version is a future version', async () => {
        fs.writeFileSync(
          getBaselinePath(),
          JSON.stringify(
            {
              meta: { baselineFileVersion: 10000, ignoreMessages: false },
              errors: {}
            },
            null,
            2
          )
        )
        const checkOutput = await cli('check', ' ')

        expect(checkOutput.code).toBe(1)
        expect(checkOutput.stderr).toMatch(
          new RegExp(
            `The .tsc-baseline.json file at "${getBaselinePath()}"\nis from a future version of tsc-baseline.`
          )
        )
        expect(checkOutput.stderr).toMatch(
          /Are your installed packages up to date\?/
        )
      })
    })

    describe('--ignoreMessages flag', () => {
      it('does not show errors if all the errors already exist', async () => {
        await cli('save --ignoreMessages', basicTsErrorOutput)
        const checkOutput = await cli('check', basicTsErrorOutput)
        // expect(checkOutput.code).toBe(0)
        expect(checkOutput.stderr).toMatchInlineSnapshot(`
          "


          0 new errors found. 1 error already in baseline.
          "
        `)
      })

      it('only shows all potentially new errors', async () => {
        const originalErrors = removeIndent`
          > tsc-baseline@1.4.0 type-check
          > tsc
  
          src/util.ts(13,17): error TS2322: Type 'number' is not assignable to type 'string'.
        `
        await cli('save --ignoreMessages', originalErrors)

        const newErrors = removeIndent`
          > tsc-baseline@1.4.0 type-check
          > tsc
  
          src/util.ts(133,7): error TS2322: Type 'number' is not assignable to type 'string'.
          src/util.ts(135,7): error TS2322: Type '{ invalid: number; }' is not assignable to type 'number'.
        `
        const checkOutput = await cli('check', newErrors)

        expect(checkOutput.code).toBe(1)
        expect(checkOutput.stderr).toMatchInlineSnapshot(`
          "
          New errors found:
          File: src/util.ts
          Code: TS2322
          Hash: 4ea57c4c703d8b1df2807230c82ed3a0610c013f
          Count of new errors: 1
          2 current errors:
          src/util.ts(133,7)
          src/util.ts(135,7)

          1 new error found. 1 error already in baseline.
          "
        `)
      })
    })

    describe('--reportUnmatchedIgnoredErrors flag', () => {
      it('does reports unmatched errors also when new errors do not match baseline errors', async () => {
        const originalErrors = removeIndent`
          > tsc-baseline@1.4.0 type-check
          > tsc
  
          src/util.ts(13,17): error TS2322: Type 'number' is not assignable to type 'string'.
        `
        await cli('save', originalErrors)

        const newErrors = removeIndent`
          > tsc-baseline@1.4.0 type-check
          > tsc
  
          src/util.ts(233,7): error TS2322: Type '{ invalid: number; }' is not assignable to type 'number'.
        `
        const checkOutput = await cli(
          'check --reportUnmatchedIgnoredErrors',
          newErrors
        )

        expect(checkOutput.code).toBe(1)
        expect(checkOutput.stderr).toMatchInlineSnapshot(`
          "
          New errors found:
          File: src/util.ts
          Message: Type '{ invalid: number; }' is not assignable to type 'number'.
          Code: TS2322
          Hash: c1b4ab07321ca58aac93307f3be23bc0a8592ee7
          Count of new errors: 1
          1 current error:
          src/util.ts(233,7)

          1 new error found. 1 error already in baseline.

          Unmatched ignored errors:
          File: src/util.ts
          Message: Type 'number' is not assignable to type 'string'.
          Code: TS2322
          Hash: 74fbc5bc3645b575167c6eca966b224014ff7e42
          Count of unmatched ignored errors: 1

          "
        `)
      })

      it('does reports unmatched errors when there are no new errors', async () => {
        const originalErrors = removeIndent`
          > tsc-baseline@1.4.0 type-check
          > tsc
  
          src/util.ts(13,17): error TS2322: Type 'number' is not assignable to type 'string'.
        `
        await cli('save', originalErrors)

        const newErrors = removeIndent`
          > tsc-baseline@1.4.0 type-check
          > tsc
        `
        const checkOutput = await cli(
          'check --reportUnmatchedIgnoredErrors',
          newErrors
        )

        expect(checkOutput.code).toBe(1)
        expect(checkOutput.stderr).toMatchInlineSnapshot(`
          "


          0 new errors found. 1 error already in baseline.

          Unmatched ignored errors:
          File: src/util.ts
          Message: Type 'number' is not assignable to type 'string'.
          Code: TS2322
          Hash: 74fbc5bc3645b575167c6eca966b224014ff7e42
          Count of unmatched ignored errors: 1

          "
        `)
      })

      it('does not report unmatched errors when there are no new errors and no unmatched errors', async () => {
        const originalErrors = removeIndent`
          > tsc-baseline@1.4.0 type-check
          > tsc
  
          src/util.ts(13,17): error TS2322: Type 'number' is not assignable to type 'string'.
        `
        await cli('save', originalErrors)

        const newErrors = removeIndent`
          > tsc-baseline@1.4.0 type-check
          > tsc
        `
        const checkOutput = await cli('check', newErrors)

        expect(checkOutput.code).toBe(0)
        expect(checkOutput.stderr).toMatchInlineSnapshot(`
          "


          0 new errors found. 1 error already in baseline.
          "
        `)
      })

      it('does not report unmatched errors when there are new errors', async () => {
        const originalErrors = removeIndent`
          > tsc-baseline@1.4.0 type-check
          > tsc
  
          src/util.ts(13,17): error TS2322: Type 'number' is not assignable to type 'string'.
        `
        await cli('save', originalErrors)

        const newErrors = removeIndent`
          > tsc-baseline@1.4.0 type-check
          > tsc
  
          src/util.ts(133,7): error TS2322: Type 'number' is not assignable to type 'string'.
          src/util.ts(135,7): error TS2322: Type '{ invalid: number; }' is not assignable to type 'number'.
        `
        const checkOutput = await cli(
          'check --reportUnmatchedIgnoredErrors',
          newErrors
        )

        expect(checkOutput.code).toBe(1)
        expect(checkOutput.stderr).toMatchInlineSnapshot(`
          "
          New errors found:
          File: src/util.ts
          Message: Type '{ invalid: number; }' is not assignable to type 'number'.
          Code: TS2322
          Hash: c1b4ab07321ca58aac93307f3be23bc0a8592ee7
          Count of new errors: 1
          1 current error:
          src/util.ts(135,7)

          1 new error found. 1 error already in baseline.
          "
        `)
      })
    })

    describe('--error-format option', () => {
      it('fails with an invalid error format', async () => {
        const invalidErrorFormat: string = 'invalid-format'

        const checkOutput = await cli(
          `check --error-format ${invalidErrorFormat}`,
          ''
        )
        expect(checkOutput.code).toBe(1)
        expect(checkOutput.stderr).toMatch(
          `error: option '--error-format [error-format]' argument '${invalidErrorFormat}' is invalid.`
        )
      })

      it.each(Object.values(ErrorFormat))(
        'succeed with valid error format "%s"',
        async (errorFormat: string) => {
          await cli('save', basicTsErrorOutput)
          const checkOutput = await cli(
            `check --error-format ${errorFormat}`,
            basicTsErrorOutput
          )
          expect(checkOutput.code).toBe(0)
        }
      )

      it('has expected gitlab output', async () => {
        await cli('save', ' ')
        const checkOutput = await cli(
          `check --error-format ${ErrorFormat.GITLAB}`,
          basicTsErrorOutput
        )
        expect(checkOutput.code).toBe(1)
        expect(checkOutput.stderr).toMatchInlineSnapshot(`
          "[
            {
              "description": "Type 'number' is not assignable to type 'string'.",
              "check_name": "typescript-errors",
              "fingerprint": "74fbc5bc3645b575167c6eca966b224014ff7e42-0",
              "severity": "minor",
              "location": {
                "path": "src/util.ts",
                "lines": {
                  "begin": 134
                }
              }
            }
          ]
          "
        `)
      })

      it('no new gitlab errors', async () => {
        await cli('save', basicTsErrorOutput)
        const checkOutput = await cli(
          `check --error-format ${ErrorFormat.GITLAB}`,
          basicTsErrorOutput
        )
        expect(checkOutput.code).toBe(0)
        expect(checkOutput.stderr).toMatchInlineSnapshot(`
          "[]
          "
        `)
      })
    })
  })

  describe('pretty compiler output', () => {
    const TSC_PATH = path.resolve(
      __dirname,
      '../node_modules/typescript/bin/tsc'
    )
    let projectDir: string

    const tsc = (args: string[], env: Record<string, string> = {}) =>
      spawnSync(process.execPath, [TSC_PATH, ...args], {
        cwd: projectDir,
        encoding: 'utf-8',
        env: { ...process.env, ...env }
      }).stdout

    beforeAll(() => {
      projectDir = fs.mkdtempSync(path.join(tempDir, 'project-'))
      fs.mkdirSync(path.join(projectDir, 'src'))
      fs.writeFileSync(
        path.join(projectDir, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: { strict: true, noEmit: true },
          include: ['src']
        })
      )
      fs.writeFileSync(
        path.join(projectDir, 'src/a.ts'),
        'const fn: (a: string) => void = (a: number) => {}\nexport {}\n'
      )
      fs.writeFileSync(
        path.join(projectDir, '.tsc-baseline-input.txt'),
        tsc(['--pretty', 'false'])
      )
    })

    const saveFromPlain = async () => {
      const save = await cli(
        'save',
        fs.readFileSync(
          path.join(projectDir, '.tsc-baseline-input.txt'),
          'utf-8'
        ),
        projectDir
      )
      expect(save.code).toBe(0)
    }

    it.each([
      ['--pretty true', ['--pretty', 'true'], {}],
      ['FORCE_COLOR=1', [], { FORCE_COLOR: '1' }]
    ])(
      'matches a baseline saved from plain output (%s)',
      async (_name, args, env) => {
        await saveFromPlain()
        const output = tsc(args, env)
        expect(stripVTControlCharacters(output)).toContain(' - error TS2322: ')

        const check = await cli('check', output, projectDir)
        expect(check.code).toBe(0)
        expect(check.stderr).toContain(
          '0 new errors found. 1 error already in baseline.'
        )
      }
    )

    it('fails on a new error', async () => {
      await saveFromPlain()
      const file = path.join(projectDir, 'src/b.ts')
      fs.writeFileSync(file, 'const b: number = "x"\nexport {}\n')
      try {
        const check = await cli('check', tsc(['--pretty', 'true']), projectDir)
        expect(check.code).toBe(1)
        expect(check.stderr).toContain('1 new error found.')
      } finally {
        fs.rmSync(file)
      }
    })
  })

  describe('compiler output that cannot be read', () => {
    it('fails check instead of reporting no new errors', async () => {
      await cli('save', '')
      const output = await cli(
        'check',
        "src/a.ts@1@7 error TS2322: Type 'string' is not assignable to type 'number'.\n"
      )

      expect(output.code).toBe(1)
      expect(output.stderr).toContain(
        'tsc-baseline could not read the compiler output:'
      )
      expect(output.stderr).not.toContain('new errors found')
    })

    it('leaves an existing baseline alone on save', async () => {
      await cli('save', basicTsErrorOutput)
      const baseline = fs.readFileSync(getBaselinePath(), 'utf-8')

      const output = await cli('save', basicTsErrorOutput + '\nFound 3 errors.')

      expect(output.code).toBe(1)
      expect(output.stderr).toContain(
        'tsc reported 3 errors, but tsc-baseline read 1.'
      )
      expect(fs.readFileSync(getBaselinePath(), 'utf-8')).toBe(baseline)
    })
  })

  describe('compiler diagnostics without a source position', () => {
    const diagnostics = [
      "error TS18003: No inputs were found in config file 'tsconfig.json'.",
      "error TS5058: The specified path does not exist: 'x(1,2): error TS2322: missing.json'.",
      "error TS6305: Output file 'lib/index.d.ts' has not been built from source file 'lib/index.ts'.",
      '  The file is in the program because:',
      '    Matched by include pattern'
    ]
    const compilerOutput = [basicTsErrorOutput, ...diagnostics].join('\r\n')

    it('reports the compiler diagnostics before checking the baseline', async () => {
      const output = await cli(
        'check --reportUnmatchedIgnoredErrors --changedFiles changed.txt',
        compilerOutput
      )

      expect(output.code).toBe(1)
      for (const diagnostic of diagnostics) {
        expect(output.stderr).toContain(diagnostic)
      }
      expect(output.stderr).not.toContain('Unable to read')
      expect(output.stderr).not.toContain('Unmatched ignored errors:')
    })

    it('reports the compiler diagnostics and preserves an existing baseline', async () => {
      expect((await cli('save', basicTsErrorOutput)).code).toBe(0)
      const baseline = fs.readFileSync(getBaselinePath(), 'utf-8')

      const output = await cli('save', compilerOutput)

      expect(output.code).toBe(1)
      for (const diagnostic of diagnostics) {
        expect(output.stderr).toContain(diagnostic)
      }
      expect(fs.readFileSync(getBaselinePath(), 'utf-8')).toBe(baseline)
    })

    it('reports a colorized compiler diagnostic', async () => {
      const output = await cli(
        'check',
        '\x1b[91merror\x1b[0m\x1b[90m TS2688: \x1b[0mCannot find type definition file for "missing".\n'
      )

      expect(output.code).toBe(1)
      expect(output.stderr).toContain(
        'error TS2688: Cannot find type definition file for "missing".'
      )
    })

    it.skipIf(process.platform === 'win32')(
      'still saves a positioned error when the filename starts with a diagnostic prefix',
      async () => {
        const file = 'error TS1234: example.ts'
        fs.writeFileSync(path.join(tempDir, file), '')

        const output = await cli(
          'save',
          `${file}(1,2): error TS2322: Type 'string' is not assignable to type 'number'.\n`
        )

        expect(output.code).toBe(0)
        const baseline = JSON.parse(fs.readFileSync(getBaselinePath(), 'utf-8'))
        expect(Object.values(baseline.errors)).toEqual([
          expect.objectContaining({ file, code: 'TS2322' })
        ])
      }
    )
  })
})
