export type AppliedTranslation = { source: string; applied: string };

// The DOM's current value may be our own English output, not a new source.
// Keep this state across locale changes and mutation-observer callbacks.
export function translateValue(
  current: string,
  previous: AppliedTranslation | undefined,
  translate: (source: string) => string,
): AppliedTranslation {
  const source = previous && current === previous.applied ? previous.source : current;
  const trimmed = source.trim();
  const applied = trimmed ? source.replace(trimmed, () => translate(trimmed)) : source;
  return { source, applied };
}
