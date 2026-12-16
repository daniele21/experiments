import type { ThinkingFilter as ThinkingMode } from '../modelPresentation';

export function ThinkingFilter({value, onChange}: {value: ThinkingMode; onChange: (mode: ThinkingMode) => void}) {
  return <label className="thinking-filter"><span>Thinking </span><select aria-label="Thinking mode" value={value}
    onChange={event => onChange(event.target.value as ThinkingMode)}>
    <option value="all">All modes</option>
    <option value="on">On (incl. effort levels)</option>
    <option value="off">Off</option>
    <option value="unknown">Not specified</option>
  </select></label>;
}
