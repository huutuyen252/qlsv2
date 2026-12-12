import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../../server';
import { createUser, deleteUser, getUserByUsername } from '../../src/db/dbOperations';
import { hashPassword, verifyPassword, isBcryptHash } from '../../src/utils/security';

describe('SEC-01: Login bcrypt-only (fail-closed, no plaintext fallback)', () => {
  let server: http.Server;
  let baseUrl: string;
  const testUserId = `u-sec01-${Date.now()}`;
  const testUsername = `sec01_user_${Date.now()}`;
  const validPass = 'StrongPass!2026';

  before(async () => {
    const app = await createApp({ enableVite: false, skipBootDb: true });
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await createUser({
      id: testUserId,
      username: testUsername,
      fullName: 'SEC-01 Test User',
      role: 'STUDENT',
      email: `${testUsername}@tdnu.edu.vn`,
      password: hashPassword(validPass),
      status: 'ACTIVE',
    });
  });

  after(async () => {
    await deleteUser(testUserId);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('verifyPassword rejects plaintext stored values even on exact match', async () => {
    assert.equal(await verifyPassword('MyPlainSecret123', 'MyPlainSecret123'), false);
    assert.equal(await verifyPassword('admin123', 'admin123'), false);
    assert.equal(await verifyPassword('123456', '123456'), false);
    assert.equal(await verifyPassword('AnyPass123', ''), false);
    assert.equal(await verifyPassword('AnyPass123', null), false);
  });

  it('verifyPassword accepts valid bcrypt hash and rejects wrong password', async () => {
    const hashed = hashPassword(validPass);
    assert.equal(isBcryptHash(hashed), true);
    assert.equal(await verifyPassword(validPass, hashed), true);
    assert.equal(await verifyPassword('WrongPass!999', hashed), false);
  });

  it('POST /api/auth/login succeeds with bcrypt-hashed password and never returns password fields', async () => {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: testUsername, password: validPass }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.equal(body.success, true);
    assert.equal('password' in body.user, false);
    assert.equal('plainPassword' in body.user, false);
    assert.equal('plain_password' in body.user, false);
  });

  it('POST /api/auth/login fails closed when stored user password is not a bcrypt hash', async () => {
    const rawUser = await getUserByUsername(testUsername);
    assert.ok(rawUser);
    const originalHash = rawUser.password;
    // Simulate legacy non-bcrypt record directly in memory
    rawUser.password = '123456';
    try {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: testUsername, password: '123456' }),
      });
      assert.equal(res.status, 401);
      const body = (await res.json()) as any;
      assert.equal(body.success, false);
    } finally {
      rawUser.password = originalHash;
    }
  });
});
