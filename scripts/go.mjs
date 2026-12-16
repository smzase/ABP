import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

const localBin = join(homedir(), '.local', 'go', 'bin')
if (existsSync(join(localBin, process.platform === 'win32' ? 'go.exe' : 'go'))) {
  process.env.PATH += delimiter + localBin
}
const result = spawnSync('go', process.argv.slice(2), { stdio: 'inherit' })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
