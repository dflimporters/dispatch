// Builds one self-contained preview page from the real page files and the made-up data in fake.js.
//   node preview/build.js [out.html]
// "New" is the working tree; "Today" is what is on origin/main. No database, no sign-in.
const fs = require('fs'), path = require('path'), { execSync } = require('child_process');
const root = path.join(__dirname, '..');
const out = process.argv[2] || path.join(__dirname, 'out', 'preview.html');
const PAGES = ['index.html', 'batcher.html', 'salesorders.html', 'transfers.html', 'picking.html', 'checker.html', 'measure.html', 'tower.html', 'loadsheet.html',
  'security.html', 'contacts.html', 'returns.html', 'invoicing.html', 'dashboard.html', 'exceptions.html', 'admin.html'];
const dataDir = path.join(__dirname, 'data');
const fakes = () => ['fake.js', ...(fs.existsSync(dataDir) ? fs.readdirSync(dataDir).filter(f => f.endsWith('.js')).sort().map(f => 'data/' + f) : [])]
  .map(f => inline(fs.readFileSync(path.join(__dirname, f), 'utf8'))).join('\n');

// Pages that live on a branch that isn't merged yet: shown in the preview, not part of this one.
const ELSEWHERE = { 'measure.html': 'origin/claude/sku-capture' };
const show = (ref, f) => execSync(`git show ${ref}:${f}`, { cwd: root, maxBuffer: 1 << 26 });
const read = (ver, f) => ELSEWHERE[f] ? show(ELSEWHERE[f], f) : ver === 'new' ? fs.readFileSync(path.join(root, f)) : show('origin/main', f);
const text = (ver, f) => read(ver, f).toString('utf8');
const inline = js => `<script>\n${js.replace(/<\/script/gi, '<\\/script')}\n</script>`;

function page(ver, name) {
  let h = text(ver, name);
  const swap = (from, to) => { h = h.split(from).join(to); };
  h = h.replace(/<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase[^>]*><\/script>/, fakes);
  h = h.replace('<link rel="stylesheet" href="common.css">', () => `<style>\n${text(ver, 'common.css')}\n</style>`);
  h = h.replace(/<link rel="(manifest|icon)"[^>]*>\n/g, '');
  h = h.replace('<script src="common.js"></script>', () => inline(text(ver, 'common.js')));
  h = h.replace(/<script src="([\w\/.-]+\.js)"><\/script>/g, (m, f) => inline(text(ver, f)));   // audit-tag, print helpers
  // Inside the preview there are no addresses to go to: the shell switches screens.
  swap('location.replace(', 'PREVIEW.go(');
  swap("new URLSearchParams(location.search).has('all')", 'true');
  for (const logo of ['dfl-logo-white.png', 'dfl-logo-color.png'])
    swap('assets/' + logo, 'data:image/png;base64,' + read(ver, 'assets/' + logo).toString('base64'));
  return h;
}

const data = {};
for (const ver of ['new', 'old']) { data[ver] = {}; for (const p of PAGES) data[ver][p] = page(ELSEWHERE[p] ? 'new' : ver, p); }
const json = JSON.stringify(data).replace(/</g, '\\u003c');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, fs.readFileSync(path.join(__dirname, 'shell.html'), 'utf8').replace('/*PAGES*/null', () => json));
console.log(out, Math.round(fs.statSync(out).size / 1024) + ' KB');
