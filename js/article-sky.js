/* The article page's sky: XYZ particle stars (js/particle-sky.js), every one
 * of them, seen through the hero's camera without the black hole. Beside the
 * hero's stars it draws the dense, faint fill population, and its observer
 * circles a point just ahead, so the far stars sweep past fastest and the near
 * ones lag. The sky stays fixed behind the page, but it answers the reader in
 * depth: scrolling lowers the observer, so the stars rise behind the text, the
 * near ones faster; and a mouse, eased by js/article-parallax.js, moves the
 * observer as on the hero. It pauses in a hidden tab, and under reduced motion
 * it holds the opening sky still.
 */
(() => {
  'use strict';

  const canvas = document.querySelector('.article-sky > canvas[data-particle-sky]');
  if (!canvas || !window.ParticleSky) return;

  const options = { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, powerPreference: 'low-power' };
  const gl = canvas.getContext('webgl2', options) || canvas.getContext('webgl', options);
  if (!gl) { canvas.hidden = true; return; }

  const vertexSource = `
    attribute vec2 a_position;
    varying vec2 v_uv;
    void main() {
      v_uv = a_position * 0.5 + 0.5;
      gl_Position = vec4(a_position, 0.0, 1.0);
    }
  `;
  // The hero's sky for a ray that never bends (js/black-hole.js, minimalSky):
  // the same chart, tone and daylight negative, with the hero's focal length.
  const screenSource = `
    precision highp float;
    varying vec2 v_uv;
    uniform sampler2D u_starSky;
    uniform float u_starInset;
    uniform vec2 u_resolution;
    uniform float u_day;
    uniform float u_gain;
    #define PI 3.14159265359
    void main() {
      vec2 screen = (v_uv - 0.5) * vec2(u_resolution.x / u_resolution.y, 1.0) * 2.0;
      // tan(phi/2) = x / (length(xz) + focal). The ray length cancels
      // in both angles, so this fixed camera needs no sin/cos round trip.
      float horizontal = length(vec2(screen.x, 4.05));
      vec2 uv = atan(vec2(8.0 * screen.x, 4.0 * screen.y),
                     vec2(horizontal + 4.05, horizontal)) / PI + 0.5;
      uv = u_starInset + uv * (1.0 - 2.0 * u_starInset);
      vec3 radiance = 1.0 - exp(-texture2D(u_starSky, uv).rgb * 1.25);
      float peak = max(radiance.r, max(radiance.g, radiance.b));
      // A light star over the night ground shows by roughly its peak squared,
      // a dark one over the day ground by its peak alone, so faint stars would
      // crowd the day sky; a steeper day curve keeps the two skies alike.
      gl_FragColor = u_day > 0.5
        ? vec4(peak - radiance, pow(peak, 1.6) * u_gain)
        : vec4(radiance, peak);
    }
  `;

  // The few renderer services js/particle-sky.js asks of its owner.
  const owner = {
    gl,
    resources: [],
    nextWidth: 0,
    program(fragment, vertex = vertexSource) {
      const program = gl.createProgram();
      for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
        gl.deleteShader(shader);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
      const uniforms = {};
      const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < count; i++) {
        const { name } = gl.getActiveUniform(program, i);
        uniforms[name] = gl.getUniformLocation(program, name);
      }
      return { value: program, position: gl.getAttribLocation(program, 'a_position'), uniforms };
    },
    target() {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const buffer = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      return { texture, buffer };
    },
  };

  let sky, screen, triangle;
  try {
    sky = new window.ParticleSky(owner, { fill: 48000, orbit: true });
    screen = owner.program(screenSource);
    triangle = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, triangle);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  } catch {
    canvas.hidden = true;
    return;
  }

  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  // The hero's clock starts at 12 and counts active seconds only.
  let elapsed = 12, activeSince = null, frame = 0, atlas = 0, lost = false;
  let cssWidth = 0, cssHeight = 0;
  let chartTime = -1, chartX = 0, chartY = 0, chartScroll = 0;
  let scroll = 0, dirty = true, lastDraw = 0, fence = null;
  let fenced = typeof gl.fenceSync === 'function';
  const clock = () => elapsed + (activeSince === null ? 0 : (performance.now() - activeSince) / 1000);

  function fail() {
    lost = true;
    stop();
    canvas.hidden = true;
  }

  // The canvas size comes from the ResizeObserver, so frames read no layout.
  function resize() {
    if (!cssWidth || !cssHeight) return false;
    // The hero's pixel budget: high-DPI detail without an unbounded cost.
    const scale = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(3700000 / (cssWidth * cssHeight)));
    const width = Math.max(2, Math.round(cssWidth * scale)), height = Math.max(2, Math.round(cssHeight * scale));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    // As on the hero, narrow screens chart the sky at half the resolution.
    const wanted = width <= 900 ? 1024 : 2048;
    if (atlas !== wanted) {
      owner.nextWidth = width;
      if (sky.target) {
        gl.deleteTexture(sky.target.texture);
        gl.deleteFramebuffer(sky.target.buffer);
        if (sky.buffer) gl.deleteBuffer(sky.buffer);
        owner.resources.length = 0;
      }
      try {
        sky.initialize();
      } catch {
        fail();
        return false;
      }
      atlas = wanted;
      chartTime = -1;
    }
    return true;
  }

  // Scrolling lowers the observer by descent units, and a star at depth z
  // then rises by FOCAL * (height / 2) * descent / z pixels: the nearest shown
  // (NEAR_DEPTH away) at NEAR_SHARE of the scroll, farther ones in proportion
  // to their nearness, the farthest barely at all.
  const NEAR_SHARE = 0.2, NEAR_DEPTH = 140, FOCAL = 4.05;
  // The page's eased mouse (js/article-parallax.js) moves the observer as on
  // the hero, so near stars shift against it and far ones stay.
  const home = { x: 0, y: 0 };

  function draw(pointer, offset, moving) {
    const time = clock();
    // A still sky can reuse its atlas and mipmaps across palette changes.
    if (time !== chartTime || moving) {
      const descent = offset * NEAR_SHARE * 2 * NEAR_DEPTH / (FOCAL * cssHeight);
      sky.render(time, pointer.x, pointer.y, -descent);
      chartTime = time;
      chartX = pointer.x;
      chartY = pointer.y;
      chartScroll = offset;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    // Blending is off, so the full-screen triangle replaces every RGBA pixel.
    gl.useProgram(screen.value);
    gl.bindBuffer(gl.ARRAY_BUFFER, triangle);
    gl.enableVertexAttribArray(screen.position);
    gl.vertexAttribPointer(screen.position, 2, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sky.target.texture);
    gl.uniform1i(screen.uniforms.u_starSky, 0);
    gl.uniform1f(screen.uniforms.u_starInset, sky.inset);
    gl.uniform2f(screen.uniforms.u_resolution, canvas.width, canvas.height);
    const day = document.documentElement.dataset.theme === 'light';
    gl.uniform1f(screen.uniforms.u_day, day ? 1 : 0);
    // By day the dark points read as dust under the text, so they show at
    // two fifths, as in the home page chapters.
    gl.uniform1f(screen.uniforms.u_gain, day ? 0.4 : 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disableVertexAttribArray(screen.position);
    if (fenced) {
      fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!fence) fenced = false;
    }
  }

  // Never queue a second chart behind a busy GPU, or wait on the UI thread.
  function ready() {
    if (!fence) return true;
    const status = gl.clientWaitSync(fence, 0, 0);
    if (status === gl.TIMEOUT_EXPIRED) return false;
    gl.deleteSync(fence);
    fence = null;
    if (status === gl.WAIT_FAILED) fenced = false;
    return true;
  }

  function tick(now) {
    frame = 0;
    if (lost || document.hidden) return;
    const pointer = activeSince === null ? home : window.ArticlePointer || home;
    const offset = activeSince === null ? 0 : scroll;
    const moving = pointer.x !== chartX || pointer.y !== chartY || offset !== chartScroll;
    // Orbit is slow enough for 20 fps. Only camera travel needs display-rate
    // updates, capped at 30 on WebGL 1 where the queue cannot be inspected.
    const step = 1000 / (moving ? (fenced ? 60 : 30) : 20);
    const delta = now - lastDraw;
    if ((dirty || delta >= step - 0.5) && ready()) {
      if (!resize()) return;
      draw(pointer, offset, moving);
      // Preserve fractional frame intervals on high-refresh displays, but
      // never try to catch up after a pause. Orbit time is independent.
      lastDraw = dirty || delta >= step * 2 - 0.5 ? now : lastDraw + step;
      dirty = false;
    }
    if (activeSince !== null || dirty) frame = requestAnimationFrame(tick);
  }

  function repaint() {
    dirty = true;
    if (!lost && !document.hidden && !frame) frame = requestAnimationFrame(tick);
  }

  function start() {
    if (lost || document.hidden) return;
    scroll = window.scrollY;
    if (!still.matches && activeSince === null) activeSince = performance.now();
    repaint();
  }

  function stop() {
    if (activeSince !== null) {
      elapsed = clock();
      activeSince = null;
    }
    cancelAnimationFrame(frame);
    frame = 0;
  }

  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));
  still.addEventListener('change', () => {
    stop();
    start();
  });
  window.addEventListener('scroll', () => { scroll = window.scrollY; }, { passive: true });
  window.addEventListener('site:theme', repaint);
  new ResizeObserver(([entry]) => {
    if (entry.contentRect.width === cssWidth && entry.contentRect.height === cssHeight) return;
    cssWidth = entry.contentRect.width;
    cssHeight = entry.contentRect.height;
    repaint();
  }).observe(canvas);
  canvas.addEventListener('webglcontextlost', event => { event.preventDefault(); fail(); });
  window.addEventListener('pagehide', stop);
  window.addEventListener('pageshow', event => { if (event.persisted) start(); });

  const box = canvas.getBoundingClientRect();
  cssWidth = box.width;
  cssHeight = box.height;
  start();
})();
