// A row's first line: its name, then who it is for or by.
export function Who({ name, also = [] }: { name: string; also?: (string | null)[] }) {
  return (
    <p className="who">
      <strong>{name}</strong>
      {also.filter(Boolean).map((a) => (
        <span className="muted" key={a}>
          {a}
        </span>
      ))}
    </p>
  );
}
