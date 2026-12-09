import esbuild from 'esbuild';
import { copyFile } from 'node:fs/promises';
const prod = process.argv[2] === 'production';
await esbuild.build({
  entryPoints: ['src/main.ts'],
  bundle: true,
  // CodeMirror extensions must come from Obsidian's runtime instance. Bundling
  // these packages creates a second @codemirror/state and breaks instanceof checks.
  external: [
    'obsidian',
    'electron',
    '@codemirror/autocomplete',
    '@codemirror/collab',
    '@codemirror/commands',
    '@codemirror/language',
    '@codemirror/lint',
    '@codemirror/search',
    '@codemirror/state',
    '@codemirror/view',
    '@lezer/common',
    '@lezer/highlight',
    '@lezer/lr',
  ],
  format: 'cjs',
  target: 'es2018',
  outfile: 'main.js',
  sourcemap: prod ? false : 'inline',
  minify: prod,
  treeShaking: true,
  platform: 'browser',
  define: { 'process.env.NODE_ENV': prod ? '"production"' : '"development"' },
});
await copyFile('src/styles.css', 'styles.css');
