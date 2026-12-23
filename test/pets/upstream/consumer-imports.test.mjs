import assert from 'node:assert/strict';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {test} from 'node:test';

test('the registry helper inventory imports from a clean consumer directory', () => {
  const registryPath = process.env.CLUI_PET_REGISTRY || 'references/runtime-roster.json';
  const registry = JSON.parse(readFileSync(resolve(registryPath), 'utf8'));
  const destination = mkdtempSync(join(tmpdir(), 'cluipets-consumer-'));
  try {
    const modules = [];
    for (const {path} of Object.values(registry.integration)) {
      const target = join(destination, path);
      mkdirSync(dirname(target), {recursive: true});
      copyFileSync(resolve(path), target);
      if (path.endsWith('.mjs')) modules.push(`import ${JSON.stringify('./' + path)};`);
    }
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', modules.join('\n')], {
      cwd: destination, encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
  } finally {
    rmSync(destination, {recursive: true, force: true});
  }
});
