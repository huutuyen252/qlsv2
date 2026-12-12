import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../../server';
import { createUser, deleteUser, getUserById } from '../../src/db/dbOperations';
import { hashPassword, isBcryptHash } from '../../src/utils/security';

describe('SEC-05: Admin reset-password lifecycle replaces reveal-password securely', () => {
  let server: http.Server;
  let baseUrl: string;
  const adminId = `u-sec07-admin-${Date.now()}`;
  const adminUsername = `sec07_admin_${Date.now()}`;
  const adminPass = 'AdminReset!2026';
  const studentId = `u-sec07-student-${Date.now()}`;
  const studentUsername = `sec07_student_${Date.now()}`;
  const studentPass = 'StudentInit!2026';
  let adminToken = '';
  let adminCsrf = '';
  let studentToken = '';
  let studentCsrf = '';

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
      fullName: 'Reset Admin',
      role: 'ADMIN',
      email: `${adminUsername}@tdnu.edu.vn`,
      password: hashPassword(adminPass),
      status: 'ACTIVE',
      permissions: { canManageUsers: true },
    });

    await createUser({
      id: studentId,
      username: studentUsername,
      fullName: 'Reset Student',
      role: 'STUDENT',
      email: `${studentUsername}@tdnu.edu.vn`,
      password: hashPassword(studentPass),
      status: 'ACTIVE',
    });

    const adminLogin = (await (
      await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: adminUsername, password: adminPass }),
      })
    ).json()) as any;
    adminToken = adminLogin.accessToken;
    adminCsrf = adminLogin.csrfToken;

    const studentLogin = (await (
      await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: studentUsername, password: studentPass }),
      })
    ).json()) as any;
    studentToken = studentLogin.accessToken;
    studentCsrf = studentLogin.csrfToken;
  });

  after(async () => {
    await deleteUser(studentId);
    await deleteUser(adminId);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('rejects non-ADMIN callers with 403 and unauthenticated callers with 401', async () => {
    const unauth = await fetch(`${baseUrl}/api/users/${studentId}/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(unauth.status, 401);

    const forbidden = await fetch(`${baseUrl}/api/users/${studentId}/reset-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${studentToken}`,
        'X-CSRF-Token': studentCsrf,
      },
      body: JSON.stringify({}),
    });
    assert.equal(forbidden.status, 403);
  });

  it('generates one-time CSPRNG temporary password with Cache-Control: no-store and bcrypt-only persistence', async () => {
    const res = await fetch(`${baseUrl}/api/users/${studentId}/reset-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
        'X-CSRF-Token': adminCsrf,
      },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const body = (await res.json()) as any;
    assert.equal(body.success, true);
    assert.equal(body.oneTimeDisplay, true);
    assert.equal(typeof body.temporaryPassword, 'string');
    assert.equal(body.temporaryPassword.length >= 12, true);
    assert.equal('password' in body.data, false);
    assert.equal('plainPassword' in body.data, false);

    const stored = await getUserById(studentId);
    assert.ok(stored);
    assert.equal(isBcryptHash(stored.password), true);
    assert.equal('plainPassword' in stored, false);

    // Verify login works with the generated temporary password and old password no longer works
    const oldLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: studentUsername, password: studentPass }),
    });
    assert.equal(oldLogin.status, 401);

    const newLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: studentUsername, password: body.temporaryPassword }),
    });
    assert.equal(newLogin.status, 200);
  });

  it('rejects weak password (<8 chars) and plainPassword field on reset-password', async () => {
    const weakRes = await fetch(`${baseUrl}/api/users/${studentId}/reset-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
        'X-CSRF-Token': adminCsrf,
      },
      body: JSON.stringify({ newPassword: 'short' }),
    });
    assert.equal(weakRes.status, 400);

    const forbiddenFieldRes = await fetch(`${baseUrl}/api/users/${studentId}/reset-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
        'X-CSRF-Token': adminCsrf,
      },
      body: JSON.stringify({ plainPassword: 'ValidPassword!123' }),
    });
    assert.equal(forbiddenFieldRes.status, 400);
  });
});
