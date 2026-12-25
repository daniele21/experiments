export type ModelMarker = 'circle' | 'diamond' | 'square' | 'triangle';

export interface ModelVisual {
  color: string;
  softColor: string;
  marker: ModelMarker;
}

// Three curated color families. Hashing keeps a model stable when new models are added;
// marker shape provides a second channel when many models land near similar hues.
const HUE_BANDS: Array<[number, number]> = [
  [208, 252], // blue → indigo
  [263, 314], // violet → magenta
  [145, 190], // green → teal
];

function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function modelVisual(modelSignature: string): ModelVisual {
  const hash = hashString(modelSignature);
  const band = HUE_BANDS[hash % HUE_BANDS.length];
  const step = ((hash >>> 4) % 997) / 996;
  const hue = band[0] + (band[1] - band[0]) * step;
  const saturation = 62 + ((hash >>> 14) % 16);
  const lightness = 43 + ((hash >>> 20) % 9);
  const markerIndex = (hash >>> 25) % 4;
  const markers: ModelMarker[] = ['circle', 'diamond', 'square', 'triangle'];

  return {
    color: `hsl(${hue.toFixed(1)} ${saturation}% ${lightness}%)`,
    softColor: `hsl(${hue.toFixed(1)} ${Math.max(35, saturation - 14)}% 94%)`,
    marker: markers[markerIndex],
  };
}

export function modelShortLabel(value: string): string {
  const muse = value.match(/^muse-glimmer-1\.5-30b-q4k-lmstudio(?:-thinking-(low-32|medium-64|medium-128|low|medium|high))?$/);
  if (muse) {
    const labels: Record<string,string> = {"low-32":"LOW 32", "medium-64":"MEDIUM 64", "medium-128":"MEDIUM 128", low:"NATIVE LOW 8", medium:"NATIVE MED 32", high:"HIGH 256", xhigh:"XHIGH 512"};
    return 'Muse Glimmer '+labels[muse[1] ?? 'xhigh'];
  }
  const qwen4 = value.match(/^qwen4-35b-a3b-native-static2-(off|low|medium|high|xhigh)$/);
  if (qwen4) return 'Qwen 4 '+qwen4[1].toUpperCase();
  const paired = value.match(/^qwen3\.5-(0\.8|2|4|9)b-q4km-compare-(off|on)$/);
  if (paired) return 'Qwen 3.5 '+paired[1]+'B Q4 '+paired[2].toUpperCase();
  return value
    .replace(/-q\d.*$/i, '')
    .replace(/-nano-/i, ' ')
    .replace(/-v-?\d+(?:\.\d+)*-/i, ' ')
    .replace(/-luna$/i, '')
    .replaceAll('-', ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 22);
}
