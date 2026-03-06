import { BadRequestException, Controller, Get, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import QRCode from 'qrcode';

@Controller('api')
export class QrController {
  @Get('qr')
  async getQr(
    @Query('url') url: string | undefined,
    @Query('text') text: string | undefined,
    @Query('size') sizeRaw: string | undefined,
    @Res() res: Response,
  ) {
    const payload = url?.trim() || text?.trim();
    if (!payload) {
      throw new BadRequestException('Pass ?url=... or ?text=...');
    }

    const parsedSize = Number(sizeRaw ?? 480);
    const size = Number.isFinite(parsedSize)
      ? Math.max(128, Math.min(2048, Math.round(parsedSize)))
      : 480;

    const png = await QRCode.toBuffer(payload, {
      type: 'png',
      width: size,
      margin: 1,
      errorCorrectionLevel: 'M',
    });

    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.send(png);
  }
}
