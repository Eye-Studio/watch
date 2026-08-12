import { Body, Controller, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { FeedbackService } from './feedback.service';
import type { FeedbackInput } from './feedback.service';

@Controller('api/feedback')
export class FeedbackController {
  constructor(private readonly feedback: FeedbackService) {}

  @Post()
  submit(@Body() body: FeedbackInput, @Req() request: Request) {
    const address = request.get('x-real-ip')?.trim() || request.ip || request.socket.remoteAddress || 'unknown';
    return this.feedback.submit(body ?? {}, address.slice(0, 128));
  }
}
