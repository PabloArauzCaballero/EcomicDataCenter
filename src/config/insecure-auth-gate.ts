const LOOPBACK_HOSTNAMES = new Set(['localhost', '::1', '[::1]']);

/** Whether a bind address or URL host only answers to the machine itself. */
export function isLoopbackHost(host: string): boolean {
  const normalised = host.trim().toLowerCase();
  return LOOPBACK_HOSTNAMES.has(normalised) || /^127(\.\d{1,3}){3}$/u.test(normalised);
}

// Variables a hosting platform injects into the containers it runs. Any of them
// is evidence that the process is a deployment, whatever NODE_ENV says: Coolify
// runs this service with NODE_ENV=development, so that value alone proves
// nothing about whether anyone else can reach the port.
const HOSTING_MARKER_PREFIXES = ['COOLIFY_', 'SERVICE_FQDN_', 'SERVICE_URL_'];
const HOSTING_MARKER_NAMES = [
  'RENDER',
  'FLY_APP_NAME',
  'K_SERVICE',
  'DYNO',
  'KUBERNETES_SERVICE_HOST',
  'RAILWAY_ENVIRONMENT',
  'VERCEL',
];

/** The name of the first variable that shows the process runs on a hosting platform. */
export function findHostingMarker(source: NodeJS.ProcessEnv): string | undefined {
  const present = (name: string): boolean => (source[name] ?? '') !== '';
  return (
    HOSTING_MARKER_NAMES.find(present) ??
    Object.keys(source).find(
      (name) => HOSTING_MARKER_PREFIXES.some((prefix) => name.startsWith(prefix)) && present(name),
    )
  );
}

/**
 * Why `AUTH_MODE=disabled` must not boot here even though the opt-in is set, or
 * `undefined` when this really is a workstation or a CI runner.
 *
 * The opt-in is only meaningful when NODE_ENV is development or test (checked
 * by the caller), and it now also needs the absence of any sign of a deployment:
 * no hosting-platform variables, and a loopback bind address. A container that
 * must listen on every interface (the local Docker stack) says so explicitly
 * with ALLOW_INSECURE_AUTH_NON_LOOPBACK=true, which `yarn local:env` writes and
 * no deployment file declares.
 */
export function insecureAuthRefusal(
  environment: { readonly APP_HOST: string },
  source: NodeJS.ProcessEnv,
): string | undefined {
  const marker = findHostingMarker(source);
  if (marker) {
    return `${marker} is set: this looks like a hosting platform, where AUTH_MODE=disabled is never allowed`;
  }
  if (
    !isLoopbackHost(environment.APP_HOST) &&
    source['ALLOW_INSECURE_AUTH_NON_LOOPBACK'] !== 'true'
  ) {
    return (
      `APP_HOST=${environment.APP_HOST} is reachable from other machines; ` +
      'AUTH_MODE=disabled needs a loopback APP_HOST (127.0.0.1)'
    );
  }
  return undefined;
}
