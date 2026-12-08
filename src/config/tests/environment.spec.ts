import { getEnvironment, resetEnvironmentForTests } from '../environment';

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

  it('keeps the bucket of claims without an account at its shipped 100 unless told otherwise', () => {
    expect(getEnvironment().CLAIM_OPEN_WITHOUT_ACCOUNT_LIMIT).toBe(100);
    process.env.CLAIM_OPEN_WITHOUT_ACCOUNT_LIMIT = '400';
    resetEnvironmentForTests();
    expect(getEnvironment().CLAIM_OPEN_WITHOUT_ACCOUNT_LIMIT).toBe(400);
  });

  it('refuses a bucket cap that is not a whole number between 10 and 10000', () => {
    for (const value of ['9', '10001', '12.5', 'many', '-1']) {
      process.env.CLAIM_OPEN_WITHOUT_ACCOUNT_LIMIT = value;
      resetEnvironmentForTests();
      expect(() => getEnvironment()).toThrow();
    }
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

  describe('a collector key that is not a secret', () => {
    function jwksWithKey(key: string): void {
      process.env.AUTH_MODE = 'jwks';
      process.env.AUTH_JWKS_URI = 'https://tablero.example.test/api/admin/jwks';
      process.env.AUTH_ISSUER = 'observatorio-dashboard';
      process.env.AUTH_AUDIENCE = 'observatorio-economico-core';
      process.env.AGENT_INGESTION_KEY = key;
      resetEnvironmentForTests();
    }

    it('accepts a random 40-character key under jwks', () => {
      jwksWithKey('BiHDBaxsivqe4nT1UmWmL4qJgTArzPZAr6iN7WWs');
      expect(getEnvironment().AGENT_INGESTION_KEY).toHaveLength(40);
    });

    it('rejects the placeholder the example file used to ship, which is long enough', () => {
      const oldPlaceholder = 'change-me-with-openssl-rand-base64-48';
      expect(oldPlaceholder.length).toBeGreaterThanOrEqual(32);
      jwksWithKey(oldPlaceholder);
      expect(() => getEnvironment()).toThrow(/change-me/u);
    });

    it('rejects any case of the placeholder, wherever it sits in the value', () => {
      for (const key of [
        'CHANGE-ME-with-openssl-rand-base64-48',
        'prefix-9xQ2vLm4Zt8Wk-Change-Me-7RbN3',
        'Changeme_Xk29QpL7vRt3Wz8MnB5Yc4Hd6',
      ]) {
        jwksWithKey(key);
        expect(() => getEnvironment()).toThrow(/placeholder/u);
      }
    });

    it('rejects trivial repetitive values of sufficient length', () => {
      for (const key of ['a'.repeat(48), 'ab'.repeat(24), '0123'.repeat(10), '1234567'.repeat(6)]) {
        jwksWithKey(key);
        expect(() => getEnvironment()).toThrow(/repetitive/u);
      }
    });

    it('applies the same checks in agent_key mode', () => {
      process.env.AUTH_MODE = 'agent_key';
      process.env.AGENT_INGESTION_KEY = 'change-me-with-openssl-rand-base64-48';
      resetEnvironmentForTests();
      expect(() => getEnvironment()).toThrow(/change-me/u);
    });

    it('still reads a blank key as not configured, not as a placeholder', () => {
      jwksWithKey('');
      expect(getEnvironment().AGENT_INGESTION_KEY).toBeUndefined();
    });
  });

  it('requires complete JWKS configuration', () => {
    process.env.AUTH_MODE = 'jwks';
    resetEnvironmentForTests();
    expect(() => getEnvironment()).toThrow();
  });
});
