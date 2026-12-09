import { BadRequestException } from '@nestjs/common';

export function field(body: unknown, name: string): string {
  if (body && typeof body === 'object' && name in body) {
    const value = (body as Record<string, unknown>)[name];
    if (typeof value === 'string') {
      return value;
    }
  }
  throw new BadRequestException(`Invalid ${name}`);
}

export function emailFrom(body: unknown) {
  const email = field(body, 'email').trim().toLowerCase();
  if (email.length > 254 || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email)) {
    throw new BadRequestException('Invalid email');
  }
  return email;
}

export const tokenFormat = /^[A-Za-z0-9_-]{43}$/;
