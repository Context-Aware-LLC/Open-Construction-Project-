import { useEffect, useRef, useState } from 'react';

// A search box that reports 250 ms after the last keystroke.
export function Search({ value, onChange, label }: { value: string; onChange(v: string): void; label: string }) {
  const [text, setText] = useState(value);
  const last = useRef(value);
  const report = useRef(onChange);
  report.current = onChange;
  useEffect(() => {
    last.current = value;
    setText(value);
  }, [value]);
  useEffect(() => {
    if (text === last.current) return;
    const t = setTimeout(() => {
      last.current = text;
      report.current(text);
    }, 250);
    return () => clearTimeout(t);
  }, [text]);
  return <input type="search" className="search" aria-label={label} value={text} onChange={(e) => setText(e.target.value)} />;
}
