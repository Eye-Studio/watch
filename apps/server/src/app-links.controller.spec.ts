import { AppLinksController } from './app-links.controller';

describe('AppLinksController', () => {
  afterEach(() => { delete process.env.ANDROID_APP_PACKAGE; delete process.env.ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS; });

  it('publishes only valid configured production fingerprints', () => {
    const fingerprint = Array.from({ length: 32 }, () => 'AB').join(':');
    process.env.ANDROID_APP_PACKAGE = 'ru.net.watch.tv';
    process.env.ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS = `${fingerprint},not-a-certificate`;
    const setHeader = jest.fn(); const json = jest.fn();
    new AppLinksController().assetLinks({ setHeader, json } as never);
    expect(json).toHaveBeenCalledWith([{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: 'ru.net.watch.tv', sha256_cert_fingerprints: [fingerprint] } }]);
  });
});
