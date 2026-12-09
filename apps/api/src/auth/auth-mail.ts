import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EmailTokenPurpose } from '@prisma/client';
import { createTransport, Transporter } from 'nodemailer';

interface CodeEmail {
  to: string;
  token: string;
  expiresInMinutes: number;
}

export type AuthMessage = CodeEmail & (
  { purpose: EmailTokenPurpose } |
  { purpose: 'ORGANIZATION_INVITE'; organizationName: string }
);

export abstract class AuthMail {
  abstract checkConfigured(): void;
  abstract send(message: AuthMessage): Promise<void>;
}

@Injectable()
export class SmtpAuthMail implements AuthMail {
  private readonly transport?: Transporter;
  private readonly from?: string;

  constructor(config: ConfigService) {
    const url = config.get<string>('AUTH_SMTP_URL');
    this.from = config.get<string>('AUTH_MAIL_FROM');
    if (url && this.from) {
      this.transport = createTransport(url, { connectionTimeout: 10_000, socketTimeout: 15_000 });
    }
  }

  checkConfigured() {
    if (!this.transport) {
      throw new ServiceUnavailableException('Auth email delivery is unavailable');
    }
  }

  async send(message: AuthMessage) {
    const { to, purpose, token, expiresInMinutes } = message;
    const invitation = purpose === 'ORGANIZATION_INVITE';
    const verification = purpose === EmailTokenPurpose.VERIFY;
    const subject = invitation ? 'Join a TaskFlow AI organization' :
      verification ? 'Verify your TaskFlow AI email' : 'Reset your TaskFlow AI password';
    const action = invitation ? `join ${message.organizationName} in TaskFlow AI` :
      verification ? 'verify your email' : 'reset your password';
    await this.transport!.sendMail({
      from: this.from,
      to,
      subject,
      text: `Use this code to ${action}: ${token}\n\nThe code expires in ${expiresInMinutes} minutes. If you did not request it, you can ignore this email.`,
    });
  }
}
