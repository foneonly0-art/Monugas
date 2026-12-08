import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Camera, Check, Download, QrCode } from 'lucide-react';
import { triggerBinaryDownload, triggerFileDownload } from '../lib/validation';
import { Button, InlineAlert, StandardInput, StandardModal } from './ui';

interface QrCodePreviewProps {
  payload: string;
  label?: string;
  fileNamePrefix?: string;
  size?: number;
}

export const QrCodePreview: React.FC<QrCodePreviewProps> = ({
  payload,
  label,
  fileNamePrefix = 'bqqu-qr',
  size = 148,
}) => {
  const [dataUrl, setDataUrl] = useState<string>('');
  const [svgMarkup, setSvgMarkup] = useState<string>('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(payload, { width: size, margin: 1, color: { dark: '#0F2942', light: '#FFFFFF' } })
      .then((url) => {
        if (active) setDataUrl(url);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'QR error');
      });

    QRCode.toString(payload, { type: 'svg', margin: 1, color: { dark: '#0F2942', light: '#FFFFFF' } })
      .then((svg) => {
        if (active) setSvgMarkup(svg);
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [payload, size]);

  if (error) {
    return <InlineAlert tone="danger" title="QR Generation Error">{error}</InlineAlert>;
  }

  return (
    <div className="inline-flex flex-col items-center gap-2 rounded-xl border border-slate-200 bg-white p-3.5 shadow-[var(--bqqu-shadow-card)]">
      {dataUrl ? (
        <img
          src={dataUrl}
          alt={label || 'Offline QR Code'}
          width={size}
          height={size}
          className="rounded border border-slate-100"
        />
      ) : (
        <div
          style={{ width: size, height: size }}
          className="flex items-center justify-center rounded bg-slate-100 text-xs text-slate-500"
        >
          Generating...
        </div>
      )}
      {label && <div className="text-center text-xs font-semibold text-[#0F2942]">{label}</div>}
      <div className="flex items-center gap-2">
        {dataUrl && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            icon={<Download className="h-3 w-3" />}
            onClick={() => triggerBinaryDownload(`${fileNamePrefix}.png`, dataUrl, 'image/png')}
          >
            PNG
          </Button>
        )}
        {svgMarkup && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            icon={<Download className="h-3 w-3" />}
            onClick={() => triggerFileDownload(`${fileNamePrefix}.svg`, svgMarkup, 'image/svg+xml')}
          >
            SVG
          </Button>
        )}
      </div>
    </div>
  );
};

interface CameraScannerModalProps {
  isOpen: boolean;
  mode: 'qr_scan' | 'photo_capture';
  onClose: () => void;
  onQrDetected?: (payload: string) => void;
  onPhotoCaptured?: (dataUrl: string, fileName: string) => void;
}

