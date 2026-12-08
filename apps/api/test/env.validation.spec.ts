import { validateEnvironment } from '../src/config/env.validation';

describe('validateEnvironment', () => {
  it('applies defaults to a valid database configuration', () => {
    expect(
      validateEnvironment({
        DATABASE_URL:
          'postgresql://taskflow:change-me@localhost:5434/taskflow?schema=public',
      }),
    ).toMatchObject({
      PORT: 3000,
      FRONTEND_ORIGIN: 'http://localhost:5173',
    });
  });

  it('rejects invalid database URLs without including their contents', () => {
    expect(() =>
      validateEnvironment({ DATABASE_URL: 'mysql://private-value' }),
    ).toThrow('DATABASE_URL must be a valid PostgreSQL connection URL.');
  });

  it('rejects invalid ports and frontend origins', () => {
    const databaseUrl =
      'postgresql://taskflow:change-me@localhost:5434/taskflow?schema=public';

    expect(() =>
      validateEnvironment({ DATABASE_URL: databaseUrl, PORT: '65536' }),
    ).toThrow('PORT must be an integer between 1 and 65535.');
    expect(() =>
      validateEnvironment({
        DATABASE_URL: databaseUrl,
        FRONTEND_ORIGIN: 'file:///tmp',
      }),
    ).toThrow('FRONTEND_ORIGIN must be an HTTP or HTTPS origin.');
  });
});
