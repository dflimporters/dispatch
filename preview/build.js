// Builds one self-contained preview page from the real page files and the made-up data in fake.js.
//   node preview/build.js [out.html]
// "New" is the working tree; "Today" is what is on origin/main. No database, no sign-in.
const fs = require('fs'), path = require('path'), { execSync } = require('child_process');
const root = path.join(__dirname, '..');
const out = process.argv[2] || path.join(__dirname, 'out', 'preview.html');
const PAGES = ['index.html', 'batcher.html', 'salesorders.html', 'picking.html', 'checker.html'];

const read = (ver, f) => ver === 'new' ? fs.readFileSync(path.join(root, f))
  : execSync(`git show origin/main:${f}`, { cwd: root, maxBuffer: 1 << 26 });
const text = (ver, f) => read(ver, f).toString('utf8');
const inline = js => `<script>\n${js.replace(/<\/script/gi, '<\\/script')}\n</script>`;

function page(ver, name) {
  let h = text(ver, name);
  const swap = (from, to) => { h = h.split(from).join(to); };
  h = h.replace(/<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase[^>]*><\/script>/, () => inline(fs.readFileSync(path.join(__dirname, 'fake.js'), 'utf8')));
  h = h.replace('<link rel="stylesheet" href="common.css">', () => `<style>\n${text(ver, 'common.css')}\n</style>`);
  h = h.replace(/<link rel="(manifest|icon)"[^>]*>\n/g, '');
  h = h.replace('<script src="common.js"></script>', () => inline(text(ver, 'common.js')));
  h = h.replace('<script src="audit-tag.js"></script>', () => inline(text(ver, 'audit-tag.js')));
  // Inside the preview there are no addresses to go to: the shell switches screens.
  swap('location.replace(', 'PREVIEW.go(');
  swap("new URLSearchParams(location.search).has('all')", 'true');
  for (const logo of ['dfl-logo-white.png', 'dfl-logo-color.png'])
    swap('assets/' + logo, 'data:image/png;base64,' + read(ver, 'assets/' + logo).toString('base64'));
  return h;
}

const data = {};
for (const ver of ['new', 'old']) { data[ver] = {}; for (const p of PAGES) data[ver][p] = page(ver, p); }
const json = JSON.stringify(data).replace(/</g, '\\u003c');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, fs.readFileSync(path.join(__dirname, 'shell.html'), 'utf8').replace('/*PAGES*/null', () => json));
console.log(out, Math.round(fs.statSync(out).size / 1024) + ' KB');
