import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  APP_SHELL_PLACEHOLDER,
  buildAppShellManifest,
  injectAppShellManifest,
  type AppShellManifest,
} from './precacheAppShell';

let outDir: string;

async function put(rel: string, content: string) {
  await mkdir(path.dirname(path.join(outDir, rel)), { recursive: true });
  await writeFile(path.join(outDir, rel), content);
}

const sha16 = (content: string) => createHash('sha256').update(content).digest('hex').slice(0, 16);

beforeEach(async () => {
  outDir = await mkdtemp(path.join(tmpdir(), 'app-shell-'));
  await put('index.html', '<script src="./assets/index-abc.js"></script>');
  await put('assets/index-abc.js', 'console.log(1)');
  await put('assets/index-abc.js.map', '{}');
  await put('assets/index-def.css', 'body{}');
  await put('manifest.webmanifest', '{"name":"x"}');
  await put('sw.js', APP_SHELL_PLACEHOLDER);
  await put('.nojekyll', '');
  await put('resorts/manifest.json', '{}');
  await put('resorts/wanlong/terrain.glb', 'glb');
});

afterEach(async () => {
  await rm(outDir, { recursive: true, force: true });
});

describe('app shell manifest', () => {
  it('lists every file the app needs to start with its sha256, and leaves out resort data and sw.js', async () => {
    const manifest = await buildAppShellManifest(outDir);
    expect(manifest.files).toEqual([
      { url: 'assets/index-abc.js', sha256: sha16('console.log(1)') },
      { url: 'assets/index-def.css', sha256: sha16('body{}') },
      { url: 'index.html', sha256: sha16('<script src="./assets/index-abc.js"></script>') },
      { url: 'manifest.webmanifest', sha256: sha16('{"name":"x"}') },
    ]);
    expect(manifest.version).toMatch(/^[0-9a-f]{16}$/);
  });

  it('changes version when any shell file changes, and only then', async () => {
    const first = await buildAppShellManifest(outDir);
    expect((await buildAppShellManifest(outDir)).version).toBe(first.version);
    await put('resorts/wanlong/terrain.glb', 'rebuilt glb');
    expect((await buildAppShellManifest(outDir)).version).toBe(first.version);
    await put('manifest.webmanifest', '{"name":"y"}');
    expect((await buildAppShellManifest(outDir)).version).not.toBe(first.version);
  });

  it('refuses a build without index.html', async () => {
    await rm(path.join(outDir, 'index.html'));
    await expect(buildAppShellManifest(outDir)).rejects.toThrow('index.html is missing');
  });
});

describe('injecting the manifest into sw.js', () => {
  const manifest: AppShellManifest = { version: '0123456789abcdef', files: [{ url: 'index.html', sha256: 'aa' }] };

  it('replaces the placeholder with the manifest', () => {
    const out = injectAppShellManifest(`const APP_SHELL = ${APP_SHELL_PLACEHOLDER} || {};`, manifest);
    expect(out).toBe(`const APP_SHELL = ${JSON.stringify(manifest)} || {};`);
  });

  it('fails the build when the placeholder is missing or appears twice', () => {
    expect(() => injectAppShellManifest('const APP_SHELL = {};', manifest)).toThrow('found 0');
    expect(() => injectAppShellManifest(`${APP_SHELL_PLACEHOLDER} ${APP_SHELL_PLACEHOLDER}`, manifest)).toThrow('found 2');
  });

  it('finds exactly one placeholder in public/sw.js', async () => {
    const source = await readFile(fileURLToPath(new URL('../public/sw.js', import.meta.url)), 'utf8');
    expect(source.split(APP_SHELL_PLACEHOLDER)).toHaveLength(2);
  });
});
