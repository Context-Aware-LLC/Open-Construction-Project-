import { explain } from './errors.ts';

// A refusal or failure, announced to a screen reader when it appears.
export function Problem({ error, retry }: { error: unknown; retry?: () => void }) {
  const { message, hint } = explain(error);
  return (
    <div className="problem">
      <p className="error" role="alert">
        {message}
        {hint && <span className="hint"> {hint}</span>}
      </p>
      {retry && (
        <button type="button" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}
