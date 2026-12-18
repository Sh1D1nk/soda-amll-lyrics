import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const dir = path.dirname(fileURLToPath(import.meta.url));
const stub = path.join(dir, 'src', 'pixi-stub.js');
/* single source of truth for the version the overlay reports to the updater */
const pkg = createRequire(import.meta.url)('./package.json');

const alias = {};
for (const p of [
  '@pixi/app',
  '@pixi/core',
  '@pixi/display',
  '@pixi/filter-blur',
  '@pixi/filter-bulge-pinch',
  '@pixi/filter-color-matrix',
  '@pixi/sprite',
]) {
  alias[p] = stub;
}

const res = await build({
  entryPoints: [path.join(dir, 'src', 'inject.js')],
  bundle: true,
  format: 'iife',
  target: 'chrome100',
  platform: 'browser',
  outfile: path.join(dir, 'dist', 'soda-amll.js'),
  loader: { '.css': 'text' },
  alias,
  /* Keep the pre-existing licence banners from the bundled packages (the
     previous 'none' stripped them), and add our own header. The project is
     AGPL-3.0-only because the core lyric renderer it bundles is; the third-party
     attributions live in THIRD_PARTY_NOTICES.md. */
  legalComments: 'eof',
  banner: {
    js: [
      `/*! SodaGlow v${pkg.version} — https://github.com/Sh1D1nk/soda-amll-lyrics`,
      ` * Licensed under AGPL-3.0-only (see LICENSE).`,
      ` * Bundles @applemusic-like-lyrics/core (AGPL-3.0-only), gl-matrix (MIT),`,
      ` * @ungap/structured-clone (ISC) and bezier-easing (MIT).`,
      ` * Full notices: THIRD_PARTY_NOTICES.md */`,
    ].join('\n'),
  },
  logLevel: 'info',
  define: {
    __SODAGLOW_VERSION__: JSON.stringify(pkg.version),
  },
});

console.log('built', res.outputFiles ? res.outputFiles.length : 'ok');
