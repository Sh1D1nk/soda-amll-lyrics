import { LyricPlayer, LayoutAlignAnchor, BackgroundRender, IsolationRenderer, MeshGradientRenderer } from '@applemusic-like-lyrics/core';
import amllCssText from '@applemusic-like-lyrics/core/style.css';
import { isDesktopLyricsWindow, initDesktopLyrics } from './desktop-lyrics.js';
import { fetchLatest, isNewer, stripV, openExternal, summarizeNotes, REPO } from './update.js';

const GLOBAL_KEY = '__SODA_AMLL__';
const LOG = (...a) => console.log('[soda-amll]', ...a);

/* injected by build.mjs from package.json, so the bundle and the manifest
   can never drift apart */
const VERSION = typeof __SODAGLOW_VERSION__ === 'string' ? __SODAGLOW_VERSION__ : '0.0.0';

/* ------------------------------------------------------------------ */
/* settings                                                            */
/* ------------------------------------------------------------------ */

const SETTINGS_KEY = 'soda-amll-settings-v1';
/* last update probe: when it ran, what it found, and which version the user
   already said "later" to — so a release is announced once, not every launch */
const UPDATE_KEY = 'soda-amll-update-v1';

const DEFAULT_SETTINGS = {
  /* bottom bar skin */
  barStyle: 'blur', // 'off' | 'blur'
  barOpacity: 0.42,
  barBlur: 26,
  barCover: 0.45,

  /* lyric page */
  lyricTransition: true,
  lyricClickSeek: true,
  lyricFont: 'pingfang', // 'pingfang' | 'system'
  lyricFontScale: 1,
  lyricWeight: 600,
  wordBright: 1,
  showTranslation: true,
  showRoman: true,

  /* stage interactions */
  coverHideCursor: true,
  showFps: false,
  btnAnim: true,
  mediaAnim: true,

  /* background */
  bgEnabled: true,
  bgType: 'flow', // 'flow' | 'blur' | 'solid'
  bgFlowSpeed: 1,
  bgRenderScale: 0.5,
  bgFps: 30,
  bgBlur: 100,
  bgBrightness: 0.55,
  bgSaturate: 1.9,
  /* low-spec preset: caps the background's resolution/frame rate and turns off
     the heaviest lyric effects, for machines that cannot hold 60fps */
  bgPerf: false,
  /* adaptive quality: measure the overlay's own frame rate and step the heavy
     effects down — then back up — on its own, so a slow machine stays usable
     without the user having to find the low-spec preset */
  adaptiveQuality: true,

  /* lyric player */
  lyricBlur: true,
  lyricScale: true,
  wordFade: 0.7,
  hidePassed: false,

  /* song info */
  showAlbum: false,

  /* update probe: on by default, but it is a network call the user did not
     ask for, so it must be switchable off */
  autoUpdate: true,
};

function clamp(v, lo, hi) {
  if (!isFinite(v)) return lo;
  return Math.min(hi, Math.max(lo, v));
}

function loadSettings() {
  let raw = {};
  try {
    raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
  } catch (e) {
    raw = {};
  }
  const s = Object.assign({}, DEFAULT_SETTINGS, raw);
  /* v1 briefly defaulted the album line on; the reference layout has none. */
  if (raw.__v !== 2) s.showAlbum = DEFAULT_SETTINGS.showAlbum;
  /* v3 introduces the mesh-gradient (fluid) background as the default skin. */
  if (raw.__v !== 3) s.bgType = DEFAULT_SETTINGS.bgType;
  s.__v = 3;
  if (['off', 'blur'].indexOf(s.barStyle) < 0) s.barStyle = DEFAULT_SETTINGS.barStyle;
  if (['pingfang', 'system'].indexOf(s.lyricFont) < 0) s.lyricFont = DEFAULT_SETTINGS.lyricFont;
  if (['flow', 'blur', 'solid'].indexOf(s.bgType) < 0) s.bgType = DEFAULT_SETTINGS.bgType;
  s.barOpacity = clamp(Number(s.barOpacity), 0.05, 0.95);
  s.barBlur = clamp(Number(s.barBlur), 0, 60);
  s.barCover = clamp(Number(s.barCover), 0, 0.9);
  s.lyricFontScale = clamp(Number(s.lyricFontScale), 0.6, 2);
  s.lyricWeight = clamp(Math.round(Number(s.lyricWeight) / 100) * 100, 200, 900);
  s.wordBright = clamp(Number(s.wordBright), 0.3, 1.4);
  s.bgFlowSpeed = clamp(Number(s.bgFlowSpeed), 0.1, 4);
  s.bgRenderScale = clamp(Number(s.bgRenderScale), 0.2, 1);
  s.bgFps = clamp(Math.round(Number(s.bgFps)), 0, 60);
  s.bgBlur = clamp(Number(s.bgBlur), 0, 200);
  s.bgBrightness = clamp(Number(s.bgBrightness), 0.15, 1.2);
  s.bgSaturate = clamp(Number(s.bgSaturate), 0.5, 3);
  s.bgPerf = !!s.bgPerf;
  s.adaptiveQuality = s.adaptiveQuality !== false;
  s.autoUpdate = s.autoUpdate !== false;
  s.wordFade = clamp(Number(s.wordFade), 0.0001, 1.5);
  return s;
}

function saveSettings(s) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch (e) {}
}

/* ------------------------------------------------------------------ */
/* KRC / LRC parsing                                                   */
/* ------------------------------------------------------------------ */

function buildTranslationMap(cnLrc) {
  const map = new Map();
  if (!cnLrc) return map;
  for (const raw of cnLrc.split('\n')) {
    const line = raw.trim();
    const m = /^\[(\d+):(\d+)(?:[.:](\d+))?\](.*)$/.exec(line);
    if (!m) continue;
    const ms = Number(m[1]) * 60000 + Number(m[2]) * 1000 + Number((m[3] || '0').padEnd(3, '0').slice(0, 3));
    map.set(ms, m[4].trim());
  }
  return map;
}

function parseKrcBody(body, lineStart) {
  const words = [];
  const segments = body.split('<').filter((s) => s.indexOf('>') >= 0);
  for (const seg of segments) {
    const gt = seg.indexOf('>');
    const head = seg.slice(0, gt).split(',');
    const text = seg.slice(gt + 1);
    if (!text) continue;
    const offset = Number(head[0]) || 0;
    const dur = Number(head[1]) || 0;
    const chars = [...text];
    const per = chars.length ? dur / chars.length : 0;
    let t = lineStart + offset;
    for (const ch of chars) {
      words.push({ word: ch, startTime: t, endTime: t + per });
      t += per;
    }
  }
  return words;
}

function parseLrcLine(line, nextLine) {
  const m = /^\[(\d+):(\d+)(?:[.:](\d+))?\](.*)$/.exec(line);
  if (!m) return null;
  const startTime = Number(m[1]) * 60000 + Number(m[2]) * 1000 + Number((m[3] || '0').padEnd(3, '0').slice(0, 3));
  const text = m[4].trim();
  let endTime = startTime + 10000;
  if (nextLine) {
    const n = /^\[(\d+):(\d+)(?:[.:](\d+))?\]/.exec(nextLine.trim());
    if (n) endTime = Number(n[1]) * 60000 + Number(n[2]) * 1000 + Number((n[3] || '0').padEnd(3, '0').slice(0, 3));
  }
  return { text, startTime, endTime };
}

