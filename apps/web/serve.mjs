#!/usr/bin/env node
// Serves the web pages on http://127.0.0.1:3000 for local development, the
// site URL the local stack's sign-in sends people to. config.json comes from
// the running local stack, so the pages talk to it.
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
// The web desk, once `pnpm desk:build` has built it.
const desk = join(root, '../desk/dist');
const port = Number(process.env.PORT ?? 3000);
const cli = join(dirname(createRequire(import.meta.url).resolve('supabase/package.json')), 'dist', 'supabase.js');
const status = JSON.parse(execFileSync(process.execPath, [cli, 'status', '-o', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
const config = JSON.stringify({ url: status.API_URL, publishable_key: status.PUBLISHABLE_KEY });
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };

createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (path === '/config.json') {
    res.writeHead(200, { 'Content-Type': types['.json'] }).end(config);
    return;
  }
  if (path === '/desk') {
    res.writeHead(301, { Location: '/desk/' }).end();
    return;
  }
  // Any .../oauth/consent or .../connections is the agents page, as the
  // static 404 fallback does.
  let file = /\/(oauth\/consent|connections)\/?$/.test(path) ? 'oauth/consent/index.html' : normalize(path).replace(/^([/\\])+/, '');
  if (file === '' || file.endsWith('/') || file.endsWith('\\')) file += 'index.html';
  try {
    const inDesk = /^desk[/\\]/.test(file);
    const body = await readFile(inDesk ? join(desk, file.slice(5)) : join(root, file));
    res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' }).end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
  }
}).listen(port, '127.0.0.1', () => console.log(`Web pages on http://127.0.0.1:${port}`));
