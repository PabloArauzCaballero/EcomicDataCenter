/**
 * Guards a migration may ask for when what it grants cannot be left half done.
 *
 * Older migrations (0108, 0109) skip a GRANT when the runtime role does not
 * exist, and are still recorded as executed: the tables then exist but the API
 * cannot touch them, and nothing says so. A migration that opens money tables
 * must not do that where the API really runs, so for it a missing role is an
 * error, with one deliberate exception: a developer's own machine, where the
 * roles may not exist, can say so explicitly.
 */

/** Set to `yes` on a development machine without the runtime roles. Ignored in production and test. */
export const MISSING_ROLES_ALLOWED_VARIABLE = 'DATABASE_ALLOW_MISSING_ROLES';

export function missingRolesAreTolerated(environment: NodeJS.ProcessEnv = process.env): boolean {
  const mode = environment.NODE_ENV;
  if (mode === 'production' || mode === 'test') return false;
  return environment[MISSING_ROLES_ALLOWED_VARIABLE] === 'yes';
}

/**
 * The PL/pgSQL statement for the branch where `role` does not exist: a warning
 * where `missingRolesAreTolerated`, an exception (which undoes the whole
 * migration statement) everywhere else.
 */
export function missingRoleStatement(
  role: string,
  environment: NodeJS.ProcessEnv = process.env,
): string {
  if (!/^[a-z_]+$/u.test(role)) throw new Error(`Not a role name: ${role}`);
  if (missingRolesAreTolerated(environment)) {
    return `RAISE WARNING 'role ${role} does not exist: its grants were skipped (${MISSING_ROLES_ALLOWED_VARIABLE}=yes)';`;
  }
  return (
    `RAISE EXCEPTION 'role ${role} does not exist: provision the runtime roles before migrating ` +
    `(on a development machine set ${MISSING_ROLES_ALLOWED_VARIABLE}=yes to skip the grants)' ` +
    `USING ERRCODE = '42704';`
  );
}
