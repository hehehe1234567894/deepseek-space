import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseDocument } from 'yaml'

const appRoot = fileURLToPath(new URL('../', import.meta.url))
const [stateDir, workspace] = process.argv.slice(2)
if (!stateDir || !workspace) throw new Error('The launcher must provide state and workspace directories.')

fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 })
fs.mkdirSync(workspace, { recursive: true, mode: 0o700 })

// Both Compose services can initialize the volume concurrently.
function seed(name, contents) {
  const target = path.join(stateDir, name)
  if (fs.existsSync(target)) return
  const staging = fs.mkdtempSync(path.join(stateDir, '.setup-'))
  const file = path.join(staging, name)
  try {
    fs.writeFileSync(file, contents(), { mode: 0o600, flag: 'wx' })
    try {
      fs.linkSync(file, target)
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true })
  }
}

seed('persona.example.yaml', () => fs.readFileSync(path.join(appRoot, 'persona.example.yaml')))
seed('.env', () => '# DeepSeek API key. Set only on this machine.\nDEEPSEEK_API_KEY=\n')
seed('config.yaml', () => {
  const config = parseDocument(fs.readFileSync(path.join(appRoot, 'config.example.yaml'), 'utf8'))
  config.setIn(['dsh', 'permissionMode'], 'read-only')
  config.setIn(['proactive', 'enabled'], false)
  config.setIn(['outbox', 'observeMode'], true)
  config.setIn(['dashboard', 'enabled'], false)
  config.setIn(['platforms', 'bilibili', 'pollInboundSeconds'], 0)
  config.setIn(['platforms', 'qq', 'mode'], 'official_v2')
  return config.toString()
})
