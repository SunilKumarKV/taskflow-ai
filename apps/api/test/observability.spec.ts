import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { HealthController } from '../src/health/health.controller';
import { HealthService } from '../src/health/health.service';
import { RedisHealth } from '../src/jobs/redis';
import { Telemetry } from '../src/observability/telemetry';

describe('dependency readiness', () => {
  it('reports the two dependencies and fails closed when one is unavailable', async () => {
    const postgres = new HealthService({ ping: async () => undefined });
    const redis = new RedisHealth(new ConfigService());
    const ping = jest.spyOn(redis, 'ping').mockResolvedValue(undefined);
    const health = new HealthController(postgres, redis);
    await expect(health.ready()).resolves.toEqual({ status: 'ok', postgres: 'up', redis: 'up' });
    ping.mockRejectedValue(new Error('private credentials'));
    await expect(health.ready()).rejects.toMatchObject({
      response: { status: 'unavailable', postgres: 'up', redis: 'down' },
    });
  });
});

describe('operational logs', () => {
  it('logs correlation IDs and only allowlisted codes', () => {
    const telemetry = new Telemetry(new ConfigService({ SENTRY_DSN: '' }));
    const write = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const jobId = randomUUID();
    const requestId = randomUUID();
    try {
      telemetry.record('job_failed', { requestId, jobId, code: 'PROVIDER_FAILED', attempt: 3 }, 'error');
      telemetry.record('job_failed', { requestId: 'private prompt', jobId: 'credentials', code: 'raw exception' }, 'error');
      expect(JSON.parse(String(write.mock.calls[0][0]))).toMatchObject({
        event: 'job_failed', level: 'error', requestId, jobId, code: 'PROVIDER_FAILED', attempt: 3,
      });
      expect(JSON.parse(String(write.mock.calls[1][0]))).toEqual({
        event: 'job_failed', level: 'error', time: expect.any(String),
      });
    } finally { write.mockRestore(); }
  });
});
