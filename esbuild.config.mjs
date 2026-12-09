import esbuild from 'esbuild';
import { createRequire } from 'node:module';
import { copyFile } from 'node:fs/promises';
const require = createRequire(import.meta.url);
const prod = process.argv[2] === 'production';
await esbuild.build({ entryPoints: ['src/main.ts'], bundle: true, external: ['obsidian'], format: 'cjs', target: 'es2018', outfile: 'main.js', sourcemap: prod ? false : 'inline', minify: prod, treeShaking: true, platform: 'browser', define: { 'process.env.NODE_ENV': prod ? '"production"' : '"development"' } });
await copyFile('src/styles.css', 'styles.css');
