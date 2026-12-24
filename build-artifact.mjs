// Turns dist/index.html (a full single-file page) into the fragment the Artifact
// tool wraps: title, metas, fonts, style, body markup, one module script.
import { readFileSync, writeFileSync } from 'node:fs';

const html = readFileSync('dist/index.html', 'utf8');
const grab = (re) => [...html.matchAll(re)].map((m) => m[1]);
const styles = grab(/<style[^>]*>([\s\S]*?)<\/style>/g).join('\n');
const scripts = grab(/<script[^>]*type="module"[^>]*>([\s\S]*?)<\/script>/g).join('\n');
const head = html.match(/<head>([\s\S]*?)<\/head>/)[1];
const keep = [...head.matchAll(/<(title|meta name="claude:[^>]*|link[^>]*fonts[^>]*)[^>]*>(?:[^<]*<\/title>)?/g)].map((m) => m[0]);
const body = html.match(/<body[^>]*>([\s\S]*?)<\/body>/)[1].replace(/<script[\s\S]*?<\/script>/g, '').trim();

writeFileSync('dist/artifact.html',
  `${keep.join('\n')}\n<style>\n${styles}\n</style>\n${body}\n<script type="module">\n${scripts}\n</script>\n`);
console.log('dist/artifact.html', readFileSync('dist/artifact.html').length, 'bytes');
