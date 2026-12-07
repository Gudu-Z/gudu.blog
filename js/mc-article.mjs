import { createReplay, eventSource, eventTarget, validateScene } from './mc-replay.mjs';
import { DEFAULT_SPEED, fromClockRate, normalizeSpeedUnit, speedClock } from './mc-playback-settings.mjs';
import { mountTimeline } from './mc-timeline.mjs';
import { eventKind, eventPending } from './mc-event-list.mjs';
import { mountCallout } from './mc-callout.mjs';

// Each illustration keeps its own cursor and camera, even when it cites a shared recording.
const scenes = new Map();

function sharedStep(id) {
  const url = new URL(location.href);
  const value = url.searchParams.get('mcstep');
  return url.hash === '#' + id && value !== null && /^\d+$/.test(value)
    && Number.isSafeInteger(Number(value)) ? Number(value) : null;
}

function sharedTick() {
  const value = new URL(location.href).searchParams.get('mctick');
  return value !== null && /^-?\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined;
}

// The first times a pointer comes over a 3D view, a hint fades in beside its
// label; once the reader has dragged or zoomed a view, it never shows again.
// Touch screens show it once when the view comes into sight.
const hintKey = 'gudu-mc-hint';
function mountViewHint(stage, signal) {
  let seen = false;
  try { seen = localStorage.getItem(hintKey) === '1'; } catch {}
  if (seen) return;
  const touch = matchMedia('(pointer: coarse)').matches;
  const hint = document.createElement('span');
  hint.className = 'mc-stage-hint';
  hint.setAttribute('aria-hidden', 'true');
  hint.textContent = touch ? '拖动旋转 · 双指缩放' : '拖动旋转 · 滚轮缩放';
  stage.append(hint);
  let timer = 0;
  const show = () => {
    if (seen) return;
    hint.classList.add('is-shown');
    clearTimeout(timer);
    timer = setTimeout(() => hint.classList.remove('is-shown'), 4000);
  };
  const done = () => {
    if (seen) return;
    seen = true;
    clearTimeout(timer);
    hint.classList.remove('is-shown');
    try { localStorage.setItem(hintKey, '1'); } catch {}
  };
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  stage.addEventListener('pointerenter', event => { if (event.pointerType === 'mouse') show(); }, { signal });
  stage.addEventListener('pointerdown', event => { if (event.target.closest?.('.mc-canvas')) done(); }, { signal });
  stage.addEventListener('wheel', done, { signal, passive: true });
  if (touch && 'IntersectionObserver' in window) {
    const sight = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      sight.disconnect();
      show();
    }, { threshold: 0.6 });
    sight.observe(stage);
    signal.addEventListener('abort', () => sight.disconnect(), { once: true });
  }
}

// On a wide figure the replay's controls float in the 3D view's lower left,
// and the timeline panel keeps only the event tree; a narrow figure keeps
// them at the top of the panel. The width matches js/mc-callout.mjs and the
// container query in css/mc-article.css.
function dockControls(stage, controls, signal) {
  const home = controls.parentNode, homeNext = controls.nextSibling;
  const dock = () => {
    const wide = (stage.parentElement?.clientWidth ?? 0) >= 560;
    if (wide && controls.parentNode !== stage) stage.append(controls);
    else if (!wide && controls.parentNode !== home) home.insertBefore(controls, homeNext?.parentNode === home ? homeNext : home.firstChild);
  };
  const watch = new ResizeObserver(dock);
  watch.observe(stage);
  signal.addEventListener('abort', () => watch.disconnect(), { once: true });
  dock();
}

