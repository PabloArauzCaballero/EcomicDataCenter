import {
  MISSING_ROLES_ALLOWED_VARIABLE,
  missingRoleStatement,
  missingRolesAreTolerated,
} from '../migration-guards';

const allowed = { [MISSING_ROLES_ALLOWED_VARIABLE]: 'yes' };

describe('a runtime role that is missing when a migration grants to it', () => {
  it('is an error in production and in test, even if the guard variable is set', () => {
    for (const NODE_ENV of ['production', 'test']) {
      expect(missingRolesAreTolerated({ NODE_ENV, ...allowed })).toBe(false);
      expect(missingRoleStatement('backend_writer', { NODE_ENV, ...allowed })).toMatch(
        /^RAISE EXCEPTION 'role backend_writer does not exist/u,
      );
    }
  });

  it('is an error anywhere else unless the guard variable says yes', () => {
    expect(missingRolesAreTolerated({ NODE_ENV: 'development' })).toBe(false);
    expect(missingRolesAreTolerated({})).toBe(false);
    expect(missingRolesAreTolerated({ [MISSING_ROLES_ALLOWED_VARIABLE]: 'true' })).toBe(false);
  });

  it('is only a warning on a development machine that asked for it', () => {
    expect(missingRolesAreTolerated({ NODE_ENV: 'development', ...allowed })).toBe(true);
    expect(missingRolesAreTolerated(allowed)).toBe(true);
    expect(missingRoleStatement('backend_writer', allowed)).toMatch(/^RAISE WARNING /u);
  });

  it('refuses a role name that is not a plain identifier', () => {
    expect(() => missingRoleStatement("x'; DROP TABLE y; --")).toThrow(/Not a role name/u);
  });
});
