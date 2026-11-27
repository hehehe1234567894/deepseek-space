import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

const [stateDir, mode, location] = process.argv.slice(2)
if (!stateDir || !['separate', 'existing'].includes(mode)) throw new Error('Choose an existing or separate Harness runtime.')
const selection = { mode }

if (mode === 'existing') {
  if (!location) throw new Error('Specify the installed @deepseek-ai/dsh directory or its package.json.')
  const input = path.resolve(location)
  const manifest = fs.statSync(input, { throwIfNoEntry: false })?.isDirectory() ? path.join(input, 'package.json') : input
  if (path.basename(manifest) !== 'package.json' || !fs.existsSync(manifest)) {
    throw new Error('An existing Harness must be an npm package containing package.json.')
  }
  const expected = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).dependencies['@deepseek-ai/dsh']
  const installed = JSON.parse(fs.readFileSync(manifest, 'utf8'))
  if (installed.name !== '@deepseek-ai/dsh' || installed.version !== expected || typeof installed.bin?.dsh !== 'string') {
    throw new Error(`Expected @deepseek-ai/dsh ${expected}. Select the separate runtime to keep the installed version unchanged.`)
  }
  const packageRoot = path.dirname(fs.realpathSync(manifest))
  const entry = fs.realpathSync(path.resolve(packageRoot, installed.bin.dsh))
  const relative = path.relative(packageRoot, entry)
  if (path.isAbsolute(relative) || relative.split(path.sep)[0] === '..' || !fs.statSync(entry).isFile()) {
    throw new Error('The existing Harness CLI entry is invalid.')
  }
  selection.cliPath = entry
}

const state = path.resolve(stateDir)
const temporary = path.join(state, '.' + randomUUID() + '.tmp')
try {
  fs.writeFileSync(temporary, JSON.stringify(selection, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  fs.renameSync(temporary, path.join(state, '.harness-runtime.json'))
} finally {
  fs.rmSync(temporary, { force: true })
}
