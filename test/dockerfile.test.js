// The Fly image copies a fixed list of files. This fails if index.js comes to load a local file
// (directly or through another file) that the Dockerfile's runtime stage does not copy, or that
// .dockerignore leaves out of the build context.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

function localRequires(file) {
  const src = fs.readFileSync(file, 'utf8');
  const out = new Set();
  for (const m of src.matchAll(/require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
    let p = path.resolve(path.dirname(file), m[1]);
    if (!p.endsWith('.js') && fs.existsSync(p + '.js')) p += '.js';
    out.add(p);
  }
  return out;
}

function runtimeClosure(entry) {
  const seen = new Set();
  const stack = [entry];
  while (stack.length) {
    const f = stack.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    for (const dep of localRequires(f)) stack.push(dep);
  }
  return [...seen].map((f) => path.relative(root, f)).sort();
}

function runtimeCopies() {
  const lines = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8').split('\n');
  const lastFrom = lines.map((l, i) => (/^FROM\s/i.test(l) ? i : -1)).filter((i) => i >= 0).pop();
  const copied = new Set();
  for (const l of lines.slice(lastFrom)) {
    const m = l.match(/^COPY\s+(.*)$/i);
    if (!m || /--from=/.test(m[1])) continue;
    const parts = m[1].split(/\s+/).filter((p) => !p.startsWith('--'));
    parts.pop();
    parts.forEach((p) => copied.add(p.replace(/^\.\//, '')));
  }
  return copied;
}

test('every file index.js loads at runtime is copied into the image', () => {
  const needed = runtimeClosure(path.join(root, 'index.js'));
  assert.ok(needed.includes('credentials.js'), 'closure walk sanity check');
  const copied = runtimeCopies();
  const missing = needed.filter((f) => !copied.has(f));
  assert.deepEqual(missing, [], `Dockerfile runtime stage must COPY: ${missing.join(', ')}`);
  assert.ok(copied.has('package.json'));
});

test('.dockerignore does not exclude a runtime file', () => {
  const ignored = fs.readFileSync(path.join(root, '.dockerignore'), 'utf8')
    .split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const needed = runtimeClosure(path.join(root, 'index.js')).concat(['package.json', 'package-lock.json']);
  for (const f of needed) {
    for (const pat of ignored) {
      const re = new RegExp('^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*') + '(/|$)');
      assert.ok(!re.test(f), `${f} is excluded by .dockerignore pattern "${pat}"`);
    }
  }
});

test('fly.toml keeps exactly one always-on machine and never bluegreen', () => {
  const toml = fs.readFileSync(path.join(root, 'fly.toml'), 'utf8');
  assert.match(toml, /^app = "ce-web-leads"$/m);
  assert.match(toml, /^primary_region = "sjc"$/m);
  assert.match(toml, /auto_stop_machines = "off"/);
  assert.match(toml, /min_machines_running = 1/);
  assert.match(toml, /strategy = "(rolling|immediate)"/);
  assert.ok(!/bluegreen/i.test(toml.replace(/#.*$/gm, '')), 'bluegreen would run two copies at once');
  assert.match(toml, /path = "\/healthz"/);
});
