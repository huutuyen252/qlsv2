import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { createUser, updateUser, deleteUser } from '../../src/db/dbOperations';
import { assertSafeUserPersistencePayload, SecurityGuardError } from '../../src/utils/safeUserDto';
import { hashPassword } from '../../src/utils/security';

describe('SEC-03: Repository persistence guard blocks plainPassword and non-bcrypt passwords', () => {
  const createdIds: string[] = [];

  after(async () => {
    for (const id of createdIds) {
      await deleteUser(id);
    }
  });

  it('assertSafeUserPersistencePayload throws on plainPassword and plain_password', () => {
    assert.throws(
      () =>
        assertSafeUserPersistencePayload({
          username: 'u1',
          password: hashPassword('StrongPass!123'),
          plainPassword: 'StrongPass!123',
        }),
      (err: unknown) => err instanceof SecurityGuardError && err.code === 'FORBIDDEN_PLAINTEXT_PERSISTENCE'
    );

    assert.throws(
      () =>
        assertSafeUserPersistencePayload({
          username: 'u1',
          plain_password: 'abc',
        }),
      (err: unknown) => err instanceof SecurityGuardError && err.code === 'FORBIDDEN_PLAINTEXT_PERSISTENCE'
    );
  });

  it('assertSafeUserPersistencePayload throws on non-bcrypt password values', () => {
    assert.throws(
      () =>
        assertSafeUserPersistencePayload(
          { username: 'u1', password: 'raw_plaintext_password' },
          { requirePassword: true }
        ),
      (err: unknown) => err instanceof SecurityGuardError && err.code === 'INVALID_PASSWORD_HASH'
    );

    assert.throws(
      () =>
        assertSafeUserPersistencePayload(
          { username: 'u1' },
          { requirePassword: true }
        ),
      (err: unknown) => err instanceof SecurityGuardError && err.code === 'INVALID_PASSWORD_HASH'
    );
  });

  it('createUser and updateUser reject forbidden fields and non-bcrypt password hashes', async () => {
    await assert.rejects(
      () =>
        createUser({
          id: `u-guard-bad-${Date.now()}`,
          username: `guard_bad_${Date.now()}`,
          fullName: 'Guard Bad',
          role: 'STUDENT',
          email: 'bad@tdnu.edu.vn',
          password: 'NotABcryptHash123!',
        }),
      (err: unknown) => err instanceof SecurityGuardError
    );

    await assert.rejects(
      () =>
        createUser({
          id: `u-guard-plain-${Date.now()}`,
          username: `guard_plain_${Date.now()}`,
          fullName: 'Guard Plain',
          role: 'STUDENT',
          email: 'plain@tdnu.edu.vn',
          password: hashPassword('StrongPass!123'),
          plainPassword: 'StrongPass!123',
        }),
      (err: unknown) => err instanceof SecurityGuardError
    );

    const goodId = `u-guard-good-${Date.now()}`;
    const created = await createUser({
      id: goodId,
      username: `guard_good_${Date.now()}`,
      fullName: 'Guard Good',
      role: 'STUDENT',
      email: 'good@tdnu.edu.vn',
      password: hashPassword('StrongPass!123'),
    });
    createdIds.push(created.id);

    await assert.rejects(
      () => updateUser(goodId, { plainPassword: 'leak' }),
      (err: unknown) => err instanceof SecurityGuardError
    );

    await assert.rejects(
      () => updateUser(goodId, { password: 'plain_update_pass' }),
      (err: unknown) => err instanceof SecurityGuardError
    );

    const updated = await updateUser(goodId, { fullName: 'Guard Good Updated' });
    assert.equal(updated?.fullName, 'Guard Good Updated');
  });
});
