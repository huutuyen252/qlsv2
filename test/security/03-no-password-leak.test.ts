import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../../server';
import { createUser, deleteUser } from '../../src/db/dbOperations';
import { hashPassword } from '../../src/utils/security';
import { redactSensitiveText } from '../../src/utils/safeUserDto';

function assertNoSecretFields(obj: unknown, context: string) {
  const serialized = JSON.stringify(obj);
  assert.equal(serialized.includes('$2a$'), false, `${context} leaked bcrypt $2a$ hash`);
  assert.equal(serialized.includes('$2b$'), false, `${context} leaked bcrypt $2b$ hash`);
  assert.equal(serialized.includes('$2y$'), false, `${context} leaked bcrypt $2y$ hash`);
  if (obj && typeof obj === 'object') {
    const keys = Object.keys(obj as Record<string, unknown>);
    assert.equal(keys.includes('password'), false, `${context} leaked password key`);
    assert.equal(keys.includes('plainPassword'), false, `${context} leaked plainPassword key`);
    assert.equal(keys.includes('plain_password'), false, `${context} leaked plain_password key`);
  }
}

describe('SEC-04 & SEC-10: Zero password/hash leak in API responses and log redaction', () => {
  let server: http.Server;
  let baseUrl: string;
  const adminId = `u-sec04-admin-${Date.now()}`;
  const adminUsername = `sec04_admin_${Date.now()}`;
  const adminPass = 'AdminSec04!2026';
  const targetId = `u-sec04-target-${Date.now()}`;
  const targetUsername = `sec04_target_${Date.now()}`;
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
      fullName: 'SEC-04 Admin',
      role: 'ADMIN',
      email: `${adminUsername}@tdnu.edu.vn`,
      password: hashPassword(adminPass),
      status: 'ACTIVE',
      permissions: { canManageUsers: true },
    });

    await createUser({
      id: targetId,
      username: targetUsername,
      fullName: 'SEC-04 Target',
      role: 'STUDENT',
      email: `${targetUsername}@tdnu.edu.vn`,
      password: hashPassword('TargetPass!2026'),
      status: 'ACTIVE',
    });

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: adminUsername, password: adminPass }),
    });
    const loginBody = (await loginRes.json()) as any;
    assertNoSecretFields(loginBody.user, 'POST /api/auth/login');
    adminToken = loginBody.accessToken;
    adminCsrf = loginBody.csrfToken;
  });

  after(async () => {
    await deleteUser(targetId);
    await deleteUser(adminId);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('GET /api/auth/me and GET /api/users strip password and hash fields', async () => {
    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(meRes.status, 200);
    const meBody = (await meRes.json()) as any;
    assertNoSecretFields(meBody.data, 'GET /api/auth/me');

    const listRes = await fetch(`${baseUrl}/api/users`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as any;
    for (const u of listBody.data) {
      assertNoSecretFields(u, 'GET /api/users');
    }
  });

  it('PUT /api/users/:id/role, /permissions, /status never leak password hash', async () => {
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
      'X-CSRF-Token': adminCsrf,
    };

    const roleRes = await fetch(`${baseUrl}/api/users/${targetId}/role`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ role: 'LECTURER' }),
    });
    assert.equal(roleRes.status, 200);
    assertNoSecretFields(((await roleRes.json()) as any).data, 'PUT /api/users/:id/role');

    const permRes = await fetch(`${baseUrl}/api/users/${targetId}/permissions`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ permissions: { canEditGrades: true } }),
    });
    assert.equal(permRes.status, 200);
    assertNoSecretFields(((await permRes.json()) as any).data, 'PUT /api/users/:id/permissions');

    const statusRes = await fetch(`${baseUrl}/api/users/${targetId}/status`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ status: 'LOCKED' }),
    });
    assert.equal(statusRes.status, 200);
    assertNoSecretFields(((await statusRes.json()) as any).data, 'PUT /api/users/:id/status');
  });

  it('redactSensitiveText masks DATABASE_URL credentials and secrets (SEC-10)', () => {
    const raw =
      'Connection failed for postgresql://app_user:SuperSecretDbPass99@db.example.internal:5432/prod_db with Bearer eyJhbGciOiJIUzI1NiJ9.abc.def';
    const redacted = redactSensitiveText(raw);
    assert.equal(redacted.includes('SuperSecretDbPass99'), false);
    assert.equal(redacted.includes('postgresql://app_user:***@db.example.internal:5432/prod_db'), true);
    assert.equal(redacted.includes('eyJhbGciOiJIUzI1NiJ9'), false);
  });
});
