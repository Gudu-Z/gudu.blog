(() => {
  'use strict';

  const article = document.querySelector('.article-body');
  const progress = document.querySelector('[data-reading-progress]');
  const nav = document.querySelector('.article-toc nav');
  const links = Array.from(document.querySelectorAll('[data-toc-link]'));
  const headingIds = links.map(link => decodeURIComponent(link.hash.slice(1)));
  const headings = headingIds.map(id => document.getElementById(id)).filter(Boolean);
  // A heading counts as reached once it passes this line below the top edge.
  const readingLine = 160;
  let scheduled = false;
  let cursor = null;
  let readout = null;
  let stations = null;
  let activeHeading;
  let lastRatio;
  let lastCursor;

  // The contents rail: an orange cursor between the section stations, and a
  // readout of how much has been read. The page brings both, so they show
  // from its first paint; older pages without them get them here. Both hide
  // where the contents fold into a row (css/blog.css). The rail also answers
  // the pointer (setupRail).
  if (article && nav && headings.length === links.length) {
    cursor = nav.querySelector('.toc-cursor');
    if (!cursor) {
      cursor = document.createElement('span');
      cursor.className = 'toc-cursor';
      cursor.setAttribute('aria-hidden', 'true');
      nav.append(cursor);
    }
    readout = nav.parentElement.querySelector('.toc-readout output');
    if (!readout) {
      const row = document.createElement('p');
      row.className = 'toc-readout';
      row.setAttribute('aria-hidden', 'true');
      row.innerHTML = '<span>READ</span><output>0%</output>';
      nav.after(row);
      readout = row.querySelector('output');
    }
    setupRail();
  }

  // The contents and the article index start level with the top of the
  // article's frame, beside the title, rather than beside the body. The lift
  // is the header's height and gaps: the page measures it into --side-lift on
  // the shell as soon as the header is parsed, and this keeps it current as
  // the header reflows (from layout, not from the moving boxes). Without
  // scripts they start beside the body (css/blog.css).
  const layout = document.querySelector('.article-layout');
  const header = document.querySelector('.article-header');
  if (layout && header && layout.querySelector(':scope > :is(.article-toc, .article-index)')) {
    const lift = () => {
      const frameGap = parseFloat(getComputedStyle(layout).getPropertyValue('--rail-gap')) || 0;
      const distance = layout.offsetTop - header.offsetTop + frameGap;
      header.parentElement.style.setProperty('--side-lift', `${Math.max(0, Math.round(distance))}px`);
    };
    lift();
    if ('ResizeObserver' in window) new ResizeObserver(lift).observe(header);
    else window.addEventListener('resize', lift, { passive: true });
  }

  // The article index scrolls on its own when it is taller than the window.
  // It opens with this article in the middle of its view, and fades at its
  // foot while more of it lies below (css/blog.css).
  const indexScroll = document.querySelector('.index-scroll');
  if (indexScroll) {
    const markEnds = () => {
      const overflowing = indexScroll.scrollHeight - indexScroll.clientHeight > 1;
      indexScroll.classList.toggle('is-overflowing', overflowing);
      indexScroll.classList.toggle('is-at-end', overflowing && indexScroll.scrollTop + indexScroll.clientHeight >= indexScroll.scrollHeight - 1);
    };
    const here = indexScroll.querySelector('[aria-current="page"]');
    if (here && indexScroll.scrollHeight > indexScroll.clientHeight) {
      const offset = here.getBoundingClientRect().top - indexScroll.getBoundingClientRect().top;
      indexScroll.scrollTop = Math.max(0, offset - (indexScroll.clientHeight - here.offsetHeight) / 2);
    }
    markEnds();
    indexScroll.addEventListener('scroll', markEnds, { passive: true });
    // The window and the arriving fonts change both heights.
    if ('ResizeObserver' in window) {
      const watch = new ResizeObserver(markEnds);
      watch.observe(indexScroll);
      if (indexScroll.firstElementChild) watch.observe(indexScroll.firstElementChild);
    } else window.addEventListener('resize', markEnds, { passive: true });
  }

  // The rail stands for the article: its top for the start, each station for
  // a heading, its foot for the end of reading. Knots pair a place of the
  // reading line in the document with a height on the rail; between two of
  // them the cursor moves in proportion to the text read.
  // The rail's ticks only move on reflow. Cache their offsets (including the
  // marker inside each item), skipping them altogether in the folded layout.
  function railStations() {
    if (stations) return stations;
    if (!cursor?.offsetParent) {
      stations = [];
      return stations;
    }
    stations = links.map(link => {
      const item = link.parentElement;
      return item.offsetTop + (parseFloat(getComputedStyle(item, '::before').top) || 0);
    });
    stations.push(nav.clientHeight);
    return stations;
  }

  // Headings have scroll-driven transforms. Sample their actual positions once
  // per update, before writing styles, for both the active link and the rail.
  function measureReading() {
    const scroll = window.scrollY;
    const viewport = window.innerHeight;
    const last = document.documentElement.scrollHeight - viewport;
    const bounds = article.getBoundingClientRect();
    const tops = headings.map(heading => heading.getBoundingClientRect().top + scroll);
    return { scroll, viewport, last, bounds, tops };
  }

  function railKnots({ scroll, viewport, bounds, tops }) {
    const offsets = railStations();
    const knots = [[bounds.top + scroll, 0]];
    for (let i = 0; i < tops.length; i++) knots.push([tops[i], offsets[i]]);
    knots.push([bounds.bottom + scroll - viewport + readingLine, offsets[tops.length]]);
    for (let i = 1; i < knots.length; i++) knots[i][0] = Math.max(knots[i][0], knots[i - 1][0]);
    return knots;
  }

  function railOffset(view, atEnd) {
    const knots = railKnots(view);
    if (atEnd) return knots[knots.length - 1][1];
    const line = view.scroll + readingLine;
    if (line < knots[0][0]) return 0;
    for (let i = 0; i < knots.length - 1; i++) {
      const [from, a] = knots[i];
      const [to, b] = knots[i + 1];
      if (line < to) return a + (b - a) * (line - from) / Math.max(1, to - from);
    }
    return knots[knots.length - 1][1];
  }

  // The inverse: the scroll that brings the reading line to a rail height.
  function scrollForRail(height, view = measureReading()) {
    if (!railStations().length) return view.scroll;
    const knots = railKnots(view);
    const last = view.last;
    const y = Math.min(Math.max(height, 0), knots[knots.length - 1][1]);
    for (let i = 0; i < knots.length - 1; i++) {
      const [from, a] = knots[i];
      const [to, b] = knots[i + 1];
      if (y <= b || i === knots.length - 2) {
        const t = b > a ? Math.min(1, Math.max(0, (y - a) / (b - a))) : 1;
        return Math.min(Math.max(0, from + (to - from) * t - readingLine), last);
      }
    }
    return 0;
  }

  // The share of the article read at a scroll, as the readout counts it.
  function shareAt(view, scroll) {
    const top = view.bounds.top + view.scroll - scroll;
    const available = view.bounds.height - view.viewport + 120;
    return available > 0 ? Math.min(1, Math.max(0, (120 - top) / available)) : (top + view.bounds.height <= view.viewport ? 1 : 0);
  }

  // The rail as an instrument. Near the pointer the fine ticks swell and
  // brighten, and a probe line shows the share of the article read at that
  // height; a click goes there and a drag scrubs through the article, the
  // cursor following. Pointing at or focusing an entry lights the span of its
  // section on the rail: a heading's runs to the next heading of its rank or
  // above, or to the end.
  function setupRail() {
    const STEP = 8;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    const band = document.createElement('div');
    band.className = 'toc-rail';
    band.setAttribute('aria-hidden', 'true');
    band.innerHTML = '<span class="toc-ticks"></span><span class="toc-span"></span><span class="toc-probe"><output></output></span>';
    nav.prepend(band);
    nav.classList.add('has-rail');
    const ticks = band.querySelector('.toc-ticks');
    const span = band.querySelector('.toc-span');
    const probe = band.querySelector('.toc-probe');
    const label = probe.querySelector('output');

    // The fine ticks stand every STEP pixels down the rail, as marks the
    // pointer can swell one by one.
    let marks = [];
    function lay() {
      const count = Math.floor(nav.clientHeight / STEP) + 1;
      if (count === marks.length) return;
      marks = Array.from({ length: count }, (_, i) => {
        const mark = document.createElement('i');
        mark.style.top = `${i * STEP}px`;
        return mark;
      });
      ticks.replaceChildren(...marks);
    }
    lay();
    if ('ResizeObserver' in window) new ResizeObserver(() => {
      lay();
      layoutChanged();
    }).observe(nav);

    let pointer = null, frame = 0, press = null;
    function draw() {
      frame = 0;
      let percent;
      if (pointer !== null && railStations().length) {
        const view = measureReading();
        percent = `${Math.round(shareAt(view, scrollForRail(pointer, view)) * 100)}%`;
      }
      for (const [i, mark] of marks.entries()) {
        const zoom = pointer === null ? 0 : Math.exp(-(((i * STEP - pointer) / 18) ** 2));
        const value = zoom < 0.02 ? '' : zoom.toFixed(2);
        if (mark.style.getPropertyValue('--zoom') === value) continue;
        if (value) mark.style.setProperty('--zoom', value);
        else mark.style.removeProperty('--zoom');
      }
      band.classList.toggle('is-probing', Boolean(percent));
      if (!percent) return;
      probe.style.setProperty('--probe-y', `${pointer.toFixed(1)}px`);
      if (label.textContent !== percent) label.textContent = percent;
    }
    const redraw = () => { if (!frame) frame = requestAnimationFrame(draw); };
    const heightAt = event => Math.min(Math.max(event.clientY - nav.getBoundingClientRect().top, 0), nav.clientHeight);

    band.addEventListener('pointerenter', event => { pointer = heightAt(event); redraw(); });
    band.addEventListener('pointermove', event => {
      pointer = heightAt(event);
      redraw();
      if (!press) return;
      if (!press.dragging && Math.abs(event.clientY - press.y) < 3) return;
      press.dragging = true;
      const top = scrollForRail(pointer);
      band.classList.add('is-scrubbing');
      window.scrollTo({ top, behavior: 'instant' });
    });
    band.addEventListener('pointerleave', () => {
      if (press) return;
      pointer = null;
      redraw();
    });
    band.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      press = { y: event.clientY, dragging: false };
      band.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    function release(event) {
      if (!press) return;
      const { dragging } = press;
      press = null;
      band.classList.remove('is-scrubbing');
      if (!dragging && event.type === 'pointerup') window.scrollTo({ top: scrollForRail(heightAt(event)), behavior: still.matches ? 'instant' : 'smooth' });
      if (event.type === 'pointercancel' || !band.matches(':hover')) {
        pointer = null;
        redraw();
      }
    }
    band.addEventListener('pointerup', release);
    band.addEventListener('pointercancel', release);

    const minor = index => links[index].parentElement.classList.contains('toc-subheading');
    function light(index) {
      const offsets = railStations();
      if (!offsets.length) return;
      let next = index + 1;
      while (next < links.length && !minor(index) && minor(next)) next++;
      const top = offsets[index];
      const end = offsets[next];
      span.style.setProperty('--span-top', `${top.toFixed(1)}px`);
      span.style.setProperty('--span-height', `${Math.max(0, end - top).toFixed(1)}px`);
      band.classList.add('is-spanning');
    }
    const dim = () => band.classList.remove('is-spanning');
    for (const [index, link] of links.entries()) {
      link.addEventListener('pointerenter', () => light(index));
      link.addEventListener('focus', () => light(index));
      link.addEventListener('pointerleave', dim);
      link.addEventListener('blur', dim);
    }
  }

  function updateReadingState() {
    scheduled = false;
    if (!article) return;
    const view = measureReading();
    const ratio = shareAt(view, view.scroll);
    const atEnd = view.scroll >= view.last - 2;
    const cursorY = railStations().length ? `${railOffset(view, atEnd).toFixed(1)}px` : null;
    let current = headings[0];
    for (let i = 0; i < headings.length; i++) {
      if (view.tops[i] <= view.scroll + readingLine) current = headings[i];
    }
    if (headings.length && atEnd) current = headings[headings.length - 1];
    if (current !== activeHeading) {
      activeHeading = current;
      for (const [index, link] of links.entries()) {
        const selected = headingIds[index] === current.id;
        link.classList.toggle('is-active', selected);
        if (selected) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
      }
    }
    if (progress && ratio !== lastRatio) {
      progress.style.transform = `scaleX(${ratio})`;
      lastRatio = ratio;
    }
    if (cursorY !== null) {
      if (cursorY !== lastCursor) cursor.style.setProperty('--toc-y', cursorY);
      lastCursor = cursorY;
      const percent = `${Math.round(ratio * 100)}%`;
      if (readout.textContent !== percent) readout.textContent = percent;
    }
  }

  function scheduleUpdate() {
    if (scheduled) return;
    scheduled = true;
    window.requestAnimationFrame(updateReadingState);
  }

  function layoutChanged() {
    stations = null;
    scheduleUpdate();
  }

  if (article) {
    const track = document.querySelector('.reading-progress');
    if (track) track.hidden = false;
    window.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', layoutChanged, { passive: true });
    window.addEventListener('load', layoutChanged, { once: true });
    if (document.fonts?.ready) document.fonts.ready.then(layoutChanged);
    document.fonts?.addEventListener('loadingdone', layoutChanged);
    // Figures that load later (a replay, an image) move the headings below them.
    if ('ResizeObserver' in window) new ResizeObserver(scheduleUpdate).observe(article);
    updateReadingState();
  }

  const copyButton = document.querySelector('.copy-link');
  const copyStatus = document.querySelector('.copy-status');
  if (copyButton && copyStatus) {
    copyButton.hidden = false;
    copyButton.addEventListener('click', async () => {
      const address = new URL(window.location.href);
      address.hash = '';
      address.search = '';
      copyStatus.textContent = '';
      try {
        if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
        await navigator.clipboard.writeText(address.href);
        copyStatus.textContent = '文章链接已复制。';
      } catch {
        copyStatus.textContent = '未能自动复制，请从浏览器地址栏复制文章链接。';
      }
    });
  }

  // Each code block gets a copy button in its language strip. If the
  // clipboard refuses, the code is selected for copying by hand.
  for (const block of document.querySelectorAll('.article-body .code-block')) {
    const code = block.querySelector('pre > code');
    if (!code) continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'code-copy';
    button.textContent = '复制';
    button.setAttribute('aria-label', '复制这段代码');
    let timer = 0;
    button.addEventListener('click', async () => {
      try {
        if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
        await navigator.clipboard.writeText(code.textContent);
        button.textContent = '已复制';
      } catch {
        const range = document.createRange();
        range.selectNodeContents(code);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        button.textContent = '已选中，请手动复制';
      }
      button.classList.add('is-done');
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        button.textContent = '复制';
        button.classList.remove('is-done');
      }, 1800);
    });
    block.classList.add('has-copy');
    block.append(button);
  }
})();
