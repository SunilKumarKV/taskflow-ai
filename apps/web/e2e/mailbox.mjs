import { createServer } from 'node:http';
import { URL } from 'node:url';
import smtpServer from 'smtp-server';

const { SMTPServer } = smtpServer;

const messages = new Map();
const smtp = new SMTPServer({
  disabledCommands: ['AUTH', 'STARTTLS'],
  onData(stream, session, done) {
    let raw = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => { raw += chunk; });
    stream.on('error', done);
    stream.on('end', () => {
      const message = raw.replace(/=\r?\n/g, '');
      const token = message.match(/: ([A-Za-z0-9_-]{43})(?:\r?\n|$)/)?.[1];
      const subject = message.match(/^Subject: ([^\r\n]+)/m)?.[1];
      if (token && subject) {
        for (const { address } of session.envelope.rcptTo) {
          messages.set(JSON.stringify([address, subject]), token);
        }
      }
      done();
    });
  },
});
smtp.listen(4025, '127.0.0.1', () => {
  createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    response.setHeader('Cache-Control', 'no-store');
    if (url.pathname === '/health') return response.end('OK');
    const token = messages.get(JSON.stringify([url.searchParams.get('email'), url.searchParams.get('subject')]));
    response.statusCode = token ? 200 : 404;
    response.end(token);
  }).listen(4080, '127.0.0.1');
});
