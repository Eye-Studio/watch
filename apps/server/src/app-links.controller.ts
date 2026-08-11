import { Controller, Get, Res, ServiceUnavailableException } from '@nestjs/common';
import type { Response } from 'express';

@Controller('.well-known')
export class AppLinksController {
  @Get('assetlinks.json')
  assetLinks(@Res() response: Response) {
    const fingerprints = (process.env.ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS ?? '')
      .split(',').map((value) => value.trim().toUpperCase()).filter((value) => /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(value));
    if (!fingerprints.length) throw new ServiceUnavailableException('Android App Links are not configured');
    response.setHeader('Cache-Control', 'public, max-age=3600');
    return response.json([{
      relation: ['delegate_permission/common.handle_all_urls'],
      target: { namespace: 'android_app', package_name: process.env.ANDROID_APP_PACKAGE?.trim() || 'ru.net.watch.tv', sha256_cert_fingerprints: fingerprints },
    }]);
  }
}
