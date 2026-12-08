import { ServiceUnavailableException } from '@nestjs/common';
import { HealthService } from '../src/health/health.service';

describe('HealthService', () => {
  it('reports healthy when the database responds', async () => {
    const database = { ping: jest.fn().mockResolvedValue(undefined) };
    const service = new HealthService(database);

    await expect(service.check()).resolves.toEqual({ status: 'ok' });
    expect(database.ping).toHaveBeenCalledTimes(1);
  });

  it('returns a generic unavailable error when the database is unreachable', async () => {
    const database = {
      ping: jest.fn().mockRejectedValue(new Error('private connection detail')),
    };
    const service = new HealthService(database);

    await expect(service.check()).rejects.toEqual(
      new ServiceUnavailableException('Service unavailable'),
    );
  });
});

