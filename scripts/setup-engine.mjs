import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('./setup_engine.py', import.meta.url))
const args = [script, ...process.argv.slice(2)]
const candidates = process.platform === 'win32'
  ? [['py', '-3.13'], ['python']]
  : [['python3']]

for (const [command, ...flags] of candidates) {
  const probe = spawnSync(command, [...flags, '--version'], { stdio: 'ignore' })
  if (probe.status !== 0) continue
  const result = spawnSync(command, [...flags, '-X', 'utf8', ...args], { stdio: 'inherit' })
  process.exit(result.status ?? 1)
}
console.error('Python 3.13을 설치한 뒤 다시 실행해 주세요.')
process.exit(1)