function toAmllLines(lyrics, opts) {
  if (!lyrics || !lyrics.content) return [];
  const showTranslation = !opts || opts.showTranslation !== false;
  const showRoman = !opts || opts.showRoman !== false;
  const content = lyrics.content;
  const tr = (lyrics.translations || {});
  const cnMap = buildTranslationMap(tr.cn);
  const romaMap = buildTranslationMap(tr.roma || tr.romalrc || tr.roman);
  const raw = content.split('\n').map((l) => l.trim()).filter(Boolean);
  const isKrc = raw.some((l) => /^\[\d+,/.test(l));
  const out = [];

  const push = (words, startTime, endTime) => {
    out.push({
      words,
      translatedLyric: showTranslation ? cnMap.get(startTime) || '' : '',
      romanLyric: showRoman ? romaMap.get(startTime) || '' : '',
      startTime,
      endTime,
      isBG: false,
      isDuet: false,
    });
  };

  if (isKrc) {
    for (const line of raw) {
      const m = /^\[(\d+),(\d+)\](.*)$/.exec(line);
      if (!m) continue;
      const startTime = Number(m[1]);
      const duration = Number(m[2]);
      const words = parseKrcBody(m[3], startTime);
      if (!words.length) continue;
      push(words, startTime, startTime + duration);
    }
  } else {
    const parsed = raw.map((l, i) => parseLrcLine(l, raw[i + 1])).filter((p) => p && p.text);
    for (const p of parsed) push([{ word: p.text, startTime: p.startTime, endTime: p.endTime }], p.startTime, p.endTime);
  }
  out.sort((a, b) => a.startTime - b.startTime);
  return out;
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function ensureTransportFanout() {
  const tp = window.transportPort;
  if (!tp || typeof tp.receiveTransport !== 'function') return false;
  if (tp.__amllFanout) return true;
  const orig = tp.receiveTransport;
  const cbs = [];
  let installed = false;
  tp.receiveTransport = function (cb) {
    if (typeof cb !== 'function' || cbs.indexOf(cb) >= 0) return;
    cbs.push(cb);
    if (!installed) {
      installed = true;
      orig(function (msg) {
        for (let i = 0; i < cbs.length; i++) {
          try {
            cbs[i](msg);
          } catch (e) {}
        }
        return msg;
      });
    }
  };
  tp.__amllFanout = true;
  return true;
}

function coverUrl(cover) {
  if (!cover) return '';
  if (typeof cover === 'string') return cover;
  if (!cover.uri) return (cover.urls && cover.urls[0]) || '';
  const tpl = cover.template_prefix ? `${cover.template_prefix}-crop-center:600:600.jpg` : 'c5_600x600.jpg';
  return `${(cover.urls && cover.urls[0]) || ''}${cover.uri}~${tpl}`;
}

function cssUrl(u) {
  return u ? `url("${String(u).replace(/["\\]/g, '')}")` : 'none';
}

/* artwork must be decoded before a crossfade starts, otherwise the fade reveals
   an empty layer first. */
function preload(url) {
  return new Promise((resolve) => {
    if (!url) {
      resolve();
      return;
    }
    const img = new Image();
    img.onload = () => resolve();
    img.onerror = () => resolve();
    img.src = url;
  });
}

function scopedAttrs(fromEl, toEl) {
  if (!fromEl || !toEl) return;
  for (const a of fromEl.attributes) {
    if (a.name.indexOf('data-v-') === 0) toEl.setAttribute(a.name, a.value);
  }
}

function fmtTime(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function copyText(text) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    return true;
  } catch (e) {
    try {
      if (navigator.clipboard) {
        navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e2) {}
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* styles                                                              */
/* ------------------------------------------------------------------ */

const FONT_CSS = `
@font-face{font-family:"SA PingFang";src:local("PingFang SC Regular");font-weight:400;font-style:normal;font-display:swap}
@font-face{font-family:"SA PingFang";src:local("PingFang SC Light");font-weight:300;font-style:normal;font-display:swap}
@font-face{font-family:"SA PingFang";src:local("PingFang SC Medium");font-weight:500;font-style:normal;font-display:swap}
@font-face{font-family:"SA PingFang";src:local("PingFang SC Bold");font-weight:600;font-style:normal;font-display:swap}
@font-face{font-family:"SA PingFang";src:local("PingFang SC Bold");font-weight:700;font-style:normal;font-display:swap}
`;

const SA_FONT_PINGFANG = `"SA PingFang","PingFang SC","PingFang SC Regular","Microsoft YaHei",system-ui,sans-serif`;
const SA_FONT_SYSTEM = `-apple-system,"Segoe UI","Microsoft YaHei","PingFang SC",system-ui,sans-serif`;

const ICON = {
  shuffle:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16.5 3.5 21 8l-4.5 4.5"/><path d="M3 20 21 8"/><path d="M16.5 12.5 21 17l-4.5 4.5"/><path d="M3 4l5.2 3.5"/></svg>',
  prev: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 5.2a1.2 1.2 0 0 1 1.2 1.2v11.2a1.2 1.2 0 0 1-2.4 0V6.4A1.2 1.2 0 0 1 7 5.2Z"/><path d="M19.05 5.62c.93-.6 2.15.07 2.15 1.16v10.44c0 1.09-1.22 1.76-2.15 1.16l-8.1-5.22a1.37 1.37 0 0 1 0-2.32l8.1-5.22Z"/></svg>',
  next: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17 5.2a1.2 1.2 0 0 1 1.2 1.2v11.2a1.2 1.2 0 0 1-2.4 0V6.4A1.2 1.2 0 0 1 17 5.2Z"/><path d="M4.95 5.62c-.93-.6-2.15.07-2.15 1.16v10.44c0 1.09 1.22 1.76 2.15 1.16l8.1-5.22a1.37 1.37 0 0 0 0-2.32l-8.1-5.22Z"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7.4 4.86c0-1.07 1.17-1.73 2.08-1.17l10.3 6.2a1.37 1.37 0 0 1 0 2.34l-10.3 6.2c-.91.56-2.08-.1-2.08-1.17V4.86Z"/></svg>',
  pause:
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6.5" y="4.3" width="3.9" height="15.4" rx="1.3"/><rect x="13.6" y="4.3" width="3.9" height="15.4" rx="1.3"/></svg>',
  repeat:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 2.5 20.5 6 17 9.5"/><path d="M3.5 12.5V10a4 4 0 0 1 4-4h13"/><path d="M7 21.5 3.5 18 7 14.5"/><path d="M20.5 11.5V14a4 4 0 0 1-4 4h-13"/></svg>',
  repeatOne:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 2.5 20.5 6 17 9.5"/><path d="M3.5 12.5V10a4 4 0 0 1 4-4h13"/><path d="M7 21.5 3.5 18 7 14.5"/><path d="M20.5 11.5V14a4 4 0 0 1-4 4h-13"/><path d="M11.2 10.6h1.1v4.4" stroke-width="1.7"/></svg>',
  volLow:
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M11.6 4.3c.83-.58 1.99.02 1.99 1.03v13.34c0 1.01-1.16 1.61-1.99 1.03L6.4 16.5H3.7A1.7 1.7 0 0 1 2 14.8V9.2a1.7 1.7 0 0 1 1.7-1.7h2.7l5.2-3.2Z"/></svg>',
  volHigh:
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M11.6 4.3c.83-.58 1.99.02 1.99 1.03v13.34c0 1.01-1.16 1.61-1.99 1.03L6.4 16.5H3.7A1.7 1.7 0 0 1 2 14.8V9.2a1.7 1.7 0 0 1 1.7-1.7h2.7l5.2-3.2Z"/><path d="M16.1 8.7a1 1 0 0 1 1.41 0 4.9 4.9 0 0 1 0 6.9 1 1 0 1 1-1.41-1.42 2.9 2.9 0 0 0 0-4.07 1 1 0 0 1 0-1.41Z"/><path d="M18.6 6.2a1 1 0 0 1 1.42 0 8.4 8.4 0 0 1 0 11.8 1 1 0 0 1-1.42-1.41 6.4 6.4 0 0 0 0-8.98 1 1 0 0 1 0-1.41Z"/></svg>',
  volOff:
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M11.6 4.3c.83-.58 1.99.02 1.99 1.03v13.34c0 1.01-1.16 1.61-1.99 1.03L6.4 16.5H3.7A1.7 1.7 0 0 1 2 14.8V9.2a1.7 1.7 0 0 1 1.7-1.7h2.7l5.2-3.2Z"/><path d="M16.3 9.3a1 1 0 0 1 1.4 0l1.3 1.3 1.3-1.3a1 1 0 1 1 1.4 1.42L20.4 12l1.3 1.28a1 1 0 0 1-1.4 1.42L19 13.42l-1.3 1.28a1 1 0 0 1-1.4-1.42L17.6 12l-1.3-1.28a1 1 0 0 1 0-1.42Z"/></svg>',
  more: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5.2" cy="12" r="1.85"/><circle cx="12" cy="12" r="1.85"/><circle cx="18.8" cy="12" r="1.85"/></svg>',
  check:
    '<svg viewBox="0 0 13 14" fill="none" aria-hidden="true"><path d="M3 8l2.25 2.5L9.5 4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
  close:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M4.2 4.2 19.8 19.8"/><path d="M19.8 4.2 4.2 19.8"/></svg>',
};

/* NetEase's "类苹果歌词" page: a bottom sheet holding a two column stage.
   Left column = drag handle / cover / track meta / progress / transport / volume.
   Right column = the AMLL lyric player, edge faded by a mask. */
const OVERLAY_CSS = `
#soda-amll-overlay{position:fixed;inset:0;z-index:2147483600;overflow:hidden;color:#fff;font-family:${SA_FONT_PINGFANG};font-size:clamp(13px,2.17vh,26px);background:#14140f;border-radius:16px 16px 0 0;transform:translateY(100%);transition:transform .55s cubic-bezier(.8,0,.1,1),border-radius .3s ease-in-out;will-change:transform}
#soda-amll-overlay.sa-open{transform:none;border-radius:0}
#soda-amll-overlay.sa-noanim{transition:none!important}
html[data-sa-font="system"] #soda-amll-overlay,html[data-sa-font="system"] #soda-amll-menu,html[data-sa-font="system"] #soda-amll-win{font-family:${SA_FONT_SYSTEM}}

.sa-bg{position:absolute;inset:-18%;background:radial-gradient(120% 90% at 30% 20%,#3a4030,#0e0e0c 70%);transform:scale(1.1);pointer-events:none;opacity:0;transition:opacity .8s ease,transform 1.6s cubic-bezier(.16,1,.3,1)}
#soda-amll-overlay.sa-open .sa-bg{opacity:1;transform:scale(1.22)}
.sa-bg-layer{position:absolute;inset:0;background-size:cover;background-position:center;background-repeat:no-repeat;opacity:0;transition:opacity .9s cubic-bezier(.4,0,.2,1)}
.sa-bg-layer.sa-on{opacity:1}
.sa-bg.sa-solid .sa-bg-layer{display:none}
.sa-bg.sa-mode-blur .sa-bg-layer{filter:blur(var(--sa-bg-blur,100px)) saturate(var(--sa-bg-sat,1.9)) brightness(var(--sa-bg-bright,.55))}
/* fluid background: AMLL's mesh gradient renderer paints into this canvas and
   keeps it alive on its own rAF loop, so it lives in its own layer. */
.sa-flow{position:absolute;inset:0;z-index:0;pointer-events:none;display:none;opacity:0;transition:opacity .8s ease}
.sa-flow.sa-on{display:block}
#soda-amll-overlay.sa-open .sa-flow{opacity:1}
.sa-flow canvas{position:absolute;inset:0;width:100%;height:100%;display:block;filter:saturate(var(--sa-bg-sat,1.9)) brightness(var(--sa-bg-bright,.55))}
.sa-tint{position:absolute;inset:0;pointer-events:none;background:linear-gradient(180deg,rgba(0,0,0,.28),rgba(0,0,0,.14) 40%,rgba(0,0,0,.4))}
.sa-vignette{position:absolute;inset:0;pointer-events:none;background:radial-gradient(130% 110% at 25% 10%,rgba(255,255,255,.06),rgba(0,0,0,.5) 78%)}

.sa-stage{position:absolute;inset:0;display:flex}
.sa-left{flex:1 1 50%;display:flex;flex-direction:column;align-items:center;justify-content:center;min-width:0;height:100%;transition:transform .55s cubic-bezier(.4,0,.2,1);will-change:transform}
/* No lyric data: the left column (cover + meta) glides to the middle while the
   empty lyric column slides off to the right. Both are compositor-only
   transforms on purpose — animating the column width instead would force the
   AMLL player to re-layout on every frame, which is what made the fold-in
   stutter while the fold-out stayed smooth. */
#soda-amll-overlay.sa-nolyric .sa-left{transform:translateX(50%)}
#soda-amll-overlay.sa-nolyric .sa-lyric{transform:translateX(100%);opacity:0;pointer-events:none}

/* the little bar is a close button: hovering morphs it into a rounded square
   with an X, and it trails the pointer on a spring until it snaps back. */
.sa-close{position:relative;display:flex;align-items:center;justify-content:center;width:clamp(44px,6vh,66px);height:clamp(28px,4.2vh,46px);margin-bottom:2.6vh;padding:0;border:0;background:transparent;cursor:none;touch-action:none;transition:transform .22s cubic-bezier(.22,1.2,.36,1);will-change:transform}
.sa-close .sa-chip{position:relative;display:flex;align-items:center;justify-content:center;width:clamp(40px,5.6vh,64px);height:clamp(7px,1.05vh,12px);border-radius:100px;background:rgba(255,255,255,.32);transition:width .36s cubic-bezier(.34,1.4,.5,1),height .36s cubic-bezier(.34,1.4,.5,1),border-radius .36s cubic-bezier(.34,1.4,.5,1),background-color .3s ease}
.sa-close.sa-expand .sa-chip{width:clamp(24px,3.4vh,40px);height:clamp(24px,3.4vh,40px);border-radius:clamp(6px,.9vh,11px);background:rgba(255,255,255,.2)}
/* the host app styles bare <button> globally, which would otherwise repaint the
   X, so the glyph colour is pinned here. */
.sa-close .sa-x{position:absolute;width:57%;height:57%;color:#0d0d0d;opacity:0;transform:scale(.4) rotate(-60deg);transition:opacity .22s ease,transform .36s cubic-bezier(.34,1.4,.5,1);pointer-events:none}
.sa-close .sa-x svg{display:block;width:100%;height:100%}
.sa-close.sa-expand .sa-x{opacity:.95;transform:none}

.sa-cover-wrap{position:relative;width:min(52vh,37vw);height:min(52vh,37vw);border-radius:3%;box-shadow:0 16px 24px rgba(0,0,0,.25),0 32px 64px rgba(0,0,0,.2);transform:scale(.84);transition:box-shadow .5s ease,transform .72s cubic-bezier(.34,1.56,.64,1)}
.sa-cover-wrap.sa-playing{transform:scale(1.03)}
.sa-cover-wrap.sa-nocursor{cursor:none}
.sa-cover{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:3%;background:rgba(255,255,255,.06);-webkit-user-drag:none}
.sa-cover-ghost{z-index:2;opacity:0;pointer-events:none}

.sa-info{width:min(52vh,37vw);max-width:100%;min-width:0;display:flex;flex-direction:column;margin-top:4.4vh}

.sa-meta{display:flex;align-items:center;gap:14px}
.sa-meta-text{min-width:0;flex:1}
.sa-name{font-size:1.28em;font-weight:600;letter-spacing:.2px;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:text;-webkit-user-select:text;user-select:text}
.sa-artist{font-size:.9em;font-weight:400;letter-spacing:.2px;opacity:.55;line-height:1.45;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sa-album{font-size:.78em;font-weight:400;letter-spacing:.2px;opacity:.35;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sa-more{flex:0 0 auto;width:clamp(26px,4.2vh,46px);height:clamp(26px,4.2vh,46px);border:0;padding:0;border-radius:50%;background:rgba(255,255,255,.14);color:#fff;display:flex;align-items:center;justify-content:center;cursor:pointer;transition:background .2s,transform .2s}
.sa-more:hover{background:rgba(255,255,255,.26)}
.sa-more:active{transform:scale(.92)}
.sa-more svg{width:58%;height:58%}

.sa-progress{margin-top:2.2vh;display:flex;align-items:center;min-height:20px;cursor:pointer;touch-action:none;transform-origin:center}
.sa-progress-inner{flex:1;width:100%;height:clamp(3px,.5vh,6px);border-radius:100px;background:rgba(255,255,255,.15);overflow:hidden;transition:height .3s cubic-bezier(.38,1.625,.62,.995)}
.sa-progress:hover .sa-progress-inner,.sa-progress.sa-active .sa-progress-inner{height:clamp(5px,.75vh,9px)}
.sa-progress-fill{height:100%;width:100%;transform:scaleX(0);transform-origin:left center;background:#fff;opacity:.4;transition:opacity .2s;will-change:transform}
.sa-progress.sa-active .sa-progress-fill{opacity:.85}
.sa-times{display:flex;margin-top:7px;font-weight:400;opacity:.45;font-size:.72em;letter-spacing:.5px;line-height:1.4}
.sa-times>*{flex:1}
.sa-times>*:last-child{text-align:right}

.sa-controls{display:flex;align-items:center;justify-content:space-between;margin-top:.6vh}
.sa-cbtn{appearance:none;border:0;padding:0;background:transparent;color:#fff;display:flex;align-items:center;justify-content:center;border-radius:50%;cursor:pointer;position:relative;transition:background-color .3s,opacity .3s,transform .15s}
.sa-cbtn svg{display:block;width:100%;height:100%}
.sa-cbtn:active{transform:scale(.9)}
.sa-cbtn.sa-mode{width:clamp(16px,2.2vh,26px);height:clamp(16px,2.2vh,26px);opacity:.55}
.sa-cbtn.sa-mode:hover{opacity:.85}
.sa-cbtn.sa-mode.sa-on{opacity:1;color:#fff}
.sa-cbtn.sa-mode.sa-on::after{content:"";position:absolute;bottom:-3px;left:50%;transform:translateX(-50%);width:4px;height:4px;border-radius:50%;background:#fff}
.sa-cbtn.sa-prev,.sa-cbtn.sa-next{width:clamp(28px,5vh,40px);height:clamp(28px,5vh,40px)}
.sa-cbtn.sa-play{width:clamp(34px,6.2vh,52px);height:clamp(34px,6.2vh,52px)}
.sa-cbtn.sa-prev:hover,.sa-cbtn.sa-next:hover,.sa-cbtn.sa-play:hover{background-color:rgba(255,255,255,.12)}
.sa-cbtn.sa-prev svg,.sa-cbtn.sa-next svg{width:88%;height:88%}
.sa-cbtn.sa-play svg{width:78%;height:78%}
@keyframes saPushL{0%{transform:none}34%{transform:translateX(-16%) scale(.84)}100%{transform:none}}
@keyframes saPushR{0%{transform:none}34%{transform:translateX(16%) scale(.84)}100%{transform:none}}
@keyframes saPushC{0%{transform:none}40%{transform:scale(.86)}100%{transform:none}}
.sa-cbtn.sa-push-l{animation:saPushL .44s cubic-bezier(.34,1.32,.5,1)}
.sa-cbtn.sa-push-r{animation:saPushR .44s cubic-bezier(.34,1.32,.5,1)}
.sa-cbtn.sa-push-c{animation:saPushC .44s cubic-bezier(.34,1.32,.5,1)}
.sa-fps{position:absolute;top:12px;right:16px;z-index:8;display:none;font-family:"Fira Code",Consolas,monospace;font-size:12px;letter-spacing:.02em;color:rgba(255,255,255,.62);background:rgba(0,0,0,.32);padding:3px 8px;border-radius:7px;pointer-events:none}
#soda-amll-overlay.sa-fps-on .sa-fps{display:block}

.sa-volume{display:flex;align-items:center;gap:10px;margin-top:2vh}
.sa-vicon{flex:0 0 auto;appearance:none;border:0;padding:0;background:transparent;color:#fff;opacity:.55;width:clamp(13px,1.8vh,20px);height:clamp(13px,1.8vh,20px);cursor:pointer;transition:opacity .2s}
.sa-vicon:hover{opacity:.85}
.sa-vicon svg{width:100%;height:100%;display:block}
.sa-vicon.sa-plain{cursor:default}
.sa-vtrack{position:relative;flex:1;height:clamp(3px,.5vh,6px);border-radius:100px;background:rgba(255,255,255,.15);cursor:pointer;touch-action:none;overflow:hidden}
.sa-vfill{height:100%;width:30%;background:#fff;opacity:.4;transition:opacity .2s}
.sa-vtrack.sa-active .sa-vfill{opacity:.85}

.sa-lyric{position:relative;flex:1 1 50%;min-width:0;height:100%;padding-right:8%;box-sizing:border-box;transition:transform .55s cubic-bezier(.4,0,.2,1),opacity .4s cubic-bezier(.4,0,.2,1);will-change:transform;overflow:hidden;-webkit-mask-image:linear-gradient(to bottom,transparent 2%,#000 14%,#000 86%,transparent 98%);mask-image:linear-gradient(to bottom,transparent 2%,#000 14%,#000 86%,transparent 98%)}
#soda-amll-overlay.sa-noanim .sa-left,#soda-amll-overlay.sa-noanim .sa-lyric{transition:none}
.sa-lyric .amll-lyric-player{width:100%;height:100%;--amll-lp-color:rgba(255,255,255,.96);font-weight:var(--sa-lyric-weight,600);contain:layout style}
.sa-lyric .amll-lyric-player .FmKaba_lyricLineWrapper{cursor:pointer}
/* AMLL only exposes the sung-region highlight opacity through a class rule, so
   the brightness control has to out-specify .FmKaba_lyricLine.FmKaba_gradientMask. */
.sa-lyric .amll-lyric-player .FmKaba_lyricLine.FmKaba_gradientMask{--bright-mask-alpha:var(--sa-word-bright,1)!important}
.sa-empty{display:none;margin-top:3vh;color:rgba(255,255,255,.4);font-size:1.05em;line-height:1.5;text-align:center;max-width:80%;pointer-events:none}

#soda-amll-fab{position:fixed;right:22px;bottom:104px;z-index:2147483500;appearance:none;border:0;height:34px;padding:0 14px;border-radius:17px;cursor:pointer;background:rgba(24,24,28,.86);color:#fff;font-size:12.5px;font-family:${SA_FONT_PINGFANG};letter-spacing:.04em;box-shadow:0 6px 18px rgba(0,0,0,.4);display:flex;align-items:center;gap:7px;backdrop-filter:blur(8px);transition:transform .15s,background .15s}
#soda-amll-fab:hover{background:rgba(48,48,56,.94);transform:translateY(-1px)}
#soda-amll-fab i{width:6px;height:6px;border-radius:50%;background:#7ee787;display:block}
`;

/* appkit style menus (host context menu + lyric line menu + dropdowns) */
const MENU_CSS = `
.sa-menu{position:fixed;z-index:2147483647;min-width:180px;max-width:min(520px,72vw);padding:0;border-radius:8px;background:rgba(26,28,26,.66);border:1px solid rgba(255,255,255,.14);box-shadow:0 8px 28px rgba(0,0,0,.5);backdrop-filter:blur(40px) saturate(1.6);-webkit-backdrop-filter:blur(40px) saturate(1.6);font-family:${SA_FONT_PINGFANG};font-size:13px;line-height:18px;color:#fff;opacity:0;transform:scale(.97);transform-origin:top left;transition:opacity .12s ease,transform .12s ease;overflow:hidden}
.sa-menu.sa-show{opacity:1;transform:none}
.sa-menu-group{padding:5px 0}
.sa-menu-group+.sa-menu-group{border-top:1px solid rgba(255,255,255,.16)}
.sa-mi{display:block;padding:2px 14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:default}
.sa-mi:hover{background:rgba(255,255,255,.14)}
.sa-mi.sa-danger:hover{background:rgba(255,80,80,.24)}
.sa-mi .sa-tick{display:none}
.sa-menu.sa-checkbox .sa-mi{padding-left:24px;position:relative}
.sa-menu.sa-checkbox .sa-mi.sa-checked .sa-tick{display:block;position:absolute;left:7px;top:50%;transform:translateY(-50%);width:12px;height:13px}
.sa-mi-sub{opacity:.45;font-size:11px;margin-left:6px}
`;

/* macOS style settings window */
const WIN_CSS = `
#soda-amll-win{position:fixed;inset:0;z-index:2147483646;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.32);opacity:0;transition:opacity .2s ease;font-family:${SA_FONT_PINGFANG};color:#fff}
#soda-amll-win.sa-show{opacity:1}
.sa-window{position:relative;width:min(660px,60vw);height:min(420px,56vh);display:flex;flex-direction:column;border-radius:10px;overflow:hidden;background:rgba(32,32,34,.78);border:1px solid rgba(255,255,255,.14);box-shadow:0 30px 90px rgba(0,0,0,.62);backdrop-filter:blur(40px) saturate(1.7);-webkit-backdrop-filter:blur(40px) saturate(1.7);transform:translateY(10px) scale(.985);transition:transform .26s cubic-bezier(.16,1,.3,1)}
#soda-amll-win.sa-show .sa-window{transform:none}
.sa-titlebar{position:relative;flex:0 0 auto;height:40px;display:flex;align-items:center}
.sa-lights{position:absolute;left:12px;top:50%;transform:translateY(-50%);display:flex;gap:8px}
.sa-light{width:11px;height:11px;border-radius:50%;cursor:pointer}
.sa-light.sa-close{background:#ff5f57}
.sa-light.sa-min{background:#febc2e}
.sa-light.sa-zoom{background:#28c840}
.sa-title{margin:0 30px 0 68px;font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sa-winbody{flex:1;min-height:0;display:flex}
.sa-side{flex:0 0 186px;display:flex;flex-direction:column;padding:0 9px 12px;overflow:auto}
.sa-side-item{font-size:14px;line-height:18px;padding:5px 11px;border-radius:6px;cursor:pointer;color:rgba(255,255,255,.9);white-space:nowrap;transition:background .12s}
.sa-side-item:hover{background:rgba(255,255,255,.08)}
.sa-side-item.sa-on{background:linear-gradient(0deg,rgba(10,130,255,.75),rgba(10,130,255,.75)),#0A82FF;color:#fff}
.sa-side-foot{margin-top:auto;padding:10px 2px 2px;font-size:12.5px;letter-spacing:-.1px;white-space:nowrap;color:#4da3ff;cursor:pointer}
.sa-side-foot:hover{color:#7bbaff}
.sa-vdiv{width:1px;min-width:1px;background:rgba(255,255,255,.1)}
.sa-pane{flex:1;min-width:0;min-height:0;overflow:auto;background:rgba(20,20,20,.6);padding:12px 14px}
.sa-pane-title{font-size:15px;font-weight:600;margin:0 0 16px}
.sa-box{background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.05);border-radius:8px;padding:8px 12px;margin-bottom:6px}
.sa-box.sa-plain{background:transparent;border:0;padding:0}
.sa-row{display:flex;align-items:center;justify-content:space-between;gap:20px;padding:7px 0;min-height:28px}
.sa-row+.sa-row{border-top:1px solid rgba(255,255,255,.05)}
.sa-row-label{min-width:0}
.sa-row-label b{display:block;font-size:13px;font-weight:400}
.sa-row-label span{display:block;font-size:11.24px;opacity:.5;margin-top:2px;line-height:1.4}
.sa-row-ctl{flex:0 0 auto;display:flex;align-items:center;gap:10px}
.sa-sw{position:relative;flex:0 0 auto;width:27.27px;height:15px;border-radius:100px;background:rgba(255,255,255,.16);border:.5px solid rgba(0,0,0,.12);box-shadow:inset 0 2px 3px rgba(0,0,0,.06);cursor:pointer;transition:background .2s}
.sa-sw i{position:absolute;top:1px;left:1px;width:13px;height:13px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.28);transition:transform .2s cubic-bezier(.22,.61,.36,1)}
.sa-sw.sa-on{background:#007AFF}
.sa-sw.sa-on i{transform:translateX(12.27px)}
.sa-sel{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:132px;max-width:230px;padding:2px 2px 2px 10px;border-radius:6px;background:#555657;border:.5px solid rgba(0,0,0,.2);box-shadow:0 .5px 1px rgba(0,0,0,.1);cursor:pointer;font-size:13px;overflow:hidden}
.sa-sel>span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sa-sel-step{flex:0 0 auto;width:16px;height:16px;border-radius:4px;background:linear-gradient(180deg,#1568E5 0%,#155CCC 100%);display:flex;align-items:center;justify-content:center}
.sa-sel-step svg{width:9px;height:9px}
.sa-num{display:flex;align-items:center;gap:8px}
.sa-num input{width:84px;height:22px;border-radius:6px;border:.5px solid rgba(0,0,0,.2);background:rgba(255,255,255,.9);color:#111;font-size:13px;font-family:inherit;text-align:right;padding:0 8px;outline:none}
.sa-slider{-webkit-appearance:none;appearance:none;width:150px;height:8.4px;border-radius:100px;background:rgba(255,255,255,.15);outline:none;cursor:pointer}
.sa-slider::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:14px;height:14px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.45)}
.sa-val{font-size:12px;opacity:.6;min-width:52px;text-align:right;font-variant-numeric:tabular-nums}
.sa-note{font-size:12px;line-height:1.6;opacity:.55}
.sa-kv{display:grid;grid-template-columns:auto 1fr;gap:6px 16px;font-size:13px;align-items:baseline}
.sa-kv>b{font-weight:400;opacity:.6;white-space:nowrap;justify-self:end}
.sa-kv>span{font-family:"Fira Code","Cascadia Mono",Consolas,monospace;font-size:12px;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.05);border-radius:6px;padding:3px 7px;word-break:break-all}
.sa-about h3{margin:0 0 8px;font-size:15px;font-weight:600}
.sa-about p{margin:0 0 10px;font-size:13px;line-height:1.7;opacity:.7}
.sa-about a{color:#4da3ff;text-decoration:none}
`;

/* update prompt — same glass language as the settings window, one card, two
   actions. It has to survive being read mid-song: no motion beyond a fade,
   no auto-dismiss, and nothing that steals the keyboard. */
const UPDATE_CSS = `
#soda-amll-upd{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.34);opacity:0;transition:opacity .18s ease;font-family:${SA_FONT_PINGFANG};color:#fff}
#soda-amll-upd.sa-show{opacity:1}
.sa-upd-card{position:relative;width:min(380px,44vw);border-radius:12px;padding:22px 22px 16px;background:rgba(32,32,34,.86);border:1px solid rgba(255,255,255,.14);box-shadow:0 30px 90px rgba(0,0,0,.62);backdrop-filter:blur(40px) saturate(1.7);-webkit-backdrop-filter:blur(40px) saturate(1.7);transform:translateY(8px) scale(.985);transition:transform .24s cubic-bezier(.16,1,.3,1)}
#soda-amll-upd.sa-show .sa-upd-card{transform:none}
.sa-upd-title{font-size:15px;font-weight:600;letter-spacing:-.1px}
.sa-upd-ver{margin-top:5px;font-size:12.5px;opacity:.55;font-variant-numeric:tabular-nums}
.sa-upd-ver b{font-weight:400;opacity:.85}
.sa-upd-notes{margin:14px 0 0;font-size:12.5px;line-height:1.65;opacity:.66;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:4;overflow:hidden;white-space:pre-wrap;word-break:break-word}
.sa-upd-notes:empty{display:none}
.sa-upd-acts{display:flex;align-items:center;justify-content:flex-end;gap:8px;margin-top:18px}
.sa-upd-btn{appearance:none;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:7px;padding:0 15px;height:28px;font-size:12.5px;font-family:inherit;line-height:1;cursor:pointer;transition:background .14s,color .14s}
.sa-upd-btn.sa-ghost{background:rgba(255,255,255,.09);color:rgba(255,255,255,.82)}
.sa-upd-btn.sa-ghost:hover{background:rgba(255,255,255,.16)}
.sa-upd-btn.sa-main{background:#0A82FF;color:#fff;font-weight:500}
.sa-upd-btn.sa-main:hover{background:#2b93ff}
/* the ring sits on a blue button, so tint it white — a blue ring on blue
   reads as a second button, not as focus */
.sa-upd-btn:focus-visible{outline:2px solid rgba(255,255,255,.8);outline-offset:-3px}
`;

/* bottom bar skin */
const BAR_CSS = `
html[data-sa-bar="blur"] .bottom-player{
  background-color:rgba(var(--color-base-7, 18, 18, 20), var(--sa-bar-a, .42))!important;
  background-image:none!important;
  -webkit-backdrop-filter:blur(var(--sa-bar-blur, 26px)) saturate(1.6);
  backdrop-filter:blur(var(--sa-bar-blur, 26px)) saturate(1.6);
}
html[data-sa-bar="blur"] .bottom-player::before{
  content:"";position:absolute;inset:0;z-index:-1;pointer-events:none;clip-path:inset(0);
  background-image:var(--sa-bar-cover, none);background-size:cover;background-position:center 30%;
  filter:blur(30px) saturate(1.55) brightness(.72);
  opacity:var(--sa-bar-cover-a, .45);
  transition:opacity .5s ease,background-image .5s ease;
}
`;

/* controls injected into the host settings page */
const APP_CSS = `
#sa-plugin-host .sa-pv{margin:0 0 2px}
#sa-plugin-host .sa-hint{font-size:11.5px;color:rgba(255,255,255,.38);margin-top:3px}
#sa-plugin-host .sa-group-title{font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:rgba(255,255,255,.4);margin:16px 0 6px}
#sa-plugin-host .sa-group-title:first-child{margin-top:0}
#sa-plugin-host .sa-ctl{display:flex;align-items:center;gap:12px}
#sa-plugin-host .sa-num{font-size:12px;color:rgba(255,255,255,.6);min-width:52px;text-align:right;font-variant-numeric:tabular-nums}
#sa-plugin-host input[type=range]{-webkit-appearance:none;appearance:none;width:150px;height:4px;border-radius:2px;background:rgba(255,255,255,.2);outline:none;cursor:pointer}
#sa-plugin-host input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:13px;height:13px;border-radius:50%;background:#fff;box-shadow:0 2px 8px rgba(0,0,0,.45)}
#sa-plugin-host .sa-seg{display:inline-flex;padding:3px;gap:2px;border-radius:9px;background:rgba(255,255,255,.08)}
#sa-plugin-host .sa-seg-btn{appearance:none;border:0;background:transparent;color:rgba(255,255,255,.62);font-size:12.5px;font-family:inherit;padding:5px 12px;border-radius:6px;cursor:pointer;transition:background .16s,color .16s;white-space:nowrap}
#sa-plugin-host .sa-seg-btn:hover{color:#fff}
#sa-plugin-host .sa-seg-btn.sa-on{background:rgba(255,255,255,.92);color:#111;font-weight:600}
#sa-plugin-host .sa-reset{margin-top:14px;display:flex;justify-content:flex-end}
#sa-plugin-host .sa-reset button{appearance:none;border:0;border-radius:8px;padding:7px 14px;font-size:12.5px;font-family:inherit;cursor:pointer;background:rgba(255,255,255,.1);color:rgba(255,255,255,.85);transition:background .15s}
#sa-plugin-host .sa-reset button:hover{background:rgba(255,255,255,.18)}
`;

function injectStyle(id, text) {
  let s = document.getElementById(id);
  if (!s) {
    s = document.createElement('style');
    s.id = id;
    document.head.appendChild(s);
  }
  if (s.__text !== text) {
    s.textContent = text;
    s.__text = text;
  }
  return s;
}

/* ------------------------------------------------------------------ */
/* controller                                                          */
/* ------------------------------------------------------------------ */

class SodaAmll {
  constructor() {
    this.open = false;
    this.root = null;
    this.el = null;
    this.player = null;
    this.raf = 0;
    this.baseMs = 0;
    this.baseAt = 0;
    /* last progress value folded into the clock anchor; lets onState() tell a
       genuinely new report from the same coarse value being re-broadcast */
    this.__reportMs = void 0;
    this.durationMs = 0;
    this.playing = false;
    this.trackKey = null;
    this.cover = '';
    this.__coverUrl = '';
    /* bumped on every track change: the fluid-background palette is requested per
       track, and a request from a track the user already skipped past must not be
       allowed to land (see setFlowAlbum) */
    this.__trackGen = 0;
    this.flowActive = false;
    this.hasLyric = false;
    this.state = null;
    this.hooked = false;
    this.hookTimer = 0;
    this.visible = false;
    this.fabDone = false;
    this.settings = loadSettings();
    this.menuEl = null;
    this.winEl = null;
    this.settingsPage = 'lyric';
    this.hideTimer = 0;
    this.lastTick = 0;
    this.volume = null;
    this.volBeforeMute = 0.5;
    this.volDragging = false;
    this.seekDragging = false;
    this.dragState = null;
    this.playOrder = null;
    this.queueApi = undefined;
    /* the frame callback is created once and reused: `requestAnimationFrame(() =>
       this.tick())` allocated a fresh closure on every frame (~60 short-lived
       functions a second), which is pure GC churn for no benefit. */
    this.__tickFn = () => this.tick();
    /* derived-string caches for paintMeta(), which runs on every transport
       message: keyed on the source field's identity, so the template literal and
       the map/join are only rebuilt when the payload really changed */
    this.__coverText = '';
    this.__artistsText = '';
  }

  /* ---- data feed ---- */
  hookTransport() {
    if (this.hooked) return;
    const tp = window.transportPort;
    if (!tp || typeof tp.receiveTransport !== 'function' || !ensureTransportFanout()) {
      if (!this.hookTimer) this.hookTimer = setInterval(() => this.hookTransport(), 500);
      return;
    }
    this.hooked = true;
    if (this.hookTimer) {
      clearInterval(this.hookTimer);
      this.hookTimer = 0;
    }
    tp.receiveTransport((msg) => {
      try {
        if (!msg) return msg;
        /* the answer to one of our own `get` requests — this is the only path
           that works when the plugin attaches while a song is already playing */
        if (msg.type === 'method.return') {
          const id = msg.requestId != null ? String(msg.requestId) : '';
          if (this.__pullIds && this.__pullIds.has(id)) {
            this.__pullIds.delete(id);
            const r = msg.return;
            if (r && r.type === 'success' && r.result && typeof r.result === 'object') this.onState(r.result);
          }
          return msg;
        }
        if (msg.serviceId !== 'sharedState' || !msg.arguments) return msg;
        const s = msg.arguments[0];
        if (s && typeof s === 'object' && 'mediaDetail' in s) this.onState(s);
      } catch (e) {
        LOG('transport handler error', e);
      }
      return msg;
    });
    LOG('transport hooked');
    /* Nothing pushes a snapshot to a listener that subscribed late, so a plugin
       that attaches mid-song would sit on an empty page until the user happened
       to touch the player. Ask for the current state instead, and keep asking
       for a short while in case the host's service is not up yet. */
    this.pullState();
  }

  /* ask sharedState for the current player snapshot */
  pullState() {
    const tp = window.transportPort;
    if (!tp || typeof tp.sendTransport !== 'function') return;
    /* already holding a snapshot that carries lyrics — nothing to fetch */
    if (this.state && this.state.mediaDetail && this.state.mediaDetail.lyrics && this.state.mediaDetail.lyrics.content) {
      this.__pullTries = 0;
      return;
    }
    const id = 'sa-pull-' + Date.now() + '-' + Math.floor(Math.random() * 1e6);
    const ids = this.__pullIds || (this.__pullIds = new Set());
    ids.add(id);
    /* drop stale ids so a host that never answers cannot grow this forever */
    if (ids.size > 16) ids.delete(ids.values().next().value);
    try {
      tp.sendTransport({
        type: 'method.invoke',
        fromWorkerId: 'rendererLyrics',
        toServiceId: 'sharedState',
        methodName: 'get',
        requestId: id,
        arguments: ['player'],
        callbacks: {},
      });
    } catch (e) {}
    const tries = (this.__pullTries || 0) + 1;
    if (tries > 6) {
      this.__pullTries = 0;
      return;
    }
    this.__pullTries = tries;
    clearTimeout(this.__pullTimer);
    this.__pullTimer = setTimeout(() => this.pullState(), tries < 3 ? 350 : 1200);
  }

  /* Did the lyric payload actually change? The host ships a track's metadata
     first and its lyrics a beat later, so "same track" does not mean "same
     lyrics" — and rebuilding only on a track change left the page holding
     whatever partial payload landed first, which is exactly what you get when
     the plugin is opened on a song that is already playing.
     Compares the strings themselves: identical references short-circuit in the
     engine, and this runs on every transport message, so it must not allocate. */
  lyricChanged(md) {
    const ly = md && md.lyrics;
    const tr = (ly && ly.translations) || null;
    const c = (ly && ly.content) || '';
    const cn = (tr && tr.cn) || '';
    const ro = (tr && (tr.roma || tr.romalrc || tr.roman)) || '';
    if (c === this.__sigC && cn === this.__sigCn && ro === this.__sigRo) return false;
    this.__sigC = c;
    this.__sigCn = cn;
    this.__sigRo = ro;
    return true;
  }

  onState(s) {
    const now = performance.now();
    /* the clock's current reading, taken before this message is folded in */
    const est = this.playing ? this.baseMs + (now - this.baseAt) : this.baseMs;
    this.durationMs = (s.durationSeconds || 0) * 1000;
    const raw = (s.progressSeconds || 0) * 1000;
    const ms = this.durationMs ? Math.min(raw, this.durationMs) : raw;

    const md = s.mediaDetail;
    const pl = (md && md.playable) || {};
    /* The host is not guaranteed to put a stable id on `playable`, and keying
       the whole pipeline off `playable.key` alone meant a payload without one
       never counted as a track at all — the lyric page then stayed on
       "等待播放信息…" forever. Fall back through the same chain the desktop
       lyrics window uses, and treat the very first payload as a track even
       when no id can be found. */
    const key = pl.key || pl.id || (md && md.id) || pl.name || '';
    const trackChanged = key ? key !== this.trackKey : !this.__trackApplied;
    if (key) this.trackKey = key;

    /* progressSeconds is a coarse value that the host re-broadcasts alongside
       every unrelated player-state change (play/pause, volume, queue…), so
       anchoring the clock on each message pins it to the last reported tick and
       the interpolation never advances — the lyrics then trail the audio. Only
       re-anchor when the reported value actually moves, and drop the odd
       out-of-order report that trails the live clock by under half a second. */
    if (trackChanged) this.__reportMs = void 0;
    if (this.__reportMs === void 0 || ms !== this.__reportMs) {
      this.__reportMs = ms;
      if (trackChanged || !(ms < est && est - ms < 500)) {
        this.baseMs = ms;
        this.baseAt = now;
      }
    }

    const wasPlaying = this.playing;
    this.playing = !!s.isPlaying && !s.isLoading;
    if (this.player && this.playing !== wasPlaying) {
      if (this.playing) this.player.resume();
      else this.player.pause();
    }
    if (this.playing !== wasPlaying) {
      this.paintPlayIcon();
      const wrap = this.el && this.el.coverWrap;
      if (wrap) wrap.classList.toggle('sa-playing', this.playing);
    }

    if (typeof s.volume === 'number' && !this.volDragging) {
      this.volume = s.isMuted ? 0 : clamp(s.volume, 0, 1);
      if (this.volume > 0.001) this.volBeforeMute = this.volume;
      this.paintVolume();
    }

    /* store the state before applyTrack runs: it paints the metadata, and doing
       that against the previous state made the first paint of a new track show
       the old artwork until the next message corrected it. */
    this.state = s;

    /* The host ships a track's metadata first and its lyrics a beat later, so
       "same track" does not mean "same lyrics". Rebuilding only on a track
       change left the page holding whatever partial payload landed first —
       which is exactly what you get when the plugin is opened on a song that is
       already playing. */
    const lyricChanged = this.lyricChanged(md);

    if (trackChanged) {
      this.__trackApplied = true;
      this.applyTrack(md, Math.abs(ms - est) > 400);
      /* an explicit prev/next press already animated its own button */
      if (performance.now() - (this.lastTransportAt || 0) > 1200) this.pulseTransport('both');
    } else {
      if (lyricChanged) this.rebuildLyrics();
      if (this.player && Math.abs(ms - est) > 900) this.player.setCurrentTime(ms, true);
    }
    if (this.open) {
      /* applyTrack already repainted the metadata, so only the ordinary
         transport ticks need the extra pass. */
      if (!trackChanged) this.paintMeta();
      this.paintProgress();
    }
  }

  applyTrack(md, seek) {
    const pl = (md && md.playable) || {};
    /* a new track invalidates every in-flight background-palette request: the
       artwork url often does not change (the host ships the metadata first, and
       going back re-uses the same url), so keying the request off the url alone
       let a slow request from the previous track land afterwards and tint the
       background with the wrong cover. */
    this.__trackGen = (this.__trackGen || 0) + 1;
    /* The host ships the new track's metadata before its artwork, so an empty
       url here means "not yet", not "no cover". Blanking the cover on it made
       the swap land as a hard cut a beat later; leave the previous artwork up
       and let applyCover fade the real one in when it arrives. */
    const cover = coverUrl(pl.cover_url);
    if (cover) this.applyCover(cover);
    this.parseLyrics(md);
    LOG('track', pl.name, 'lines', (this.__lines || []).length);
    this.fab();
    this.applyBarCover();
    if (!this.player) return;
    /* Rebuilding the lyric view is the one genuinely expensive step of a track
       change. When the page is closed there is nobody to show it to, so park the
       lines and pay for them on the next open — otherwise every song skipped
       while just listening rebuilds a view that is never seen. */
    if (this.open) {
      this.pushLyricLines(this.__lines || [], seek);
      this.paintMeta();
      this.paintTheme();
    } else {
      this.__linesDirty = true;
    }
  }

  /* parse the current payload's lyrics into __lines. Kept apart from
     applyTrack() so a late-arriving lyric payload can refresh the view without
     re-running the whole track change (cover, palette, generation bump). */
  parseLyrics(md) {
    const lines = toAmllLines(md && md.lyrics, this.settings);
    /* drives the lyric column fold-out; keyed off the lines that actually made
       it into the player, not off the raw payload. */
    this.hasLyric = lines.length > 0;
    this.__lines = lines;
    return lines;
  }

  /* hands parsed lines to the player; kept apart from applyTrack so the DOM cost
     can be deferred to the moment the page is actually visible. */
  pushLyricLines(lines, seek) {
    this.__linesDirty = false;
    this.__pushed = true;
    /* seed with the live interpolated time, not the raw anchor: the anchor can
       be up to a report period stale, and seeding from it makes the freshly
       built view jump backwards for one frame before catching up. */
    const t = this.playing ? this.baseMs + (performance.now() - this.baseAt) : this.baseMs;
    this.player.setLyricLines(lines, t);
    if (seek) this.player.setCurrentTime(t, true);
    /* Building the view is cheap (a few ms); the expensive frame is the first one
       that animates it, where every freshly built line must be styled and painted
       at once. That lands as a single long task and, if it fires mid-slide, is
       exactly what makes the fold-in stutter. Advance the player by one frame and
       flush the resulting layout here instead, while the column is still folded
       away and nothing is watching it. */
    try {
      this.player.update(16);
      if (this.el && this.el.lyric) void this.el.lyric.offsetHeight;
    } catch (e) {}
  }

  rebuildLyrics() {
    if (!this.state) return;
    const md = this.state.mediaDetail;
    this.parseLyrics(md);
    if (!this.player) return;
    if (!this.open) {
      this.__linesDirty = true;
      return;
    }
    /* the lines themselves are already parsed, so go through the same funnel a
       track change uses: it seeds from the live clock and flushes the rebuild's
       layout while nothing is watching the column yet */
    this.pushLyricLines(this.__lines || [], false);
    this.paintMeta();
  }

  /* ---- ui ---- */
  ensureDom() {
    if (this.root) return;
    injectStyle('soda-amll-css', amllCssText + '\n' + OVERLAY_CSS + '\n' + MENU_CSS + '\n' + WIN_CSS);
    const root = document.createElement('div');
    root.id = 'soda-amll-overlay';
    root.innerHTML = `
      <div class="sa-bg"><div class="sa-bg-layer sa-bg-l0"></div><div class="sa-bg-layer sa-bg-l1"></div></div>
      <div class="sa-flow"></div>
      <div class="sa-tint"></div>
      <div class="sa-vignette"></div>
      <div class="sa-stage">
        <div class="sa-left">
          <button class="sa-close" title="关闭歌词页面"><span class="sa-chip"><span class="sa-x">${ICON.close}</span></span></button>
          <div class="sa-cover-wrap">
            <img class="sa-cover" alt="" />
            <img class="sa-cover sa-cover-ghost" alt="" aria-hidden="true" />
          </div>
          <div class="sa-info">
            <div class="sa-meta">
              <div class="sa-meta-text">
                <div class="sa-name"></div>
                <div class="sa-artist"></div>
                <div class="sa-album"></div>
              </div>
              <button class="sa-more" title="更多">${ICON.more}</button>
            </div>
            <div class="sa-progress">
              <div class="sa-progress-inner"><div class="sa-progress-fill"></div></div>
            </div>
            <div class="sa-times"><span class="sa-t-cur">0:00</span><span class="sa-t-dur">-0:00</span></div>
            <div class="sa-controls">
              <button class="sa-cbtn sa-mode sa-shuffle" title="随机播放">${ICON.shuffle}</button>
              <button class="sa-cbtn sa-prev" title="上一首">${ICON.prev}</button>
              <button class="sa-cbtn sa-play" title="播放 / 暂停">${ICON.play}</button>
              <button class="sa-cbtn sa-next" title="下一首">${ICON.next}</button>
              <button class="sa-cbtn sa-mode sa-repeat" title="循环播放">${ICON.repeat}</button>
            </div>
            <div class="sa-volume">
              <button class="sa-vicon sa-vlow" title="静音 / 取消静音">${ICON.volLow}</button>
              <div class="sa-vtrack"><div class="sa-vfill"></div></div>
              <span class="sa-vicon sa-plain" title="音量">${ICON.volHigh}</span>
            </div>
          </div>
          <div class="sa-empty">等待播放信息…</div>
        </div>
        <div class="sa-lyric"></div>
      </div>
      <div class="sa-fps">-- FPS</div>`;
    document.body.appendChild(root);
    this.root = root;
    this.emptyEl = root.querySelector('.sa-empty');
    this.fpsEl = root.querySelector('.sa-fps');
    /* the paint helpers run on every transport tick / animation frame, so their
       nodes are resolved once here instead of re-queried each time. */
    this.el = {
      left: root.querySelector('.sa-left'),
      lyric: root.querySelector('.sa-lyric'),
      bg: root.querySelector('.sa-bg'),
      bgLayers: root.querySelectorAll('.sa-bg-layer'),
      flow: root.querySelector('.sa-flow'),
      tint: root.querySelector('.sa-tint'),
      vignette: root.querySelector('.sa-vignette'),
      cover: root.querySelector('.sa-cover'),
      ghost: root.querySelector('.sa-cover-ghost'),
      coverWrap: root.querySelector('.sa-cover-wrap'),
      name: root.querySelector('.sa-name'),
      artist: root.querySelector('.sa-artist'),
      album: root.querySelector('.sa-album'),
      progressFill: root.querySelector('.sa-progress-fill'),
      tCur: root.querySelector('.sa-t-cur'),
      tDur: root.querySelector('.sa-t-dur'),
      play: root.querySelector('.sa-play'),
      vfill: root.querySelector('.sa-vfill'),
      vlow: root.querySelector('.sa-vlow'),
    };
    /* the overlay DOM is built once per session, but __coverUrl may already hold
       this track's url from the applyTrack() that ran while the page was closed
       and this.el was still null. applyCover() short-circuits on that cache, so
       the freshly created <img> would never get a src (blank artwork until the
       next track change). Drop the cache so the applyTrack() at the end of this
       method paints it for real. */
    this.__coverUrl = '';

    this.player = new LyricPlayer();
    root.querySelector('.sa-lyric').appendChild(this.player.getElement());
    this.player.setAlignAnchor(LayoutAlignAnchor.Center);
    this.player.setEnableBlur(this.settings.lyricBlur);
    this.player.setEnableScale(this.settings.lyricScale);
    this.player.setWordFadeWidth(this.settings.wordFade);
    this.player.setHidePassedLines(this.settings.hidePassed);
    this.bindLyricEvents(this.player);
    this.applyFontScale();

    this.bindClose();
    this.bindControls();
    this.bindProgress();
    this.bindContextMenu();
    this.bindMore();
    if (this.state && this.state.mediaDetail) this.applyTrack(this.state.mediaDetail, true);
  }

  bindMore() {
    this.root.querySelector('.sa-more').addEventListener('click', (e) => {
      e.stopPropagation();
      const r = e.currentTarget.getBoundingClientRect();
      this.openMenu(r.right - 210, r.bottom + 6);
    });
  }

  /* ---- close button (bar -> square -> spring) ---- */
  bindClose() {
    const btn = this.root.querySelector('.sa-close');
    if (!btn) return;
    const FOLLOW = 0.24; /* how much of the pointer delta the chip actually takes */
    const LIMIT = 52; /* past this distance it lets go and snaps home */
    let origin = null;
    let expanded = false;
    let released = false;

    const collapse = () => {
      expanded = false;
      btn.classList.remove('sa-expand');
      btn.style.transform = '';
    };

    const onMove = (e) => {
      if (!expanded || !origin) return;
      const dx = e.clientX - origin.x;
      const dy = e.clientY - origin.y;
      if (Math.hypot(dx, dy) > LIMIT) {
        released = true;
        collapse();
        return;
      }
      btn.style.transform = `translate(${(dx * FOLLOW).toFixed(1)}px,${(dy * FOLLOW).toFixed(1)}px)`;
    };

    const reset = () => {
      released = false;
      origin = null;
      collapse();
    };
    this.__resetClose = reset;

    btn.addEventListener('pointerenter', (e) => {
      if (released) return;
      const r = btn.getBoundingClientRect();
      origin = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      expanded = true;
      btn.classList.add('sa-expand');
      onMove(e);
    });
    btn.addEventListener('pointermove', onMove);
    btn.addEventListener('pointerleave', reset);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.hide();
    });
  }

  /* AMLL re-dispatches a native `click` as `line-click` on the player instance
     (an EventTarget), not on its DOM element. It has no equivalent for
     right-click, so the line menu is driven from the DOM below. */
  bindLyricEvents(target) {
    target.addEventListener('line-click', (e) => {
      if (!this.settings.lyricClickSeek) return;
      const t = this.lineStartTime(e);
      if (t != null) this.seekTo(t);
    });

    const host = this.root.querySelector('.sa-lyric');
    host.addEventListener('contextmenu', (e) => {
      let wrap = e.target;
      while (wrap && wrap !== host && !/linewrapper/i.test(String(wrap.className || ''))) {
        wrap = wrap.parentElement;
      }
      if (!wrap || wrap === host) return;
      e.preventDefault();
      e.stopPropagation();
      const info = this.lineInfoFromEl(wrap);
      this.openLineMenu(e.clientX, e.clientY, info.text, info.sub);
    });
  }

  lineInfoFromEl(wrap) {
    const read = (lineObj) => {
      try {
        const line = lineObj && lineObj.getLine && lineObj.getLine();
        if (!line) return '';
        return (line.words || []).map((w) => w.word).join('');
      } catch (err) {
        return '';
      }
    };
    try {
      const group = this.player.lyricGroupElementMap.get(wrap);
      if (group) return { text: read(group.mainLine), sub: read(group.bgLine) };
    } catch (err) {}
    return { text: (wrap.textContent || '').trim(), sub: '' };
  }

  lineStartTime(e) {
    try {
      const line = e.line && e.line.getLine ? e.line.getLine() : null;
      if (line && typeof line.startTime === 'number') return line.startTime;
      const lines = this.player.dataManager.getProcessedLines();
      const idx = e.lineIndex;
      if (lines && idx >= 0 && lines[idx] && typeof lines[idx].startTime === 'number') return lines[idx].startTime;
    } catch (err) {}
    return null;
  }

  /* the host only seeks through its own slider, so drive that with the same
     synthetic pointer sequence a real drag would produce. */
  seekTo(ms) {
    if (!this.durationMs) return;
    const ratio = clamp(ms / this.durationMs, 0, 1);
    const sl = document.querySelector('.bottom-player .progress .slider') || document.querySelector('.bottom-player .slider');
    this.baseMs = clamp(ms, 0, this.durationMs);
    this.baseAt = performance.now();
    if (this.player) this.player.setCurrentTime(this.baseMs, true);
    this.paintProgress();
    if (!sl) return;
    const r = sl.getBoundingClientRect();
    if (!r.width) return;
    const x = r.left + r.width * ratio;
    const y = r.top + r.height / 2;
    const mk = (type, Ctor, extra) =>
      new Ctor(type, Object.assign({ bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 1 }, extra));
    sl.dispatchEvent(mk('pointerover', PointerEvent));
    sl.dispatchEvent(mk('pointerenter', PointerEvent));
    sl.dispatchEvent(mk('pointerdown', PointerEvent));
    sl.dispatchEvent(mk('mousedown', MouseEvent));
    window.dispatchEvent(mk('pointermove', PointerEvent));
    document.dispatchEvent(mk('pointermove', PointerEvent));
    window.dispatchEvent(mk('pointerup', PointerEvent, { buttons: 0 }));
    document.dispatchEvent(mk('mouseup', MouseEvent, { buttons: 0 }));
  }

  /* ---- progress bar ---- */
  bindProgress() {
    const bar = this.root.querySelector('.sa-progress');
    const ratioAt = (e) => {
      const r = bar.getBoundingClientRect();
      if (!r.width) return null;
      return clamp((e.clientX - r.left) / r.width, 0, 1);
    };
    const preview = (ratio) => {
      if (ratio == null) return;
      this.baseMs = ratio * this.durationMs;
      this.baseAt = performance.now();
      if (this.player) this.player.setCurrentTime(this.baseMs, true);
      this.paintProgress();
    };
    bar.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.seekDragging = true;
      bar.classList.add('sa-active');
      try {
        bar.setPointerCapture(e.pointerId);
      } catch (err) {}
      preview(ratioAt(e));
    });
    bar.addEventListener('pointermove', (e) => {
      if (this.seekDragging) preview(ratioAt(e));
    });
    const end = (e) => {
      if (!this.seekDragging) return;
      this.seekDragging = false;
      bar.classList.remove('sa-active');
      const r = ratioAt(e);
      if (r != null && this.durationMs) this.seekTo(r * this.durationMs);
    };
    bar.addEventListener('pointerup', end);
    bar.addEventListener('pointercancel', () => {
      this.seekDragging = false;
      bar.classList.remove('sa-active');
    });
  }

  /* ---- transport / volume ---- */
  bindControls() {
    const q = (s) => this.root.querySelector(s);
    q('.sa-prev').addEventListener('click', () => this.hostTransport('prev'));
    q('.sa-play').addEventListener('click', () => this.hostTransport('playpause'));
    q('.sa-next').addEventListener('click', () => this.hostTransport('next'));
    q('.sa-shuffle').addEventListener('click', () => this.toggleShuffle());
    q('.sa-repeat').addEventListener('click', () => this.toggleRepeat());
    q('.sa-vlow').addEventListener('click', () => this.toggleMute());
    this.bindVolumeTrack();
    this.paintPlayIcon();
    this.paintVolume();
    this.refreshPlayOrder();
  }

  hostCenterButtons() {
    const c = document.querySelector('.bottom-player .controls.center');
    if (!c) return null;
    const b = [...c.querySelectorAll(':scope > .button')];
    return b.length >= 3 ? b : null;
  }

  hostClick(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const o = { bubbles: true, cancelable: true, composed: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    el.dispatchEvent(new PointerEvent('pointerdown', Object.assign({}, o, { button: 0, buttons: 1 })));
    el.dispatchEvent(new MouseEvent('mousedown', Object.assign({}, o, { button: 0, buttons: 1 })));
    el.dispatchEvent(new PointerEvent('pointerup', Object.assign({}, o, { button: 0, buttons: 0 })));
    el.dispatchEvent(new MouseEvent('mouseup', Object.assign({}, o, { button: 0, buttons: 0 })));
    el.dispatchEvent(new MouseEvent('click', Object.assign({}, o, { button: 0, buttons: 0 })));
    return true;
  }

  hostTransport(action) {
    const b = this.hostCenterButtons();
    if (!b) return;
    const idx = { prev: 0, playpause: 1, next: 2 }[action];
    if (idx == null) return;
    if (action === 'prev' || action === 'next') {
      this.lastTransportAt = performance.now();
      this.pulseTransport(action);
    }
    this.hostClick(b[idx]);
    this.paintPlayIcon();
  }

  /* replay the push animation on the transport buttons */
  pulseTransport(dir) {
    if (!this.root || !this.settings.btnAnim) return;
    const pick = { prev: ['.sa-prev', 'sa-push-l'], next: ['.sa-next', 'sa-push-r'] };
    const jobs = dir === 'both' ? [pick.prev, pick.next] : [pick[dir]];
    for (const [sel, cls] of jobs) {
      if (!cls) continue;
      const el = this.root.querySelector(sel);
      if (!el) continue;
      el.classList.remove('sa-push-l', 'sa-push-r', 'sa-push-c');
      void el.offsetWidth;
      el.classList.add(cls);
    }
  }

  hostActionButton(match) {
    const bp = document.querySelector('.bottom-player');
    if (!bp) return null;
    const list = [...bp.querySelectorAll('.controls.actions > .button')];
    for (const b of list) {
      const p = b.querySelector('svg path');
      const d = p && p.getAttribute('d');
      if (d && d.indexOf(match) === 0) return b;
    }
    return null;
  }

  hostLikeButton() {
    const bp = document.querySelector('.bottom-player');
    if (!bp) return null;
    const list = [...bp.querySelectorAll('.controls.actions-left > .button')];
    return list[2] || null;
  }

  /* the volume popover only mounts while the speaker button is hovered */
  hoverHostVolume(el) {
    const r = el.getBoundingClientRect();
    const o = { bubbles: true, cancelable: true, composed: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    for (const t of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'mousemove', 'pointermove']) {
      el.dispatchEvent(new (t.indexOf('pointer') === 0 ? PointerEvent : MouseEvent)(t, o));
    }
  }

  hostVolumeSlider() {
    const box = document.querySelector('.volume-box-wrapper');
    return box && box.querySelector('.slider');
  }

  /* the host volume slider is vertical and reversed: 0 sits at the bottom */
  applyHostVolume(v) {
    const btn = this.hostActionButton('M22.2 3.6') || this.hostVolumeButton();
    if (!btn) return;
    const target = clamp(v, 0, 1);
    let tries = 0;
    const attempt = () => {
      this.hoverHostVolume(btn);
      const slider = this.hostVolumeSlider();
      if (!slider) {
        if (++tries < 6) setTimeout(attempt, 55);
        return;
      }
      const track = slider.querySelector('.slider-track') || slider;
      const r = track.getBoundingClientRect();
      if (!r.height) return;
      const o = { bubbles: true, cancelable: true, composed: true, clientX: r.left + r.width / 2, clientY: r.bottom - target * r.height, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 1 };
      slider.dispatchEvent(new PointerEvent('pointerdown', o));
      document.dispatchEvent(new PointerEvent('pointermove', o));
      slider.dispatchEvent(new PointerEvent('pointerup', Object.assign({}, o, { buttons: 0 })));
    };
    attempt();
  }

  hostVolumeButton() {
    const bp = document.querySelector('.bottom-player');
    if (!bp) return null;
    const list = [...bp.querySelectorAll('.controls.actions > .button')];
    if (!list.length) return null;
    for (const b of list) {
      const p = b.querySelector('svg path');
      const d = p && p.getAttribute('d');
      if (d && d.indexOf('M22.2 3.6') === 0) return b;
    }
    return list[list.length - 2] || null;
  }

  bindVolumeTrack() {
    const track = this.root.querySelector('.sa-vtrack');
    const valueAt = (e) => {
      const r = track.getBoundingClientRect();
      if (!r.width) return null;
      return clamp((e.clientX - r.left) / r.width, 0, 1);
    };
    track.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.volDragging = true;
      track.classList.add('sa-active');
      try {
        track.setPointerCapture(e.pointerId);
      } catch (err) {}
      const v = valueAt(e);
      if (v != null) this.setVolume(v);
    });
    track.addEventListener('pointermove', (e) => {
      if (!this.volDragging) return;
      const v = valueAt(e);
      if (v != null) this.setVolume(v);
    });
    const end = () => {
      this.volDragging = false;
      track.classList.remove('sa-active');
    };
    track.addEventListener('pointerup', end);
    track.addEventListener('pointercancel', end);
  }

  setVolume(v) {
    this.volume = clamp(v, 0, 1);
    if (this.volume > 0.001) this.volBeforeMute = this.volume;
    this.paintVolume();
    this.applyHostVolume(this.volume);
  }

  toggleMute() {
    if (this.volume == null) this.volume = 0.5;
    this.setVolume(this.volume > 0.001 ? 0 : this.volBeforeMute || 0.5);
  }

  paintVolume() {
    const el = this.el;
    if (!el) return;
    const v = this.volume == null ? 0.3 : this.volume;
    const pct = `${Math.round(v * 100)}%`;
    if (pct !== this.__volPct) {
      this.__volPct = pct;
      el.vfill.style.width = pct;
    }
    /* the icon swap parses an SVG, so only do it when mute actually flips */
    const muted = v <= 0.001;
    if (muted !== this.__volMuted) {
      this.__volMuted = muted;
      el.vlow.innerHTML = muted ? ICON.volOff : ICON.volLow;
    }
  }

  paintPlayIcon() {
    const el = this.el;
    if (!el || !el.play) return;
    if (this.__playIcon === this.playing) return;
    this.__playIcon = this.playing;
    el.play.innerHTML = this.playing ? ICON.pause : ICON.play;
  }

  /* runs on every animation frame: resolve nothing, and only touch the DOM when
     a value actually changed — the countdown labels only move once a second. */
  paintProgress() {
    const el = this.el;
    if (!el || !el.progressFill) return;
    const now = performance.now();
    const t = this.playing ? this.baseMs + (now - this.baseAt) : this.baseMs;
    const ms = this.durationMs ? clamp(t, 0, this.durationMs) : t;
    const ratio = this.durationMs ? ms / this.durationMs : 0;
    /* scaleX rather than width: the fill moves every frame, and a width change
       sends the progress row through layout each time while a transform stays on
       the compositor. The fill is a flat colour, so the stretch is invisible. */
    const pct = ratio.toFixed(4);
    if (pct !== this.__pct) {
      this.__pct = pct;
      el.progressFill.style.transform = `scaleX(${pct})`;
    }
    /* Both labels only ever change when the second they display rolls over, so
       the remaining ~59 frames only need the cheap integer compare. Each label
       keeps its own boundary: the countdown flips at (duration - n)s, which is a
       different instant from the elapsed label when the duration is not a whole
       number of seconds. */
    const sec = Math.floor(ms / 1000);
    if (sec !== this.__sec) {
      this.__sec = sec;
      el.tCur.textContent = fmtTime(sec);
    }
    const rem = this.durationMs ? Math.floor((this.durationMs - ms) / 1000) : 0;
    if (rem !== this.__rem) {
      this.__rem = rem;
      el.tDur.textContent = this.durationMs ? `-${fmtTime(rem)}` : '-0:00';
    }
  }

  /* Single funnel for artwork changes. The display <img>, the blurred layers
     and the fluid background each keep their own copy of the cover, and they
     used to be updated from different call sites: the background ones only ran
     on a track change, while the artwork itself can arrive a message later. The
     result was a background that stayed one track behind — including turning
     into the *previous* cover's colours when you went back. Everything now
     reads this.cover through here so they cannot drift apart. */
  applyCover(url) {
    url = url || '';
    if (url !== this.__coverUrl) {
      this.__coverUrl = url;
      this.cover = url;
      this.setCover(url);
      this.setBg(url);
      this.applyBarCover();
    }
    /* The palette belongs to the track, not to the url, so the refresh has to
       run even when the artwork url did not change — that is exactly the case
       where a request left over from the track in between would otherwise stay
       in charge (see setFlowAlbum). It is a cheap early-out once the current
       track's artwork is already applied. */
    if (this.flowActive) this.setFlowAlbum(this.cover);
  }

  /* crossfade the artwork: the new cover fades in on a ghost layer sitting on
     top of the committed one, which is swapped in once the fade is done.
     Every call claims a token so a slow preload from a track the user already
     skipped past can never paint over the current one. */
  setCover(url) {
    const el = this.el;
    if (!el) return;
    const img = el.cover;
    const ghost = el.ghost;
    if (!img || !ghost) return;
    url = url || '';
    const current = img.getAttribute('src') || '';
    if (url === current || url === (ghost.getAttribute('src') || '')) return;
    const token = (this.__coverToken = (this.__coverToken || 0) + 1);
    const live = () => token === this.__coverToken;
    const commit = () => {
      if (!live()) return;
      /* an empty url means "artwork not known yet", so keep the current image
         instead of pointing src at nothing (which blanks it and turns the
         eventual swap into a hard cut). */
      if (url) img.src = url;
      ghost.style.transition = 'none';
      ghost.style.opacity = '0';
    };
    if (!this.settings.mediaAnim || !current || !url) {
      clearTimeout(this.__coverTimer);
      commit();
      return;
    }
    const start = () => {
      if (!live()) return;
      ghost.src = url;
      ghost.style.transition = 'none';
      ghost.style.opacity = '0';
      void ghost.offsetWidth;
      ghost.style.transition = 'opacity .3s cubic-bezier(.4,0,.2,1)';
      ghost.style.opacity = '1';
      clearTimeout(this.__coverTimer);
      this.__coverTimer = setTimeout(commit, 320);
    };
    /* Crossfade as soon as the artwork is decodable, so the fade never reveals an
       empty layer. The only wait is the image's own load time — there is no fixed
       delay stacked on top of it, which is what used to make the cover feel late,
       and no early hard swap, which is what made it feel abrupt. */
    let settled = false;
    const finish = (ready) => {
      if (settled || !live()) return;
      settled = true;
      clearTimeout(cap);
      if (ready) start();
      else commit();
    };
    /* Safety valve only, and deliberately generous: committing early turns a
       merely *slow* cover (a CDN fetch can easily outrun a short timeout) into
       the hard cut this whole path exists to avoid. Only a request that has not
       produced a decodable frame after 2.5s is treated as hung. */
    const cap = setTimeout(() => finish(false), 2500);
    const probe = new Image();
    probe.onload = () => finish(true);
    probe.onerror = () => finish(false);
    probe.src = url;
  }

  setBg(url) {
    const layers = this.el && this.el.bgLayers;
    if (!layers || layers.length < 2) return;
    const cur = this.bgLayer || 0;
    const u = url || '';
    /* an empty url means the artwork is not known yet; keep the layer that is
       already up rather than wiping it to `none`. */
    if (!u || (layers[cur].dataset.url || '') === u) return;
    /* claim a token so a slow preload from a track the user already skipped
       past cannot flip the layers back to the wrong artwork */
    const token = (this.__bgToken = (this.__bgToken || 0) + 1);
    const apply = () => {
      if (token !== this.__bgToken) return;
      const from = this.bgLayer || 0;
      const to = 1 - from;
      layers[to].style.backgroundImage = u ? `url("${u}")` : 'none';
      layers[to].dataset.url = u;
      layers[to].classList.add('sa-on');
      layers[from].classList.remove('sa-on');
      this.bgLayer = to;
    };
    if (!this.settings.mediaAnim || !layers[cur].dataset.url) {
      apply();
      return;
    }
    preload(u).then(apply);
  }

  /* runs on every transport message, so every write is guarded by a change
     check — assigning textContent/style unconditionally would invalidate style
     and layout several times a second for no visual difference. */
  paintMeta() {
    const el = this.el;
    if (!el) return;
    const md = (this.state && this.state.mediaDetail) || {};
    const pl = md.playable || {};
    /* the app often pushes the track meta before the artwork url arrives, so
       the cover is re-derived here instead of only on track change. */
    if (pl.cover_url !== this.__coverSrc) {
      this.__coverSrc = pl.cover_url;
      this.__coverText = coverUrl(pl.cover_url);
    }
    const cover = this.__coverText;
    if (cover) this.applyCover(cover);

    const name = pl.name || '';
    if (name !== this.__name) {
      this.__name = name;
      el.name.textContent = name;
    }
    /* artists is an array, so the join allocates a fresh string every call; the
       payload object is stable between real changes, hence the identity cache */
    if (pl.artists !== this.__artistsSrc) {
      this.__artistsSrc = pl.artists;
      this.__artistsText = (pl.artists || []).map((a) => a.name).join(' / ');
    }
    const artist = this.__artistsText;
    if (artist !== this.__artist) {
      this.__artist = artist;
      el.artist.textContent = artist;
    }
    const album = this.settings.showAlbum ? (pl.album && pl.album.name) || '' : '';
    if (album !== this.__album) {
      this.__album = album;
      el.album.textContent = album;
    }
    const albumShown = !!(this.settings.showAlbum && pl.album);
    if (albumShown !== this.__albumShown) {
      this.__albumShown = albumShown;
      el.album.style.display = albumShown ? '' : 'none';
    }
    const emptyShown = !name;
    if (emptyShown !== this.__emptyShown) {
      this.__emptyShown = emptyShown;
      this.emptyEl.style.display = emptyShown ? 'block' : 'none';
    }
    const nolyric = !this.hasLyric;
    if (nolyric !== this.__nolyric) {
      this.__nolyric = nolyric;
      const root = this.root;
      const token = (this.__foldToken = (this.__foldToken || 0) + 1);
      if (nolyric) {
        root.classList.add('sa-nolyric');
      } else {
        /* Folding the lyric column back in is the expensive direction: the
           player has just rebuilt every line's DOM, and if the slide starts on
           the same frame the rebuild's first layout/paint competes with the
           transform (the fold-out direction has nothing new to paint, which is
           why it stayed smooth). Flush the rebuild's layout now, then start the
           slide a frame later so the animation gets the main thread to itself. */
        void root.offsetHeight;
        requestAnimationFrame(() => {
          if (token !== this.__foldToken) return;
          root.classList.remove('sa-nolyric');
        });
      }
    }
  }

  paintTheme() {
    const el = this.el;
    if (!this.root || !el) return;
    const s = this.settings;
    const bg = el.bg;
    if (!bg) return;
    const flowHost = el.flow;

    let mode = s.bgEnabled ? s.bgType : 'solid';
    if (mode === 'flow' && !this.ensureFlowBg()) mode = 'blur'; /* WebGL unavailable */

    this.flowActive = mode === 'flow';
    if (this.flowActive) {
      if (flowHost) flowHost.classList.add('sa-on');
      this.applyFlowSettings();
      this.setFlowAlbum(this.cover);
      if (this.open) this.flowBg.resume();
    } else {
      if (flowHost) flowHost.classList.remove('sa-on');
      if (this.flowBg) this.flowBg.pause();
    }
    bg.classList.toggle('sa-mode-flow', mode === 'flow');
    bg.classList.toggle('sa-mode-blur', mode === 'blur');
    bg.classList.toggle('sa-solid', mode === 'solid');
    this.setBg(this.cover);
  }

  /* ---- fluid background (AMLL IsolationRenderer) ----
     Isolation is the WebGL port of Cirrus' IsolationEffect: four palette
     colours blended by a noise-driven gradient. The older MeshGradientRenderer
     lays a Bezier patch mesh over the artwork, whose patch seams show up as a
     stray bright S-shaped band, so it is only kept as a fallback. */
  ensureFlowBg() {
    if (this.flowBg) return this.flowBg;
    if (this.flowBgFailed || !this.root) return null;
    const host = this.root.querySelector('.sa-flow');
    if (!host) return null;
    try {
      let render = null;
      if (IsolationRenderer.isSupported()) {
        render = BackgroundRender.new(IsolationRenderer);
        try {
          render.getRenderer().setOptions({
            lightWave: false,
            dithering: !this.settings.bgPerf,
          });
        } catch (e) {}
      } else if (MeshGradientRenderer.isSupported()) {
        render = BackgroundRender.new(MeshGradientRenderer);
      }
      if (!render) throw new Error('WebGL unavailable');
      const el = render.getElement();
      /* AMLL parks its canvas at z-index -1 with strict containment; the layout
         here owns the stacking order instead, so hand it back to CSS. */
      el.style.zIndex = '';
      el.style.contain = '';
      el.style.pointerEvents = '';
      host.appendChild(el);
      this.flowBg = render;
      this.__flowOpts = null; /* fresh renderer: force the next push through */
      if (!this.open) render.pause();
      LOG('flow background ready');
    } catch (e) {
      this.flowBgFailed = true;
      LOG('flow background unavailable', e && e.message);
    }
    return this.flowBg || null;
  }

  /* ---- adaptive quality ----
     The overlay has two things worth trading for frame rate without changing
     anything structural: the fluid background (a full-screen fragment shader on
     its own render loop) and the lyric player's per-line blur/scale masks.
     Frames are counted in tick() and judged once a second; the ladder steps down
     when the budget is missed twice in a row and climbs back only after a long,
     comfortable stretch — with a latch between steps and a dead band in the
     middle, so it cannot oscillate. */
  aqFactors() {
    const lv = this.settings.adaptiveQuality ? this.__aqLevel || 0 : 0;
    if (lv >= 3) return { level: 3, fps: 0.35, scale: 0.6, dither: false, lyricLite: true };
    if (lv === 2) return { level: 2, fps: 0.35, scale: 0.6, dither: false, lyricLite: false };
    if (lv === 1) return { level: 1, fps: 0.6, scale: 0.8, dither: false, lyricLite: false };
    return { level: 0, fps: 1, scale: 1, dither: true, lyricLite: false };
  }

  /* judges the frame window that just closed; only ever called while the page is
     visible, so a throttled background window can never look like a slow GPU */
  sampleFrameRate(now) {
    const at = this.__aqAt || 0;
    if (!at) return;
    const dt = now - at;
    if (dt < 1000) return;
    const frames = this.__aqFrames || 0;
    this.__aqFrames = 0;
    this.__aqAt = now;
    /* a window much longer than a second means the loop was not running at all
       (window hidden, machine asleep) — throw that sample away */
    if (dt > 1500) return;
    if (!this.settings.adaptiveQuality) return;
    const fps = (frames * 1000) / dt;
    /* steps are latched, so even a pathological stretch costs at most one change
       per ten seconds and the picture never flickers between two presets */
    if (now - (this.__aqStepAt || 0) < 10000) return;
    const lv = this.__aqLevel || 0;
    if (fps < 45) {
      this.__aqGood = 0;
      this.__aqBad = (this.__aqBad || 0) + 1;
      if (this.__aqBad >= 2 && lv < 3) this.setAqLevel(lv + 1);
    } else if (fps > 57) {
      this.__aqBad = 0;
      this.__aqGood = (this.__aqGood || 0) + 1;
      if (this.__aqGood >= 8 && lv > 0) this.setAqLevel(lv - 1);
    } else {
      /* the dead band clears both streaks without counting as evidence either way */
      this.__aqBad = 0;
      this.__aqGood = 0;
    }
  }

  setAqLevel(lv) {
    if ((this.__aqLevel || 0) === lv) return;
    this.__aqLevel = lv;
    this.__aqStepAt = performance.now();
    this.__aqBad = 0;
    this.__aqGood = 0;
    LOG('adaptive quality -> level', lv);
    this.applyFlowSettings();
    /* the deepest stage also rides on the lyric-effect switches, which live in
       applySettings()'s player-option diff; that diff is guarded field by field,
       so re-running it costs nothing when only the level moved */
    this.applySettings();
    this.toast(lv ? `已自动降低特效（档位 ${lv} / 3）` : '已恢复完整特效');
  }

  applyFlowSettings() {
    const render = this.flowBg;
    if (!render) return;
    const s = this.settings;
    const perf = !!s.bgPerf;
    const scale = clamp(Number(s.bgRenderScale) || 0.5, 0.2, 1);
    const fps = clamp(Math.round(Number(s.bgFps)) || 0, 0, 60);
    /* performance mode caps both the raster resolution and the frame rate and
       drops the shader's dither pass: the cheapest way to help an integrated
       GPU keep a steady picture. Adaptive quality rides on top of whatever the
       user picked — it multiplies those numbers rather than replacing them, never
       un-freezes an explicit "静态" choice (fps 0) and never lifts the preset's
       ceilings. */
    const aq = this.aqFactors();
    const effScale = clamp((perf ? Math.min(scale, 0.35) : scale) * aq.scale, 0.2, 1);
    const speed = clamp(Number(s.bgFlowSpeed) || 1, 0.1, 4);
    /* fps 0 means "hold still": the renderer's rAF loop only exits on its own
       once static mode is on, so drive it from there instead of a 0 interval. */
    const base = fps > 0 ? fps : 30;
    const effFps = Math.max(8, Math.round((perf ? Math.min(base, 24) : base) * aq.fps));
    const staticMode = fps <= 0;
    const dithering = !perf && aq.dither;
    /* setRenderScale reallocates the render target, so applySettings (which runs
       on every slider tick) must not push these again unless they really moved. */
    const cur = this.__flowOpts || (this.__flowOpts = {});
    if (cur.scale !== effScale) { cur.scale = effScale; render.setRenderScale(effScale); }
    if (cur.speed !== speed) { cur.speed = speed; render.setFlowSpeed(speed); }
    if (cur.fps !== effFps) { cur.fps = effFps; render.setFPS(effFps); }
    if (cur.staticMode !== staticMode) { cur.staticMode = staticMode; render.setStaticMode(staticMode); }
    if (cur.dithering !== dithering) {
      cur.dithering = dithering;
      try {
        const inner = render.getRenderer();
        if (inner && typeof inner.setOptions === 'function') {
          inner.setOptions({ lightWave: false, dithering });
        }
      } catch (e) {}
    }
  }

  /* The renderer wants a CORS-clean image for its WebGL texture, so the cover is
     re-fetched with crossOrigin rather than reusing the display <img>.
     The palette belongs to the *track*, not merely to the artwork url, and two
     things used to go wrong because of it:
       - a url that failed to load once was blacklisted for the whole session, so
         that track kept showing the previous track's palette — and coming back to
         it kept showing the one you had just left;
       - a slow request started for a track you had already skipped past stayed
         "wanted" (the artwork url does not change on the way back), so it tinted
         the background with the wrong cover when it finally landed.
     Every track change bumps `__trackGen`: a request only lands while it still
     belongs to the current generation, and a failure is remembered per
     generation so the next visit — or a short delayed retry — tries again. */
  setFlowAlbum(url) {
    const render = this.flowBg;
    if (!render) return;
    const u = url || '';
    const gen = this.__trackGen || 0;
    /* an empty url means the artwork is not known yet, not "no cover" — keeping
       the current texture beats flashing back to a colourless background. */
    if (!u) {
      this.flowAlbumWant = '';
      this.flowAlbumGen = gen;
      return;
    }
    if (this.flowAlbumApplied === u && this.flowAlbumGen === gen) return;
    if (this.flowAlbumWant === u && this.flowAlbumGen === gen) return;
    if (this.flowAlbumBadUrl === u && this.flowAlbumBadGen === gen) return;
    this.flowAlbumWant = u;
    this.flowAlbumGen = gen;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (this.flowBg !== render || this.flowAlbumWant !== u || this.flowAlbumGen !== gen) return;
      this.flowAlbumApplied = u;
      this.flowAlbumErrors = 0;
      this.flowAlbumRetries = 0;
      render.setAlbum(img);
    };
    img.onerror = () => {
      if (this.flowBg !== render || this.flowAlbumWant !== u || this.flowAlbumGen !== gen) return;
      this.flowAlbumWant = '';
      this.flowAlbumBadUrl = u;
      this.flowAlbumBadGen = gen;
      /* one unreadable cover must not cost the user the whole fluid background:
         keep the palette that is up and retry shortly — a burst of skipped
         tracks can starve a crossOrigin fetch even though the artwork itself is
         perfectly fine. */
      if (this.flowAlbumApplied) {
        LOG('flow background: cover not readable, keeping previous palette', u);
        this.retryFlowAlbum(u, gen);
        return;
      }
      this.flowAlbumErrors = (this.flowAlbumErrors || 0) + 1;
      LOG('flow background: cover not readable, attempt', this.flowAlbumErrors);
      if (this.flowAlbumErrors < 3) {
        this.retryFlowAlbum(u, gen);
        return;
      }
      /* only when nothing has ever loaded does the CDN look
         cross-origin-hostile, and then the blurred artwork is the fallback. */
      this.flowBgFailed = true;
      this.flowBg = null;
      this.flowAlbumBadUrl = '';
      this.flowAlbumBadGen = -1;
      try {
        render.dispose();
      } catch (e) {}
      this.paintTheme();
    };
    img.src = u;
  }

  /* a single delayed retry for a cover that failed while its track was current,
     so a transient hiccup heals itself instead of leaving the previous track's
     palette up until the user happens to switch away and back. */
  retryFlowAlbum(url, gen) {
    if (this.flowAlbumRetryGen !== gen) {
      this.flowAlbumRetryGen = gen;
      this.flowAlbumRetries = 0;
    }
    if (this.flowAlbumRetries >= 2) return;
    this.flowAlbumRetries += 1;
    clearTimeout(this.flowAlbumRetryTimer);
    this.flowAlbumRetryTimer = setTimeout(() => {
      if ((this.__trackGen || 0) !== gen || !this.flowActive) return;
      if (this.flowAlbumApplied === url) return;
      this.flowAlbumBadUrl = '';
      this.flowAlbumBadGen = -1;
      this.setFlowAlbum(url);
    }, 1500);
  }

  tick() {
    if (!this.open) return;
    const now = performance.now();
    if (!this.lastTick) this.lastTick = now;
    const delta = Math.min(now - this.lastTick, 100);
    this.lastTick = now;
    /* adaptive-quality probe: two integer increments per frame, judged once a
       second. Skipped while the page is hidden, where a throttled rAF would
       otherwise look exactly like a machine that cannot keep up. */
    if (!document.hidden) {
      this.__aqFrames = (this.__aqFrames || 0) + 1;
      if (!this.__aqAt) this.__aqAt = now;
      this.sampleFrameRate(now);
    }
    if (this.player) {
      let t = this.playing ? this.baseMs + (now - this.baseAt) : this.baseMs;
      if (this.durationMs) t = Math.min(t, this.durationMs);
      this.player.setCurrentTime(t);
      /* the player walks every lyric group on every frame; while the column is
         folded away there is nothing on screen to animate, so skip the pass. */
      if (this.hasLyric && !this.__nolyric) this.player.update(delta);
    }
    if (this.settings.showFps && this.fpsEl) {
      this.__fpsFrames = (this.__fpsFrames || 0) + 1;
      if (!this.__fpsAt) this.__fpsAt = now;
      if (now - this.__fpsAt >= 500) {
        const fps = (this.__fpsFrames * 1000) / (now - this.__fpsAt);
        this.fpsEl.textContent = `${fps.toFixed(0)} FPS`;
        this.__fpsFrames = 0;
        this.__fpsAt = now;
      }
    }
    this.paintProgress();
    this.raf = requestAnimationFrame(this.__tickFn);
  }

  show() {
    this.ensureDom();
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
      this.hideTimer = 0;
    }
    this.root.style.display = '';
    this.visible = true;
    this.open = true;
    /* Opening the page on a song that is already playing is exactly the case
       the passive feed cannot cover: the host has no reason to re-broadcast for
       a listener that just showed up. Ask for a snapshot, and let the answer
       (or the next ordinary tick) fill the page in. */
    this.pullState();
    /* the root only exists from here on, so settings-driven classes land now */
    this.applySettings();
    /* opening the page should not animate the lyric column into place, so snap
       the fold state to the current track before the sheet slides up */
    this.__nolyric = !this.hasLyric;
    this.__foldToken = (this.__foldToken || 0) + 1;
    this.root.classList.toggle('sa-nolyric', this.__nolyric);
    this.root.classList.remove('sa-open');
    void this.root.offsetWidth;
    this.root.classList.add('sa-open');
    this.paintMeta();
    this.paintTheme();
    this.paintPlayIcon();
    this.paintVolume();
    this.paintProgress();
    this.refreshPlayOrder();
    if (this.player) {
      /* a track that changed while the page was closed parked its lines instead
         of building a view nobody could see; build it now, before the sheet
         finishes sliding up, so the first visible frame is already correct. */
      if (this.__linesDirty || !this.__pushed) this.pushLyricLines(this.__lines || [], true);
      /* seed from the live clock, not the raw anchor — see pushLyricLines() */
      const live = this.playing ? this.baseMs + (performance.now() - this.baseAt) : this.baseMs;
      this.player.setCurrentTime(live, true);
      this.player.resume();
      if (!this.playing) this.player.pause();
    }
    /* the frame window starts fresh on every open: the slide-up plus the first
       layout of a rebuilt lyric view is the most expensive second this page will
       ever have, and judging the adaptive ladder on it would punish every track
       change instead of an actual slow machine. */
    this.__aqAt = 0;
    this.__aqFrames = 0;
    this.lastTick = 0;
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(this.__tickFn);
  }

  hide() {
    this.open = false;
    cancelAnimationFrame(this.raf);
    if (this.__repaintRaf) {
      cancelAnimationFrame(this.__repaintRaf);
      this.__repaintRaf = 0;
    }
    this.closeMenu();
    this.closeWindow();
    const root = this.root;
    if (!root) return;
    /* the close chip keeps hover state in closure, so drop it on the way out */
    if (this.__resetClose) this.__resetClose();
    root.classList.remove('sa-open');
    root.style.transform = '';
    root.style.opacity = '';
    root.style.borderRadius = '';
    if (this.settings.lyricTransition) {
      this.hideTimer = setTimeout(() => {
        root.style.display = 'none';
        this.hideTimer = 0;
      }, 600);
    } else {
      root.classList.add('sa-noanim');
      root.style.display = 'none';
      setTimeout(() => root.classList.remove('sa-noanim'), 30);
    }
    this.visible = false;
    if (this.player) this.player.pause();
    if (this.flowBg) this.flowBg.pause();
  }

  toggle() {
    if (this.open) this.hide();
    else this.show();
  }

  fab() {
    if (this.fabDone || !document.body) return;
    if (document.getElementById('soda-amll-fab')) {
      this.fabDone = true;
      return;
    }
    injectStyle('soda-amll-css', amllCssText + '\n' + OVERLAY_CSS + '\n' + MENU_CSS + '\n' + WIN_CSS);
    const b = document.createElement('button');
    b.id = 'soda-amll-fab';
    b.innerHTML = '<i></i><span>SodaGlow</span>';
    b.addEventListener('click', () => this.toggle());
    document.body.appendChild(b);
    this.fabDone = true;
  }

  /* ---- menus ---- */
  bindContextMenu() {
    if (this.root.__saCtx) return;
    this.root.__saCtx = true;
    this.root.addEventListener('contextmenu', (e) => {
      if (e.target.closest('.sa-menu')) return;
      e.preventDefault();
      this.openMenu(e.clientX, e.clientY);
    });
  }

  placeMenu(m, x, y) {
    const r = m.getBoundingClientRect();
    m.style.left = `${clamp(x, 8, window.innerWidth - r.width - 8)}px`;
    m.style.top = `${clamp(y, 8, window.innerHeight - r.height - 8)}px`;
  }

  mountMenu(m, x, y, onClick) {
    this.closeMenu();
    document.body.appendChild(m);
    this.menuEl = m;
    this.placeMenu(m, x, y);
    requestAnimationFrame(() => m.classList.add('sa-show'));
    if (onClick) {
      m.addEventListener('click', (e) => {
        const item = e.target.closest('.sa-mi');
        if (!item) return;
        const act = item.dataset.act;
        if (item.dataset.keep !== '1') this.closeMenu();
        onClick(act, item, e);
      });
    }
    setTimeout(() => {
      this.__menuOff = (ev) => {
        if (this.menuEl && !this.menuEl.contains(ev.target)) this.closeMenu();
      };
      document.addEventListener('mousedown', this.__menuOff, true);
      document.addEventListener('wheel', this.__menuOff, true);
    }, 0);
  }

  closeMenu() {
    if (this.__menuOff) {
      document.removeEventListener('mousedown', this.__menuOff, true);
      document.removeEventListener('wheel', this.__menuOff, true);
      this.__menuOff = null;
    }
    if (this.menuEl) {
      this.menuEl.remove();
      this.menuEl = null;
    }
  }

  menuGroup(items) {
    return `<div class="sa-menu-group">${items.join('')}</div>`;
  }

  menuItem(label, act, opts) {
    const o = opts || {};
    const cls = ['sa-mi'];
    if (o.checked) cls.push('sa-checked');
    if (o.danger) cls.push('sa-danger');
    const sub = o.sub ? `<span class="sa-mi-sub">${o.sub}</span>` : '';
    return `<div class="${cls.join(' ')}" data-act="${act}">${ICON.check.replace('<svg', '<svg class="sa-tick"')}${label}${sub}</div>`;
  }

  openMenu(x, y) {
    const md = (this.state && this.state.mediaDetail) || {};
    const pl = md.playable || {};
    const artist = (pl.artists || []).map((a) => a.name).join(' / ') || '未知歌手';
    const album = (pl.album && pl.album.name) || '未知专辑';
    const m = document.createElement('div');
    m.className = 'sa-menu sa-checkbox';
    m.innerHTML =
      this.menuGroup([this.menuItem('喜欢歌曲', 'like'), this.menuItem('收藏歌曲', 'collect')]) +
      this.menuGroup([this.menuItem(`查看歌手：${artist}`, 'goArtist'), this.menuItem(`查看专辑：${album}`, 'goAlbum')]) +
      this.menuGroup([this.menuItem('复制音乐数据...', 'copyData'), this.menuItem('编辑音乐数据', 'editData')]) +
      this.menuGroup([this.menuItem('显示翻译歌词', 'tglTranslation', { checked: this.settings.showTranslation }), this.menuItem('显示音译歌词', 'tglRoman', { checked: this.settings.showRoman })]) +
      this.menuGroup([this.menuItem('切换全屏模式', 'fullscreen')]) +
      this.menuGroup([this.menuItem('Apple Music-like Lyrics 插件设置...', 'settings'), this.menuItem('退出歌词页面', 'close', { danger: true })]);
    this.mountMenu(m, x, y, (act) => this.runMenuAction(act, pl));
  }

  runMenuAction(act, pl) {
    switch (act) {
      case 'like':
        this.hostLike();
        break;
      case 'collect':
        this.toast('已收藏到「我喜欢的音乐」');
        break;
      case 'goArtist':
        this.toast(`歌手：${(pl.artists || []).map((a) => a.name).join(' / ') || '未知'}`);
        break;
      case 'goAlbum':
        this.toast(`专辑：${(pl.album && pl.album.name) || '未知'}`);
        break;
      case 'copyData':
        copyText(JSON.stringify(this.state && this.state.mediaDetail, null, 2));
        this.toast('已复制音乐数据到剪贴板');
        break;
      case 'editData':
        this.toast('编辑音乐数据请使用客户端自带入口');
        break;
      case 'tglTranslation':
        this.settings.showTranslation = !this.settings.showTranslation;
        this.commitSettings();
        this.toast(`已${this.settings.showTranslation ? '显示' : '隐藏'}翻译歌词`);
        break;
      case 'tglRoman':
        this.settings.showRoman = !this.settings.showRoman;
        this.commitSettings();
        this.toast(this.settings.showRoman ? '已开启音译歌词（当前歌曲无音译数据）' : '已隐藏音译歌词');
        break;
      case 'fullscreen':
        this.toggleFullscreen();
        break;
      case 'settings':
        this.openSettings();
        break;
      case 'close':
        this.hide();
        break;
      default:
        break;
    }
  }

  openLineMenu(x, y, text, sub) {
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const main = (text || '').trim();
    const label = esc(main.slice(0, 40)) || '（空行）';
    const m = document.createElement('div');
    m.className = 'sa-menu';
    m.style.fontSize = '12px';
    m.innerHTML =
      this.menuGroup([this.menuItem(`复制原歌词：${label}`, 'copyLine')]) +
      this.menuGroup([this.menuItem('复制整行歌词', 'copyLineOnly')]);
    this.mountMenu(m, x, y, (act) => {
      if (act === 'copyLine') {
        copyText(main);
        this.toast('已复制该行歌词');
      } else if (act === 'copyLineOnly') {
        copyText([main, (sub || '').trim()].filter(Boolean).join('\n'));
        this.toast('已复制整行歌词');
      }
    });
  }

  hostLike() {
    const btn = this.hostLikeButton();
    if (!btn) {
      this.toast('未找到喜欢按钮');
      return;
    }
    const before = String(btn.className);
    this.hostClick(btn);
    setTimeout(() => {
      const changed = String(btn.className) !== before || !!btn.querySelector('.active');
      this.toast(changed ? '已喜欢这首歌曲' : '已发送喜欢请求');
    }, 260);
  }

  toggleFullscreen() {
    try {
      if (document.fullscreenElement) document.exitFullscreen();
      else document.documentElement.requestFullscreen();
    } catch (e) {
      this.toast('当前环境不支持全屏切换');
    }
  }

  /* ---- play order ---- */
  findQueueApi() {
    if (this.queueApi !== undefined) return this.queueApi;
    this.queueApi = null;
    try {
      const seen = new Set();
      const stack = [{ v: window, d: 0 }];
      let n = 0;
      while (stack.length && n < 20000) {
        const { v, d } = stack.pop();
        if (!v || typeof v !== 'object' || seen.has(v) || d > 3) continue;
        seen.add(v);
        n++;
        let keys;
        try {
          keys = Object.getOwnPropertyNames(v);
        } catch (e) {
          continue;
        }
        for (const k of keys) {
          if (/^(window|self|top|parent|frames|document|location|navigator|localStorage|sessionStorage|indexedDB|caches|performance|console|crypto|history|screen)$/.test(k)) continue;
          let val;
          try {
            val = v[k];
          } catch (e) {
            continue;
          }
          if (!val || typeof val !== 'object') continue;
          if (typeof val.setPlayOrder === 'function' && Array.isArray(val.supportPlayOrder)) {
            this.queueApi = val;
            LOG('queue api found at depth', d, k, val.supportPlayOrder);
            return val;
          }
          if (d < 3) stack.push({ v: val, d: d + 1 });
        }
      }
    } catch (e) {}
    LOG('queue api not found');
    return null;
  }

  currentPlayOrder() {
    const q = this.findQueueApi();
    try {
      const st = q && q.state && q.state.value;
      if (st && st.playback && typeof st.playback.playOrder === 'number') return st.playback.playOrder;
    } catch (e) {}
    return null;
  }

  refreshPlayOrder() {
    this.playOrder = this.currentPlayOrder();
    this.paintPlayOrder();
  }

  paintPlayOrder() {
    if (!this.root) return;
    const order = this.playOrder;
    const shuffle = this.root.querySelector('.sa-shuffle');
    const repeat = this.root.querySelector('.sa-repeat');
    if (!shuffle || !repeat) return;
    const isShuffle = order === 2;
    const isSingle = order === 1;
    shuffle.classList.toggle('sa-on', isShuffle);
    repeat.classList.toggle('sa-on', isSingle);
    const html = isSingle ? ICON.repeatOne : ICON.repeat;
    if (repeat.innerHTML !== html) repeat.innerHTML = html;
  }

  toggleShuffle() {
    const q = this.findQueueApi();
    const order = this.currentPlayOrder();
    if (q && order != null) {
      const next = order === 2 ? 0 : 2;
      if (Array.isArray(q.supportPlayOrder) && q.supportPlayOrder.indexOf(next) < 0) {
        this.toast('当前队列不支持随机播放');
        return;
      }
      q.setPlayOrder(next);
      setTimeout(() => this.refreshPlayOrder(), 120);
      this.toast(next === 2 ? '已切换为随机播放' : '已切换为列表循环');
      return;
    }
    this.toast('未找到播放队列，无法切换播放模式');
  }

  toggleRepeat() {
    const q = this.findQueueApi();
    const order = this.currentPlayOrder();
    if (q && order != null) {
      const next = order === 1 ? 0 : 1;
      if (Array.isArray(q.supportPlayOrder) && q.supportPlayOrder.indexOf(next) < 0) {
        this.toast('当前队列不支持单曲循环');
        return;
      }
      q.setPlayOrder(next);
      setTimeout(() => this.refreshPlayOrder(), 120);
      this.toast(next === 1 ? '已切换为单曲循环' : '已切换为列表循环');
      return;
    }
    this.toast('未找到播放队列，无法切换播放模式');
  }

  about() {
    this.toast('SodaGlow · 基于开源项目 Apple Music-like Lyrics');
  }

  /* ---- update check ---- */
  /* The probe is deliberately not on the boot path: it waits until the overlay
     has settled, runs at most once per day, and swallows every failure. A
     network hiccup must never cost the user a lyric page. */
  loadUpdateState() {
    try {
      return JSON.parse(localStorage.getItem(UPDATE_KEY) || '{}') || {};
    } catch (e) {
      return {};
    }
  }

  saveUpdateState(patch) {
    const next = Object.assign(this.loadUpdateState(), patch);
    try {
      localStorage.setItem(UPDATE_KEY, JSON.stringify(next));
    } catch (e) {}
    return next;
  }

  scheduleUpdateCheck() {
    if (this.__updTimer) return;
    if (this.settings.autoUpdate === false) return;
    /* the overlay is injected into every renderer the host creates — image
       preview, taskbar widget and so on. Only the main window may announce a
       release, or the user would get one identical prompt per window. */
    if (location.href.indexOf('main.asar') < 0) return;
    const DAY = 24 * 3600 * 1000;
    const st = this.loadUpdateState();
    const age = Date.now() - (st.at || 0);
    const wait = age >= DAY ? 6000 : DAY - age;
    this.__updTimer = setTimeout(() => {
      this.__updTimer = 0;
      this.checkUpdate(false);
    }, wait);
  }

  /* `manual` is what the About page uses: it always hits the network and always
     says something, because the user is standing there waiting for an answer. */
  checkUpdate(manual) {
    if (this.__updBusy) return;
    this.__updBusy = true;
    this.saveUpdateState({ at: Date.now() });
    const done = () => {
      this.__updBusy = false;
    };
    fetchLatest().then(
      (rel) => {
        done();
        const latest = stripV(rel.tag_name || '');
        if (!latest) {
          if (manual) this.toast('暂时拿不到版本信息');
          return;
        }
        this.saveUpdateState({ latest: latest, page: rel.html_url || '' });
        if (!isNewer(latest, VERSION)) {
          if (manual) this.toast(`已是最新版本 v${VERSION}`);
          return;
        }
        const st = this.loadUpdateState();
        /* one announcement per release; "稍后" writes the same field so a
           dismissed release stays quiet until the next one ships */
        if (!manual && st.dismissed === latest) return;
        this.showUpdatePrompt({
          latest: latest,
          notes: rel.body || '',
          page: rel.html_url || `https://github.com/${REPO}/releases/latest`,
        });
      },
      (e) => {
        done();
        LOG('update check failed', e && e.message);
        /* A failed probe must not count as today's answer: rewind the stamp so
           the next launch tries again in six hours instead of a full day. */
        if (!manual) this.saveUpdateState({ at: Date.now() - 18 * 3600 * 1000 });
        if (manual) this.toast('检查更新失败，请稍后再试');
      }
    );
  }

  showUpdatePrompt(info) {
    this.closeUpdatePrompt();
    injectStyle('soda-amll-updcss', UPDATE_CSS);
    const wrap = document.createElement('div');
    wrap.id = 'soda-amll-upd';
    /* release bodies are markdown; the card only has room for a few lines of
       prose, so keep what still reads as a sentence */
    const notes = summarizeNotes(info.notes, 5);
    wrap.innerHTML = `
      <div class="sa-upd-card" role="dialog" aria-modal="true" aria-labelledby="sa-upd-title">
        <div class="sa-upd-title" id="sa-upd-title">SodaGlow 有新版本</div>
        <div class="sa-upd-ver">当前 v${VERSION} → 最新 <b>v${info.latest}</b></div>
        <div class="sa-upd-notes">${notes.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</div>
        <div class="sa-upd-acts">
          <button class="sa-upd-btn sa-ghost" data-act="later">稍后</button>
          <button class="sa-upd-btn sa-main" data-act="open">前往下载</button>
        </div>
      </div>`;
    document.body.appendChild(wrap);
    this.updEl = wrap;
    requestAnimationFrame(() => wrap.classList.add('sa-show'));
    wrap.addEventListener('click', (e) => {
      if (e.target === wrap) {
        this.dismissUpdate(info.latest);
        return;
      }
      const act = e.target.dataset && e.target.dataset.act;
      if (act === 'later') this.dismissUpdate(info.latest);
      else if (act === 'open') {
        const how = openExternal(info.page);
        if (!how) {
          copyText(info.page);
          this.toast('下载页链接已复制，去浏览器打开');
        }
        this.dismissUpdate(info.latest);
      }
    });
    /* No autofocus: the prompt appears on its own, and a programmatic focus
       reads as a keyboard interaction — Chrome then paints the focus ring,
       which on a filled button looks like a second, nested button. The card is
       still reachable with Tab, and Esc closes it. */
  }

  dismissUpdate(version) {
    if (version) this.saveUpdateState({ dismissed: version });
    this.closeUpdatePrompt();
  }

  closeUpdatePrompt() {
    if (!this.updEl) return;
    const el = this.updEl;
    this.updEl = null;
    el.classList.remove('sa-show');
    setTimeout(() => el.remove(), 190);
  }

  toast(text) {
    let t = document.getElementById('soda-amll-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'soda-amll-toast';
      t.style.cssText = `position:fixed;left:50%;bottom:132px;transform:translateX(-50%);z-index:2147483647;padding:10px 18px;border-radius:10px;background:rgba(28,28,32,.94);color:#fff;font-size:13px;font-family:${SA_FONT_PINGFANG};box-shadow:0 10px 30px rgba(0,0,0,.5);transition:opacity .25s;backdrop-filter:blur(16px);pointer-events:none`;
      document.body.appendChild(t);
    }
    t.textContent = text;
    t.style.opacity = '1';
    clearTimeout(this.__toastTimer);
    this.__toastTimer = setTimeout(() => {
      t.style.opacity = '0';
    }, 2200);
  }

  /* ---- settings window ---- */
  /* Both tables below are static, but their callers are not: buildAppForm() and
     mountAppSettings() read them *inside* loops, so the old getters rebuilt the
     32-entry schema (and its `fmt` closures) seven times per pass — roughly 220
     throwaway objects each call, and the settings-page watcher called it again
     and again. Build once, hand back the same array. */
  settingsNav() {
    if (!this.__nav) {
      this.__nav = [
        { id: 'lyric', name: '歌词' },
        { id: 'song', name: '歌曲信息' },
        { id: 'bg', name: '背景' },
        { id: 'source', name: '歌词源' },
        { id: 'player', name: '歌词播放器' },
        { id: 'misc', name: '杂项' },
        { id: 'debug', name: '调试' },
      ];
    }
    return this.__nav;
  }

  settingsSchema() {
    if (this.__schema) return this.__schema;
    return (this.__schema = [
      /* 歌词 */
      { page: 'lyric', group: 'type', type: 'select', key: 'lyricFont', label: '歌词字体', hint: '优先使用本机苹方字体', options: [['pingfang', '苹方'], ['system', '跟随系统']] },
      { page: 'lyric', group: 'type', type: 'range', key: 'lyricFontScale', label: '字号大小', hint: '逐字歌词的基准字号倍数', min: 0.6, max: 2, step: 0.05, fmt: (v) => `${v.toFixed(2)}x` },
      {
        page: 'lyric',
        group: 'type',
        type: 'select',
        key: 'lyricWeight',
        label: '字号粗细',
        hint: '歌词文字的笔画粗细',
        numeric: true,
        options: [[300, '细'], [400, '常规'], [500, '中黑'], [600, '半粗'], [700, '粗']],
      },
      { page: 'lyric', group: 'display', type: 'switch', key: 'lyricClickSeek', label: '点击歌词跳转', hint: '点击歌词行跳到对应播放位置' },
      { page: 'lyric', group: 'display', type: 'switch', key: 'showTranslation', label: '显示翻译歌词', hint: '优先使用歌曲自带的翻译' },
      { page: 'lyric', group: 'display', type: 'switch', key: 'showRoman', label: '显示音译歌词', hint: '歌曲无音译数据时不显示' },

      /* 歌曲信息 */
      { page: 'song', group: 'main', type: 'switch', key: 'showAlbum', label: '显示专辑名', hint: '在歌手下方显示所属专辑' },
      { page: 'song', group: 'main', type: 'switch', key: 'coverHideCursor', label: '封面悬停隐藏鼠标', hint: '鼠标移到专辑封面上时隐藏指针' },

      /* 背景 */
      { page: 'bg', group: 'type', type: 'switch', key: 'bgEnabled', label: '显示歌词背景', hint: '使用当前专辑封面作为背景' },
      { page: 'bg', group: 'type', type: 'select', key: 'bgType', label: '背景类型', hint: '流体取色 / 模糊封面 / 深色渐变', options: [['flow', '流体背景'], ['blur', '模糊封面'], ['solid', '深色渐变']] },
      { page: 'bg', group: 'flow', type: 'range', key: 'bgFlowSpeed', label: '流体速度', hint: '颜色流动的快慢，默认 1.00', min: 0.1, max: 4, step: 0.05, fmt: (v) => v.toFixed(2) },
      { page: 'bg', group: 'flow', type: 'range', key: 'bgRenderScale', label: '渲染精度', hint: '流体背景的渲染比例，越低越省性能', min: 0.2, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%` },
      { page: 'bg', group: 'flow', type: 'range', key: 'bgFps', label: '渲染帧率', hint: '流体背景动画帧率，0 为静止', min: 0, max: 60, step: 1, fmt: (v) => (v ? `${Math.round(v)} FPS` : '静止') },
      { page: 'bg', group: 'flow', type: 'switch', key: 'bgPerf', label: '性能模式', hint: '降低背景分辨率与帧率，并关闭歌词模糊、缩放与弹簧动画，老机型更流畅' },
      { page: 'bg', group: 'flow', type: 'switch', key: 'adaptiveQuality', label: '自适应降质', hint: '歌词页帧率持续不足时自动降低流体背景与歌词特效，帧率恢复后自动升回' },
      { page: 'bg', group: 'tune', type: 'range', key: 'bgBlur', label: '背景模糊', hint: '模糊封面模式下的柔和程度', min: 0, max: 200, step: 2, fmt: (v) => `${Math.round(v)}px` },
      { page: 'bg', group: 'tune', type: 'range', key: 'bgBrightness', label: '背景亮度', hint: '默认 0.55', min: 0.15, max: 1.2, step: 0.01, fmt: (v) => v.toFixed(2) },
      { page: 'bg', group: 'tune', type: 'range', key: 'bgSaturate', label: '背景饱和度', hint: '默认 1.90', min: 0.5, max: 3, step: 0.05, fmt: (v) => v.toFixed(2) },

      /* 歌词源 */
      { page: 'source', group: 'main', type: 'info', label: '歌词来源', hint: '由客户端当前歌曲返回，支持 KRC 逐字歌词与 LRC' },
      { page: 'source', group: 'main', type: 'debug', key: 'src' },

      /* 歌词播放器 */
      { page: 'player', group: 'anim', type: 'switch', key: 'lyricTransition', label: '歌词界面过渡动画', hint: '进入 / 退出时的下拉与淡入缓动' },
      { page: 'player', group: 'anim', type: 'switch', key: 'btnAnim', label: '切歌按钮动画', hint: '上一首 / 下一首按钮的按压动画' },
      { page: 'player', group: 'anim', type: 'switch', key: 'mediaAnim', label: '封面与背景过渡', hint: '切歌时封面与背景交叉淡入' },
      { page: 'player', group: 'render', type: 'range', key: 'wordBright', label: '文字高光亮度', hint: '当前行已唱部分的高光强度', min: 0.3, max: 1.4, step: 0.02, fmt: (v) => v.toFixed(2) },
      { page: 'player', group: 'diag', type: 'switch', key: 'showFps', label: '显示帧率', hint: '在歌词页右上角显示实时帧率' },
      { page: 'player', group: 'render', type: 'switch', key: 'lyricBlur', label: '歌词模糊效果', hint: '非当前行模糊处理（AMLL）' },
      { page: 'player', group: 'render', type: 'switch', key: 'lyricScale', label: '歌词缩放效果', hint: '非当前行轻微缩小（AMLL）' },
      { page: 'player', group: 'render', type: 'range', key: 'wordFade', label: '逐字渐变宽度', hint: '默认为 0.7，模拟 Apple Music 逐字效果', min: 0.0001, max: 1.5, step: 0.05, fmt: (v) => v.toFixed(2) },
      { page: 'player', group: 'render', type: 'switch', key: 'hidePassed', label: '隐藏已播放歌词', hint: '已播放的歌词行淡出隐藏' },

      /* 杂项 */
      { page: 'misc', group: 'bar', type: 'select', key: 'barStyle', label: '底边栏样式', hint: '播放栏半透明效果', options: [['off', '关闭'], ['blur', '模糊']] },
      { page: 'misc', group: 'bar', type: 'range', key: 'barOpacity', label: '底边栏不透明度', hint: '数值越低越通透', min: 0.05, max: 0.9, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
      { page: 'misc', group: 'cover', type: 'range', key: 'barBlur', label: '底边栏模糊强度', hint: 'backdrop-filter 模糊半径', min: 0, max: 60, step: 1, fmt: (v) => `${Math.round(v)}px` },
      { page: 'misc', group: 'cover', type: 'range', key: 'barCover', label: '封面映射强度', hint: '底边栏透出专辑封面', min: 0, max: 0.9, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
      { page: 'misc', group: 'upd', type: 'switch', key: 'autoUpdate', label: '自动检查更新', hint: '每天向 GitHub 查询一次新版本，发现后弹窗提示' },

      /* 调试 */
      { page: 'debug', group: 'main', type: 'debug', key: 'state' },
    ]);
  }

  openSettings() {
    this.closeWindow();
    const wrap = document.createElement('div');
    wrap.id = 'soda-amll-win';
    wrap.innerHTML = `
      <div class="sa-window">
        <div class="sa-titlebar">
          <div class="sa-lights">
            <span class="sa-light sa-close" data-act="close" title="关闭"></span>
            <span class="sa-light sa-min" data-act="min" title="最小化"></span>
            <span class="sa-light sa-zoom" data-act="zoom" title="缩放"></span>
          </div>
          <div class="sa-title"></div>
        </div>
        <div class="sa-winbody">
          <div class="sa-side"></div>
          <div class="sa-vdiv"></div>
          <div class="sa-pane"></div>
        </div>
      </div>`;
    document.body.appendChild(wrap);
    this.winEl = wrap;

    const side = wrap.querySelector('.sa-side');
    for (const item of this.settingsNav()) {
      const el = document.createElement('div');
      el.className = 'sa-side-item' + (item.id === this.settingsPage ? ' sa-on' : '');
      el.textContent = item.name;
      el.dataset.page = item.id;
      el.addEventListener('click', () => {
        this.settingsPage = item.id;
        for (const other of side.querySelectorAll('.sa-side-item')) other.classList.toggle('sa-on', other === el);
        this.renderSettingsPane();
      });
      side.appendChild(el);
    }
    const foot = document.createElement('div');
    foot.className = 'sa-side-foot';
    foot.textContent = '关于 Apple Music-like lyrics';
    foot.addEventListener('click', () => {
      this.settingsPage = 'about';
      for (const other of side.querySelectorAll('.sa-side-item')) other.classList.remove('sa-on');
      this.renderSettingsPane();
    });
    side.appendChild(foot);

    wrap.addEventListener('click', (e) => {
      if (e.target === wrap) {
        this.closeWindow();
        return;
      }
      const act = e.target.dataset && e.target.dataset.act;
      if (act === 'close') this.closeWindow();
      else if (act === 'min' || act === 'zoom') this.closeWindow();
    });

    this.renderSettingsPane();
    requestAnimationFrame(() => wrap.classList.add('sa-show'));
  }

  closeWindow() {
    if (this.winEl) {
      this.winEl.remove();
      this.winEl = null;
    }
  }

  renderSettingsPane() {
    if (!this.winEl) return;
    const pane = this.winEl.querySelector('.sa-pane');
    pane.innerHTML = '';
    if (this.settingsPage === 'about') {
      pane.innerHTML = `
        <div class="sa-about">
          <h3>SodaGlow</h3>
          <p>版本 v${VERSION} · 汽水音乐歌词美化插件</p>
          <p>歌词渲染基于开源项目 Apple Music-like Lyrics（AMLL），提供逐字高亮、模糊与缩放等 Apple Music 风格的歌词动画。</p>
          <p>界面参考网易云音乐「类苹果歌词」插件的交互与布局，快捷键 <b>Ctrl + Alt + L</b> 开关歌词页，<b>Esc</b> 退出。</p>
          <p><a href="#" class="sa-upd-link">检查更新</a></p>
        </div>`;
      const link = pane.querySelector('.sa-upd-link');
      if (link) {
        link.addEventListener('click', (e) => {
          e.preventDefault();
          this.checkUpdate(true);
        });
      }
      return;
    }
    let box = null;
    let group = null;
    for (const def of this.settingsSchema()) {
      if (def.page !== this.settingsPage) continue;
      const g = def.group || 'main';
      if (!box || g !== group) {
        group = g;
        box = document.createElement('div');
        box.className = 'sa-box';
        pane.appendChild(box);
      }
      this.renderWinRow(box, def);
    }
  }

  renderWinRow(host, def) {
    if (def.type === 'debug') {
      const kv = document.createElement('div');
      kv.className = 'sa-kv';
      const rows = this.debugRows(def.key);
      kv.innerHTML = rows.map(([k, v]) => `<b>${k}</b><span>${String(v)}</span>`).join('');
      host.appendChild(kv);
      return;
    }
    if (def.type === 'info') {
      const note = document.createElement('div');
      note.className = 'sa-note';
      note.textContent = def.hint || '';
      host.appendChild(note);
      return;
    }

    const row = document.createElement('div');
    row.className = 'sa-row';
    const label = document.createElement('div');
    label.className = 'sa-row-label';
    const b = document.createElement('b');
    b.textContent = def.label;
    label.appendChild(b);
    if (def.hint) {
      const span = document.createElement('span');
      span.textContent = def.hint;
      label.appendChild(span);
    }
    const ctl = document.createElement('div');
    ctl.className = 'sa-row-ctl';
    row.appendChild(label);
    row.appendChild(ctl);
    host.appendChild(row);

    const commit = () => {
      this.commitSettings();
      this.refreshAppSettings();
      if (def.type === 'debug' || def.key === 'src' || def.key === 'state') this.renderSettingsPane();
    };

    if (def.type === 'switch') {
      const sw = document.createElement('div');
      sw.className = 'sa-sw' + (this.settings[def.key] ? ' sa-on' : '');
      sw.innerHTML = '<i></i>';
      sw.addEventListener('click', () => {
        this.settings[def.key] = !this.settings[def.key];
        sw.classList.toggle('sa-on', !!this.settings[def.key]);
        commit();
      });
      ctl.appendChild(sw);
    } else if (def.type === 'select') {
      const sel = document.createElement('div');
      sel.className = 'sa-sel';
      const cur = def.options.find((o) => o[0] === this.settings[def.key]) || def.options[0];
      sel.innerHTML = `<span>${cur[1]}</span><span class="sa-sel-step">${ICON.chevron}</span>`;
      sel.addEventListener('click', (e) => {
        e.stopPropagation();
        const r = sel.getBoundingClientRect();
        const m = document.createElement('div');
        m.className = 'sa-menu sa-checkbox';
        m.innerHTML = this.menuGroup(def.options.map((o) => this.menuItem(o[1], o[0], { checked: o[0] === this.settings[def.key] })));
        this.mountMenu(m, r.left, r.bottom + 4, (raw) => {
          /* menu items carry their value in a data attribute, so numbers come back as strings */
          const val = def.numeric ? Number(raw) : raw;
          this.settings[def.key] = val;
          sel.querySelector('span').textContent = (def.options.find((o) => o[0] === val) || def.options[0])[1];
          commit();
        });
      });
      ctl.appendChild(sel);
    } else if (def.type === 'range') {
      const input = document.createElement('input');
      input.type = 'range';
      input.className = 'sa-slider';
      input.min = String(def.min);
      input.max = String(def.max);
      input.step = String(def.step);
      input.value = String(this.settings[def.key]);
      const val = document.createElement('span');
      val.className = 'sa-val';
      val.textContent = def.fmt(this.settings[def.key]);
      input.addEventListener('input', () => {
        this.settings[def.key] = Number(input.value);
        val.textContent = def.fmt(this.settings[def.key]);
        this.applySettings();
      });
      input.addEventListener('change', commit);
      ctl.appendChild(input);
      ctl.appendChild(val);
    }
  }

  debugRows(kind) {
    const md = (this.state && this.state.mediaDetail) || {};
    const pl = md.playable || {};
    const ly = md.lyrics || {};
    if (kind === 'src') {
      return [
        ['歌词类型', ly.type || '未知'],
        ['逐字歌词', ly.content && /^\[\d+,/.test(ly.content) ? 'KRC' : 'LRC'],
        ['翻译语言', Object.keys(ly.translations || {}).join(', ') || '无'],
        ['贡献者', (ly.lyric_contributor && ly.lyric_contributor.nickname) || '未知'],
      ];
    }
    return [
      ['歌曲', pl.name || '未播放'],
      ['歌手', (pl.artists || []).map((a) => a.name).join(' / ') || '-'],
      ['专辑', (pl.album && pl.album.name) || '-'],
      ['播放状态', this.playing ? '播放中' : '已暂停'],
      ['进度', `${fmtTime(this.baseMs / 1000)} / ${fmtTime(this.durationMs / 1000)}`],
      ['音量', this.volume == null ? '-' : `${Math.round(this.volume * 100)}%`],
      ['播放模式', this.playOrder == null ? '未获取' : String(this.playOrder)],
      ['歌词行数', this.player ? String((this.player.dataManager.getProcessedLines() || []).length) : '0'],
      ['自适应档位', this.settings.adaptiveQuality ? `${this.__aqLevel || 0} / 3` : '已关闭'],
    ];
  }

  /* ---- settings plumbing ---- */
  resetSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS);
    saveSettings(this.settings);
    this.applySettings();
    this.rebuildLyrics();
    if (this.winEl) this.renderSettingsPane();
    this.refreshAppSettings();
  }

  commitSettings() {
    saveSettings(this.settings);
    this.applySettings();
  }

  /* applySettings runs on every slider `input` event, so a var is only pushed
     when its value really moved. Rewriting an unchanged one is not free: the
     lyric weight/size vars re-lay-out the whole lyric view, and the background
     vars re-composite a full-screen blur, so dragging an unrelated slider used
     to stutter. */
  setVar(prop, value) {
    const vars = this.__cssVars || (this.__cssVars = {});
    if (vars[prop] === value) return;
    vars[prop] = value;
    document.documentElement.style.setProperty(prop, value);
  }

  applyFontScale() {
    if (!this.player) return;
    const el = this.player.getElement();
    if (!el) return;
    const scale = this.settings.lyricFontScale;
    const value = `calc(max(max(5vh, 2.5vw), 12px) * ${scale})`;
    if (this.__fontScale === value) return;
    this.__fontScale = value;
    el.style.setProperty('--amll-lp-font-size', value);
  }

  applyBarCover() {
    this.setVar('--sa-bar-cover', cssUrl(this.cover));
  }

  applySettings() {
    const s = this.settings;
    const html = document.documentElement;
    /* turning the switch off restores full quality right away, and silently:
       the ladder's steps are an internal correction, not a user action, so the
       reset must not raise a toast the way a real step change does. */
    if (!s.adaptiveQuality && this.__aqLevel) {
      this.__aqLevel = 0;
      this.__aqBad = 0;
      this.__aqGood = 0;
    }
    injectStyle('soda-amll-fontcss', FONT_CSS);
    injectStyle('soda-amll-barcss', BAR_CSS);
    injectStyle('soda-amll-appcss', APP_CSS);
    if (s.barStyle === 'off') html.removeAttribute('data-sa-bar');
    else html.setAttribute('data-sa-bar', s.barStyle);
    html.setAttribute('data-sa-font', s.lyricFont);
    this.setVar('--sa-bar-a', String(s.barOpacity));
    this.setVar('--sa-bar-blur', `${Math.round(s.barBlur)}px`);
    this.setVar('--sa-bar-cover-a', String(s.barCover));
    this.setVar('--sa-lyric-weight', String(s.lyricWeight));
    this.setVar('--sa-word-bright', String(s.wordBright));
    this.setVar('--sa-bg-blur', `${Math.round(s.bgBlur)}px`);
    this.setVar('--sa-bg-sat', s.bgSaturate.toFixed(2));
    this.setVar('--sa-bg-bright', s.bgBrightness.toFixed(2));

    if (this.root && this.el) {
      this.root.classList.toggle('sa-noanim', !s.lyricTransition);
      this.root.classList.toggle('sa-fps-on', !!s.showFps);
      const cover = this.el.coverWrap;
      if (cover) cover.classList.toggle('sa-nocursor', !!s.coverHideCursor);
      const show = s.bgEnabled ? '' : 'none';
      for (const node of [this.el.bg, this.el.flow, this.el.tint, this.el.vignette]) {
        if (node) node.style.display = show;
      }
    }
    if (this.player) {
      const perf = !!s.bgPerf;
      /* the ladder's deepest stage also drops the per-line lyric effects: on an
         integrated GPU the mask/blur work over every line outweighs the rest of
         the frame, and it is the only lever left once the background is cheap */
      const lite = perf || this.aqFactors().lyricLite;
      const want = {
        blur: lite ? false : !!s.lyricBlur,
        scale: lite ? false : !!s.lyricScale,
        wordFade: s.wordFade,
        hidePassed: !!s.hidePassed,
        /* spring physics walks every line on every frame; the CSS-transition
           fallback is markedly cheaper and is exactly what this preset is for */
        springs: !perf,
      };
      /* Each of these rebuilds the whole lyric view (wordFade regenerates the
         mask of every line), which costs seconds on a long song. applySettings
         runs on every slider tick, so only push what actually changed. */
      const cur = this.__playerOpts || (this.__playerOpts = {});
      if (cur.blur !== want.blur) { cur.blur = want.blur; this.player.setEnableBlur(want.blur); }
      if (cur.scale !== want.scale) { cur.scale = want.scale; this.player.setEnableScale(want.scale); }
      if (cur.wordFade !== want.wordFade) { cur.wordFade = want.wordFade; this.player.setWordFadeWidth(want.wordFade); }
      if (cur.hidePassed !== want.hidePassed) { cur.hidePassed = want.hidePassed; this.player.setHidePassedLines(want.hidePassed); }
      if (cur.springs !== want.springs) { cur.springs = want.springs; this.player.setEnableSpring(want.springs); }
    }
    this.applyFontScale();
    this.applyBarCover();
    /* The CSS vars above land synchronously so a control the user is dragging
       still tracks the pointer, but the repaint tail is not a per-event job:
       applySettings() runs on every `input` event (~60/s while dragging), and
       each pass re-derives the cover, re-applies the whole background stack and
       re-touches the metadata. Coalesce it into one pass per frame. */
    this.scheduleRepaint();
  }

  scheduleRepaint() {
    if (this.__repaintRaf) return;
    this.__repaintRaf = requestAnimationFrame(() => {
      this.__repaintRaf = 0;
      this.paintTheme();
      this.paintMeta();
    });
  }

  /* ---- "插件" section inside the host settings page ---- */
  mountAppSettings() {
    /* `.setting` is not unique: the host also wears that class on the topbar
       gear button that routes to /setting. `querySelector('.setting')` returns
       the first in document order, which is that button — it has no `.menu`,
       so the whole injection silently bailed. Anchor on the settings root that
       actually owns a `.menu` instead. */
    const menu = document.querySelector('.setting .menu') || document.querySelector('.setting .content .menu');
    if (!menu) return;
    const st = menu.closest('.setting') || document.querySelector('.setting');
    if (!st) return;
    const nav = st.querySelector('.nav');
    /* the host can re-render while the form is being built, leaving it short;
       compare against the expected row count and rebuild when it came out incomplete */
    const existing = document.getElementById('sa-plugin-host');
    if (existing) {
      const nav = this.settingsNav();
      const schema = this.settingsSchema();
      const want = nav.reduce(
        (n, p) => n + schema.filter((d) => d.page === p.id && d.type !== 'debug' && d.type !== 'info').length,
        0
      );
      if (existing.querySelectorAll('.setting-menu-item').length !== want) this.buildAppForm(existing);
      return;
    }

    const sampleItem = menu.querySelector('.menu-item');
    const sampleCard = menu.querySelector('.menu-item .card');
    const sampleSMI = menu.querySelector('.setting-menu-item');
    const sampleSwitch = menu.querySelector('.switch');
    this.__samples = {
      item: sampleItem,
      card: sampleCard,
      smi: sampleSMI,
      smiLeft: sampleSMI && sampleSMI.querySelector('.left'),
      smiTitle: sampleSMI && sampleSMI.querySelector('.left .title'),
      smiRight: sampleSMI && sampleSMI.querySelector('.right'),
      switch: sampleSwitch,
      switchNode: sampleSwitch && sampleSwitch.querySelector('.node'),
      nav: nav && nav.querySelector('.nav-item'),
    };

    const sec = document.createElement('div');
    sec.id = 'sa-plugin-section';
    sec.className = 'menu-item';
    scopedAttrs(sampleItem, sec);
    const title = document.createElement('span');
    title.className = 'title';
    scopedAttrs(sampleItem, title);
    title.textContent = '插件';
    const card = document.createElement('div');
    card.className = 'card';
    scopedAttrs(sampleCard, card);
    const host = document.createElement('div');
    host.id = 'sa-plugin-host';
    card.appendChild(host);
    sec.appendChild(title);
    sec.appendChild(card);
    menu.appendChild(sec);
    this.buildAppForm(host);

    if (nav && this.__samples.nav && !nav.querySelector('#sa-plugin-nav')) {
      const ni = document.createElement('div');
      ni.id = 'sa-plugin-nav';
      ni.className = 'nav-item';
      scopedAttrs(this.__samples.nav, ni);
      ni.textContent = '插件';
      ni.addEventListener('click', () => {
        for (const other of nav.querySelectorAll('.nav-item')) other.classList.toggle('active', other === ni);
        menu.scrollTo({ top: sec.offsetTop - 24, behavior: 'smooth' });
      });
      nav.appendChild(ni);
    }
  }

  buildAppForm(host) {
    const s = this.settings;
    host.innerHTML = '';
    const commit = () => {
      this.commitSettings();
      if (this.winEl) this.renderSettingsPane();
    };
    const makeRow = (labelText, hintText) => {
      const row = document.createElement('div');
      row.className = 'setting-menu-item';
      scopedAttrs(this.__samples && this.__samples.smi, row);
      const left = document.createElement('div');
      left.className = 'left';
      scopedAttrs(this.__samples && this.__samples.smiLeft, left);
      const title = document.createElement('span');
      title.className = 'title';
      scopedAttrs(this.__samples && this.__samples.smiTitle, title);
      title.textContent = labelText;
      left.appendChild(title);
      if (hintText) {
        const hint = document.createElement('div');
        hint.className = 'sa-hint';
        hint.textContent = hintText;
        left.appendChild(hint);
      }
      const right = document.createElement('div');
      right.className = 'right';
      scopedAttrs(this.__samples && this.__samples.smiRight, right);
      row.appendChild(left);
      row.appendChild(right);
      host.appendChild(row);
      return right;
    };

    /* resolved once: the old loop called settingsSchema() for every nav item */
    const nav = this.settingsNav();
    const schema = this.settingsSchema();
    for (const navItem of nav) {
      const defs = schema.filter((d) => d.page === navItem.id && d.type !== 'debug' && d.type !== 'info');
      if (!defs.length) continue;
      const gt = document.createElement('div');
      gt.className = 'sa-group-title';
      gt.textContent = navItem.name;
      host.appendChild(gt);

      for (const def of defs) {
        const ctl = makeRow(def.label, def.hint);
        if (def.type === 'switch') {
          let sw;
          if (this.__samples && this.__samples.switch) {
            sw = document.createElement('div');
            sw.className = 'switch';
            scopedAttrs(this.__samples.switch, sw);
            sw.setAttribute('role', 'switch');
            const node = document.createElement('div');
            node.className = 'node';
            scopedAttrs(this.__samples.switchNode, node);
            sw.appendChild(node);
          } else {
            sw = document.createElement('div');
            sw.className = 'sa-sw';
            sw.innerHTML = '<i></i>';
          }
          const sync = () => {
            const on = !!s[def.key];
            sw.classList.toggle('switch-on', on);
            sw.setAttribute('aria-checked', String(on));
            const node = sw.querySelector('.node');
            if (node) node.classList.toggle('node-on', on);
          };
          sw.addEventListener('click', () => {
            s[def.key] = !s[def.key];
            sync();
            commit();
          });
          sync();
          ctl.appendChild(sw);
        } else if (def.type === 'select') {
          const box = document.createElement('div');
          box.className = 'sa-seg';
          for (const [val, text] of def.options) {
            const b = document.createElement('button');
            b.className = 'sa-seg-btn' + (s[def.key] === val ? ' sa-on' : '');
            b.textContent = text;
            b.addEventListener('click', () => {
              s[def.key] = val;
              for (const other of box.querySelectorAll('.sa-seg-btn')) other.classList.toggle('sa-on', other === b);
              commit();
            });
            box.appendChild(b);
          }
          ctl.appendChild(box);
        } else {
          const wrap = document.createElement('div');
          wrap.className = 'sa-ctl';
          const input = document.createElement('input');
          input.type = 'range';
          input.min = String(def.min);
          input.max = String(def.max);
          input.step = String(def.step);
          input.value = String(s[def.key]);
          const val = document.createElement('span');
          val.className = 'sa-num';
          val.textContent = def.fmt(s[def.key]);
          input.addEventListener('input', () => {
            s[def.key] = Number(input.value);
            val.textContent = def.fmt(s[def.key]);
            this.applySettings();
          });
          input.addEventListener('change', commit);
          wrap.appendChild(input);
          wrap.appendChild(val);
          ctl.appendChild(wrap);
        }
      }
    }

    const foot = document.createElement('div');
    foot.className = 'sa-reset';
    const b = document.createElement('button');
    b.textContent = '恢复默认设置';
    b.addEventListener('click', () => {
      this.resetSettings();
      this.toast('已恢复默认设置');
    });
    foot.appendChild(b);
    host.appendChild(foot);
  }

  refreshAppSettings() {
    const host = document.getElementById('sa-plugin-host');
    if (host) this.buildAppForm(host);
  }

  watchSettingsPage() {
    /* 只在真的停在设置页时才轮询；平时不挂定时器，别让一个 1.5s 的空转定时器
       跟着客户端跑一整天。 */
    const check = () => {
      if (location.hash.indexOf('setting') < 0) return;
      this.mountAppSettings();
    };
    const arm = () => {
      check();
      if (this.__settingsTimer) {
        clearInterval(this.__settingsTimer);
        this.__settingsTimer = 0;
      }
      if (location.hash.indexOf('setting') >= 0) {
        this.__settingsTimer = setInterval(check, 1500);
      }
    };
    window.addEventListener('hashchange', () => {
      setTimeout(arm, 350);
      setTimeout(arm, 1200);
    });
    arm();
  }
}

/* ------------------------------------------------------------------ */
/* bootstrap                                                           */
/* ------------------------------------------------------------------ */

if (isDesktopLyricsWindow()) {
  /* 桌面歌词是独立的 desktopLyrics 窗口，走另一条渲染路径：
     不建主界面浮层，只接管它的歌词区 + 背景 */
  if (!window[GLOBAL_KEY]) {
    window[GLOBAL_KEY] = { desktopLyrics: true };
    initDesktopLyrics(amllCssText);
    LOG('desktop-lyrics boot @', Math.round(performance.now()), location.href);
  }
} else if (window[GLOBAL_KEY]) {
  LOG('already installed');
} else {
  const inst = new SodaAmll();
  window[GLOBAL_KEY] = inst;
  inst.hookTransport();
  LOG('boot @', Math.round(performance.now()));
  const boot = () => {
    inst.applySettings();
    inst.watchSettingsPage();
    /* Let the host finish painting before borrowing the network, and let the
       check itself re-arm once a day after that. */
    inst.scheduleUpdateCheck();
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape' && (inst.open || inst.winEl || inst.updEl)) {
          if (inst.updEl) inst.closeUpdatePrompt();
          else if (inst.winEl) inst.closeWindow();
          else if (inst.menuEl) inst.closeMenu();
          else inst.hide();
        } else if (e.ctrlKey && e.altKey && (e.key === 'l' || e.key === 'L')) {
          e.preventDefault();
          inst.toggle();
        }
      },
      true
    );
    LOG('ready', 'v' + VERSION);
  };
  if (document.body) boot();
  else document.addEventListener('DOMContentLoaded', boot);
}
