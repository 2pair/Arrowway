import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import {execSync} from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

function resolveAppVersion(): string {
  const envSha =
    process.env.GITHUB_SHA?.trim() ||
    process.env.VERCEL_GIT_COMMIT_SHA?.trim() ||
    process.env.COMMIT_REF?.trim();
  if (envSha) {
    return envSha.slice(0, 7);
  }
  try {
    const gitHash = execSync('git rev-parse --short HEAD', {
      cwd: __dirname,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .trim();
    if (gitHash) return gitHash;
  } catch {
    // Fallback when running outside a git checkout
  }
  try {
    const hash = crypto.createHash('sha1');
    for (const rel of ['index.html', 'src/App.tsx', 'src/index.css', 'src/components/OptionsModal.tsx']) {
      const full = path.resolve(__dirname, rel);
      if (fs.existsSync(full)) {
        hash.update(fs.readFileSync(full));
      }
    }
    return `dev-${hash.digest('hex').slice(0, 7)}`;
  } catch {
    return 'dev';
  }
}

export default defineConfig(() => {
  const rawBase = process.env.VITE_BASE_PATH?.trim() || '/';
  const base = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;

  const appVersion = resolveAppVersion();

  return {
    base,
    define: {
      __APP_VERSION__: JSON.stringify(appVersion),
    },
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['apple-touch-icon.png', 'icon.svg', 'pwa-192x192.png', 'pwa-512x512.png', 'pwa-maskable-512x512.png'],
        manifest: {
          id: base,
          name: 'Arrowway',
          short_name: 'Arrowway',
          description: 'A procedural arrow maze puzzle game where clear arrows snake off the screen and blocked arrows recoil on impact.',
          theme_color: '#FFFFFF',
          background_color: '#EEF1F5',
          display: 'standalone',
          start_url: base,
          scope: base,
          icons: [
            {
              src: `${base}pwa-192x192.png`,
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: `${base}pwa-512x512.png`,
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: `${base}pwa-maskable-512x512.png`,
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: true,
          type: 'module',
        },
      }),
      {
        name: 'sync-cleveland-accessions',
        apply: 'build',
        async buildStart(): Promise<void> {
          const outFile = path.resolve(__dirname, 'src/data/clevelandAccessions.json');
          try {
            const accessions: string[] = [];
            let skip = 0;
            const limit = 500;
            while (true) {
              const url = `https://openaccess-api.clevelandart.org/api/artworks/?cc0=1&has_image=1&type=Painting&currently_on_view=1&limit=${limit}&skip=${skip}&fields=accession_number`;
              const res = await fetch(url, {
                signal: AbortSignal.timeout(12000),
                headers: {
                  Accept: 'application/json',
                  'User-Agent': 'Arrowway-Build/1.0',
                },
              });
              if (!res.ok) {
                throw new Error(`HTTP ${res.status}`);
              }
              const json = (await res.json()) as {
                info?: { total?: number };
                data?: Array<{ accession_number?: string }>;
              };
              const batch = Array.isArray(json.data) ? json.data : [];
              for (const item of batch) {
                const acc = typeof item?.accession_number === 'string' ? item.accession_number.trim() : '';
                if (acc && /^[A-Za-z0-9._-]+$/.test(acc)) {
                  accessions.push(acc);
                }
              }
              const total = typeof json.info?.total === 'number' ? json.info.total : accessions.length;
              skip += batch.length;
              if (batch.length === 0 || skip >= total) break;
            }

            if (accessions.length > 0) {
              const nextContent = `${JSON.stringify(accessions, null, 2)}\n`;
              fs.mkdirSync(path.dirname(outFile), {recursive: true});
              const prevContent = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8') : '';
              if (prevContent !== nextContent) {
                fs.writeFileSync(outFile, nextContent, 'utf8');
              }
            }
          } catch (err) {
            if (!fs.existsSync(outFile)) {
              throw err;
            }
            console.warn('[sync-cleveland-accessions] Using existing clevelandAccessions.json:', err instanceof Error ? err.message : err);
          }
        },
      },
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
