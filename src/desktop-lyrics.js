/* 桌面歌词（desktopLyrics 窗口）美化 —— 精简版
 *
 * 保留：AMLL 逐字歌词、封面流体背景、左上角封面、左对齐、字重/字号/弹性、
 *       边缘柔化、点击歌词跳转、设置面板（齿轮）
 * 去掉：全屏、歌名、歌手、悬停展开
 */

import {
  LyricPlayer,
  LayoutAlignAnchor,
  BackgroundRender,
  IsolationRenderer,
  MeshGradientRenderer,
} from '@applemusic-like-lyrics/core';

const KEY = 'soda-amll-dl-v3';
const GREET_KEY = 'soda-amll-dl-greet-at';

const DEF = {
  amll: true,
  blur: true,
  scale: true,
  bg: true,
  bgMode: 'flow',
  bgCover: 0.32,
  radius: 16,
  coverPos: 'top-left',
  fontScale: 1,
  lines: 3,
  coverScale: 1,
  edge: true,
  cover: true,
  align: 'left',
  weight: 700,
  spring: 2,
};

function loadCfg() {
  let raw = {};
  try {
    raw = JSON.parse(localStorage.getItem(KEY) || localStorage.getItem('soda-amll-dl-v2') || '{}');
  } catch (e) {
    raw = {};
  }
  const c = Object.assign({}, DEF, raw);
  c.bgCover = Math.min(0.8, Math.max(0, Number(c.bgCover)));
  c.radius = Math.min(28, Math.max(0, Number(c.radius)));
  c.weight = Math.min(900, Math.max(300, Number(c.weight) || DEF.weight));
  c.spring = Math.min(6, Math.max(0, Number(c.spring)));
  ['amll', 'blur', 'scale', 'bg', 'edge', 'cover'].forEach((k) => {
    c[k] = raw[k] === undefined ? DEF[k] : !!raw[k];
  });
  if (c.align !== 'center') c.align = 'left';
  if (c.coverPos !== 'left-center') c.coverPos = 'top-left';
  c.fontScale = Math.min(1.6, Math.max(0.7, Number(c.fontScale) || 1));
  c.lines = Math.min(6, Math.max(2, Math.round(Number(c.lines) || 3)));
  c.coverScale = Math.min(1.8, Math.max(0.5, Number(c.coverScale) || 1));
  if (c.bgMode !== 'soft') c.bgMode = 'flow';
  return c;
}

function saveCfg(c) {
  try {
    localStorage.setItem(KEY, JSON.stringify(c));
  } catch (e) {}
}

export function isDesktopLyricsWindow() {
  try {
    if (/desktopLyrics/i.test(location.href)) return true;
    return !!(document.querySelector('.frame .dragarea') && document.querySelector('.frame .lyrics'));
  } catch (e) {
    return false;
  }
}

/* ---------------- 歌词解析 ---------------- */

function translationMap(cn) {
  const map = new Map();
  if (!cn) return map;
  for (const raw of String(cn).split('\n')) {
    const line = raw.trim();
    const m = /^\[(\d+):(\d+)(?:[.:](\d+))?\](.*)$/.exec(line);
    if (!m) continue;
    const ms = Number(m[1]) * 60000 + Number(m[2]) * 1000 + Number((m[3] || '0').padEnd(3, '0').slice(0, 3));
    map.set(ms, m[4].trim());
  }
  return map;
}

