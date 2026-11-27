import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client'
import { expect, it } from 'vitest'
import { loadAppConfig } from '../src/config.js'

it('reuses the selected Harness program with its own config and preserves the choice on errors', async () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'space-runtime-'))
  const state = path.join(fixture, 'space state')
  const workspace = path.join(state, 'workspace')
  const personalHome = path.join(fixture, 'personal Harness')
  fs.mkdirSync(personalHome)
  fs.writeFileSync(path.join(personalHome, 'private-marker'), 'existing user data')
  const node = (script: string, ...args: string[]) =>
    execFileSync(process.execPath, [path.resolve(script), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  let harness: DeepSeekHarness | undefined
  try {
    node('deploy/bootstrap.mjs', state, workspace)
    const manifest = createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json')
    node('deploy/select-harness.mjs', state, 'existing', manifest)
    const configPath = path.join(state, 'config.yaml')
    const config = loadAppConfig(configPath)
    expect(config.dsh.cliPath).toBe(path.join(path.dirname(fs.realpathSync(manifest)), 'lib/bin.js'))
    expect(config.dsh.dshHome).toBe(path.join(state, '.dsh-home'))
    expect(() => node('deploy/select-harness.mjs', state, 'existing', personalHome)).toThrow()
    expect(loadAppConfig(configPath).dsh.cliPath).toBe(config.dsh.cliPath)
    harness = new DeepSeekHarness({
      profile: 'sdk-minimal', dshBin: config.dsh.cliPath, dshHome: config.dsh.dshHome, cwd: workspace,
      env: { ...process.env, DSH_HOME: personalHome, DEEPSEEK_API_KEY: '' },
      initializeTimeoutMs: 30_000,
    })
    await harness.start()
    expect(fs.existsSync(config.dsh.dshHome)).toBe(true)
    expect(fs.readdirSync(personalHome)).toEqual(['private-marker'])
    node('deploy/select-harness.mjs', state, 'separate')
    expect(loadAppConfig(configPath).dsh).toMatchObject({ dshHome: config.dsh.dshHome, cliPath: undefined })
    expect(fs.readdirSync(personalHome)).toEqual(['private-marker'])
  } finally {
    await harness?.close()
    fs.rmSync(fixture, { recursive: true, force: true })
  }
}, 45000)
