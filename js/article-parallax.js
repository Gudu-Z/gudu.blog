/* The article page follows a mouse in depth, as the home page does: the
 * page's HUD (the site bar, the contents, the article index and the reading
 * progress) travels a little further than the article, and the stars behind
 * move against both (js/article-sky.js reads window.ArticlePointer). The
 * pointer is eased over about 110 ms and comes home when it leaves the
 * window. While a button is held or a field has focus the page holds still,
 * so nothing slides under a selection, a drag or typing. Touch, coarse
 * pointers and reduced motion leave the page still. The depth while
 * scrolling is css/blog.css.
 *
 * The head restores the saved pointer before first paint (scripts/build-blog.mjs).
 * After that, translate just the moving layers. Changing an inherited property
 * on the root every frame would invalidate styles throughout a long article.
 */
(() => {
  'use strict';

  const fine = window.matchMedia('(hover: hover) and (pointer: fine)');
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const live = () => fine.matches && !still.matches;
  const start = live() ? window.ArticlePointerStart : null;
  const pointer = window.ArticlePointer = { x: start?.x ?? 0, y: start?.y ?? 0 };
  const saveKey = 'gudu:article-pointer';
  // Match the first-paint travel in css/blog.css. The two sidebars already
  // travel with the shell and need only the difference to the header.
  const layers = [
    [document.querySelectorAll('.article-shell'), 6, -3.75],
    [document.querySelectorAll('.site-header, .reading-progress'), 8, -5],
    [document.querySelectorAll('.article-toc, .article-index'), 2, -1.25],
  ];

  let toX = pointer.x, toY = pointer.y, at = 0, frame = 0;
  const typing = () => document.activeElement?.matches?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])');

  function place() {
    for (const [nodes, x, y] of layers) {
      const translate = `${(pointer.x * x).toFixed(4)}px ${(pointer.y * y).toFixed(4)}px`;
      // Keep an explicit zero on reset, even when the head restored a nonzero pointer.
      for (const node of nodes) node.style.translate = translate;
    }
  }

  function tick(now) {
    frame = 0;
    const dt = at ? Math.min(0.1, (now - at) / 1000) : 0;
    at = now;
    const k = 1 - Math.exp(-dt / 0.11);
    pointer.x += (toX - pointer.x) * k;
    pointer.y += (toY - pointer.y) * k;
    if (Math.abs(toX - pointer.x) < 0.001 && Math.abs(toY - pointer.y) < 0.001) {
      pointer.x = toX;
      pointer.y = toY;
      at = 0;
    } else frame = requestAnimationFrame(tick);
    place();
  }

  function aim(x, y) {
    toX = x;
    toY = y;
    if (!frame) frame = requestAnimationFrame(tick);
  }

  // Right and up are positive, as js/main.js gives them to the home page.
  window.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch' || event.buttons || typing() || !live()) return;
    aim(event.clientX / window.innerWidth * 2 - 1, 1 - event.clientY / window.innerHeight * 2);
  }, { passive: true });
  document.documentElement.addEventListener('pointerleave', event => {
    if (!event.buttons && live()) aim(0, 0);
  });

  // The mouse stays where it was when a link opens the next article.
  window.addEventListener('pagehide', () => {
    if (!live()) return;
    // A link may open halfway through the easing. Restore the last painted position.
    try { sessionStorage.setItem(saveKey, JSON.stringify({ x: pointer.x, y: pointer.y, at: Date.now() })); } catch {}
  });

  // Reduced motion or a coarse pointer puts everything home at once.
  function settle() {
    if (live()) return;
    cancelAnimationFrame(frame);
    frame = 0;
    at = 0;
    toX = toY = pointer.x = pointer.y = 0;
    place();
  }
  fine.addEventListener('change', settle);
  still.addEventListener('change', settle);
  place();
})();
