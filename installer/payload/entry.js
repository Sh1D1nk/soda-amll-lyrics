/* Replacement for resources/app.asar!/entry.js.
   Wraps the original entry.node and adds the two hooks the lyric overlay needs.
   Contains no debug bridge: this file ships to end users. */
const __amllFs = require('fs');
const __amllPath = require('path');
const __amllElectron = require('electron');
const __amllOrig = require('./entry.node');

/* The host writes its renderer preload to <temp>/sodamusic-preloads/<id>.js at
   window-creation time. That preload exposes window.transportPort with a
   single-slot receiveTransport, so whoever registers last wins. Append a
   fan-out there so the app and the lyric overlay both keep receiving state. */
(function __patchPreload() {
  const FANOUT = `
;(function () {
  var tp = window.transportPort;
  if (!tp || typeof tp.receiveTransport !== 'function' || tp.__amllFanout) return;
  var orig = tp.receiveTransport;
  var cbs = [];
  var installed = false;
  tp.receiveTransport = function (cb) {
    if (typeof cb !== 'function' || cbs.indexOf(cb) >= 0) return;
    cbs.push(cb);
    if (!installed) {
      installed = true;
      orig(function (msg) {
        for (var i = 0; i < cbs.length; i++) { try { cbs[i](msg); } catch (e) {} }
        return msg;
      });
    }
  };
  tp.__amllFanout = true;
})();
`;
  const isPreload = (p) => typeof p === 'string' && p.indexOf('sodamusic-preloads') >= 0 && /\.js$/i.test(p);
  const augment = (data) => {
    if (typeof data === 'string') return data + FANOUT;
    if (Buffer.isBuffer(data)) return Buffer.concat([data, Buffer.from(FANOUT, 'utf8')]);
    return data;
  };

  const origSync = __amllFs.writeFileSync;
  __amllFs.writeFileSync = function (p, data, ...rest) {
    if (isPreload(p)) data = augment(data);
    return origSync.call(this, p, data, ...rest);
  };

  const origAsync = __amllFs.writeFile;
  __amllFs.writeFile = function (p, data, ...rest) {
    if (isPreload(p)) data = augment(data);
    return origAsync.call(this, p, data, ...rest);
  };
})();

/* ---- auto inject the AMLL lyric overlay into every renderer ---- */
(function __amllAutoInject() {
  /* 黑匣子：注入是否发生、窗口是什么、窗口里有没有 Vue/桌面歌词结构，
     全部写到 %LOCALAPPDATA%\SodaMusic-amll.log，便于没有 devtools 时定位。 */
  const LOGP = (() => {
    try {
      const base = process.env.LOCALAPPDATA || process.env.TEMP || '.';
      return __amllPath.join(base, 'SodaMusic-amll.log');
    } catch (e) {
      return null;
    }
  })();
  const alog = (...a) => {
    try {
      if (!LOGP) return;
      const line =
        new Date().toISOString() +
        ' ' +
        a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
      __amllFs.appendFileSync(LOGP, line + '\n');
    } catch (e) {}
  };

  const candidates = [
    __amllPath.join(process.resourcesPath, 'amll', 'soda-amll.js'),
    __amllPath.join(__dirname, 'amll', 'soda-amll.js'),
    __amllPath.join(__dirname, '..', 'amll', 'soda-amll.js'),
    __amllPath.join(__dirname, '..', '..', 'amll', 'soda-amll.js')
  ];
  let src = null;
  let hit = null;
  for (let i = 0; i < candidates.length; i++) {
    try {
      const text = __amllFs.readFileSync(candidates[i], 'utf8');
      if (text) {
        src = text;
        hit = candidates[i];
        break;
      }
    } catch (e) {}
  }
  alog('[amll] boot', 'resourcesPath=' + process.resourcesPath, '__dirname=' + __dirname,
    src ? 'src=' + hit + ' (' + src.length + 'B)' : 'SRC NOT FOUND');
  console.log('[amll] overlay', src ? 'loaded from ' + hit : 'not found; resourcesPath=' + process.resourcesPath + ' __dirname=' + __dirname);
  if (!src) return;

  const PROBE = `(() => {
    const a = document.getElementById('app');
    return JSON.stringify({
      href: location.href,
      title: document.title,
      hasApp: !!a,
      hasVue: !!(a && a.__vue_app__),
      hasFrame: !!document.querySelector('.frame'),
      hasLyrics: !!(document.querySelector('.frame') && document.querySelector('.frame .lyrics')),
      hasDrag: !!document.querySelector('.frame .dragarea'),
      amll: !!window.__SODA_AMLL__,
      diag: (document.documentElement.dataset.saDiag || ''),
      tp: !!window.transportPort,
      bodyKids: document.body ? document.body.children.length : -1
    });
  })()`;

  const inject = (wc) => {
    if (!wc || wc.isDestroyed()) return Promise.resolve();
    const url = (() => {
      try {
        return wc.getURL();
      } catch (e) {
        return '?';
      }
    })();
    return wc
      .executeJavaScript('!!window.__SODA_AMLL__', true)
      .then((already) => {
        if (already) {
          alog('[amll] skip (already)', 'wc=' + wc.id, url);
          return null;
        }
        alog('[amll] inject', 'wc=' + wc.id, url);
        return wc.executeJavaScript(src, true).then(
          () => alog('[amll] inject ok', 'wc=' + wc.id),
          (err) => alog('[amll] inject ERR', 'wc=' + wc.id, String((err && err.message) || err))
        );
      })
      .then(() => new Promise((r) => setTimeout(r, 2500)))
      .then(() => wc.executeJavaScript(PROBE, true))
      .then((info) => alog('[amll] probe', 'wc=' + wc.id, String(info)))
      .catch((e) => alog('[amll] inject chain ERR', 'wc=' + wc.id, String((e && e.message) || e)));
  };

  const pending = new Set();
  const injectSoon = (wc) => {
    if (!wc || pending.has(wc.id)) return;
    pending.add(wc.id);
    setTimeout(() => inject(wc).finally(() => pending.delete(wc.id)), 200);
  };

  const app = __amllElectron.app;
  app.on('browser-window-created', (_e, win) => {
    try {
      alog('[amll] window-created', 'id=' + win.id);
      /* dom-ready 比重载完成更早；脚本自己会轮询 DOM，早点注入能省掉等待 */
      win.webContents.on('dom-ready', () => {
        alog('[amll] dom-ready', 'id=' + win.id);
        injectSoon(win.webContents);
      });
      win.webContents.on('did-finish-load', () => {
        let u = '?';
        try {
          u = win.webContents.getURL();
        } catch (e) {}
        alog('[amll] did-finish-load', 'id=' + win.id, u);
        injectSoon(win.webContents);
      });
    } catch (e) {
      alog('[amll] window hook ERR', String(e));
    }
  });

  app.on('ready', () => {
    setTimeout(() => {
      try {
        const all = __amllElectron.BrowserWindow.getAllWindows();
        alog('[amll] ready sweep', 'windows=' + all.length);
        for (const w of all) injectSoon(w.webContents);
      } catch (e) {}
    }, 2500);
  });

  /* 兜底：有些窗口在 hook 装好前就建好了，或者 did-finish-load 不触发，
     每 5 秒扫一遍没注入过的窗口 */
  setInterval(() => {
    try {
      for (const w of __amllElectron.BrowserWindow.getAllWindows()) injectSoon(w.webContents);
    } catch (e) {}
  }, 5000);
})();

module.exports = __amllOrig.entry({ exports, require, module, __filename, __dirname });
