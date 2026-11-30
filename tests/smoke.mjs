// Offline load check against the Pi CLI, with isolated home, config and temp files.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const dir = mkdtempSync(join(root, '.smoke-'));
try {
  const tmp = join(dir, 'tmp');
  mkdirSync(tmp);
  for (const tools of ['+codemode', 'read']) {
    const report = join(dir, `${tools}.json`);
    const run = spawnSync(process.env.PI_BIN || 'pi', ['--mode', 'rpc', '--offline', '--no-session', '--no-approve', '--no-context-files', '--no-mcp', '--tools', tools, '-e', root, '-e', join(root, 'tests/host-probe.ts')], {
      cwd: dir, input: '', encoding: 'utf8', timeout: 30000,
      env: { PATH: process.env.PATH, HOME: dir, TMPDIR: tmp, XDG_CACHE_HOME: join(dir, 'cache'), PI_CODING_AGENT_DIR: join(dir, 'agent'), JITI_FS_CACHE: '0', TITLES_PROBE: report },
    });
    if (run.error) throw run.error;
    assert.equal(run.status, 0, run.stderr);
    const snapshot = JSON.parse(readFileSync(report, 'utf8'));
    const bash = snapshot.tools.find(t => t.name === 'bash');
    if (tools === 'read') {
      assert.deepEqual(snapshot.active, ['read']);
      assert.ok(!bash?.parameters.required.includes('description'));
    } else {
      assert.ok(snapshot.active.includes('bash') && snapshot.active.includes('codemode'));
      assert.equal(bash.sourceInfo.path, join(root, 'extensions/pi-semantic-tool-titles/index.ts'));
      assert.ok(bash.parameters.required.includes('description'));
      assert.equal(snapshot.tools.find(t => t.name === 'codemode').sourceInfo.path, 'builtin:codemode');
    }
    console.log(`Pi loaded the expected tools: ${tools}`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
