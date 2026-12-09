import { AuthMail, AuthMessage } from '../src/auth/auth-mail';

export class TestAuthMail implements AuthMail {
  readonly messages: AuthMessage[] = [];

  checkConfigured() {}

  async send(message: AuthMessage) {
    this.messages.push(message);
  }
}
