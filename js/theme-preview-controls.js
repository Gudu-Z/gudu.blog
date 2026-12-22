(() => {
  'use strict';

  const modes = [['lens', '透镜'], ['jets', '双锥喷流'], ['column', '原版圆柱'], ['eclipse', '日食']];
  const selected = () => new URLSearchParams(location.search).get('transition');
  const initial = selected();
  if (!modes.some(([value]) => value === initial)) return;

  const stage = document.querySelector('#hero-stage');
  const toggle = stage?.querySelector('.black-hole-switch');
  if (!toggle) return;

  const jets = initial === 'jets';
  const controls = document.createElement('div');
  controls.className = jets ? 'theme-preview is-jets' : 'theme-preview';
  const speedButton = '<button type="button" class="theme-preview-speed" aria-label="三倍慢放" title="以 1/3 速度播放">慢放</button>';
  const comparison = `
    <button type="button" class="theme-preview-bend-on" aria-label="A 引力弯曲" title="A 引力弯曲"><b>A</b><span>引力弯曲</span></button>
    <button type="button" class="theme-preview-bend-off" aria-label="B 直线双锥" title="B 直线双锥"><b>B</b><span>直线双锥</span></button>
    ${speedButton}
    <button type="button" class="theme-preview-reverse" title="切换昼夜，播放中可反向">昼夜</button>
    <div class="theme-preview-timeline">
      <button type="button" class="theme-preview-play"><span>播放</span></button>
      <input type="range" min="0" max="100" step="0.1" value="0" aria-label="喷流进度">
      <span class="theme-preview-percent" aria-hidden="true">0%</span>
    </div>`;
  const picker = `
    <div role="radiogroup" aria-label="昼夜切换动效">
      ${modes.map(([value, label]) => `
        <label for="theme-preview-${value}">
          <input id="theme-preview-${value}" type="radio" name="theme-preview" value="${value}">
          <span>${label}</span>
        </label>`).join('')}
    </div>
    ${speedButton}
    <button type="button" class="theme-preview-play" aria-label="切换昼夜"><span>切换</span></button>`;
  controls.innerHTML = `
    <div id="theme-preview-options">${jets ? comparison : picker}</div>
    <button type="button" class="theme-preview-fold" aria-controls="theme-preview-options"
      aria-label="收起动效预览" aria-expanded="true"></button>`;
  const options = controls.querySelector('#theme-preview-options');
  const radios = controls.querySelectorAll('input[type="radio"]');
  const fold = controls.querySelector('.theme-preview-fold');
  const speed = controls.querySelector('.theme-preview-speed');
  const play = controls.querySelector('.theme-preview-play');
  const bendOn = controls.querySelector('.theme-preview-bend-on');
  const bendOff = controls.querySelector('.theme-preview-bend-off');

  // Restore the selection when returning to a different history entry.
  function sync(value) {
    controls.hidden = !modes.some(([mode]) => mode === value);
    for (const input of radios) input.checked = input.value === value;
    const params = new URLSearchParams(location.search);
    const slow = params.get('speed') === 'slow';
    speed.setAttribute('aria-pressed', String(slow));
    window.ThemePreview.setSlow(slow);
    if (jets) {
      const bending = params.get('bending') !== 'off';
      bendOn.setAttribute('aria-pressed', String(bending));
      bendOff.setAttribute('aria-pressed', String(!bending));
      window.ThemePreview.setBending(bending);
    }
  }
  function setOption(key, value) {
    const url = new URL(location.href);
    if (value === null) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
    history.replaceState(history.state, '', url);
    sync(selected());
  }
  speed.addEventListener('click', () => setOption('speed', speed.getAttribute('aria-pressed') === 'true' ? null : 'slow'));
  if (jets) {
    const preview = window.ThemePreview;
    const range = controls.querySelector('input[type="range"]');
    const percent = controls.querySelector('.theme-preview-percent');
    const label = play.querySelector('span');
    const reverse = controls.querySelector('.theme-preview-reverse');
    function renderFrame() {
      const frame = preview.current;
      const action = frame ? (preview.paused ? '继续' : '暂停') : '播放';
      if (play.getAttribute('aria-label') !== action) {
        play.setAttribute('aria-label', action);
        play.classList.toggle('is-playing', Boolean(frame && !preview.paused));
        label.textContent = action;
        reverse.setAttribute('aria-label', frame ? '反向播放' : '切换昼夜');
        reverse.textContent = frame ? '反向' : '昼夜';
      }
      const progress = Math.round((frame?.progress ?? 0) * 1000) / 10;
      range.value = progress;
      range.style.setProperty('--progress', progress + '%');
      const text = Math.round(progress) + '%';
      if (percent.textContent !== text) percent.textContent = text;
    }
    bendOn.addEventListener('click', () => setOption('bending', 'on'));
    bendOff.addEventListener('click', () => setOption('bending', 'off'));
    reverse.addEventListener('click', () => toggle.click());
    play.addEventListener('click', () => {
      if (preview.current) preview.pause(!preview.paused);
      else toggle.click();
      renderFrame();
    });
    range.addEventListener('pointerdown', () => { if (preview.current) preview.pause(true); });
    range.addEventListener('input', () => preview.seek(range.valueAsNumber / 100));
    stage.addEventListener('jet:frame', renderFrame);
    renderFrame();
  } else {
    options.addEventListener('change', event => setOption('transition', event.target.value));
    play.addEventListener('click', () => toggle.click());
  }
  function collapse(hidden) {
    options.hidden = hidden;
    fold.setAttribute('aria-expanded', String(!hidden));
    fold.setAttribute('aria-label', hidden ? '展开动效预览' : '收起动效预览');
  }
  fold.addEventListener('click', () => collapse(!options.hidden));
  controls.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !options.hidden) {
      collapse(true);
      fold.focus({ preventScroll: true });
    }
  });
  window.addEventListener('popstate', () => sync(selected()));
  sync(initial);
  stage.append(controls);
})();
