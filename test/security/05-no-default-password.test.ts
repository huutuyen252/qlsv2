import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from '../../server';
import { createUser, deleteUser, deleteSinhVien, getUserByUsername } from '../../src/db/dbOperations';
import { hashPassword, verifyPassword, isBcryptHash, generateSecurePassword } from '../../src/utils/security';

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

describe('SEC-06, SEC-08 & SEC-09: No default/hardcoded passwords, CSPRNG generation, clean client bundle', () => {
  let server: http.Server;
  let baseUrl: string;
  const adminId = `u-sec08-admin-${Date.now()}`;
  const adminUsername = `sec08_admin_${Date.now()}`;
  const adminPass = 'AdminSec08!2026';
  const importedStudentCode = `SVSEC08${Date.now().toString().slice(-4)}`;
  const createdUserIds: string[] = [];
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
      fullName: 'SEC-08 Admin',
      role: 'ADMIN',
      email: `${adminUsername}@tdnu.edu.vn`,
      password: hashPassword(adminPass),
      status: 'ACTIVE',
      permissions: { canManageUsers: true, canManageStudents: true },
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
    for (const id of createdUserIds) {
      await deleteUser(id);
    }
    await deleteUser(`u-${importedStudentCode.toLowerCase()}`);
    await deleteSinhVien(importedStudentCode);
    await deleteUser(adminId);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('generateSecurePassword uses CSPRNG to create unique complex passwords >= 12 chars (SEC-09)', () => {
    const samples = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const pwd = generateSecurePassword(12);
      assert.equal(pwd.length, 12);
      assert.match(pwd, /[A-Z]/);
      assert.match(pwd, /[a-z]/);
      assert.match(pwd, /[0-9]/);
      assert.match(pwd, /[!@#$%^&*_\-+=]/);
      samples.add(pwd);
    }
    assert.equal(samples.size, 20);
  });

  it('POST /api/students/import never uses 123456 as password (SEC-08)', async () => {
    const res = await fetch(`${baseUrl}/api/students/import`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
        'X-CSRF-Token': adminCsrf,
      },
      body: JSON.stringify({
        students: [
          {
            maSV: importedStudentCode,
            hoTen: 'Sinh Vien Import Test',
            lop: 'CNTT-K1',
            khoa: 'Khoa Công nghệ thông tin',
          },
        ],
      }),
    });
    assert.equal(res.status, 200);
    const created = await getUserByUsername(importedStudentCode);
    assert.ok(created, 'Imported student user should exist');
    assert.equal(isBcryptHash(created.password), true);
    assert.equal(await verifyPassword('123456', created.password), false);
    assert.equal('plainPassword' in created, false);
  });

  it('POST /api/users without password generates CSPRNG one-time password instead of admin123/gv123/123456', async () => {
    const username = `auto_gen_${Date.now()}`;
    const res = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
        'X-CSRF-Token': adminCsrf,
      },
      body: JSON.stringify({
        username,
        fullName: 'Auto Password User',
        role: 'LECTURER',
      }),
    });
    assert.equal(res.status, 201);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const body = (await res.json()) as any;
    createdUserIds.push(body.data.id);
    assert.equal(typeof body.temporaryPassword, 'string');
    assert.equal(body.temporaryPassword.length >= 12, true);
    assert.notEqual(body.temporaryPassword, 'gv123');
    assert.notEqual(body.temporaryPassword, 'admin123');
    assert.notEqual(body.temporaryPassword, '123456');

    const stored = await getUserByUsername(username);
    assert.ok(stored);
    assert.equal(await verifyPassword(body.temporaryPassword, stored.password), true);
    assert.equal(await verifyPassword('gv123', stored.password), false);
  });

  it('Built dist/client bundle contains zero seed credentials or reveal identifiers (SEC-06)', () => {
    const distClient = path.join(process.cwd(), 'dist', 'client');
    assert.equal(fs.existsSync(distClient), true, 'dist/client must exist after build');

    const jsFiles = walkFiles(distClient).filter((f) => f.endsWith('.js') || f.endsWith('.html'));
    const forbiddenTokens = [
      'admin123',
      'gv123',
      'INITIAL_USERS',
      'plainPassword',
      'plain_password',
      'resolvePlainPassword',
      'revealUserPasswords',
      'reveal-passwords',
    ];

    for (const file of jsFiles) {
      const content = fs.readFileSync(file, 'utf8');
      for (const token of forbiddenTokens) {
        assert.equal(
          content.includes(token),
          false,
          `Found forbidden token "${token}" in client bundle ${path.relative(process.cwd(), file)}`
        );
      }
    }
  });
});
