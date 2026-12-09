import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EmailTokenPurpose } from '@prisma/client';
import { createTransport, Transporter } from 'nodemailer';

export interface AuthMessage {
  to: string;
  purpose: EmailTokenPurpose;
  token: string;
  expiresInMinutes: number;
}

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

  async send({ to, purpose, token, expiresInMinutes }: AuthMessage) {
    const verification = purpose === EmailTokenPurpose.VERIFY;
    const subject = verification ? 'Verify your TaskFlow AI email' : 'Reset your TaskFlow AI password';
    const action = verification ? 'verify your email' : 'reset your password';
    await this.transport!.sendMail({
      from: this.from,
      to,
      subject,
      text: `Use this code to ${action}: ${token}\n\nThe code expires in ${expiresInMinutes} minutes. If you did not request it, you can ignore this email.`,
    });
  }
}
