/* Release feed for the self-update prompt.
 *
 * The overlay lives inside an Electron window loaded from the host's own
 * `app://` scheme, so the network path is not something we control. Three
 * attempts are tried in order of what is cheapest to get right:
 *
 *   1. fetch      — the page carries no CSP, and api.github.com answers with
 *                   `Access-Control-Allow-Origin: *`, so this usually works.
 *   2. XHR        — some custom schemes behave differently for one API than
 *                   the other; worth a second try before giving up.
 *   3. node https — the host may still run the renderer with nodeIntegration
 *                   on (its own preload calls require('electron')), in which
 *                   case the Node stack sidesteps the scheme entirely.
 *
 * Anything that fails, fails quietly: an update probe must never interrupt
 * playback, and a false "you are up to date" is worse than saying nothing.
 */

export const REPO = 'Sh1D1nk/soda-amll-lyrics';
const LATEST_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const TIMEOUT = 15000;

/* `window.require` rather than a bare `require`: esbuild is bundling for the
   browser and would try to resolve the latter at build time. */
function nodeRequire() {
  try {
    if (typeof window !== 'undefined' && typeof window.require === 'function') return window.require;
  } catch (e) {}
  return null;
}

function viaFetch(url) {
  if (typeof fetch !== 'function') return Promise.reject(new Error('no fetch'));
  const ac = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ac ? setTimeout(() => ac.abort(), TIMEOUT) : 0;
  return fetch(url, {
    cache: 'no-store',
    signal: ac ? ac.signal : undefined,
    headers: { Accept: 'application/vnd.github+json' },
  })
    .then((r) => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then(
      (j) => {
        if (timer) clearTimeout(timer);
        return j;
      },
      (e) => {
        if (timer) clearTimeout(timer);
        throw e;
      }
    );
}

/* The preload hook (see entry.js) does the request from the preload context,
   where Node is available and the app:// scheme no longer matters. It is
   callback-shaped, so wrap it back into a promise. */
function viaPreload(url) {
  return new Promise((resolve, reject) => {
    const fn = typeof window !== 'undefined' && window.__sodaglowHttpGet;
    if (typeof fn !== 'function') return reject(new Error('no preload hook'));
    let settled = false;
    const finish = (ok, value) => {
      if (settled) return;
      settled = true;
      if (ok) resolve(value);
      else reject(value);
    };
    try {
      fn(url, (res) => {
        if (!res || !res.ok) return finish(false, new Error('preload HTTP ' + ((res && res.status) || 0)));
        try {
          finish(true, JSON.parse(res.body));
        } catch (e) {
          finish(false, e);
        }
      });
    } catch (e) {
      finish(false, e);
    }
  });
}

function viaXhr(url) {
  return new Promise((resolve, reject) => {
    if (typeof XMLHttpRequest !== 'function') return reject(new Error('no xhr'));
    try {
      const x = new XMLHttpRequest();
      x.open('GET', url, true);
      x.setRequestHeader('Accept', 'application/vnd.github+json');
      x.timeout = TIMEOUT;
      x.onload = () => {
        if (x.status < 200 || x.status >= 300) return reject(new Error('HTTP ' + x.status));
        try {
          resolve(JSON.parse(x.responseText));
        } catch (e) {
          reject(e);
        }
      };
      x.onerror = () => reject(new Error('xhr error'));
      x.ontimeout = () => reject(new Error('xhr timeout'));
      x.send();
    } catch (e) {
      reject(e);
    }
  });
}

function viaNode(url) {
  return new Promise((resolve, reject) => {
    const req = nodeRequire();
    if (!req) return reject(new Error('no node'));
    let https;
    try {
      https = req('https');
    } catch (e) {
      return reject(e);
    }
    if (!https || typeof https.get !== 'function') return reject(new Error('no https'));
    let done = false;
    const r = https.get(
      url,
      { headers: { 'User-Agent': 'SodaGlow', Accept: 'application/vnd.github+json' }, timeout: TIMEOUT },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          /* a runaway response must not grow without bound */
          if (body.length < 400000) body += c;
        });
        res.on('end', () => {
          if (done) return;
          done = true;
          if (res.statusCode !== 200) return reject(new Error('HTTP ' + res.statusCode));
          try {
            resolve(JSON.parse(body));
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    r.on('timeout', () => {
      if (done) return;
      done = true;
      try {
        r.destroy();
      } catch (e) {}
      reject(new Error('timeout'));
    });
    r.on('error', (e) => {
      if (done) return;
      done = true;
      reject(e);
    });
  });
}

export function fetchLatest() {
  /* cheapest and most likely first; the preload hook is the one that actually
     has Node behind it, so it sits second rather than last */
  const attempts = [viaFetch, viaPreload, viaXhr, viaNode];
  let i = 0;
  let lastErr = null;
  const step = () => {
    if (i >= attempts.length) return Promise.reject(lastErr || new Error('unreachable'));
    const fn = attempts[i++];
    return fn(LATEST_URL).then(
      (j) => {
        if (j && j.tag_name) return j;
        throw new Error('release feed has no tag');
      },
      (e) => {
        lastErr = e;
        return step();
      }
    );
  };
  return step();
}

/* ---- version compare ------------------------------------------------- */

export function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/i.exec(String(v == null ? '' : v).trim());
  return m ? [+m[1], +m[2], +m[3]] : null;
}

export function stripV(v) {
  return String(v == null ? '' : v)
    .trim()
    .replace(/^v/i, '');
}

export function isNewer(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i] > y[i];
  }
  return false;
}

