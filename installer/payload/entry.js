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

/* The overlay loads from the host's own app:// scheme, where fetch() to an
   outside origin depends on how that scheme was registered. The preload runs
   with Node available, so expose a one-shot https GET as a fallback the
   overlay can try when its own network calls fail. */
;(function () {
  if (window.__sodaglowHttpGet) return;
  window.__sodaglowHttpGet = function (url, cb) {
    try {
      var https = require('https');
      var done = false;
      var req = https.get(url, {
        headers: { 'User-Agent': 'SodaGlow', Accept: 'application/vnd.github+json' },
        timeout: 15000,
      }, function (res) {
        var body = '';
        res.setEncoding('utf8');
        res.on('data', function (c) { if (body.length < 400000) body += c; });
        res.on('end', function () {
          if (done) return;
          done = true;
          cb({ ok: res.statusCode === 200, status: res.statusCode, body: body });
        });
      });
      req.on('timeout', function () {
        if (done) return;
        done = true;
        try { req.destroy(); } catch (e) {}
        cb({ ok: false, status: 0, body: '' });
      });
      req.on('error', function () {
        if (done) return;
        done = true;
        cb({ ok: false, status: 0, body: '' });
      });
    } catch (e) {
      cb({ ok: false, status: 0, body: '' });
    }
  };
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

  /* 已经确认注入成功、且此后没有再导航过的窗口。
     兜底扫描靠它直接跳过，不必再发 executeJavaScript 跨进程调用。
     dom-ready / did-finish-load 会把它清掉，所以刷新后照样会重新注入。 */
  const done = new Set();

  const inject = (wc, force) => {
    if (!wc || wc.isDestroyed()) return Promise.resolve();
    if (!force && done.has(wc.id)) return Promise.resolve();
    const url = (() => {
      try {
        return wc.getURL();
      } catch (e) {
        return '?';
      }
    })();
    let fresh = false;
    return wc
      .executeJavaScript('!!window.__SODA_AMLL__', true)
      .then((already) => {
        if (already) {
          done.add(wc.id);
          return null;
        }
        alog('[amll] inject', 'wc=' + wc.id, url);
        return wc.executeJavaScript(src, true).then(
          () => {
            done.add(wc.id);
            fresh = true;
            alog('[amll] inject ok', 'wc=' + wc.id);
          },
          (err) => alog('[amll] inject ERR', 'wc=' + wc.id, String((err && err.message) || err))
        );
      })
      /* 探针只在真正刚注入完之后跑一次；早就注入好的窗口不必再等 2.5s 再探一遍 */
      .then(() => {
        if (!fresh || wc.isDestroyed()) return null;
        return new Promise((r) => setTimeout(r, 2500))
          .then(() => wc.executeJavaScript(PROBE, true))
          .then((info) => alog('[amll] probe', 'wc=' + wc.id, String(info)));
      })
      .catch((e) => alog('[amll] inject chain ERR', 'wc=' + wc.id, String((e && e.message) || e)));
  };

  const pending = new Set();
  const injectSoon = (wc, force) => {
    if (!wc || pending.has(wc.id)) return;
    if (!force && done.has(wc.id)) return;
    pending.add(wc.id);
    setTimeout(() => inject(wc, force).finally(() => pending.delete(wc.id)), 200);
  };

  const app = __amllElectron.app;
  app.on('browser-window-created', (_e, win) => {
    try {
      alog('[amll] window-created', 'id=' + win.id);
      /* dom-ready 比重载完成更早；脚本自己会轮询 DOM，早点注入能省掉等待。
         导航事件一律强制走一遍：刷新后页面里的注入标记会被清掉。 */
      win.webContents.on('dom-ready', () => {
        done.delete(win.webContents.id);
        injectSoon(win.webContents, true);
      });
      win.webContents.on('did-finish-load', () => {
        let u = '?';
        try {
          u = win.webContents.getURL();
        } catch (e) {}
        done.delete(win.webContents.id);
        injectSoon(win.webContents, true);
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
        for (const w of all) injectSoon(w.webContents, true);
      } catch (e) {}
    }, 2500);
  });

  /* 兜底：有些窗口在 hook 装好前就建好了，或者 did-finish-load 不触发。
     注入成功的窗口会被 done 记住，这里直接跳过，不再发跨进程调用、不再写日志。 */
  setInterval(() => {
    try {
      const all = __amllElectron.BrowserWindow.getAllWindows();
      const alive = new Set();
      for (const w of all) {
        alive.add(w.webContents.id);
        injectSoon(w.webContents, false);
      }
      /* 清掉已经关掉的窗口，免得 done 无限增长 */
      for (const id of done) if (!alive.has(id)) done.delete(id);
    } catch (e) {}
  }, 5000);
})();

module.exports = __amllOrig.entry({ exports, require, module, __filename, __dirname });