function parseLyrics(content, translations) {
  const out = [];
  if (!content) return out;
  const cn = translationMap(translations && translations.cn);
  const rows = String(content).split('\n').map((s) => s.trim()).filter(Boolean);
  const isKrc = rows.some((l) => /^\[\d+,/.test(l));

  if (isKrc) {
    for (const row of rows) {
      const m = /^\[(\d+),(\d+)\](.*)$/.exec(row);
      if (!m) continue;
      const lineStart = Number(m[1]);
      const lineDur = Number(m[2]);
      const words = [];
      const re = /<(\d+),(\d+),\d+>([^<]*)/g;
      let w;
      while ((w = re.exec(m[3]))) {
        const off = Number(w[1]);
        const dur = Number(w[2]);
        const raw = w[3];
        if (!raw) continue;
        const chars = [...raw];
        const per = chars.length ? dur / chars.length : 0;
        let t = lineStart + off;
        for (const ch of chars) {
          words.push({ word: ch, startTime: t, endTime: t + per });
          t += per;
        }
      }
      if (!words.length) continue;
      out.push({
        startTime: lineStart,
        endTime: lineStart + lineDur,
        translatedLyric: cn.get(lineStart) || '',
        romanLyric: '',
        isBG: false,
        isDuet: false,
        words,
      });
    }
    return out;
  }

  let prev = null;
  for (const row of rows) {
    const m = /^\[(\d+):(\d+)(?:[.:](\d+))?\](.*)$/.exec(row);
    if (!m) continue;
    const ms = Number(m[1]) * 60000 + Number(m[2]) * 1000 + Number((m[3] || '0').padEnd(3, '0').slice(0, 3));
    const text = m[4].trim();
    if (!text) continue;
    const line = {
      startTime: ms,
      endTime: ms + 8000,
      translatedLyric: cn.get(ms) || '',
      romanLyric: '',
      isBG: false,
      isDuet: false,
      words: [{ word: text, startTime: ms, endTime: ms + 8000 }],
    };
    if (prev) prev.endTime = Math.max(prev.startTime + 800, ms);
    out.push(line);
    prev = line;
  }
  return out;
}

/* ---------------- 封面 ---------------- */

function coverUrl(cover) {
  if (!cover) return '';
  if (typeof cover === 'string') return cover;
  if (!cover.uri) return (cover.urls && cover.urls[0]) || '';
  const tpl = cover.template_prefix ? `${cover.template_prefix}-crop-center:600:600.jpg` : 'c5_600x600.jpg';
  return `${(cover.urls && cover.urls[0]) || ''}${cover.uri}~${tpl}`;
}

/* ---------------- 封面图加载 ---------------- */

/* 窗口里封面最大 110px，200px 的源图足够清晰；
   流体背景本身是重度模糊的，柔化背景只取 24px 缩略图，
   所以一律按 200px 请求，比原来 600px 少 89% 的数据量 */
const COVER_PX = 200;

/* 把官方 600x600 的后缀换成小尺寸；不匹配就原样返回 */
function sized(url, size) {
  if (!url || !size) return url;
  let out = url.replace(/-crop-center:\d+:\d+/, `-crop-center:${size}:${size}`);
  if (out === url) out = url.replace(/_(\d+)x(\d+)\./, `_${size}x${size}.`);
  return out;
}

function loadOne(url, cors) {
  return new Promise((resolve) => {
    const img = new Image();
    if (cors) img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

/* 同一张图全局只下载、解码一次：可见封面 / 柔化背景 / 流体背景共用 */
const imgCache = new Map();

function loadCover(url, size) {
  if (!url) return Promise.resolve(null);
  const key = `${size}|${url}`;
  const hit = imgCache.get(key);
  if (hit) return hit;
  const small = sized(url, size);
  let p =
    small && small !== url
      ? loadOne(small, true).then((img) => img || loadOne(url, true))
      : loadOne(url, true);
  p = p.then((img) => {
    /* 失败不留在缓存里，下次换歌还能重试 */
    if (!img) imgCache.delete(key);
    return img;
  });
  imgCache.set(key, p);
  if (imgCache.size > 40) imgCache.delete(imgCache.keys().next().value);
  return p;
}

function thumbOf(img, n) {
  try {
    const cv = document.createElement('canvas');
    cv.width = n;
    cv.height = n;
    cv.getContext('2d').drawImage(img, 0, 0, n, n);
    return cv.toDataURL('image/jpeg', 0.7);
  } catch (e) {
    return '';
  }
}

/* ---------------- 主逻辑 ---------------- */

export function initDesktopLyrics(amllCssText) {
  const cfg = loadCfg();
  const S = {
    baseMs: 0,
    baseAt: 0,
    playing: false,
    durationMs: 0,
    lines: [],
    reportMs: undefined,
    lastContent: null,
    lastSig: null,
    trackKey: '',
    cover: '',
  };

  let player = null;
  let host = null;
  let lyricsEl = null;
  let frame = null;
  let bgEl = null;
  let flowEl = null;
  let flow = null;
  let coverEl = null;
  let tintEl = null;
  let coverBox = null;
  let chrome = null;
  let panel = null;
  let toast = null;
  let raf = 0;
  let lastT = 0;
  let lastCover = '';
  let lastFontSize = 0;
  let needPush = true;
  let locked = false;
  let pushedOnce = false;
  let fontAt = 0;

  function injectCss() {
    const styleId = 'soda-amll-dl-css';
    let el = document.getElementById(styleId);
    if (!el) {
      el = document.createElement('style');
      el.id = styleId;
      document.head.appendChild(el);
    }
    el.textContent = `
html.sa-dl .frame{border-radius:var(--sa-dl-radius,16px)!important;overflow:hidden!important;
  padding:10px!important;
  transition:border-radius .32s ease,background .32s ease}
html.sa-dl.sa-dl-bg .frame{background:transparent!important}

html.sa-dl .sa-dl-bg{position:absolute;inset:0;z-index:0;pointer-events:none;border-radius:inherit;
  overflow:hidden;opacity:0;transition:opacity .5s ease}
html.sa-dl.sa-dl-bg .sa-dl-bg{opacity:1}
html.sa-dl .sa-dl-flow{position:absolute;inset:0;border-radius:inherit;overflow:hidden;
  opacity:0;transition:opacity .6s ease}
html.sa-dl.sa-dl-flow-mode .sa-dl-flow{opacity:1}
html.sa-dl .sa-dl-flow canvas{width:100%!important;height:100%!important;display:block}
html.sa-dl .sa-dl-bg>i{position:absolute;inset:-18%;background-size:cover;background-position:center;
  opacity:0;transition:opacity .5s ease}
html.sa-dl.sa-dl-soft-mode .sa-dl-bg>i{opacity:var(--sa-dl-coverop,.32)}
html.sa-dl .sa-dl-bg>b{position:absolute;inset:0;pointer-events:none;z-index:2;
  background:
    linear-gradient(90deg, rgba(0,0,0,.58) 0%, rgba(0,0,0,.30) 46%, rgba(0,0,0,.06) 100%),
    linear-gradient(180deg, rgba(0,0,0,.28) 0%, rgba(0,0,0,.12) 45%, rgba(0,0,0,.46) 100%)}

html.sa-dl .frame>.lyrics{position:relative;z-index:1;margin:4px 0!important;
  height:calc(var(--sa-dl-lh,72px) * var(--sa-dl-lines,3))!important}
html.sa-dl.sa-dl-on .lyrics>.paragraph,html.sa-dl.sa-dl-on .lyrics>.no-lyric{opacity:0!important}
html.sa-dl .sa-dl-host{position:absolute;inset:0;z-index:2}
html.sa-dl .sa-dl-host .amll-lyric-player{width:100%;height:100%;contain:layout style;
  font-family:"PingFang SC","SA PingFang","Microsoft YaHei",system-ui,sans-serif!important;
  --amll-lp-line-width-aspect:1;--amll-lp-line-padding-x:0;
  mix-blend-mode:normal!important;
  text-shadow:0 1px 3px rgba(0,0,0,.55),0 0 22px rgba(0,0,0,.35)}
html.sa-dl .sa-dl-host [class*="lyricLineWrapper"]{align-items:center!important;cursor:pointer}
html.sa-dl .sa-dl-host [class*="lyricLine"]{text-align:center;font-weight:var(--sa-dl-weight,700);
  white-space:normal!important;overflow-wrap:anywhere;word-break:break-word}
html.sa-dl .sa-dl-host [class*="lyricLineWrapper"]{width:100%!important}
html.sa-dl.sa-dl-left .sa-dl-host [class*="lyricLineWrapper"]{align-items:flex-start!important}
html.sa-dl.sa-dl-left .sa-dl-host [class*="lyricLine"]{text-align:left}
html.sa-dl .sa-dl-host [class*="lyricLine"] *{font-weight:inherit}

html.sa-dl .sa-dl-cover{position:absolute;left:14px;top:8px;z-index:3;pointer-events:none;
  width:var(--sa-dl-cover-size,56px);height:var(--sa-dl-cover-size,56px);
  border-radius:10px;
  background-size:cover;background-position:center;opacity:0;transform:scale(.94);
  box-shadow:0 10px 24px rgba(0,0,0,.38),inset 0 0 0 1px rgba(255,255,255,.10);
  transition:opacity .42s ease,transform .42s cubic-bezier(.16,1,.3,1)}
html.sa-dl.sa-dl-cover-on .sa-dl-cover{opacity:1;transform:none}
html.sa-dl.sa-dl-cover-on .sa-dl-host{left:calc(var(--sa-dl-cover-size,56px) + 26px)}
html.sa-dl.sa-dl-cover-on.sa-dl-cover-lc .sa-dl-cover{left:14px;top:50%;transform:translateY(-50%)}
html.sa-dl.sa-dl-cover-on.sa-dl-cover-lc .sa-dl-host{top:0}

html.sa-dl.sa-dl-on .sa-dl-host{-webkit-mask-image:linear-gradient(180deg,
  transparent 0%, #000 7%, #000 93%, transparent 100%);
  mask-image:linear-gradient(180deg, transparent 0%, #000 7%, #000 93%, transparent 100%)}
html.sa-dl.sa-dl-on.sa-dl-nomask .sa-dl-host{-webkit-mask-image:none;mask-image:none}

html.sa-dl .sa-dl-chrome{display:flex;align-items:center;gap:2px;-webkit-app-region:no-drag}
html.sa-dl.sa-dl-locked .sa-dl-chrome{display:none!important}
html.sa-dl .frame>.sa-dl-chrome{position:absolute;right:8px;bottom:8px;z-index:6}
html.sa-dl .sa-dl-btn{font-family:"PingFang SC","SA PingFang","Microsoft YaHei",system-ui,sans-serif;
  width:32px;height:32px;display:flex;align-items:center;justify-content:center;border-radius:8px;
  cursor:pointer;color:#ffffff80;font-size:15px;transition:background .18s ease,color .18s ease}
html.sa-dl .sa-dl-btn:hover{color:#fff;background:#ffffff1a}

html.sa-dl .sa-dl-backdrop{position:absolute;inset:0;z-index:6;display:none;
  background:transparent;pointer-events:auto;-webkit-app-region:no-drag}
html.sa-dl .sa-dl-backdrop.on{display:block}
html.sa-dl .sa-dl-panel{font-family:"PingFang SC","SA PingFang","Microsoft YaHei",system-ui,sans-serif;
  position:absolute;right:8px;top:30px;z-index:7;width:320px;
  max-height:calc(100% - 46px);overflow-y:auto;overscroll-behavior:contain;
  padding:8px 11px;border-radius:12px;background:rgba(24,24,27,.97);color:#fff;
  border:1px solid rgba(255,255,255,.12);box-shadow:0 18px 48px rgba(0,0,0,.55);
  -webkit-app-region:no-drag;display:none;grid-template-columns:1fr 1fr;column-gap:12px;
  align-content:start;opacity:0;transform:translateY(-6px) scale(.96);transform-origin:right top;
  transition:opacity .2s ease,transform .2s cubic-bezier(.16,1,.3,1)}
html.sa-dl .sa-dl-panel.on{display:grid;opacity:1;transform:none}
html.sa-dl .sa-dl-panel h4{grid-column:1/-1;margin:0 0 4px;font-size:11px;font-weight:600;
  color:#fff;opacity:.9;letter-spacing:.02em}
html.sa-dl .sa-dl-row{display:flex;align-items:center;justify-content:space-between;
  height:17px;font-size:10px;color:#fff9;gap:6px}
html.sa-dl .sa-dl-row span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
html.sa-dl .sa-dl-row input[type=range]{width:56px;height:11px;accent-color:#fff}
html.sa-dl .sa-dl-row input[type=checkbox]{width:12px;height:12px;accent-color:#fff}
html.sa-dl .sa-dl-row select{background:#2a2a2e;color:#fff;border:1px solid #ffffff26;
  border-radius:5px;font-size:10px;padding:1px 3px;outline:none}
html.sa-dl .sa-dl-sep{grid-column:1/-1;height:1px;background:rgba(255,255,255,.10);margin:3px 0}
html.sa-dl .sa-dl-reset{margin-top:6px;text-align:center;font-size:10px;color:#fff7;cursor:pointer}
html.sa-dl .sa-dl-reset:hover{color:#fff}

html.sa-dl .sa-dl-toast{position:absolute;left:50%;top:46%;z-index:9;pointer-events:none;
  transform:translate(-50%,-50%) scale(.92);opacity:0;white-space:nowrap;
  font-size:var(--sa-dl-toast-size,20px);font-weight:700;letter-spacing:.06em;
  color:#fff;padding:.34em 1.05em;border-radius:999px;
  background:rgba(10,10,12,.88);border:1px solid rgba(255,255,255,.16);
  box-shadow:0 10px 34px rgba(0,0,0,.45);
  filter:blur(0);transition:opacity .34s ease,filter .34s ease,transform .34s cubic-bezier(.16,1,.3,1)}
html.sa-dl .sa-dl-toast.on{opacity:1;transform:translate(-50%,-50%) scale(1)}
html.sa-dl .sa-dl-toast.out{opacity:0;filter:blur(10px);transform:translate(-50%,-50%) scale(.8)}
`;
  }

  function applyCssVars() {
    const root = document.documentElement;
    root.classList.add('sa-dl');
    root.style.setProperty('--sa-dl-radius', `${cfg.radius}px`);
    root.style.setProperty('--sa-dl-coverop', String(cfg.bgCover));
    root.style.setProperty('--sa-dl-weight', String(cfg.weight));
    root.style.setProperty('--sa-dl-lines', String(cfg.lines));
    root.classList.toggle('sa-dl-bg', !!cfg.bg);
    root.classList.toggle('sa-dl-nomask', !cfg.edge);
    root.classList.toggle('sa-dl-cover-on', !!cfg.cover);
    root.classList.toggle('sa-dl-left', cfg.align === 'left');
    root.classList.toggle('sa-dl-flow-mode', cfg.bg && cfg.bgMode === 'flow');
    root.classList.toggle('sa-dl-soft-mode', cfg.bg && cfg.bgMode === 'soft');
    if (frame) frame.style.borderRadius = `${cfg.radius}px`;
    root.classList.toggle('sa-dl-cover-lc', cfg.coverPos === 'left-center');
    if (coverBox) coverBox.style.borderRadius = '10px';
    if (cfg.bg && cfg.bgMode === 'flow') ensureFlow();
    /* 背景样式 / 封面开关变了就重新套一次；没变则直接跳过（图片有缓存） */
    if (lastCover) setCover(lastCover);
    applySpring();
    /* 暂停状态下改设置也要刷新一帧 */
    kick(1200);
  }

  function ensureFlow() {
    if (flow || !bgEl) return;
    if (flowEl) return;
    flowEl = document.createElement('i');
    flowEl.className = 'sa-dl-flow';
    bgEl.insertBefore(flowEl, tintEl || null);
    try {
      let render = null;
      if (IsolationRenderer.isSupported()) {
        render = BackgroundRender.new(IsolationRenderer);
        try {
          render.getRenderer().setOptions({ lightWave: false, dithering: true });
        } catch (e) {}
      } else if (MeshGradientRenderer.isSupported()) {
        render = BackgroundRender.new(MeshGradientRenderer);
      }
      if (!render) throw new Error('WebGL unavailable');
      const el = render.getElement();
      el.style.zIndex = '';
      el.style.contain = '';
      el.style.pointerEvents = '';
      flowEl.appendChild(el);
      render.setRenderScale(0.55);
      render.setFlowSpeed(1.2);
      render.resume();
      flow = render;
      if (lastCover) setCover(lastCover, true);
    } catch (e) {
      window.__saDlFlowErr = String((e && e.message) || e);
      flowEl.style.display = 'none';
    }
  }

  function buildBg() {
    if (!frame || bgEl) return;
    bgEl = document.createElement('div');
    bgEl.className = 'sa-dl-bg';
    coverEl = document.createElement('i');
    tintEl = document.createElement('b');
    bgEl.appendChild(coverEl);
    bgEl.appendChild(tintEl);
    frame.insertBefore(bgEl, frame.firstChild);
  }

  let coverSize = 0;

  function updateCoverSize(fontPx) {
    /* 小窗口里封面最多占 34% 高度，并且不超过字号的两倍，避免吃满歌词区 */
    const h = window.innerHeight || 150;
    const text = fontPx || appFontSize() || 24;
    const byH = Math.round(h * 0.46);
    const byText = Math.round(text * 2.6);
    /* 基准 40–60px，再按「封面大小」缩放，最终限制在 24–110px */
    const base = Math.max(40, Math.min(60, Math.min(byH, byText)));
    const size = Math.max(24, Math.min(110, Math.round(base * cfg.coverScale)));
    if (size === coverSize) return;
    coverSize = size;
    if (coverBox) coverBox.style.setProperty('--sa-dl-cover-size', `${size}px`);
  }

  function buildCover() {
    if (!frame || coverBox) return;
    coverBox = document.createElement('div');
    coverBox.className = 'sa-dl-cover';
    updateCoverSize();
    frame.appendChild(coverBox);
  }

  /* 封面：按当前模式只做真正需要的那部分工作。
     流体模式不需要柔化层，柔化模式不需要流体层，默认模式两者只用一个。 */
  let coverTok = 0;
  let coverSig = '';

  function setCover(url, force) {
    if (!url) return;
    lastCover = url;
    const needFlow = !!cfg.bg && cfg.bgMode === 'flow';
    const needSoft = !!cfg.bg && cfg.bgMode === 'soft';
    const needBox = !!cfg.cover;
    const sig = `${url}|${needFlow ? 1 : 0}|${needSoft ? 1 : 0}|${needBox ? 1 : 0}`;
    if (!force && sig === coverSig) return;
    coverSig = sig;
    const tok = ++coverTok;
    if (!needFlow && !needSoft && !needBox) return;

    loadCover(url, COVER_PX).then((img) => {
      if (tok !== coverTok) return;
      if (!img) {
        /* CDN 不给 CORS 时，至少保证可见封面能显示出来 */
        if (needBox && coverBox) coverBox.style.backgroundImage = `url("${url.replace(/["\\]/g, '')}")`;
        return;
      }
      const safe = img.src.replace(/["\\]/g, '');
      if (needBox && coverBox) coverBox.style.backgroundImage = `url("${safe}")`;
      if (needSoft && coverEl) {
        const small = thumbOf(img, 24);
        if (small) coverEl.style.backgroundImage = `url("${small}")`;
      }
      if (needFlow && flow) {
        try {
          flow.setAlbum(img);
        } catch (e) {}
      }
    });
  }

  function ensurePlayer() {
    if (!lyricsEl) return;
    if (!host) {
      host = document.createElement('div');
      host.className = 'sa-dl-host';
      lyricsEl.appendChild(host);
    }
    if (!player) {
      player = new LyricPlayer();
      player.setAlignAnchor(LayoutAlignAnchor.Center);
      player.setEnableBlur(!!cfg.blur);
      player.setEnableScale(!!cfg.scale);
      const el = player.getElement();
      el.style.width = '100%';
      el.style.height = '100%';
      host.appendChild(el);
      window.__saDlPlayer = player;
      try {
        player.resume();
      } catch (e) {}
      try {
        if (typeof player.onPageShow === 'function') player.onPageShow();
        else player.isPageVisible = true;
      } catch (e) {}
      try {
        window.dispatchEvent(new Event('pageshow'));
      } catch (e) {}
      try {
        if (S.playing) player.resume();
        else player.pause();
      } catch (e) {}
      applySpring();
    }
  }

  function applySpring() {
    if (!player) return;
    const s = cfg.spring;
    try {
      player.setLinePosYSpringParams({
        mass: 1,
        damping: Math.max(4, 16 - s * 2),
        stiffness: Math.max(36, 100 - s * 10.7),
      });
    } catch (e) {}
  }

  /* ---------------- 数据 ---------------- */

  function hookTransport() {
    const tp = window.transportPort;
    if (!tp || typeof tp.receiveTransport !== 'function') {
      setTimeout(hookTransport, 300);
      return;
    }
    if (!tp.__amllFanout) {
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
    }

    const cbKeys = new Map();
    const reqKeys = new Map();
    /* our own `get` requests: the host answers those on `method.return`, which
       is the only way a window that opened mid-song ever gets a snapshot */
    const pullIds = new Set();
    try {
      const origSend = tp.sendTransport.bind(tp);
      tp.sendTransport = function (data) {
        try {
          if (data && data.type === 'method.invoke' && data.toServiceId === 'sharedState') {
            const key = data.arguments && data.arguments[0];
            if (data.methodName === 'onUpdate' && data.callbacks && key) {
              Object.keys(data.callbacks).forEach((i) => {
                const cid = data.callbacks[i];
                if (cid) cbKeys.set(String(cid), key);
              });
            } else if (data.methodName === 'get' && data.requestId && key) {
              reqKeys.set(String(data.requestId), key);
            }
          }
        } catch (e) {}
        return origSend(data);
      };
    } catch (e) {}

    tp.receiveTransport((msg) => {
      try {
        if (!msg) return msg;
        window.__saDlMsgN = (window.__saDlMsgN || 0) + 1;
        if (msg.type === 'method.callback' && msg.serviceId === 'sharedState') {
          const key = cbKeys.get(String(msg.callbackId));
          const arg = msg.arguments && msg.arguments[0];
          if (key === 'player' || (arg && typeof arg === 'object' && 'mediaDetail' in arg)) ingest(arg);
        } else if (msg.type === 'method.return' && msg.return && msg.return.type === 'success') {
          const id = String(msg.requestId);
          const key = reqKeys.get(id) || (pullIds.has(id) ? 'player' : '');
          if (key === 'player') {
            pullIds.delete(id);
            ingest(msg.return.result);
          }
        }
      } catch (e) {
        if (!window.__saDlErr) window.__saDlErr = 'transport: ' + e;
      }
      return msg;
    });
    window.__saDlTransport = true;

    /* 这个窗口可能是歌曲播到一半才打开的：宿主不会为新来的订阅者重推一次，
       所以自己伸手要一份当前快照。服务还没起来就隔一会儿再要，最多几次。 */
    let tries = 0;
    const pull = () => {
      if (S.lastContent || tries >= 6) return;
      tries += 1;
      const id = 'sa-dl-pull-' + Date.now() + '-' + Math.floor(Math.random() * 1e6);
      pullIds.add(id);
      if (pullIds.size > 16) pullIds.delete(pullIds.values().next().value);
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
      setTimeout(pull, tries < 3 ? 350 : 1200);
    };
    pull();
  }

  /* 清空歌词：交还给原生显示（官方在无歌词时有「暂无歌词」占位） */
  function clearLyrics() {
    S.lines = [];
    S.lastContent = null;
    S.lastSig = null;
    needPush = false;
    pushedOnce = false;
    window.__saDlLines = 0;
    window.__saDlClears = (window.__saDlClears || 0) + 1;
    if (player) {
      try {
        player.setLyricLines([], 0);
      } catch (e) {}
    }
    document.documentElement.classList.remove('sa-dl-on');
  }

  /* 纯音乐可能没有封面，别让上一首的封面留在框里 */
  function clearCover() {
    lastCover = '';
    if (coverBox) coverBox.style.backgroundImage = '';
    if (coverEl) coverEl.style.backgroundImage = '';
  }

  function ingest(s) {
    if (!s || typeof s !== 'object') return;
    S.durationMs = (s.durationSeconds || 0) * 1000;
    const raw = (s.progressSeconds || 0) * 1000;
    const ms = S.durationMs ? Math.min(raw, S.durationMs) : raw;
    const now = performance.now();

    if (S.reportMs === undefined || ms !== S.reportMs) {
      const est = S.playing ? S.baseMs + (now - S.baseAt) : S.baseMs;
      S.reportMs = ms;
      if (!(ms < est && est - ms < 500)) {
        S.baseMs = ms;
        S.baseAt = now;
      }
    }
    const wasPlaying = S.playing;
    S.playing = !!s.isPlaying && !s.isLoading;
    if (player && wasPlaying !== S.playing) {
      try {
        if (S.playing) player.resume();
        else player.pause();
      } catch (e) {}
    }
    /* 播放状态变了就得重新跑起来；暂停时循环可能已经停了 */
    if (S.playing !== wasPlaying) wake();

    const md = s.mediaDetail || {};
    const pl = md.playable || {};
    const key = pl.key || pl.id || md.id || pl.name || md.name || '';
    const trackChanged = !!key && key !== S.trackKey;
    if (key) S.trackKey = key;

    const url = coverUrl(pl.cover_url);
    if (url && url !== S.cover) {
      S.cover = url;
      setCover(url);
    } else if (!url && trackChanged) {
      S.cover = '';
      clearCover();
    }

    const lyric = md.lyrics;
    const content = (lyric && lyric.content) || '';
    if (!content) {
      /* 纯音乐 / 暂无歌词：必须把上一首的歌词清掉，否则会原封不动串到这一首里。
         切歌途中（isLoading）先不动，等加载结束再确认。 */
      if (S.lines.length && (trackChanged || !s.isLoading)) clearLyrics();
      return;
    }
    /* 歌词正文和翻译是分两次到的：只比对正文的话，翻译晚到的那一份永远进不来，
       窗口里就只剩原文。签名把翻译也算进去。 */
    const tr = (lyric && lyric.translations) || {};
    const sig = `${content.length}|${(tr.cn || '').length}|${(tr.roma || tr.romalrc || tr.roman || '').length}`;
    if (sig === S.lastSig) return;

    const parsed = parseLyrics(content, lyric.translations);
    S.lastContent = content;
    S.lastSig = sig;
    if (!parsed.length) {
      /* 有歌词文本但解析不出任何一行（纯音乐占位之类），同样清掉 */
      if (S.lines.length) clearLyrics();
      return;
    }
    S.lines = parsed;
    needPush = true;
    window.__saDlLines = parsed.length;
    /* 循环可能正停着（暂停中），新歌词到了得把它叫起来推一次 */
    wake();
  }

  function seekSeconds(sec) {
    const tp = window.transportPort;
    if (!tp || typeof tp.sendTransport !== 'function') return;
    try {
      tp.sendTransport({
        type: 'method.invoke',
        fromWorkerId: 'rendererLyrics',
        toServiceId: 'player',
        methodName: 'seekSeconds',
        requestId: 'sa-dl-seek-' + Date.now() + '-' + Math.floor(Math.random() * 1e6),
        arguments: [sec, true],
        callbacks: {},
      });
    } catch (e) {}
  }

  function bindSeek() {
    if (!host) return;
    host.addEventListener(
      'click',
      (e) => {
        if (locked) return;
        const wrap = e.target && e.target.closest ? e.target.closest('[class*="lyricLineWrapper"]') : null;
        if (!wrap) return;
        const text = (wrap.textContent || '').replace(/\s+/g, '').trim();
        if (!text) return;
        let idx = -1;
        for (let i = 0; i < S.lines.length; i++) {
          const t = S.lines[i].words.map((w) => w.word).join('').replace(/\s+/g, '');
          if (t && (t === text || text.indexOf(t) >= 0 || t.indexOf(text) >= 0)) {
            idx = i;
            break;
          }
        }
        if (idx < 0) return;
        const target = S.lines[idx].startTime;
        S.baseMs = target;
        S.baseAt = performance.now();
        if (player) {
          try {
            player.setCurrentTime(target, true);
          } catch (err) {}
        }
        /* 暂停时点击跳转也要刷新出来 */
        kick(1200);
        seekSeconds(target / 1000);
      },
      true
    );
  }

  function nowMs() {
    if (!S.playing) return S.baseMs;
    const t = S.baseMs + (performance.now() - S.baseAt);
    return S.durationMs ? Math.min(t, S.durationMs) : t;
  }

  function appFontSize() {
    if (!frame) return 0;
    /* 官方模板里第一个 .paragraph 是空的占位容器，没有字号；
       必须跳过它，取真正带字号的那些行 */
    let best = 0;
    const ps = frame.querySelectorAll('.paragraph');
    for (let i = 0; i < ps.length; i++) {
      const el = ps[i];
      if (el.classList.contains('placeholder')) continue;
      const v = parseFloat(getComputedStyle(el).fontSize);
      if (isFinite(v) && v > best) best = v;
    }
    if (!best) {
      const l = frame.querySelector('.paragraph .line, .line');
      if (l) {
        const v2 = parseFloat(getComputedStyle(l).fontSize);
        if (isFinite(v2)) best = v2;
      }
    }
    return best;
  }

  function syncFont(t) {
    if (document.hidden) return;
    if (t && fontAt && t - fontAt < 2000 && lastFontSize) return;
    if (t) fontAt = t;
    /* 以官方「桌面歌词 → 字体大小」为基准，再乘插件自己的倍数 */
    const base = appFontSize() || 24;
    const px = Math.round(base * cfg.fontScale);
    if (px !== lastFontSize) {
      lastFontSize = px;
      if (host) host.style.setProperty('--amll-lp-font-size', `${px}px`);
      document.documentElement.style.setProperty('--sa-dl-lh', `${Math.round(px * 1.5)}px`);
    }
    /* 字号已经读过了，直接传给封面尺寸，避免再触发一次强制样式计算 */
    updateCoverSize(base);
  }

  function syncLocked() {
    const now = !!(frame && frame.classList.contains('locked'));
    if (now === locked) return;
    locked = now;
    document.documentElement.classList.toggle('sa-dl-locked', locked);
    if (locked) closePanel();
  }

  /* ---------------- 空转治理 ----------------
   * 稳态下逐帧 JS 只占 16.7ms 预算的 1%~4%，真正贵的是「没人看的时候还在烧」：
   * 流体背景的 WebGL 常驻、以及暂停后仍在逐帧推进 AMLL。
   * 这里让它们在该停的时候停掉。 */
  let settleUntil = 0;
  let flowRunning = true;
  let rafOn = false;
  let idleTimer = 0;

  /* 需要重排 / 重绘时踢一脚，保证暂停状态下改设置也能刷新 */
  function kick(ms) {
    const until = performance.now() + (ms || 1200);
    if (until > settleUntil) settleUntil = until;
    wake();
  }

  /* 循环完全停下来之后，任何会改变画面的事情都要从这里把它叫醒。
     暂停且弹簧已经收敛时，这个窗口本来就没有逐帧跑的必要——让它彻底停掉，
     而不是留一个每帧只做两次 classList 查询的空转回调。 */
  function wake() {
    if (idleTimer) {
      clearInterval(idleTimer);
      idleTimer = 0;
    }
    if (rafOn) return;
    rafOn = true;
    lastT = 0;
    raf = requestAnimationFrame(loop);
  }

  /* 循环停着的时候，还有两件事必须继续跟：宿主窗口的「锁定」状态，和官方
     设置里的「桌面歌词字号」。它们都由宿主在窗口外改，插件收不到事件。
     用 500ms 的低频心跳代替 60fps 的空转——查一次 classList 而已。 */
  function idleCheck() {
    try {
      const was = locked;
      syncLocked();
      if (locked !== was) {
        kick(600);
        return;
      }
      /* 字号变了才值得重新排版；syncFont 自己有 2s 的节流 */
      const base = appFontSize();
      if (base && Math.round(base * cfg.fontScale) !== lastFontSize) kick(600);
    } catch (e) {}
  }

  function setFlowRunning(run) {
    if (!flow || flowRunning === run) return;
    flowRunning = run;
    try {
      if (run) flow.resume();
      else flow.pause();
    } catch (e) {}
  }

  function loop(t) {
    try {
      const dt = lastT ? Math.min(64, t - lastT) : 16;
      lastT = t;
      syncLocked();

      const visible = !document.hidden;
      /* 播放中一直推进；暂停后弹簧还要收敛一小会儿，之后就不必再逐帧跑了 */
      if (S.playing) settleUntil = t + 1500;
      const needFrame = S.playing || t < settleUntil;

      if (player && cfg.amll) {
        if (needPush && host && host.clientWidth > 8 && S.lines.length) {
          const now = nowMs();
          const first = S.lines[0].startTime;
          player.setLyricLines(S.lines, now < first ? first : now);
          player.setCurrentTime(now, true);
          needPush = false;
          pushedOnce = true;
          document.documentElement.classList.add('sa-dl-on');
          kick(1500);
        }
        if (pushedOnce && visible && needFrame) {
          player.setCurrentTime(nowMs());
          syncFont(t);
          /* 字级高亮靠它往前走 */
          player.update(dt);
        }
      }
      /* 流体背景：看不见、或者歌没在放，就停掉，别白烧 GPU */
      setFlowRunning(visible && (S.playing || t < settleUntil));
    } catch (e) {
      if (!window.__saDlErr) window.__saDlErr = String((e && e.stack) || e);
    }
    /* 没有任何东西还需要下一帧：停掉循环，改由低频心跳盯着锁定状态和字号。
       注意要在循环体之后判断——本帧可能刚刚推了歌词并 kick 过。 */
    if (!S.playing && t >= settleUntil) {
      rafOn = false;
      raf = 0;
      setFlowRunning(false);
      if (!idleTimer) idleTimer = setInterval(idleCheck, 500);
      return;
    }
    raf = requestAnimationFrame(loop);
  }

  function greet() {
    if (!frame) return;
    let last = 0;
    try {
      last = Number(localStorage.getItem(GREET_KEY)) || 0;
    } catch (e) {}
    const force = /[?&]greet=1/.test(location.search);
    if (!force && last > 0 && Math.abs(Date.now() - last) < 30 * 60 * 1000) return;
    try {
      localStorage.setItem(GREET_KEY, String(Date.now()));
    } catch (e) {}
    toast = document.createElement('div');
    toast.className = 'sa-dl-toast';
    toast.textContent = 'SodaGlow 已注入';
    const size = Math.max(14, Math.round((window.innerHeight || 120) * 0.13));
    toast.style.setProperty('--sa-dl-toast-size', `${size}px`);
    frame.appendChild(toast);
    void toast.offsetWidth;
    toast.classList.add('on');
    setTimeout(() => {
      if (!toast) return;
      toast.classList.remove('on');
      toast.classList.add('out');
      setTimeout(() => {
        try {
          toast.remove();
        } catch (e) {}
        toast = null;
      }, 420);
    }, 820);
  }

  function makeBtn(text, title, fn) {
    const b = document.createElement('div');
    b.className = 'sa-dl-btn';
    b.textContent = text;
    b.title = title;
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      if (locked) return;
      fn();
    });
    return b;
  }

  function buildChrome() {
    if (!frame || chrome) return;
    chrome = document.createElement('div');
    chrome.className = 'sa-dl-chrome';
    const gear = makeBtn('⚙', '桌面歌词美化', () => {
      if (panel && panel.classList.contains('on')) closePanel();
      else openPanel();
    });
    chrome.appendChild(gear);
    const slot = frame.querySelector('.controls .right') || frame.querySelector('.controls');
    (slot || frame).appendChild(chrome);
  }

  /* ---------------- 面板 ---------------- */

  function row(label, node) {
    const d = document.createElement('div');
    d.className = 'sa-dl-row';
    const s = document.createElement('span');
    s.textContent = label;
    d.appendChild(s);
    d.appendChild(node);
    return d;
  }

  function toggle(key, onChange) {
    const i = document.createElement('input');
    i.type = 'checkbox';
    i.checked = !!cfg[key];
    i.addEventListener('change', () => {
      cfg[key] = i.checked;
      saveCfg(cfg);
      onChange && onChange();
    });
    return i;
  }

  function slider(key, min, max, step, onChange) {
    const i = document.createElement('input');
    i.type = 'range';
    i.min = String(min);
    i.max = String(max);
    i.step = String(step);
    i.value = String(cfg[key]);
    i.addEventListener('input', () => {
      cfg[key] = Number(i.value);
      saveCfg(cfg);
      onChange && onChange();
    });
    return i;
  }

  function select(key, options, onChange) {
    const s = document.createElement('select');
    options.forEach(([v, label]) => {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = label;
      if (cfg[key] === v) o.selected = true;
      s.appendChild(o);
    });
    s.addEventListener('change', () => {
      cfg[key] = s.value;
      saveCfg(cfg);
      onChange && onChange();
    });
    return s;
  }

  let backdrop = null;

  function ensureBackdrop(on) {
    if (!frame) return;
    if (on) {
      if (!backdrop) {
        backdrop = document.createElement('div');
        backdrop.className = 'sa-dl-backdrop';
        /* 拖拽区不会派发鼠标事件，必须自己铺一层可点击的遮罩 */
        backdrop.addEventListener('mousedown', (e) => {
          e.stopPropagation();
          closePanel();
        });
        frame.appendChild(backdrop);
      }
      backdrop.classList.add('on');
    } else if (backdrop) {
      backdrop.classList.remove('on');
    }
  }

  function openPanel() {
    if (!panel) buildPanel();
    panel.classList.add('on');
    ensureBackdrop(true);
  }

  function closePanel() {
    if (panel) panel.classList.remove('on');
    ensureBackdrop(false);
  }

  function buildPanel() {
    if (!frame || panel) return;
    panel = document.createElement('div');
    panel.className = 'sa-dl-panel';
    const h = document.createElement('h4');
    h.textContent = '桌面歌词美化';
    panel.appendChild(h);

    panel.appendChild(row('AMLL 动效', toggle('amll', () => {
      applyCssVars();
      if (cfg.amll) {
        ensurePlayer();
        needPush = true;
      } else {
        document.documentElement.classList.remove('sa-dl-on');
        pushedOnce = false;
      }
    })));
    panel.appendChild(row('模糊', toggle('blur', () => player && player.setEnableBlur(!!cfg.blur))));
    panel.appendChild(row('对齐', select('align', [['left', '左对齐'], ['center', '居中']], () => applyCssVars())));
    panel.appendChild(row('字号', slider('fontScale', 0.7, 1.6, 0.05, () => {
      lastFontSize = 0;
      syncFont();
    })));

    panel.appendChild(row('歌词行数', slider('lines', 2, 6, 1, () => {
      applyCssVars();
      lastFontSize = 0;
      syncFont();
    })));
    panel.appendChild(row('字重', slider('weight', 300, 900, 100, () => applyCssVars())));
    panel.appendChild(row('弹性', slider('spring', 0, 6, 0.1, () => applySpring())));
    panel.appendChild(row('边缘柔化', toggle('edge', () => applyCssVars())));

    const sep = document.createElement('div');
    sep.className = 'sa-dl-sep';
    panel.appendChild(sep);

    panel.appendChild(row('专辑封面', toggle('cover', () => applyCssVars())));
    panel.appendChild(row('封面位置', select('coverPos', [['top-left', '左上角'], ['left-center', '左侧居中']], () => applyCssVars())));
    panel.appendChild(row('封面大小', slider('coverScale', 0.5, 1.8, 0.05, () => {
      coverSize = 0;
      updateCoverSize();
    })));
    panel.appendChild(row('背景', toggle('bg', () => applyCssVars())));
    panel.appendChild(row('背景样式', select('bgMode', [['flow', '流体'], ['soft', '柔化']], () => applyCssVars())));
    panel.appendChild(row('圆角', slider('radius', 0, 26, 1, () => applyCssVars())));

    const reset = document.createElement('div');
    reset.className = 'sa-dl-reset';
    reset.textContent = '恢复默认';
    reset.addEventListener('click', () => {
      Object.assign(cfg, DEF);
      saveCfg(cfg);
      applyCssVars();
      lastFontSize = 0;
      syncFont();
      if (lastCover) setCover(lastCover);
      if (player) {
        player.setEnableBlur(!!cfg.blur);
        player.setEnableScale(!!cfg.scale);
      }
      try {
        panel.remove();
      } catch (e) {}
      panel = null;
      buildPanel();
      panel.classList.add('on');
      ensureBackdrop(true);
    });
    frame.appendChild(panel);
  }

  function bindDismiss() {
    document.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape' && panel && panel.classList.contains('on')) {
          closePanel();
        }
      },
      true
    );
    frame.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (locked) return;
      openPanel();
    });
    document.addEventListener(
      'mousedown',
      (e) => {
        if (!panel || !panel.classList.contains('on')) return;
        if (panel.contains(e.target) || (chrome && chrome.contains(e.target))) return;
        closePanel();
      },
      true
    );
  }

  function waitForDom(retries) {
    frame = document.querySelector('.frame');
    lyricsEl = frame && frame.querySelector('.lyrics');
    if (frame && lyricsEl) {
      injectCss();
      buildBg();
      buildCover();
      buildChrome();
      bindDismiss();
      applyCssVars();
      if (cfg.amll) ensurePlayer();
      if (host && window.ResizeObserver) {
        let lastW = 0;
        new ResizeObserver(() => {
          const w = host.clientWidth;
          if (w !== lastW) {
            lastW = w;
            needPush = true;
            /* 宽度变了要重新排歌词，循环可能正停着 */
            wake();
          }
        }).observe(host);
      }
      hookTransport();
      bindSeek();
      /* 诊断信息默认不写（每 1.5s 改一次 dataset 会触发属性变更）；
         需要时在地址后加 ?diag=1 打开 */
      if (/[?&]diag=1/.test(location.search)) {
        setInterval(() => {
          try {
            document.documentElement.dataset.saDiag = [
            'tp=' + (window.__saDlTransport ? 1 : 0),
            'msg=' + (window.__saDlMsgN || 0),
            'lines=' + S.lines.length,
            'clr=' + (window.__saDlClears || 0),
            'push=' + (pushedOnce ? 1 : 0),
            'flow=' + (flow ? 1 : 0),
            'play=' + (S.playing ? 1 : 0),
            'off=' + (lastFontSize || 0),
            'pos=' + Math.round(nowMs()),
            'err=' + (window.__saDlErr || window.__saDlFlowErr || ''),
            ].join(',');
          } catch (e) {}
        }, 1500);
      }
      /* 窗口被隐藏时立刻停掉流体背景，别等下一帧 */
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) setFlowRunning(false);
        else kick(800);
      });
      greet();
      wake();
      return;
    }
    if (retries > 0) setTimeout(() => waitForDom(retries - 1), retries > 30 ? 50 : 300);
  }

  if (amllCssText) {
    const s = document.createElement('style');
    s.id = 'soda-amll-dl-amllcss';
    s.textContent = amllCssText;
    document.head.appendChild(s);
  }

  waitForDom(40);
  return { cfg, get player() { return player; } };
}
