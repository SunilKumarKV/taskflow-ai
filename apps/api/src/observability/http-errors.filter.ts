import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { requestId, Telemetry } from './telemetry';

@Catch()
export class HttpErrorsFilter implements ExceptionFilter {
  constructor(private readonly telemetry: Telemetry) {}

  catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const response = http.getResponse<Response>();
    if (error instanceof HttpException) {
      const body = error.getResponse();
      response.status(error.getStatus()).json(typeof body === 'string' ?
        { statusCode: error.getStatus(), message: body } : body);
      return;
    }
    this.telemetry.record('request_failed', { requestId: requestId(http.getRequest<Request>()), code: 'INTERNAL' }, 'error');
    response.status(500).json({ statusCode: 500, message: 'Internal server error' });
  }
}
