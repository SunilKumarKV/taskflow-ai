import {
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from '../prisma.service';

export interface DatabaseHealthCheck {
  ping(): Promise<void>;
}

@Injectable()
export class HealthService {
  constructor(
    @Inject(PrismaService)
    private readonly database: DatabaseHealthCheck,
  ) {}

  async check(): Promise<{ status: 'ok' }> {
    try {
      await this.database.ping();
      return { status: 'ok' };
    } catch {
      throw new ServiceUnavailableException('Service unavailable');
    }
  }
}

