import {
  findHostingMarker,
  getBatchEnvironment,
  getEnvironment,
  isLoopbackHost,
  resetEnvironmentForTests,
} from '../environment';

const originalEnvironment = process.env;

/** The one way a workstation boots without an identity provider. */
function allowLocalAuth(): void {
  process.env.AUTH_MODE = 'disabled';
  process.env.ALLOW_INSECURE_AUTH_FOR_LOCAL = 'true';
  resetEnvironmentForTests();
}

describe('environment validation', () => {
  beforeEach(() => {
    process.env = {
      DATABASE_WRITER_URL: 'postgresql://writer:test@localhost/db',
      DATABASE_READER_URL: 'postgresql://reader:test@localhost/db',
    };
    resetEnvironmentForTests();
  });

  afterAll(() => {
    process.env = originalEnvironment;
    resetEnvironmentForTests();
  });

  it('fails closed when nothing configures authentication', () => {
    // The default mode is jwks, which needs its three settings: a deployment
    // that forgot AUTH_MODE stops at boot instead of opening every route.
    expect(() => getEnvironment()).toThrow(/AUTH_JWKS_URI/u);
  });

  describe('the impersonating mode and the subscription routes', () => {
    it('refuses AUTH_MODE=disabled without the explicit local opt-in, whatever NODE_ENV says', () => {
      for (const nodeEnv of ['development', 'test', 'production']) {
        process.env.NODE_ENV = nodeEnv;
        process.env.AUTH_MODE = 'disabled';
        resetEnvironmentForTests();
        expect(() => getEnvironment()).toThrow(/AUTH_MODE/u);
      }
    });

    it('names the way out in the message', () => {
      process.env.NODE_ENV = 'development';
      process.env.AUTH_MODE = 'disabled';
      resetEnvironmentForTests();
      expect(() => getEnvironment()).toThrow(/ALLOW_INSECURE_AUTH_FOR_LOCAL=true/u);
    });

    it('allows disabled auth on a workstation that opts in', () => {
      process.env.NODE_ENV = 'development';
      process.env.AUTH_MODE = 'disabled';
      process.env.ALLOW_INSECURE_AUTH_FOR_LOCAL = 'true';
      resetEnvironmentForTests();
      expect(getEnvironment().AUTH_MODE).toBe('disabled');
    });

    it('allows the opt-in under the test runner', () => {
      process.env.NODE_ENV = 'test';
      process.env.AUTH_MODE = 'disabled';
      process.env.ALLOW_INSECURE_AUTH_FOR_LOCAL = 'true';
      resetEnvironmentForTests();
      expect(getEnvironment().AUTH_MODE).toBe('disabled');
    });

    it('never honours the opt-in in production', () => {
      process.env.NODE_ENV = 'production';
      process.env.AUTH_MODE = 'disabled';
      process.env.ALLOW_INSECURE_AUTH_FOR_LOCAL = 'true';
      process.env.DATABASE_MIGRATOR_URL = 'postgresql://migrator:test@localhost/db';
      resetEnvironmentForTests();
      expect(() => getEnvironment()).toThrow(/forbidden in production/u);
    });

    it('rejects the opt-in itself outside development and test, even with real auth', () => {
      process.env.NODE_ENV = 'production';
      process.env.AUTH_MODE = 'jwks';
      process.env.AUTH_JWKS_URI = 'https://identity.example.test/jwks';
      process.env.AUTH_ISSUER = 'https://identity.example.test/';
      process.env.AUTH_AUDIENCE = 'observatory';
      process.env.DATABASE_MIGRATOR_URL = 'postgresql://migrator:test@localhost/db';
      process.env.ALLOW_INSECURE_AUTH_FOR_LOCAL = 'true';
      resetEnvironmentForTests();
      expect(() => getEnvironment()).toThrow(/ALLOW_INSECURE_AUTH_FOR_LOCAL/u);
    });

    it('accepts jwks with its issuer, audience and key set, in any NODE_ENV', () => {
      process.env.NODE_ENV = 'development';
      process.env.AUTH_MODE = 'jwks';
      process.env.AUTH_JWKS_URI = 'https://identity.example.test/jwks';
      process.env.AUTH_ISSUER = 'https://identity.example.test/';
      process.env.AUTH_AUDIENCE = 'observatory';
      resetEnvironmentForTests();
      expect(getEnvironment().AUTH_MODE).toBe('jwks');
    });
  });

  it('binds the port the hosting platform injects', () => {
    allowLocalAuth();
    process.env.PORT = '10000';
    resetEnvironmentForTests();
    expect(getEnvironment().APP_PORT).toBe(10_000);
  });

  it('lets the platform port win over an explicit APP_PORT', () => {
    allowLocalAuth();
    process.env.APP_PORT = '3000';
    process.env.PORT = '10000';
    resetEnvironmentForTests();
    expect(getEnvironment().APP_PORT).toBe(10_000);
  });

  it('keeps APP_PORT when no platform port is injected', () => {
    allowLocalAuth();
    process.env.APP_PORT = '4000';
    resetEnvironmentForTests();
    expect(getEnvironment().APP_PORT).toBe(4000);
  });

  it('applies bounded resource defaults', () => {
    allowLocalAuth();
    const environment = getEnvironment();
    expect(environment.HTTP_REQUEST_TIMEOUT_MS).toBe(30_000);
    expect(environment.DATABASE_CONNECT_TIMEOUT_MS).toBe(5000);
    expect(environment.BODY_LIMIT_BYTES).toBe(1_048_576);
  });

  it('rejects disabled auth in production', () => {
    process.env.NODE_ENV = 'production';
    process.env.AUTH_MODE = 'disabled';
    resetEnvironmentForTests();
    expect(() => getEnvironment()).toThrow();
  });

  it('rejects Swagger in production', () => {
    process.env.NODE_ENV = 'production';
    process.env.AUTH_MODE = 'jwks';
    process.env.AUTH_JWKS_URI = 'https://identity.example.test/jwks';
    process.env.AUTH_ISSUER = 'https://identity.example.test/';
    process.env.AUTH_AUDIENCE = 'observatory';
    process.env.DATABASE_MIGRATOR_URL = 'postgresql://migrator:test@localhost/db';
    process.env.SWAGGER_ENABLED = 'true';
    resetEnvironmentForTests();
    expect(() => getEnvironment()).toThrow();
  });

  it('accepts the shared-key collector mode in production', () => {
    process.env.NODE_ENV = 'production';
    process.env.AUTH_MODE = 'agent_key';
    process.env.AGENT_INGESTION_KEY = 'BiHDBaxsivqe4nT1UmWmL4qJgTArzPZAr6iN7WWs';
    process.env.DATABASE_MIGRATOR_URL = 'postgresql://migrator:test@localhost/db';
    resetEnvironmentForTests();
    expect(getEnvironment().AUTH_MODE).toBe('agent_key');
  });

  it('fills the empty stored copies after boot unless told not to', () => {
    process.env.NODE_ENV = 'production';
    process.env.AUTH_MODE = 'agent_key';
    process.env.AGENT_INGESTION_KEY = 'BiHDBaxsivqe4nT1UmWmL4qJgTArzPZAr6iN7WWs';
    process.env.DATABASE_MIGRATOR_URL = 'postgresql://migrator:test@localhost/db';
    delete process.env.SNAPSHOT_REFRESH_ON_BOOT;
    resetEnvironmentForTests();
    expect(getEnvironment().SNAPSHOT_REFRESH_ON_BOOT).toBe(true);

    process.env.SNAPSHOT_REFRESH_ON_BOOT = 'false';
    resetEnvironmentForTests();
    expect(getEnvironment().SNAPSHOT_REFRESH_ON_BOOT).toBe(false);
  });

  it('rejects the collector mode without a key', () => {
    process.env.AUTH_MODE = 'agent_key';
    resetEnvironmentForTests();
    expect(() => getEnvironment()).toThrow();
  });

  it('rejects a collector key too short to resist guessing', () => {
    process.env.AUTH_MODE = 'agent_key';
    process.env.AGENT_INGESTION_KEY = 'short-key';
    resetEnvironmentForTests();
    expect(() => getEnvironment()).toThrow();
  });

  it('requires complete JWKS configuration', () => {
    process.env.AUTH_MODE = 'jwks';
    resetEnvironmentForTests();
    expect(() => getEnvironment()).toThrow();
  });

  describe('where the opt-in for impersonating auth is honoured', () => {
    function workstation(extra: Record<string, string> = {}): void {
      process.env.NODE_ENV = 'development';
      process.env.AUTH_MODE = 'disabled';
      process.env.ALLOW_INSECURE_AUTH_FOR_LOCAL = 'true';
      Object.assign(process.env, extra);
      resetEnvironmentForTests();
    }

    it('accepts a loopback bind address, by number or by name', () => {
      for (const host of ['127.0.0.1', 'localhost', '::1', '127.0.1.1']) {
        workstation({ APP_HOST: host });
        expect(getEnvironment().AUTH_MODE).toBe('disabled');
      }
    });

    it('refuses a bind address other machines can reach, as on the Coolify deployment', () => {
      workstation({ APP_HOST: '0.0.0.0' });
      expect(() => getEnvironment()).toThrow(/loopback APP_HOST/u);
    });

    it('lets the local Docker stack listen everywhere when it says so explicitly', () => {
      workstation({ APP_HOST: '0.0.0.0', ALLOW_INSECURE_AUTH_NON_LOOPBACK: 'true' });
      expect(getEnvironment().AUTH_MODE).toBe('disabled');
    });

    it('refuses on a hosting platform even when NODE_ENV says development and the host is loopback', () => {
      for (const marker of ['COOLIFY_FQDN', 'SERVICE_FQDN_API_3000', 'RENDER', 'K_SERVICE']) {
        workstation({ APP_HOST: '127.0.0.1', [marker]: 'present' });
        expect(() => getEnvironment()).toThrow(/hosting platform/u);
        delete process.env[marker];
      }
    });

    it('does not let the explicit non-loopback ack override a hosting marker', () => {
      workstation({ ALLOW_INSECURE_AUTH_NON_LOOPBACK: 'true', COOLIFY_URL: 'https://x.test' });
      expect(() => getEnvironment()).toThrow(/hosting platform/u);
    });

    it('treats a blank marker as absent', () => {
      workstation({ COOLIFY_FQDN: '' });
      expect(getEnvironment().AUTH_MODE).toBe('disabled');
    });

    it('recognises the markers and loopback addresses on their own', () => {
      expect(findHostingMarker({ PATH: 'x' })).toBeUndefined();
      expect(findHostingMarker({ COOLIFY_BRANCH: 'dev' })).toBe('COOLIFY_BRANCH');
      expect(isLoopbackHost('127.0.0.1')).toBe(true);
      expect(isLoopbackHost('0.0.0.0')).toBe(false);
      expect(isLoopbackHost('10.0.0.5')).toBe(false);
    });
  });

  describe('the identity provider address', () => {
    function jwks(url: string, nodeEnv: string): void {
      process.env.NODE_ENV = nodeEnv;
      process.env.AUTH_MODE = 'jwks';
      process.env.AUTH_JWKS_URI = url;
      process.env.AUTH_ISSUER = 'observatorio-dashboard';
      process.env.AUTH_AUDIENCE = 'observatorio-economico-core';
      if (nodeEnv === 'production') {
        process.env.DATABASE_MIGRATOR_URL = 'postgresql://migrator:test@localhost/db';
      }
      resetEnvironmentForTests();
    }

    it('rejects a plain http address in production, where the keys could be rewritten in transit', () => {
      jwks('http://tablero.internal:3000/api/admin/jwks', 'production');
      expect(() => getEnvironment()).toThrow(/https/u);
    });

    it('accepts https in production', () => {
      jwks('https://tablero.example.test/api/admin/jwks', 'production');
      expect(getEnvironment().AUTH_JWKS_URI).toContain('https://');
    });

    it('accepts http to the machine itself in production', () => {
      jwks('http://127.0.0.1:3100/api/admin/jwks', 'production');
      expect(getEnvironment().AUTH_MODE).toBe('jwks');
    });

    it('accepts an internal http address outside production', () => {
      jwks('http://tablero.internal:3000/api/admin/jwks', 'development');
      expect(getEnvironment().AUTH_MODE).toBe('jwks');
    });
  });

  describe('batch commands (migrate, seeds, refresh-*)', () => {
    it('boot without the request-authentication variables the HTTP server requires', () => {
      expect(() => getEnvironment()).toThrow(/AUTH_JWKS_URI/u);
      resetEnvironmentForTests();
      const environment = getBatchEnvironment();
      expect(environment.AUTH_MODE).toBe('jwks');
      expect(environment.AUTH_JWKS_URI).toBeUndefined();
    });

    it('boot with the collector mode configured but its key absent', () => {
      process.env.AUTH_MODE = 'agent_key';
      resetEnvironmentForTests();
      expect(getBatchEnvironment().AUTH_MODE).toBe('agent_key');
    });

    it('keep every other safety rule: the opt-in is still refused in production', () => {
      process.env.NODE_ENV = 'production';
      process.env.ALLOW_INSECURE_AUTH_FOR_LOCAL = 'true';
      process.env.DATABASE_MIGRATOR_URL = 'postgresql://migrator:test@localhost/db';
      resetEnvironmentForTests();
      expect(() => getBatchEnvironment()).toThrow(/ALLOW_INSECURE_AUTH_FOR_LOCAL/u);
    });

    it('keep the production database and metrics rules', () => {
      process.env.NODE_ENV = 'production';
      resetEnvironmentForTests();
      expect(() => getBatchEnvironment()).toThrow(/migrator credential/u);
    });

    it('resolve the platform port like the server', () => {
      process.env.PORT = '10000';
      resetEnvironmentForTests();
      expect(getBatchEnvironment().APP_PORT).toBe(10_000);
    });
  });
});
