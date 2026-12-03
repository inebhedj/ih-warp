// Rspack support: the tests of the other files with Rspack instead of Webpack 5,
// and a build with the tools which an Rspack user has.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ihWARP = require('../lib/ih-warp.js');

// Rspack 2 needs a newer Node.js than the plugin does.
const [major, minor] = process.versions.node.split('.').map(Number);
const supported =
  process.env.IHWARP_RSPACK ||
  (major === 20 && minor >= 19) ||
  (major === 22 && minor >= 12) ||
  major > 22;

if (!supported) {
  test('Rspack', { skip: 'Rspack needs a newer Node.js' }, () => {});
} else {
  process.env.IHWARP_RSPACK ||= '@rspack/core';
  const { rspack } = require(process.env.IHWARP_RSPACK);

  require('./ih-warp.test.js');
  require('./regressions.test.js');
  require('./user.test.js');

  test('Rspack with HtmlRspackPlugin in production mode', async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ihwarp-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    for (const [name, content] of Object.entries({
      'src/index.js': '',
      'src/page.html':
        '<!doctype html><html><body><img src="img/a.png"></body></html>',
      'assets/img/a.png': 'a'
    })) {
      const file = path.join(root, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
    }
    const compiler = rspack({
      mode: 'production',
      context: path.join(root, 'src'),
      entry: './index.js',
      output: { path: path.join(root, 'dist'), clean: true },
      plugins: [
        ...['index.html', 'en/index.html'].map(
          (filename) =>
            new rspack.HtmlRspackPlugin({
              filename,
              template: path.join(root, 'src/page.html'),
              inject: false
            })
        ),
        new ihWARP({
          assetPaths: [path.join(root, 'assets')],
          verbose: false
        })
      ]
    });
    const stats = await new Promise((resolve, reject) => {
      compiler.run((error, result) =>
        error ? reject(error) : resolve(result)
      );
    });
    await new Promise((resolve) => compiler.close(resolve));

    assert.deepEqual([...stats.compilation.errors], []);
    for (const file of ['img/a.png', 'en/img/a.png']) {
      assert.equal(fs.readFileSync(path.join(root, 'dist', file), 'utf8'), 'a');
    }
  });
}
