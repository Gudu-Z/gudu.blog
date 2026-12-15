/* The dim masthead bends towards the hole. Its own text stays selectable,
 * and the Chinese line, cursor and clock keep their independent transforms. */
(() => {
  'use strict';

  // Project a glyph onto its four pulled corners. Neighbouring letters
  // share a continuous field, while each keeps native text antialiasing.
  function projection(w, h, tl, tr, br, bl) {
    const ax = tr.x - br.x, ay = tr.y - br.y;
    const bx = bl.x - br.x, by = bl.y - br.y;
    const cx = tl.x - tr.x + br.x - bl.x, cy = tl.y - tr.y + br.y - bl.y;
    const det = ax * by - ay * bx;
    const p = (cx * by - cy * bx) / det, q = (ax * cy - ay * cx) / det;
    return 'matrix3d(' + [
      (tr.x * (1 + p) - tl.x) / w, (tr.y * (1 + p) - tl.y) / w, 0, p / w,
      (bl.x * (1 + q) - tl.x) / h, (bl.y * (1 + q) - tl.y) / h, 0, q / h,
      0, 0, 1, 0, tl.x, tl.y, 0, 1,
    ].join(',') + ')';
  }

  class TitleLens {
    constructor(hero) {
      this.title = hero.querySelector('.title-first');
      this.glyphs = [];
      const name = this.title?.querySelector('.title-first-content')?.firstChild;
      const suffix = this.title?.querySelector('.title-suffix');
      if (name?.nodeType !== 3 || name.length < 3 || !suffix) return;
      // Some readers insert spaces between inline-blocks. Keep the whole
      // original heading as its spoken name, even while the intro types it.
      const heading = this.title.closest('h1');
      if (heading && !heading.hasAttribute('aria-label')) {
        heading.setAttribute('aria-label', heading.textContent.trim().replace(/\s+/g, ' '));
      }
      // Preserve the negative kerning between the apostrophe and lowercase s.
      const spans = Array.from(name.data, char => {
        const span = document.createElement('span');
        span.textContent = char;
        return span;
      });
      name.replaceWith(...spans);
      for (const span of [...spans, suffix]) {
        span.classList.add('title-lens-glyph');
        this.glyphs.push({ span });
      }
    }

    resize() {
      if (!this.glyphs.length) return;
      const title = this.title.getBoundingClientRect();
      if (!title.width || !title.height) return;
      this.height = title.height;
      for (const glyph of this.glyphs) {
        glyph.left = glyph.span.offsetLeft;
        glyph.width = glyph.span.offsetWidth;
      }
    }

    update(wave = null) {
      // The pointer camera is held during the wave. Read the title once,
      // before setting styles, without requesting a layout on every frame.
      if (wave && wave !== this.wave) this.box = this.title.getBoundingClientRect();
      this.wave = wave;
      if (!this.height) return;
      const h = this.height;
      const moving = wave?.width > 0 && wave.pull !== 0;
      const title = this.box;
      for (const { span, left, width: w } of this.glyphs) {
        if (!w) continue;
        // Restore the original lettering once the wave has passed.
        if (!moving) {
          if (span.style.transform) span.style.transform = '';
          continue;
        }
        const pull = (u, v) => {
          const dx = wave.x - title.left - left - u, dy = wave.y - title.top - v;
          const distance = Math.hypot(dx, dy);
          const t = (distance - wave.radius) / wave.width;
          const k = wave.pull * Math.exp(-t * t) / Math.max(1, distance);
          return { x: u + k * dx, y: v + k * dy };
        };
        span.style.transform = projection(w, h, pull(0, 0), pull(w, 0), pull(w, h), pull(0, h));
      }
    }
  }

  window.TitleLens = TitleLens;
})();
