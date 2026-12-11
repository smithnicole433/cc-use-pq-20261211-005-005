import { copyFile, mkdir, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { rollup } from 'rollup';

export async function build(destination = resolve('dist')) {
  const staging = destination + '.build-' + process.pid;
  const bundle = await rollup({ input: 'screen/desk.js' });
  try {
    await mkdir(staging, { recursive: true });
    for (const mode of ['single', 'split']) {
      const dir = join(staging, mode);
      await mkdir(dir);
      await bundle.write({
        dir,
        format: 'es',
        entryFileNames: 'desk.js',
        chunkFileNames: '[name]-[hash].js',
        inlineDynamicImports: mode === 'single'
      });
      await Promise.all(['desk.css', 'index.html'].map(file =>
        copyFile(join('screen', file), join(dir, file))));
    }
    await rm(destination, { recursive: true, force: true });
    await rename(staging, destination);
  } finally {
    await bundle.close();
    await rm(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve('performance/build.js')) await build();
