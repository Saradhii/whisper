// Turn a native load failure into something a phone user can act on. Nobody
// should have to read "RESOURCE_EXHAUSTED: failed to allocate tensors".
import { formatBytes } from './catalog';

const MEMORY_RE = /alloc|memory|\boom\b|resource_exhausted|mmap/i;
const CORRUPT_RE = /magic|corrupt|invalid|unexpected end|parse|not_found|no such file|data_loss|litertlm/i;

export function humanizeLoadError(
  raw: string,
  spec: { name: string; minRamBytes: number },
  deviceRamBytes: number | null,
): string {
  if (MEMORY_RE.test(raw)) {
    const needs =
      spec.minRamBytes > 0
        ? ` ${spec.name} needs about ${formatBytes(spec.minRamBytes)} of RAM${
            deviceRamBytes ? `; this phone has ${formatBytes(deviceRamBytes)}` : ''
          }.`
        : '';
    return `Your phone ran out of memory loading this model.${needs} Try a smaller model, or close other apps and try again.`;
  }
  if (CORRUPT_RE.test(raw)) {
    return 'The model file appears damaged. Delete it on the Models screen and download it again.';
  }
  return raw;
}
