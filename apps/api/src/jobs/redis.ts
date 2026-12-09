import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

export function redisConnection(config: ConfigService, blocking = false) {
  const client = new Redis(config.get<string>('REDIS_URL') || 'redis://127.0.0.1:6379', {
    lazyConnect: true,
    connectTimeout: 1500,
    maxRetriesPerRequest: blocking ? null : 1,
    ...(blocking ? {} : { commandTimeout: 1500 }),
  });
  client.on('error', () => undefined);
  return client;
}

@Injectable()
export class RedisHealth implements OnModuleDestroy {
  private client?: Redis;

  constructor(private readonly config: ConfigService) {}

  async ping() {
    this.client ??= redisConnection(this.config);
    if (await this.client.ping() !== 'PONG') throw new Error('Redis ping failed');
  }

  onModuleDestroy() {
    this.client?.disconnect();
  }
}
