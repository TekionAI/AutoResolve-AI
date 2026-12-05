// Task #61: scan a part's barcode or QR code to fill the receive form.
// Three ways in, same result:
// - camera: the browser's own BarcodeDetector where it exists (Chrome on
// Android / Mac), otherwise ZXing (@zxing/browser), loaded only when
// the camera is opened
// - a USB / Bluetooth handheld scanner: it types the code and Enter
// - typing the code
import React, { useEffect, useRef, useState } from 'react';
import { ScanLine, Camera, X } from 'lucide-react';

const FORMATS = ['qr_code', 'code_128', 'code_39', 'ean_13', 'ean_8', 'upc_a', 'data_matrix'];

// Short beep, so the receiver hears that the scan worked
const beep = () => {
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    const context = new AudioContext();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.frequency.value = 1400;
    gain.gain.value = 0.08;
    oscillator.connect(gain).connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.12);
    oscillator.onended = () => context.close();
  } catch {
    // no sound is fine
  }
};

const nativeFormats = async () => {
  if (!('BarcodeDetector' in window)) return [];
  try {
    const supported = await window.BarcodeDetector.getSupportedFormats();
    return FORMATS.filter((format) => supported.includes(format));
  } catch {
    return [];
  }
};

function CameraScanner({ onCode, onClose }) {
  const videoRef = useRef(null);
  // Kept in a ref so a page refresh does not restart the camera
  const onCodeRef = useRef(onCode);
  onCodeRef.current = onCode;
  const [error, setError] = useState('');
  const [engine, setEngine] = useState('');

  useEffect(() => {
    let stopped = false;
    let stream = null;
    let timer = null;
    let zxingControls = null;

    const finish = (text) => {
      if (stopped) return;
      stopped = true;
      onCodeRef.current(text);
    };

    const start = async () => {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        setError('The camera needs https (or localhost). Use a handheld scanner or type the code.');
        return;
      }
      try {
        const formats = await nativeFormats();
        if (formats.length) {
          setEngine('Built-in browser scanner');
          const detector = new window.BarcodeDetector({ formats });
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: 'environment' },
            audio: false,
          });
          if (stopped) return;
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
          timer = setInterval(async () => {
            if (stopped || !videoRef.current) return;
            try {
              const codes = await detector.detect(videoRef.current);
              if (codes.length) finish(codes[0].rawValue);
            } catch {
              // frame not ready yet
            }
          }, 250);
        } else {
          setEngine('ZXing');
          const { BrowserMultiFormatReader } = await import('@zxing/browser');
          if (stopped) return;
          const reader = new BrowserMultiFormatReader();
          zxingControls = await reader.decodeFromVideoDevice(undefined, videoRef.current, (result) => {
            if (result) finish(result.getText());
          });
          if (stopped) zxingControls.stop();
        }
      } catch (problem) {
        setError(
          problem?.name === 'NotAllowedError'
            ? 'Camera permission was refused. Allow it in the address bar, or type the code.'
            : 'Could not start the camera. Use a handheld scanner or type the code.'
        );
      }
    };

    start();
    return () => {
      stopped = true;
      if (timer) clearInterval(timer);
      if (zxingControls) zxingControls.stop();
      if (stream) stream.getTracks().forEach((track) => track.stop());
    };
  }, []);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-paper-0/70 p-4">
      <div className="card w-full max-w-md p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="section-title flex items-center gap-2">
            <Camera size={18} className="text-brand-500" /> Point the camera at the label
          </h2>
          <button type="button" onClick={onClose} className="text-muted hover:text-ink" aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <div className="relative overflow-hidden rounded-lg bg-paper-0">
          <video ref={videoRef} className="aspect-video w-full object-cover" muted playsInline />
          <div className="pointer-events-none absolute inset-x-10 top-1/2 h-0.5 -translate-y-1/2 animate-pulse bg-brand-500/80" />
        </div>
        {error ? (
          <p className="mt-3 text-sm text-error">{error}</p>
        ) : (
          <p className="mt-3 text-xs text-muted">
            QR or barcode with the part number. {engine && `Scanner: ${engine}.`}
          </p>
        )}
      </div>
    </div>
  );
}

export default function ScanToReceive({ onScan }) {
  const [code, setCode] = useState('');
  const [cameraOpen, setCameraOpen] = useState(false);
  const inputRef = useRef(null);

  const handle = (text) => {
    if (!String(text || '').trim()) return;
    beep();
    onScan(text);
    setCode('');
    inputRef.current?.focus();
  };

  const fromCamera = (text) => {
    setCameraOpen(false);
    handle(text);
  };

  return (
    <div className="rounded-xl border border-brand-500/30 bg-brand-500/5 p-4">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          handle(code);
        }}
        className="flex flex-wrap items-center gap-3"
      >
        <ScanLine className="text-brand-500" size={22} />
        <div className="min-w-[14rem] flex-1">
          <p className="text-sm font-semibold text-ink">Scan to receive</p>
          <input
            ref={inputRef}
            value={code}
            onChange={(event) => setCode(event.target.value)}
            placeholder="Scan a label with a handheld scanner, or type a part number (e.g. DEMO-BRK-PAD*4)"
            className="mt-1 w-full rounded-lg border border-dark-700 bg-dark-900 px-3 py-2 text-sm text-ink outline-none focus:border-brand-500"
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <button
          type="submit"
          disabled={!code.trim()}
          className="rounded-lg border border-dark-600 px-3 py-2 text-sm text-ink hover:bg-dark-700 disabled:opacity-50"
        >
          Find
        </button>
        <button
          type="button"
          onClick={() => setCameraOpen(true)}
          className="flex items-center gap-2 rounded-lg bg-brand-500 px-4 py-2 text-sm font-semibold text-brand-ink hover:brightness-110"
        >
          <Camera size={16} /> Scan with camera
        </button>
      </form>
      {cameraOpen && <CameraScanner onCode={fromCamera} onClose={() => setCameraOpen(false)} />}
    </div>
  );
}
