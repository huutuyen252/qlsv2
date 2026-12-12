import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../../server';
import { createUser, deleteUser, getUserById } from '../../src/db/dbOperations';
import { hashPassword, isBcryptHash } from '../../src/utils/security';

describe('SEC-02/SEC-03/SEC-07: Zero plaintext password storage & currentPassword enforcement', () => {
  let server: http.Server;
  let baseUrl: string;
  const adminId = `u-sec02-admin-${Date.now()}`;
  const adminUsername = `sec02_admin_${Date.now()}`;
  const adminPass = 'AdminPass!2026';
  const createdIds: string[] = [];
  let adminToken = '';
  let adminCsrf = '';

  before(async () => {
    const app = await createApp({ enableVite: false, skipBootDb: true });
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await createUser({
      id: adminId,
      username: adminUsername,
      fullName: 'SEC-02 Admin',
      role: 'ADMIN',
      email: `${adminUsername}@tdnu.edu.vn`,
      password: hashPassword(adminPass),
      status: 'ACTIVE',
      permissions: { canManageUsers: true },
    });

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: adminUsername, password: adminPass }),
    });
    const loginBody = (await loginRes.json()) as any;
    adminToken = loginBody.accessToken;
    adminCsrf = loginBody.csrfToken;
  });

  after(async () => {
    for (const id of createdIds) {
      await deleteUser(id);
    }
    await deleteUser(adminId);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('POST /api/users rejects plainPassword payload with 400', async () => {
    const res = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
        'X-CSRF-Token': adminCsrf,
      },
      body: JSON.stringify({
        username: `reject_plain_${Date.now()}`,
        fullName: 'Reject Plain',
        role: 'STUDENT',
        password: 'ValidPassword!123',
        plainPassword: 'ValidPassword!123',
      }),
    });
    assert.equal(res.status, 400);
  });

  it('POST /api/users stores ONLY bcrypt hash and never stores plainPassword', async () => {
    const username = `bcrypt_only_${Date.now()}`;
    const res = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
        'X-CSRF-Token': adminCsrf,
      },
      body: JSON.stringify({
        username,
        fullName: 'Bcrypt Only Student',
        role: 'STUDENT',
        password: 'ValidPassword!123',
      }),
    });
    assert.equal(res.status, 201);
    const body = (await res.json()) as any;
    createdIds.push(body.data.id);

    const stored = await getUserById(body.data.id);
    assert.ok(stored);
    assert.equal(isBcryptHash(stored.password), true);
    assert.equal('plainPassword' in stored, false);
    assert.equal('plain_password' in stored, false);
  });

  it('PUT /api/users/:id blocks self password change without currentPassword (SEC-07)', async () => {
    const res = await fetch(`${baseUrl}/api/users/${adminId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
        'X-CSRF-Token': adminCsrf,
      },
      body: JSON.stringify({
        password: 'NewStrongPassword!999',
      }),
    });
    assert.equal(res.status, 400);
    const body = (await res.json()) as any;
    assert.equal(body.success, false);
  });

  it('PUT /api/users/:id rejects self password change with wrong currentPassword (SEC-07)', async () => {
    const res = await fetch(`${baseUrl}/api/users/${adminId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
        'X-CSRF-Token': adminCsrf,
      },
      body: JSON.stringify({
        currentPassword: 'WrongOldPassword!1',
        password: 'NewStrongPassword!999',
      }),
    });
    assert.equal(res.status, 400);
  });
});