export const CameraScannerModal: React.FC<CameraScannerModalProps> = ({
  isOpen,
  mode,
  onClose,
  onQrDetected,
  onPhotoCaptured,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [manualPayload, setManualPayload] = useState('');
  const [capturedPreview, setCapturedPreview] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;

    if (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia) {
      navigator.mediaDevices
        .getUserMedia({ video: { facingMode: 'environment' } })
        .then((stream) => {
          if (cancelled) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          streamRef.current = stream;
          if (videoRef.current) {
            videoRef.current.srcObject = stream;
          }
          setCameraError(null);
        })
        .catch(() => {
          if (!cancelled) {
            setCameraError(
              'Camera permission unavailable or no hardware camera detected. Use manual payload decode or local image upload below.'
            );
          }
        });
    } else {
      setCameraError('Browser camera API unavailable; use offline file upload or manual payload input.');
    }

    return () => {
      cancelled = true;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      setCapturedPreview(null);
      setManualPayload('');
    };
  }, [isOpen]);

  const handleSnapshot = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    setCapturedPreview(dataUrl);
  };

  const handleConfirmPhoto = () => {
    if (!capturedPreview || !onPhotoCaptured) return;
    onPhotoCaptured(capturedPreview, `bqqu-capture-${Date.now()}.jpg`);
    onClose();
  };

  const handleFileFallback = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      if (mode === 'photo_capture' && onPhotoCaptured) {
        onPhotoCaptured(result, file.name);
        onClose();
      } else if (mode === 'qr_scan') {
        const bd = (
          window as unknown as {
            BarcodeDetector?: new (opts: { formats: string[] }) => {
              detect: (img: HTMLImageElement) => Promise<Array<{ rawValue: string }>>;
            };
          }
        ).BarcodeDetector;
        if (bd) {
          const img = new Image();
          img.onload = async () => {
            try {
              const detector = new bd({ formats: ['qr_code'] });
              const codes = await detector.detect(img);
              if (codes.length > 0 && onQrDetected) {
                onQrDetected(codes[0].rawValue);
                onClose();
              } else {
                setCameraError(
                  'No QR barcode detected in uploaded image. Enter payload or reference code manually.'
                );
              }
            } catch {
              setCameraError('Offline QR image decoding failed; enter reference code manually.');
            }
          };
          img.src = result;
        } else {
          setCameraError(
            'Device BarcodeDetector API unavailable in this browser; paste the QR payload or batch code below.'
          );
        }
      }
    };
    reader.readAsDataURL(file);
  };

  return (
    <StandardModal
      open={isOpen}
      onClose={onClose}
      title={mode === 'qr_scan' ? 'Offline QR Traceability Scanner' : 'Field Document Camera Capture'}
      subtitle={
        mode === 'qr_scan'
          ? 'Scan QR barcode via device camera, local image, or paste reference payload'
          : 'Capture field evidence or attach an image file offline'
      }
      size="md"
      footer={
        <Button variant="outline" size="sm" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="space-y-4">
        {cameraError ? (
          <InlineAlert
            tone="warning"
            title={mode === 'qr_scan' ? 'Camera Unavailable — Manual & File Decode Active' : 'Camera Unavailable — Local Upload Active'}
          >
            {cameraError}
          </InlineAlert>
        ) : capturedPreview ? (
          <img
            src={capturedPreview}
            alt="Captured document preview"
            className="max-h-64 w-full rounded-xl border border-slate-200 object-contain"
          />
        ) : (
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className="max-h-64 w-full rounded-xl bg-slate-900 object-cover"
          />
        )}

        {mode === 'photo_capture' && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            {!cameraError && !capturedPreview && (
              <Button
                type="button"
                variant="primary"
                size="sm"
                icon={<Camera className="h-3.5 w-3.5" />}
                onClick={handleSnapshot}
              >
                Capture Frame
              </Button>
            )}
            {capturedPreview && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={<Check className="h-3.5 w-3.5" />}
                onClick={handleConfirmPhoto}
              >
                Attach Captured Photo
              </Button>
            )}
            <label className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
              Upload Local Image
              <input
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handleFileFallback}
                className="hidden"
              />
            </label>
          </div>
        )}

        {mode === 'qr_scan' && (
          <div className="space-y-3">
            <div>
              <label
                htmlFor="bqqu-qr-manual-input"
                className="mb-1.5 block text-xs font-semibold text-slate-700"
              >
                Manual / Scanned QR Payload or Batch Reference Code
              </label>
              <div className="flex gap-2">
                <StandardInput
                  id="bqqu-qr-manual-input"
                  type="text"
                  value={manualPayload}
                  onChange={(e) => setManualPayload(e.target.value)}
                  placeholder='e.g. M11-QR-2026-881 or {"sys":"BQQU_SMART_V4",...}'
                  className="font-mono text-xs"
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  icon={<QrCode className="h-3.5 w-3.5" />}
                  disabled={!manualPayload.trim()}
                  onClick={() => {
                    if (onQrDetected && manualPayload.trim()) {
                      onQrDetected(manualPayload.trim());
                      onClose();
                    }
                  }}
                >
                  Decode
                </Button>
              </div>
            </div>
            <label className="inline-flex min-h-[36px] cursor-pointer items-center rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
              Scan QR from Local Image File
              <input type="file" accept="image/*" onChange={handleFileFallback} className="hidden" />
            </label>
          </div>
        )}
      </div>
    </StandardModal>
  );
};

