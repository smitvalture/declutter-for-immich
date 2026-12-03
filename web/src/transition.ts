// Animated screen changes through the View Transitions API; a plain update where unsupported or motion is reduced.
type Doc = { startViewTransition?: (update: () => void) => unknown };

export function withTransition(
  update: () => void,
  doc: Doc = globalThis.document as unknown as Doc,
  reduced: boolean = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
): void {
  if (!reduced && typeof doc?.startViewTransition === 'function') doc.startViewTransition(update);
  else update();
}
