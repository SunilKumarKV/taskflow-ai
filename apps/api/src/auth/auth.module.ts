import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerModule } from '@nestjs/throttler';
import { PrismaModule } from '../prisma.module';
import { AuthController } from './auth.controller';
import { AuthMail, SmtpAuthMail } from './auth-mail';
import { AuthService } from './auth.service';

@Module({
  imports: [
    PrismaModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const secret = config.get<string>('AUTH_JWT_SECRET');
        if (!secret || Buffer.byteLength(secret) < 32) {
          throw new Error('AUTH_JWT_SECRET must contain at least 32 bytes');
        }
        return {
          secret,
          signOptions: { algorithm: 'HS256', issuer: 'taskflow-api', audience: 'taskflow-web' },
          verifyOptions: { algorithms: ['HS256'], issuer: 'taskflow-api', audience: 'taskflow-web' },
        };
      },
    }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 60 }]),
  ],
  controllers: [AuthController],
  exports: [AuthService, AuthMail, ThrottlerModule],
  providers: [AuthService, { provide: AuthMail, useClass: SmtpAuthMail }],
})
export class AuthModule {}
