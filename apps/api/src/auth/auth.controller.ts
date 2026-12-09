import {
  BadRequestException, Body, Controller, ForbiddenException, Get, Header,
  HttpCode, Post, Req, Res, UnauthorizedException, UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiTags } from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { AuthService } from './auth.service';

const refreshCookie = 'taskflow_refresh';
const tokenFormat = /^[A-Za-z0-9_-]{43}$/;
const minute = 60_000;

function field(body: unknown, name: string): string {
  if (body && typeof body === 'object' && name in body) {
    const value = (body as Record<string, unknown>)[name];
    if (typeof value === 'string') {
      return value;
    }
  }
  throw new BadRequestException(`Invalid ${name}`);
}

function emailFrom(body: unknown) {
  const email = field(body, 'email').trim().toLowerCase();
  if (email.length > 254 || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email)) {
    throw new BadRequestException('Invalid email');
  }
  return email;
}

function passwordFrom(body: unknown) {
  const password = field(body, 'password');
  if (password.length < 12 || Buffer.byteLength(password) > 1024) {
    throw new BadRequestException('Password must be at least 12 characters and at most 1024 bytes');
  }
  return password;
}

function tokenFrom(body: unknown) {
  const token = field(body, 'token');
  if (!tokenFormat.test(token)) {
    throw new BadRequestException('Invalid or expired token');
  }
  return token;
}

@ApiTags('auth')
@Controller('auth')
@UseGuards(ThrottlerGuard)
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: ConfigService,
  ) {}

  @Post('register')
  @HttpCode(202)
  @Throttle({ default: { ttl: 15 * minute, limit: 5 } })
  async register(@Body() body: unknown) {
    await this.auth.register(emailFrom(body), passwordFrom(body));
  }

  @Post('verify-email')
  @HttpCode(204)
  @Throttle({ default: { ttl: 15 * minute, limit: 15 } })
  async verifyEmail(@Body() body: unknown) {
    await this.auth.verifyEmail(tokenFrom(body));
  }

  @Post('forgot-password')
  @HttpCode(202)
  @Throttle({ default: { ttl: 15 * minute, limit: 5 } })
  async forgotPassword(@Body() body: unknown) {
    await this.auth.requestReset(emailFrom(body));
  }

  @Post('reset-password')
  @HttpCode(204)
  @Throttle({ default: { ttl: 15 * minute, limit: 10 } })
  async resetPassword(@Body() body: unknown) {
    await this.auth.resetPassword(tokenFrom(body), passwordFrom(body));
  }

  @Post('login')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Throttle({ default: { ttl: minute, limit: 5 } })
  async login(
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    this.checkCsrf(request);
    return this.writeSession(response, await this.auth.login(emailFrom(body), passwordFrom(body)));
  }

  @Post('refresh')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Throttle({ default: { ttl: minute, limit: 30 } })
  async refresh(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    this.checkCsrf(request);
    const token = this.readRefreshCookie(request);
    if (!token) {
      throw new UnauthorizedException('Missing refresh session');
    }
    return this.writeSession(response, await this.auth.refresh(token));
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    this.checkCsrf(request);
    const token = this.readRefreshCookie(request);
    if (token) {
      await this.auth.logout(token);
    }
    response.clearCookie(refreshCookie, this.cookieOptions());
  }

  @Get('me')
  @Header('Cache-Control', 'no-store')
  async me(@Req() request: Request) {
    const authorization = request.get('authorization');
    if (!authorization?.startsWith('Bearer ')) {
      throw new UnauthorizedException('Missing access token');
    }
    return this.auth.authenticate(authorization.slice(7));
  }

  private checkCsrf(request: Request) {
    if (request.get('origin') !== this.config.getOrThrow('FRONTEND_ORIGIN') ||
      request.get('x-csrf-protection') !== '1') {
      throw new ForbiddenException('CSRF check failed');
    }
  }

  private readRefreshCookie(request: Request) {
    const values = (request.headers.cookie ?? '').split(';').map((part) => part.trim())
      .filter((part) => part.startsWith(`${refreshCookie}=`));
    const token = values[0]?.slice(refreshCookie.length + 1);
    return values.length === 1 && token && tokenFormat.test(token) ? token : undefined;
  }

  private cookieOptions() {
    return {
      httpOnly: true,
      secure: this.config.get('NODE_ENV') === 'production' ||
        this.config.getOrThrow<string>('FRONTEND_ORIGIN').startsWith('https:'),
      sameSite: 'strict' as const,
      path: '/auth',
    };
  }

  private writeSession(
    response: Response,
    { refreshToken, expiresAt, accessToken, expiresIn }: Awaited<ReturnType<AuthService['login']>>,
  ) {
    response.cookie(refreshCookie, refreshToken, { ...this.cookieOptions(), expires: expiresAt });
    return { accessToken, expiresIn };
  }
}
