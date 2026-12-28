import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Plugin, ResolvedConfig } from 'vite';

/** Expression in public/sw.js that the build replaces with the app shell manifest. */
export const APP_SHELL_PLACEHOLDER = 'self.__APP_SHELL_MANIFEST';

export interface AppShellFile {
  /** Path relative to the site root, e.g. assets/index-CqlUtFeI.js */
  url: string;
  /** First 16 hex characters of the file's sha256, like the versions in resorts/manifest.json */
  sha256: string;
}

export interface AppShellManifest {
  /** Changes whenever any shell file changes; names the service worker's shell cache. */
  version: string;
  files: AppShellFile[];
}

function sha16(body: Uint8Array): string {
  return createHash('sha256').update(body).digest('hex').slice(0, 16);
}

/**
 * Everything the app needs to start offline: index.html, the hashed JS/CSS bundles and the other
 * files copied from public/. Left out: the service worker script itself, resort data (cached per
 * file by version from resorts/manifest.json), source maps and dotfiles.
 */
function isShellFile(relPath: string): boolean {
  return (
    relPath !== 'sw.js' &&
    !relPath.startsWith('resorts/') &&
    !relPath.endsWith('.map') &&
    !relPath.split('/').some((part) => part.startsWith('.'))
  );
}

async function listFiles(root: string, dir = ''): Promise<string[]> {
  const entries = await readdir(path.join(root, dir), { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const rel = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (rel !== 'resorts') files.push(...(await listFiles(root, rel)));
    } else if (entry.isFile()) {
      files.push(rel);
    }
  }
  return files;
}

export async function buildAppShellManifest(outDir: string): Promise<AppShellManifest> {
  const files: AppShellFile[] = [];
  for (const url of (await listFiles(outDir)).filter(isShellFile).sort()) {
    files.push({ url, sha256: sha16(await readFile(path.join(outDir, url))) });
  }
  if (!files.some((file) => file.url === 'index.html')) {
    throw new Error(`index.html is missing from ${outDir}`);
  }
  const version = sha16(new TextEncoder().encode(files.map((f) => `${f.url} ${f.sha256}\n`).join('')));
  return { version, files };
}

export function injectAppShellManifest(swSource: string, manifest: AppShellManifest): string {
  const parts = swSource.split(APP_SHELL_PLACEHOLDER);
  if (parts.length !== 2) {
    throw new Error(`sw.js must contain ${APP_SHELL_PLACEHOLDER} exactly once, found ${parts.length - 1}`);
  }
  return parts.join(JSON.stringify(manifest));
}

/**
 * Writes the list of app shell files and their sha256 into the built sw.js. The service worker
 * caches all of them when it installs, so the app starts offline after a single visit. Because the
 * list changes with every build, every deploy also changes sw.js, which makes browsers install the
 * new worker and cache the new shell.
 */
export function precacheAppShell(): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'wttatsnowmap3d:precache-app-shell',
    apply: 'build',
    configResolved(resolved) {
      config = resolved;
    },
    async writeBundle() {
      const outDir = path.resolve(config.root, config.build.outDir);
      const manifest = await buildAppShellManifest(outDir);
      // Read the template from public/ so a rebuild into an existing outDir never sees an injected copy
      const template = await readFile(path.join(config.publicDir, 'sw.js'), 'utf8');
      await writeFile(path.join(outDir, 'sw.js'), injectAppShellManifest(template, manifest));
      config.logger.info(
        `sw.js precaches ${manifest.files.length} app shell files (version ${manifest.version})`
      );
    },
  };
}