export function mountReplayFigure(figure, localAssets) {
  const toggle = figure.querySelector('[data-mc-open]');
  const view = figure.querySelector('[data-mc-view]');
  const status = figure.querySelector('[data-mc-status]');
  let poster = figure.querySelector('[data-mc-poster]');
  const sceneURL = new URL(figure.dataset.src, document.baseURI);
  // An author preview can open unpublished files from the current draft.
  const sourceURL = localAssets?.get(sceneURL.href) ?? sceneURL.href;
  const sceneCache = localAssets ? new Map() : scenes;
  let reopenLabel = toggle.textContent;
  const stage = document.createElement('div');
  stage.className = 'mc-stage';
  // The view takes focus (by Tab, or a press on the model), so the replay's
  // keys work after looking around.
  stage.tabIndex = 0;
  stage.setAttribute('role', 'group');
  stage.setAttribute('aria-label', '3D 视图');
  stage.setAttribute('aria-keyshortcuts', 'Space ArrowLeft ArrowRight');
  stage.addEventListener('pointerdown', event => {
    if (event.target.closest?.('.mc-canvas')) stage.focus({ preventScroll: true });
  });
  const linkedStep = sharedStep(figure.id);
  let session, observer, viewer, playback, callout, resumeStep, resumeTick;
  let failed = false;

  function release() {
    observer?.disconnect();
    session?.abort();
    if (playback) {
      resumeTick = playback.getTick();
      playback.destroy();
    }
    viewer?.destroy();
    callout?.destroy();
    session = playback = viewer = callout = null;
  }

  function showStage() {
    stage.replaceChildren();
    if (poster) { stage.append(poster); poster.hidden = false; }
    view.replaceChildren(stage);
    view.hidden = false;
    toggle.textContent = '收起场景';
    toggle.setAttribute('aria-expanded', 'true');
  }

  function collapse() {
    release();
    failed = false;
    if (poster) { view.before(poster); poster.hidden = false; }
    view.replaceChildren();
    view.hidden = true;
    status.textContent = '';
    toggle.textContent = reopenLabel;
    toggle.setAttribute('aria-expanded', 'false');
  }

  function showFailure(message) {
    failed = true;
    playback?.setReady(false);
    playback?.stop();
    if (poster) poster.hidden = false;
    toggle.textContent = '重试加载场景';
    status.textContent = message;
  }

  async function activate(requestedStep, requestedTick) {
    const retryAutoplay = failed && playback?.awaitingAutoplay;
    release();
    failed = false;
    showStage();
    session = new AbortController();
    const { signal } = session;
    status.textContent = '正在读取场景…';
    try {
      let scene = sceneCache.get(sourceURL);
      if (!scene) {
        const response = await fetch(sourceURL, { signal });
        if (!response.ok) throw new Error(`读取场景失败（HTTP ${response.status}）`);
        scene = validateScene(await response.json());
        if (signal.aborted) return;
        sceneCache.set(sourceURL, scene);
      }
      const bookmarkId = figure.dataset.bookmark;
      if (localAssets && bookmarkId && !Object.hasOwn(scene.bookmarks ?? {}, bookmarkId)) {
        throw Error(`找不到书签 ${bookmarkId}。`);
      }
      const bookmark = scene.bookmarks?.[bookmarkId] ?? {};
      // Published pages resolve poster and schematic metadata at build time;
      // preview-only attachments first become available here.
      if (localAssets) {
        if (scene.schematic) {
          figure.dataset.mcKind = 'structure';
          reopenLabel = '查看 3D 结构';
        }
        const file = bookmark.poster ?? scene.poster;
        if (file && !poster) {
          const url = new URL(file, sceneURL).href;
          poster = document.createElement('img');
          poster.dataset.mcPoster = '';
          poster.alt = '';
          poster.src = localAssets.get(url) ?? url;
          stage.prepend(poster);
        }
      }
      const replay = scene.schematic ? null : createReplay(scene);
      const firstArea = replay?.followAreas[0];
      let followArea = firstArea, followOffset;
      const bookmarkFollowOffset = replay?.followOffsetAt(firstArea, bookmark.step ?? 0);
      function frameFollowOffset(reset) {
        if (followArea === undefined) return reset ? bookmarkFollowOffset : followOffset;
        const offset = replay.followOffsetAt(followArea, replay.step);
        if (followArea === firstArea || !bookmark.camera?.position) return offset;
        // All tracks start from the saved camera at the bookmark's step.
        const atBookmark = replay.followOffsetAt(followArea, bookmark.step);
        return offset.map((n, i) => bookmarkFollowOffset[i] + n - atBookmark[i]);
      }
      let framePending = false, frameLoading = false, resetPending = false, playingNow = false;
      let followDuration = 0, snapFollow = false;
      let focus, focusActor, mark, source;
      // Keep at most one geometry build in flight. The clock may pass several
      // ticks during a build; submit the latest block and piston state when it finishes.
      function submitLatest() {
        if (!viewer || !framePending || frameLoading || signal.aborted) return;
        framePending = false;
        const reset = resetPending;
        resetPending = false;
        followOffset = frameFollowOffset(reset);
        const duration = snapFollow || followArea === undefined ? 0 : followDuration;
        snapFollow = false;
        if (reset && !bookmark.camera) viewer.resetView();
        viewer.render(replay.blocks, {
          revision: replay.revision, followOffset, followDuration: duration, focus, focusActor, mark, pistons: replay.pistons,
          sourceFocus: source?.block, sourceActor: source?.actorId, sourceKind: source && eventKind(source.event),
          entities: replay.entities, entityRevision: replay.entityRevision,
          players: replay.players, playerRevision: replay.playerRevision,
          camera: reset ? bookmark.camera : undefined,
        });
      }
      if (replay) {
        let speedUnit = normalizeSpeedUnit(figure.dataset.speedUnit) ?? 'gt/s';
        // A unit on its own changes how the scene's GT/s is displayed. Counted
        // clocks have no fixed conversion from GT/s and default to one stop/s.
        const fallbackRate = speedClock(speedUnit) === 'tick' ? scene.playbackSpeed ?? DEFAULT_SPEED : 1;
        if (!figure.hasAttribute('data-speed') && fromClockRate(fallbackRate, speedUnit) === undefined) speedUnit = 'gt/s';
        const authorSpeed = figure.hasAttribute('data-speed') ? Number(figure.dataset.speed) : fromClockRate(fallbackRate, speedUnit);
        playback = mountTimeline(view, figure, scene, replay, bookmark, (step, resetCamera, position) => {
          resumeStep = step;
          resumeTick = position.tick;
          followDuration = position.followDuration;
          // Preserve a seek or loop boundary even when a mesh build skips its frame.
          snapFollow ||= followDuration === 0;
          const event = position.gap ? null : replay.event;
          const target = eventTarget(replay, event);
          const atBookmark = step === (bookmark.step ?? 0) && (bookmark.tick === undefined
            ? !position.gap || (step === 0 && position.tick === scene.tickRange?.[0])
            : position.tick === bookmark.tick);
          focus = (atBookmark ? bookmark.focus : undefined) ?? target.block;
          focusActor = focus ? undefined : target.actorId;
          // How the view marks the event: its kind's colour and form, and the
          // block or actor that caused it. A bookmark's own focus has neither.
          const ownFocus = focus === target.block;
          mark = event && ownFocus ? { kind: eventKind(event), pending: eventPending(event), piston: event.piston ?? null,
            failed: event.type === 'setBlock' && event.after === undefined } : null;
          source = mark ? eventSource(scene, replay, event) : null;
          stage.dataset.kind = mark?.kind ?? '';
          framePending = true;
          resetPending ||= resetCamera;
          submitLatest();
        }, () => viewer?.getCamera(frameFollowOffset(false)), {
          speedUnit,
          authorSpeed,
          onFollowArea: area => {
            const shown = viewer?.holdFollow();
            if (area === undefined) followOffset = shown ?? frameFollowOffset(false);
            followArea = area;
            snapFollow = true;
            framePending = true;
            submitLatest();
          },
          onPlaying: value => {
            playingNow = value;
            viewer?.setPlaying(value);
            callout?.setPlaying(value);
          },
        });
        callout = mountCallout(stage, playback.details);
        dockControls(stage, playback.controls, signal);
        const preferred = requestedStep ?? bookmark.step ?? 0;
        const useRequest = requestedStep != null && preferred <= scene.events.length;
        playback.seek(useRequest ? preferred : bookmark.step ?? 0, false, useRequest ? requestedTick : bookmark.tick);
        // Keep shared steps and reopened figures paused. A failed first render
        // can still use its pending autoplay when the reader retries.
        if (figure.dataset.autoplay === 'true' && (!useRequest || retryAutoplay)) playback.autoplayWhenVisible(stage);
      }
      status.textContent = '正在载入 3D 预览…';
      // Every step rebuilds the view, usually within a frame or two and, while
      // the replay plays, over and over. Announcing each rebuild would make the
      // line under the view, and the article below it, jump; only a slow update
      // while the replay stands still is worth a word.
      let slowUpdate = 0;
      signal.addEventListener('abort', () => clearTimeout(slowUpdate), { once: true });
      const onStatus = event => {
        if (signal.aborted) return;
        if (['waiting', 'loading', 'inactive', 'loaded', 'error'].includes(event.type)) {
          playback?.setReady(event.type === 'loaded');
        }
        if (event.type !== 'loading') clearTimeout(slowUpdate);
        if (event.type === 'error') {
          frameLoading = false;
          showFailure(event.message || '3D 预览加载失败。');
        } else if (event.type === 'loaded') {
          frameLoading = false;
          failed = false;
          toggle.textContent = '收起场景';
          if (poster) poster.hidden = true;
          status.textContent = '';
          submitLatest();
        } else if (event.type === 'loading') {
          frameLoading = true;
          clearTimeout(slowUpdate);
          slowUpdate = setTimeout(() => {
            if (!signal.aborted && frameLoading && !playingNow && !status.textContent) status.textContent = '正在更新 3D 预览…';
          }, 800);
        } else if (event.type === 'inactive') {
          frameLoading = false;
          playback?.stop();
          status.textContent = '回到视图后将恢复 3D 预览。';
        }
      };
      const { createSceneViewer } = await import('./mc-viewer.mjs');
      if (signal.aborted) return;
      const instance = await createSceneViewer(stage, scene, {
        sceneURL, localAssets, camera: bookmark.camera, bookmarkFollowOffset, focus: bookmark.focus, signal,
        name: figure.querySelector('figcaption')?.textContent || '红石结构',
        theme: document.documentElement.dataset.theme || 'dark', onStatus,
        onFocusBox: (box, model) => callout?.place(box, model),
        // On a wide figure the timeline floats over the right of the view.
        inset: () => {
          const panel = view.querySelector(':scope > .mc-timeline');
          if (!panel || getComputedStyle(panel).position !== 'absolute') return 0;
          return stage.getBoundingClientRect().right - panel.getBoundingClientRect().left;
        },
      });
      if (signal.aborted) { instance.destroy(); return; }
      viewer = instance;
      viewer.setPlaying(playingNow);
      mountViewHint(stage, signal);
      // A recording with entities offers their hitboxes as a switch in the
      // settings card; F3+B in the view flips it too.
      const boxes = instance.entityBoxes;
      if (boxes && playback) {
        const show = playback.addSwitch('实体框', 'HITBOXES', {
          checked: boxes.visible, keys: 'F3+B', onChange: value => boxes.set(value),
        });
        boxes.onChange(show);
      }
      window.addEventListener('site:theme', event => viewer?.setTheme(event.detail.theme), { signal });
      submitLatest();
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) playback?.stop();
      }, { signal });
    } catch (error) {
      if (!signal.aborted) showFailure('无法载入 3D 场景。' + error.message);
    }
  }

  showStage();
  toggle.hidden = false;
  toggle.addEventListener('click', () => {
    if (view.hidden || failed) activate(resumeStep ?? linkedStep, resumeStep == null ? sharedTick() : resumeTick);
    else collapse();
  });

  // Reserve the model's space immediately. Start nearby illustrations automatically
  // and honour explicit time links without waiting for the first scroll event.
  if (linkedStep !== null || !('IntersectionObserver' in window)) {
    activate(linkedStep, linkedStep == null ? undefined : sharedTick());
  } else {
    observer = new IntersectionObserver(entries => {
      if (!view.hidden && !session && entries.some(entry => entry.isIntersecting)) activate();
    }, { rootMargin: '320px 0px' });
    observer.observe(figure);
  }
  return release;
}

document.querySelectorAll('figure.mc-scene:not([data-mc-manual])').forEach(figure => mountReplayFigure(figure));
