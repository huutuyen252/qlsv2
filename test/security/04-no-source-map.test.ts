import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from '../../server';

function walkFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

describe('SEC-02 & SEC-11: No source maps, server bundle exposure, or public aistudio assets', () => {
  let server: http.Server;
  let baseUrl: string;

  before(async () => {
    const app = await createApp({ enableVite: false, skipBootDb: true });
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('HTTP server returns 404 for *.map, /server.cjs, /server.cjs.map, and /assets/aistudio/*', async () => {
    const blockedPaths = [
      '/server.cjs',
      '/server.cjs.map',
      '/assets/index.js.map',
      '/app.css.map',
      '/assets/aistudio',
      '/assets/aistudio/function.pdf',
      '/assets/aistudio/function1.pdf',
    ];
    for (const reqPath of blockedPaths) {
      const res = await fetch(`${baseUrl}${reqPath}`);
      assert.equal(res.status, 404, `Expected 404 for ${reqPath}, got ${res.status}`);
    }
  });

  it('Built dist/client contains zero .map files, zero server.cjs, and zero assets/aistudio', () => {
    const distClient = path.join(process.cwd(), 'dist', 'client');
    assert.equal(fs.existsSync(distClient), true, 'dist/client must exist after build');

    const files = walkFiles(distClient);
    const mapFiles = files.filter((f) => f.endsWith('.map'));
    const serverBundles = files.filter((f) => path.basename(f).startsWith('server.cjs'));
    const aistudioDir = path.join(distClient, 'assets', 'aistudio');

    assert.deepEqual(mapFiles, [], 'dist/client must not contain .map files');
    assert.deepEqual(serverBundles, [], 'dist/client must not contain server.cjs');
    assert.equal(fs.existsSync(aistudioDir), false, 'dist/client/assets/aistudio must not exist');
  });

  it('Built dist/server/server.cjs exists without public sourcemap exposure', () => {
    const serverBundle = path.join(process.cwd(), 'dist', 'server', 'server.cjs');
    const rootServerMap = path.join(process.cwd(), 'dist', 'server.cjs.map');
    const serverDirMap = path.join(process.cwd(), 'dist', 'server', 'server.cjs.map');

    assert.equal(fs.existsSync(serverBundle), true, 'dist/server/server.cjs must exist');
    assert.equal(fs.existsSync(rootServerMap), false, 'dist/server.cjs.map must not exist');
    assert.equal(fs.existsSync(serverDirMap), false, 'dist/server/server.cjs.map must not exist');
  });
});