/* ---- release notes ---------------------------------------------------- */

/* Release bodies are markdown with headings, bold runs and comparison tables.
   The prompt only has room for a few lines of plain prose, so: drop the
   furniture (fences, tables, rules, badges), unwrap links and emphasis, then
   keep the first few lines that still say something. */
export function summarizeNotes(body, maxLines) {
  const limit = maxLines || 5;
  const src = String(body == null ? '' : body);
  if (!src.trim()) return '';

  const out = [];
  let inFence = false;
  for (const raw of src.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (!line) continue;
    /* horizontal rules, table rows, html and image/badge markup */
    if (/^([-*_=]\s*){3,}$/.test(line)) continue;
    if (/^\|/.test(line)) continue;
    if (/^<[^>]+>$/.test(line)) continue;
    if (/^\[!\[/.test(line)) continue;

    let text = line
      .replace(/^#{1,6}\s*/, '')
      .replace(/^[-*+]\s+/, '')
      .replace(/^\d+\.\s+/, '')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[*_`~]{1,3}([^*_`~]*)[*_`~]{1,3}/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) continue;
    /* later section headings ("### 实测数据") are three or four characters and
       carry nothing on their own; the first line is kept even if short, since
       it is usually the release's own title */
    if (out.length > 0 && text.length < 10 && !/[。，、；：！？.,:;!?]/.test(text)) continue;
    /* a long paragraph is worth its first sentence, not its first N chars */
    if (text.length > 110) {
      const cut = text.slice(0, 110);
      const stop = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('.'), cut.lastIndexOf('；'));
      text = (stop > 40 ? cut.slice(0, stop + 1) : cut + '…').trim();
    }
    out.push(text);
    if (out.length >= limit) break;
  }
  return out.join('\n');
}

/* ---- open a link in the real browser --------------------------------- */

/* Returns how it went, so the caller can fall back to copying the link
   instead of pretending a window opened. */
export function openExternal(url) {
  const req = nodeRequire();
  if (req) {
    try {
      const electron = req('electron');
      if (electron && electron.shell && typeof electron.shell.openExternal === 'function') {
        electron.shell.openExternal(url);
        return 'shell';
      }
    } catch (e) {}
    try {
      const cp = req('child_process');
      if (cp && typeof cp.spawn === 'function') {
        cp.spawn('cmd', ['/c', 'start', '""', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
        return 'spawn';
      }
    } catch (e) {}
  }
  try {
    const w = window.open(url, '_blank', 'noopener');
    if (w) return 'window';
  } catch (e) {}
  return null;
}
