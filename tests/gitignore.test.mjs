import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function git(...args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}

let isRepo = true;
try { git('rev-parse', '--git-dir'); } catch { isRepo = false; }

// A private-folder rule without a leading slash once matched scripts/lib/fulltext/ and kept the code out of git.
test('no source file is ignored by .gitignore', { skip: !isRepo && 'not a git checkout' }, () => {
  const ignored = git('ls-files', '--others', '--ignored', '--exclude-standard', '--',
    'scripts', 'mcp', 'site/js', 'site/index.html', 'site/styles.css', 'prompts', '.claude', 'tests', 'config/domain.json')
    .split('\n')
    // Only project files count; operating-system clutter such as .DS_Store is ignored on purpose.
    .filter((f) => /\.(mjs|js|css|html|md|json)$/.test(f));
  assert.deepEqual(ignored, []);
});
