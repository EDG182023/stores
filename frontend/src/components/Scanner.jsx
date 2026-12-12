import { useEffect, useRef, useState } from 'react';

/**
 * Campo de escaneo: sirve con lector USB/Bluetooth (escribe y manda Enter)
 * y con la cámara del celular. Llama a onScan(código) y se vacía solo.
 */
export default function Scanner({ onScan, placeholder = 'Escaneá o escribí un código y Enter', autoFocus = true, busy = false }) {
  const [value, setValue] = useState('');
  const [camera, setCamera] = useState(false);
  const input = useRef(null);
  useEffect(() => { if (autoFocus && !camera) input.current?.focus(); }, [autoFocus, camera, busy]);

  const send = (code) => {
    const c = String(code || '').trim();
    if (!c) return;
    setValue('');
    onScan(c);
  };
  return (
    <div className="scanner">
      <div className="scanner-row">
        <input ref={input} className="search scan-input" value={value} placeholder={placeholder} disabled={busy}
          inputMode="text" autoComplete="off" autoCapitalize="characters" enterKeyHint="go"
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); send(value); } }} />
        <button type="button" className={`btn ${camera ? 'blue' : 'ghost'}`} onClick={() => setCamera((c) => !c)} title="Usar la cámara">
          📷{camera ? ' Cerrar' : ''}
        </button>
      </div>
      {camera && <CameraScan onCode={(c) => { send(c); }} onClose={() => setCamera(false)} />}
    </div>
  );
}

/** Lee códigos con la cámara: usa el lector nativo del navegador y, si no hay (iPhone), ZXing */
function CameraScan({ onCode }) {
  const video = useRef(null);
  const [error, setError] = useState('');
  const last = useRef({ code: '', at: 0 });
  const cb = useRef(onCode);
  cb.current = onCode;

  useEffect(() => {
    let stop = () => {};
    let cancelled = false;
    const hit = (code) => {
      const now = Date.now();
      if (code === last.current.code && now - last.current.at < 2500) return; // no repetir el mismo código seguido
      last.current = { code, at: now };
      if (navigator.vibrate) navigator.vibrate(60);
      cb.current(code);
    };
    (async () => {
      try {
        if ('BarcodeDetector' in window) {
          const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
          if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
          video.current.srcObject = stream;
          await video.current.play();
          const detector = new window.BarcodeDetector();
          let raf;
          const tick = async () => {
            try {
              const codes = await detector.detect(video.current);
              if (codes[0]?.rawValue) hit(codes[0].rawValue);
            } catch { /* cuadro no listo */ }
            raf = setTimeout(tick, 250);
          };
          tick();
          stop = () => { clearTimeout(raf); stream.getTracks().forEach((t) => t.stop()); };
        } else {
          const { BrowserMultiFormatReader } = await import('@zxing/browser');
          const reader = new BrowserMultiFormatReader();
          const controls = await reader.decodeFromConstraints({ video: { facingMode: 'environment' } }, video.current,
            (result) => { if (result) hit(result.getText()); });
          if (cancelled) controls.stop();
          stop = () => controls.stop();
        }
      } catch (e) {
        setError(e?.name === 'NotAllowedError' ? 'Permití el uso de la cámara para escanear.' : 'No se pudo abrir la cámara.');
      }
    })();
    return () => { cancelled = true; stop(); };
  }, []);

  return (
    <div className="camera">
      {error ? <div className="alert">{error}</div> : <video ref={video} muted playsInline />}
    </div>
  );
}
