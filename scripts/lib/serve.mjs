// The local preview server (`node scripts/atlas.mjs serve`). It serves site/ like
// any static host would, plus /local/: full texts and translations, which exist
// only on this machine. The deployed site is static and has no /local/ path.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { PATHS } from './store.mjs';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export const isLoopback = (host) => LOOPBACK.has(String(host).toLowerCase());

function hostnameOf(hostHeader) {
  if (!hostHeader) return '';
  const value = String(hostHeader).toLowerCase();
  if (value.startsWith('[')) return value.slice(0, value.indexOf(']') + 1);
  return value.split(':')[0];
}

function sendJson(res, status, value) {
  res.writeHead(status, { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

function sendText(res, status, text) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
}

async function handleLocal(urlPath, res) {
  // Loaded on demand, so a problem in the full-text code cannot take down the rest of the site.
  const fulltext = await import('./fulltext/index.mjs');
  if (urlPath === '/local/fulltext/index.json') {
    const readable = fulltext.fulltextStatus().filter((s) => !s.error);
    return sendJson(res, 200, readable.map((s) => ({ id: s.paper_id, progress: s.progress, license: s.license.label })));
  }
  const read = /^\/local\/fulltext\/([a-z0-9]+(?:-[a-z0-9]+)*)\.json$/.exec(urlPath);
  if (read && fulltext.hasFulltext(read[1])) return sendJson(res, 200, fulltext.readerData(read[1]));
  return sendJson(res, 404, { error: 'not imported' });
}

function handleStatic(urlPath, res) {
  let file = path.normalize(path.join(PATHS.site, urlPath));
  if (file !== PATHS.site && !file.startsWith(PATHS.site + path.sep)) return sendText(res, 404, 'Not found');
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!fs.existsSync(file)) return sendText(res, 404, 'Not found');
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  return fs.createReadStream(file).pipe(res);
}

/**
 * @param {{host?: string}} options  the address the server will listen on
 * @returns {http.Server}
 */
export function createServer({ host = '127.0.0.1' } = {}) {
  const loopbackOnly = isLoopback(host);
  return http.createServer(async (req, res) => {
    try {
      // Bound to this machine only: refuse requests addressed to any other name. A web
      // page could otherwise point its own domain at 127.0.0.1 (DNS rebinding) and read /local/.
      if (loopbackOnly && !isLoopback(hostnameOf(req.headers.host))) return sendText(res, 403, 'Forbidden');
      let urlPath;
      try {
        urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      } catch {
        return sendText(res, 400, 'Bad request');
      }
      if (urlPath.startsWith('/local/')) return await handleLocal(urlPath, res);
      return handleStatic(urlPath, res);
    } catch (error) {
      if (!res.headersSent) sendJson(res, 500, { error: error.message });
      else res.end();
      return undefined;
    }
  });
}
