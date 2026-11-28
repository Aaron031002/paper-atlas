import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

// Full texts go to a throwaway folder, never the repository's fulltext/.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-serve-'));
process.env.ATLAS_FULLTEXT_DIR = path.join(tmp, 'fulltext');

let server;
let port;
before(async () => {
  // A stray folder whose name is not a paper id must not break the server.
  fs.mkdirSync(path.join(process.env.ATLAS_FULLTEXT_DIR, 'Bad Name'), { recursive: true });
  fs.writeFileSync(path.join(process.env.ATLAS_FULLTEXT_DIR, 'Bad Name', 'source.json'), '{}');
  const { createServer } = await import('../scripts/lib/serve.mjs');
  server = createServer({ host: '127.0.0.1' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
});
after(() => {
  server?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function get(urlPath, host = `127.0.0.1:${port}`) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, headers: { Host: host } }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('the local endpoints answer requests addressed to this machine', async () => {
  for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]) {
    const res = await get('/local/fulltext/index.json', host);
    assert.equal(res.status, 200, host);
    assert.deepEqual(JSON.parse(res.body), []);
  }
});

test('requests carrying another host name are refused (DNS rebinding)', async () => {
  assert.equal((await get('/local/fulltext/index.json', `attacker.example:${port}`)).status, 403);
  assert.equal((await get('/', 'attacker.example')).status, 403);
});

test('malformed or escaping paths do not crash the server', async () => {
  assert.equal((await get('/%E0%A4%A')).status, 400);
  assert.equal((await get('/local/fulltext/..%2F..%2Fsecret.json')).status, 404);
  assert.equal((await get('/local/fulltext/Bad%20Name.json')).status, 404);
  assert.equal((await get('/../package.json')).status, 404);
  assert.equal((await get('/local/fulltext/index.json')).status, 200);
});

test('a paper that is not imported gives 404', async () => {
  assert.equal((await get('/local/fulltext/yao2022-react.json')).status, 404);
});
