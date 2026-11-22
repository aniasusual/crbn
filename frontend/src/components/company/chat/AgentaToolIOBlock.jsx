import { formatToolPayloadValue } from '../../../lib/agenta-tool-skin';

export default function AgentaToolIOBlock({ label, value, danger = false }) {
  const formatted = formatToolPayloadValue(value);
  if (!formatted) return null;

  return (
    <div className="ag-tool-io">
      <span className="ag-tool-io__label">{label}</span>
      <pre className={`ag-tool-io__pre ${danger ? 'ag-tool-io__pre--danger' : ''}`}>
        {formatted}
      </pre>
    </div>
  );
}
