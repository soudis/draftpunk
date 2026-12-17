import { after } from 'node:test'
import { closeBrowser } from './browser'

// Loaded into every test file's process (package.json "test"). A test that runs a design tool starts the shared browser
// through the check after the change; without this, that browser keeps the process alive after its last test.
after(() => closeBrowser())
