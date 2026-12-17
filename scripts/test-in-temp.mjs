// Runs a command with a temporary folder of its own (TMPDIR, TMP and TEMP point into it) and removes that folder
// afterwards, whether the command passes, fails or is stopped. The tests make a site in the temporary folder for
// almost every case and leave it there; thousands of runs filled the disk.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const command = process.argv.slice(2).join(' ')
if (!command) {
  console.error('Usage: node scripts/test-in-temp.mjs <command>')
  process.exit(2)
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'draftpunk-test-'))
const remove = () => fs.rmSync(dir, { recursive: true, force: true })
const child = spawn(command, { shell: true, stdio: 'inherit', env: { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir } })

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal))
child.on('exit', (code, signal) => {
  remove()
  process.exit(code ?? (signal ? 1 : 0))
})
child.on('error', (error) => {
  remove()
  console.error(error.message)
  process.exit(1)
})
