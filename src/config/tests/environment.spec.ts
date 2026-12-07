import { getEnvironment, resetEnvironmentForTests } from '../environment';

const originalEnvironment = process.env;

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

  it('allows disabled auth in development', () => {
    expect(getEnvironment().AUTH_MODE).toBe('disabled');
  });

  it('binds the port the hosting platform injects', () => {
    process.env.PORT = '10000';
    resetEnvironmentForTests();
    expect(getEnvironment().APP_PORT).toBe(10_000);
  });

  it('lets the platform port win over an explicit APP_PORT', () => {
    process.env.APP_PORT = '3000';
    process.env.PORT = '10000';
    resetEnvironmentForTests();
    expect(getEnvironment().APP_PORT).toBe(10_000);
  });

  it('keeps APP_PORT when no platform port is injected', () => {
    process.env.APP_PORT = '4000';
    resetEnvironmentForTests();
    expect(getEnvironment().APP_PORT).toBe(4000);
  });

  it('applies bounded resource defaults', () => {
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
});
