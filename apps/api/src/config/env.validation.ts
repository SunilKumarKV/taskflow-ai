type Environment = Record<string, unknown>;

const defaultFrontendOrigin = 'http://localhost:5173';

export function validateEnvironment(config: Environment): Environment {
  const databaseUrl = requiredString(config.DATABASE_URL, 'DATABASE_URL');
  let parsedDatabaseUrl: URL;

  try {
    parsedDatabaseUrl = new URL(databaseUrl);
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.');
  }

  if (
    !['postgres:', 'postgresql:'].includes(parsedDatabaseUrl.protocol) ||
    !parsedDatabaseUrl.hostname ||
    parsedDatabaseUrl.pathname.length < 2
  ) {
    throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.');
  }

  const port = Number(config.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }

  const frontendOrigin = requiredString(
    config.FRONTEND_ORIGIN ?? defaultFrontendOrigin,
    'FRONTEND_ORIGIN',
  );
  let parsedFrontendOrigin: URL;

  try {
    parsedFrontendOrigin = new URL(frontendOrigin);
  } catch {
    throw new Error('FRONTEND_ORIGIN must be an HTTP or HTTPS origin.');
  }

  if (
    !['http:', 'https:'].includes(parsedFrontendOrigin.protocol) ||
    parsedFrontendOrigin.username ||
    parsedFrontendOrigin.password ||
    parsedFrontendOrigin.pathname !== '/' ||
    parsedFrontendOrigin.search ||
    parsedFrontendOrigin.hash
  ) {
    throw new Error('FRONTEND_ORIGIN must be an HTTP or HTTPS origin.');
  }

  const redisUrl = requiredString(config.REDIS_URL ?? 'redis://127.0.0.1:6379', 'REDIS_URL');
  try {
    const redis = new URL(redisUrl);
    if (!['redis:', 'rediss:'].includes(redis.protocol) || !redis.hostname) throw new Error();
  } catch {
    throw new Error('REDIS_URL must be a valid Redis connection URL.');
  }

  return {
    ...config,
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    PORT: port,
    FRONTEND_ORIGIN: parsedFrontendOrigin.origin,
  };
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${name} is required.`);
  }

  return value;
}
