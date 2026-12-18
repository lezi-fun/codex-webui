// Cosmetic feedback must never own navigation, focus, scrolling or data delivery.
export const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const scenes = new Map();
const busy = new WeakMap();

// Start only at explicit navigation boundaries, not from render/update loops.
export function revealScene(node, direction = 'up') {
  scenes.get(node)?.cancel();
  if (!node || reducedMotion.matches || !node.animate || !node.getClientRects().length) return;
  const offset = direction === 'forward' ? '5px 0' : direction === 'back' ? '-5px 0' : '0 4px';
  const animation = node.animate([{opacity: .76, translate: offset}, {opacity: 1, translate: '0 0'}],
    {duration: 170, easing: 'cubic-bezier(.18,.72,.18,1)'});
  scenes.set(node, animation);
  const forget = () => { if (scenes.get(node) === animation) scenes.delete(node); };
  animation.onfinish = forget;
  animation.oncancel = forget;
}
reducedMotion.addEventListener('change', () => {
  if (reducedMotion.matches) for (const animation of scenes.values()) animation.cancel();
});

// The newest operation owns the visual state. A late completion cannot clear a newer one.
// Slow requests get an indicator; a cache hit never flashes a loader.
export function beginPending(node, onSlow) {
  endPending(node);
  node.setAttribute('aria-busy', 'true');
  const lease = {timer: setTimeout(() => {
    if (busy.get(node) !== lease) return;
    node.dataset.pendingVisible = '';
    onSlow?.();
  }, 160)};
  busy.set(node, lease);
  return () => { if (busy.get(node) === lease) endPending(node); };
}
export function endPending(node) {
  const lease = busy.get(node);
  if (!lease) return;
  clearTimeout(lease.timer);
  busy.delete(node);
  node.removeAttribute('data-pending-visible');
  node.setAttribute('aria-busy', 'false');
}
