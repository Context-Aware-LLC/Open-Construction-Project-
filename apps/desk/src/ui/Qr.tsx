import { create } from 'qrcode';

const QUIET = 4; // modules of blank border the standard asks for

// A QR code as an SVG of rects, built as elements so nothing is injected as
// markup. Error correction level M.
export function Qr({ text, size, label }: { text: string; size: number; label: string }) {
  const { modules } = create(text, { errorCorrectionLevel: 'M' });
  const n = modules.size;
  const total = n + QUIET * 2;
  const dark: { x: number; y: number }[] = [];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (modules.get(y, x)) dark.push({ x: x + QUIET, y: y + QUIET });
  return (
    <svg role="img" aria-label={label} width={size} height={size} viewBox={`0 0 ${total} ${total}`} shapeRendering="crispEdges" className="qr">
      <rect width={total} height={total} fill="#fff" />
      {dark.map(({ x, y }) => (
        <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill="#000" />
      ))}
    </svg>
  );
}
