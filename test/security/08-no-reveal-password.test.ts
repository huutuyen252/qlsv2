import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from '../../server';
import * as securityModule from '../../src/utils/security';

describe('SEC-05: Reveal password endpoint, helper, and UI lifecycle completely removed', () => {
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

  it('POST /api/users/reveal-passwords returns 404 (route deleted)', async () => {
    const res = await fetch(`${baseUrl}/api/users/reveal-passwords`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 404);
  });

  it('src/utils/security.ts no longer exports resolvePlainPassword', () => {
    assert.equal('resolvePlainPassword' in securityModule, false);
  });

  it('apiService.ts and UserManagementModule.tsx contain zero reveal-password code', () => {
    const apiServiceSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'services', 'apiService.ts'),
      'utf8'
    );
    const userMgmtSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'components', 'admin', 'UserManagementModule.tsx'),
      'utf8'
    );

    assert.equal(apiServiceSrc.includes('revealUserPasswords'), false);
    assert.equal(apiServiceSrc.includes('reveal-passwords'), false);
    assert.equal(userMgmtSrc.includes('revealUserPasswords'), false);
    assert.equal(userMgmtSrc.includes('getNonHashedPlainPassword'), false);
    assert.equal(userMgmtSrc.includes('Hiện tất cả Mật khẩu'), false);
    assert.equal(userMgmtSrc.includes('Math.random'), false);
  });
});
