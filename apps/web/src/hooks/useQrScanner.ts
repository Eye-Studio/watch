import { useCallback, useRef, useState } from 'react';
import { SCANNER_REGION_ID } from '../utils/watch';

type ScannerMode = 'join' | 'claim';

interface ScannerInstanceLike {
  start: (
    cameraIdOrConfig: string | MediaTrackConstraints,
    configuration: unknown,
    qrCodeSuccessCallback: (decodedText: string) => void,
    qrCodeErrorCallback?: (errorMessage: string) => void,
  ) => Promise<null>;
  stop: () => Promise<void>;
  clear: () => void;
}

interface UseQrScannerOptions {
  onInviteToken: (token: string) => void;
  onWaiterToken: (token: string, mode: ScannerMode) => void;
  onPairToken: (token: string) => void;
}

export const useQrScanner = ({ onInviteToken, onWaiterToken, onPairToken }: UseQrScannerOptions) => {
  const scannerRegionRef = useRef<HTMLDivElement | null>(null);
  const scannerInstanceRef = useRef<ScannerInstanceLike | null>(null);
  const [scannerActive, setScannerActive] = useState(false);
  const [scannerError, setScannerError] = useState<string | null>(null);
  const [scannerMode, setScannerMode] = useState<ScannerMode>('join');
  const [scannerLoading, setScannerLoading] = useState(false);
  const [scannerStatusText, setScannerStatusText] = useState('Idle');
  const [scannerLastDecodedText, setScannerLastDecodedText] = useState<string | null>(null);

  const stopScanner = useCallback(() => {
    setScannerLoading(false);
    setScannerStatusText('Scanner stopped');
    const scanner = scannerInstanceRef.current;
    scannerInstanceRef.current = null;
    if (scanner) {
      void scanner.stop().catch(() => undefined).finally(() => {
        try {
          scanner.clear();
        } catch {
          // Ignore scanner clear errors during teardown.
        }
      });
    }

    if (scannerRegionRef.current) {
      scannerRegionRef.current.innerHTML = '';
    }

    setScannerActive(false);
  }, []);

  const handleDecodedText = useCallback((raw: string, onResolved?: () => void) => {
    const text = raw.trim();
    if (!text) return;

    let token = '';
    let waiterToken = '';
    let pairToken = '';
    try {
      const parsed = new URL(text);
      token = (parsed.searchParams.get('token') ?? parsed.searchParams.get('inviteToken') ?? '').trim();
      waiterToken = (parsed.searchParams.get('waiterToken') ?? '').trim();
      pairToken = (parsed.searchParams.get('pairToken') ?? '').trim();
    } catch {
      return;
    }

    if (pairToken) {
      onPairToken(pairToken);
      stopScanner();
      onResolved?.();
      return;
    }

    if (token) {
      onInviteToken(token);
      stopScanner();
      onResolved?.();
      return;
    }

    if (waiterToken) {
      onWaiterToken(waiterToken, scannerMode);
      stopScanner();
      onResolved?.();
    }
  }, [onInviteToken, onPairToken, onWaiterToken, scannerMode, stopScanner]);

  const startScanner = useCallback(async (mode: ScannerMode, onResolved?: () => void) => {
    if (scannerLoading) return;

    stopScanner();
    setScannerMode(mode);
    setScannerError(null);
    setScannerLoading(true);
    setScannerStatusText('Opening camera...');
    setScannerLastDecodedText(null);

    const region = scannerRegionRef.current;
    if (!region) {
      setScannerError('Scanner region element is not ready');
      setScannerLoading(false);
      setScannerStatusText('Scanner region is not ready');
      return;
    }

    try {
      setScannerActive(true);
      setScannerStatusText('Loading scanner engine...');
      region.innerHTML = '';
      const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import('html5-qrcode');
      const scanner = new Html5Qrcode(SCANNER_REGION_ID, {
        verbose: false,
        formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
        useBarCodeDetectorIfSupported: true,
      });
      scannerInstanceRef.current = scanner as ScannerInstanceLike;
      await scanner.start(
        { facingMode: 'environment' },
        {
          fps: 10,
          qrbox: { width: 240, height: 240 },
          aspectRatio: 1,
          disableFlip: false,
        },
        (decodedText: string) => {
          setScannerLastDecodedText(decodedText);
          setScannerStatusText('QR detected. Parsing...');
          handleDecodedText(decodedText, onResolved);
        },
        () => {
          // Ignore scan misses; they are expected while polling frames.
        },
      );
      setScannerLoading(false);
      setScannerStatusText('Camera opened. Looking for QR...');
    } catch (error) {
      setScannerLoading(false);
      setScannerStatusText('Scanner failed to start');
      setScannerError(`Scanner start failed: ${String(error)}`);
      stopScanner();
    }
  }, [handleDecodedText, scannerLoading, stopScanner]);

  return {
    scannerRegionRef,
    scannerActive,
    scannerError,
    scannerMode,
    scannerLoading,
    scannerStatusText,
    scannerLastDecodedText,
    setScannerError,
    setScannerMode,
    stopScanner,
    startScanner,
  };
};
