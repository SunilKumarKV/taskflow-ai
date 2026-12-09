import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma.module';
import { RealtimeGateway } from './realtime.gateway';

@Module({
  imports: [AuthModule, PrismaModule],
  providers: [RealtimeGateway],
})
export class RealtimeModule {}
