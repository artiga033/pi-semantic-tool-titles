// Offline load check against the Pi CLI, with isolated home, config and temp files.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPowerShellConfig } from '@earendil-works/pi-coding-agent';

const root = fileURLToPath(new URL('../', import.meta.url));

// Use Pi's own resolution instead of assuming a platform: another OS may ship a usable pwsh.exe.
function hasPowerShell() {
  try { getPowerShellConfig(); return true; } catch { return false; }
}

const extension = join(root, 'extensions/pi-semantic-tool-titles/index.ts');
const scenarios = [
  { tools: 'read', active: ['read'], exact: true },
  { tools: '+codemode', active: ['bash', 'codemode'] },
  ...(hasPowerShell() ? [{ tools: 'read,powershell', active: ['read', 'powershell'] }] : []),
];

const dir = mkdtempSync(join(root, '.smoke-'));
try {
  const tmp = join(dir, 'tmp');
  mkdirSync(tmp);
  for (const { tools, active, exact } of scenarios) {
    const report = join(dir, `${tools}.json`);
    const run = spawnSync(process.env.PI_BIN || 'pi', ['--mode', 'rpc', '--offline', '--no-session', '--no-approve', '--no-context-files', '--no-mcp', '--tools', tools, '-e', root, '-e', join(root, 'tests/host-probe.ts')], {
      cwd: dir, input: '', encoding: 'utf8', timeout: 30000,
      env: { PATH: process.env.PATH, HOME: dir, TMPDIR: tmp, XDG_CACHE_HOME: join(dir, 'cache'), PI_CODING_AGENT_DIR: join(dir, 'agent'), JITI_FS_CACHE: '0', TITLES_PROBE: report },
    });
    if (run.error) throw run.error;
    assert.equal(run.status, 0, run.stderr);
    const snapshot = JSON.parse(readFileSync(report, 'utf8'));
    if (exact) assert.deepEqual(snapshot.active, active);
    else for (const name of active) assert.ok(snapshot.active.includes(name), `${tools}: ${name} inactive`);
    for (const name of ['bash', 'powershell']) {
      const tool = snapshot.tools.find(entry => entry.name === name);
      // A tool excluded by --tools is not even registered; an inactive one keeps the native schema.
      if (!tool) { assert.ok(!active.includes(name), `${tools}: ${name} missing`); continue; }
      const wrapped = tool.parameters.required.includes('description');
      assert.equal(wrapped, active.includes(name), `${tools}: ${name} description`);
      if (wrapped) assert.equal(tool.sourceInfo.path, extension);
    }
    if (tools === '+codemode') {
      assert.ok(snapshot.tools.some(entry => entry.name === 'codemode'));
    }
    console.log(`Pi loaded the expected tools: ${tools}`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
