/** Ephemeral Git askpass helper reading the stored token only from the child environment. */
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function createGitCredentialEnv(
  stateDir: string,
  token: string | undefined,
): NodeJS.ProcessEnv {
  if (typeof token !== 'string' || token.trim() === '') return {}
  mkdirSync(stateDir, { recursive: true })
  if (process.platform === 'win32') {
    const script = join(stateDir, 'git-askpass.cmd')
    writeFileSync(
      script,
      [
        '@echo off',
        'echo %~1 | findstr /I "Username" >nul',
        'if %ERRORLEVEL%==0 (',
        '  echo x-access-token',
        ') else (',
        '  echo %HINDSIGHT_GIT_TOKEN%',
        ')',
        '',
      ].join('\r\n'),
      'utf8',
    )
    return { GIT_ASKPASS: script, HINDSIGHT_GIT_TOKEN: token }
  }
  const script = join(stateDir, 'git-askpass.sh')
  writeFileSync(
    script,
    [
      '#!/bin/sh',
      'case "$1" in',
      '  *Username*) printf "%s\\n" "x-access-token" ;;',
      '  *) printf "%s\\n" "$HINDSIGHT_GIT_TOKEN" ;;',
      'esac',
      '',
    ].join('\n'),
    'utf8',
  )
  chmodSync(script, 0o700)
  return { GIT_ASKPASS: script, HINDSIGHT_GIT_TOKEN: token }
}
