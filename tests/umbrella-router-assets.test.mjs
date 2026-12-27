import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));

test('umbrella package ships the router assets the CLI package ships', () => {
  const umbrella = read('../package.json').files;
  const assets = read('../v3/@claude-flow/cli/package.json').files.filter((f) => f.startsWith('assets/'));
  assert.ok(assets.length > 0);
  for (const entry of assets) {
    const path = `v3/@claude-flow/cli/${entry}`;
    assert.ok(umbrella.includes(path) || umbrella.includes(`${path}/**`), `missing ${path}`);
  }
});
