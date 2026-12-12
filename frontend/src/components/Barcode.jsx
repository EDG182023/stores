import { useEffect, useRef } from 'react';
import JsBarcode from 'jsbarcode';

/** Código de barras Code 128 (lo lee cualquier lector y la cámara) */
export default function Barcode({ value, height = 60, width = 2, fontSize = 16, displayValue = true }) {
  const svg = useRef(null);
  useEffect(() => {
    if (!svg.current || !value) return;
    try {
      JsBarcode(svg.current, value, { format: 'CODE128', height, width, fontSize, displayValue, margin: 0 });
    } catch { /* código con caracteres no imprimibles */ }
  }, [value, height, width, fontSize, displayValue]);
  return <svg ref={svg} className="barcode" />;
}
