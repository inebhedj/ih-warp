// Tests from the point of view of a user: real tools around the plugin, and the
// expected places computed by the URL rules of the browser, not written by hand.
const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
// test/rspack.test.js runs these tests with Rspack.
const webpack = process.env.IHWARP_RSPACK
  ? require(process.env.IHWARP_RSPACK).rspack
  : require('webpack');
const webpack4 = require('webpack4');
const HtmlWebpackPlugin = require('html-webpack-plugin');
const DevServer = require('webpack-dev-server');
const ihWARP = require('../lib/ih-warp.js');

const tempDirs = [];

afterEach(() => {
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

// Creates a project directory with an empty entry and the given files.
function project(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ihwarp-'));
  tempDirs.push(root);
  for (const [name, content] of Object.entries({
    'src/index.js': '',
    ...files
  })) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return root;
}

function config(root, plugins, extra = {}) {
  return {
    mode: 'development',
    devtool: false,
    context: path.join(root, 'src'),
    entry: './index.js',
    output: { path: path.join(root, 'dist') },
    plugins,
    ...extra
  };
}

async function run(options, bundler = webpack) {
  const compiler = bundler(options);
  const stats = await new Promise((resolve, reject) => {
    compiler.run((error, result) => (error ? reject(error) : resolve(result)));
  });
  if (compiler.close) {
    await new Promise((resolve) => compiler.close(resolve));
  }
  // Rspack gives an array like object, so it is copied into an array.
  assert.deepEqual([...stats.compilation.errors], []);
  return stats;
}

const warp = (root, options = {}) =>
  new ihWARP({
    assetPaths: [path.join(root, 'assets')],
    verbose: false,
    ...options
  });

const read = (root, name) => fs.readFileSync(path.join(root, name), 'utf8');
const exists = (root, name) => fs.existsSync(path.join(root, name));

// The path which the browser requests for a reference of a page.
const requested = (page, reference) =>
  decodeURIComponent(
    new URL(reference, `http://site.test/${page}`).pathname
  ).slice(1);

const REFERENCES = [
  'img/a.png',
  'img/b.png?v=2',
  '/img/c.png',
  'img/d%20e.png',
  './img/f.png'
];
const SOURCES = [
  'img/a.png',
  'img/b.png',
  'img/c.png',
  'img/d e.png',
  'img/f.png'
];

describe('with HtmlWebpackPlugin in production mode', () => {
  it('puts every file where the browser asks for it, on every page', async () => {
    const html = REFERENCES.map((ref) => `<img src="${ref}">`).join('');
    const root = project({
      'src/page.html': `<!doctype html><html><body>${html}</body></html>`,
      ...Object.fromEntries(SOURCES.map((s) => [`assets/${s}`, s]))
    });
    const pages = ['index.html', 'en/index.html', 'a/b/page.html'];
    await run(
      config(
        root,
        [
          ...pages.map(
            (filename) =>
              new HtmlWebpackPlugin({
                filename,
                template: path.join(root, 'src/page.html'),
                inject: false
              })
          ),
          warp(root)
        ],
        { mode: 'production' }
      )
    );

    for (const page of pages) {
      for (const [index, reference] of REFERENCES.entries()) {
        const file = `dist/${requested(page, reference)}`;
        assert.ok(exists(root, file), `${page}: ${reference} -> ${file}`);
        assert.equal(read(root, file), SOURCES[index]);
      }
    }
  });
});

describe('with webpack-dev-server', () => {
  it('serves the referenced files over HTTP and follows their changes', async () => {
    const root = project({
      'src/page.html':
        '<img src="img/a.png"><img src="n%231.png"><a href="mailto:a@b.hu">',
      'assets/img/a.png': 'one',
      'assets/n#1.png': 'hash'
    });
    const compiler = webpack(
      config(
        root,
        [
          new HtmlWebpackPlugin({
            template: path.join(root, 'src/page.html'),
            inject: false
          }),
          warp(root)
        ],
        { stats: 'none', infrastructureLogging: { level: 'none' } }
      )
    );
    const server = new DevServer(
      {
        host: '127.0.0.1',
        port: 'auto',
        static: false,
        hot: false,
        client: false
      },
      compiler
    );
    await server.start();
    try {
      const base = `http://127.0.0.1:${server.server.address().port}/`;
      const get = async (reference) => {
        const response = await fetch(base + reference);
        return [response.status, await response.text()];
      };
      assert.deepEqual(await get('img/a.png'), [200, 'one']);
      assert.deepEqual(await get('n%231.png'), [200, 'hash']);

      // The watcher needs the first build to settle.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      fs.writeFileSync(path.join(root, 'assets/img/a.png'), 'two');
      let body;
      for (let i = 0; i < 50 && body !== 'two'; i++) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        [, body] = await get('img/a.png');
      }
      assert.equal(body, 'two');
    } finally {
      await server.stop();
    }
  });
});

describe('with webpack 4', () => {
  const page = (html) => ({
    apply(compiler) {
      compiler.hooks.emit.tap('Page', (compilation) => {
        compilation.assets['index.html'] = {
          source: () => html,
          size: () => html.length
        };
      });
    }
  });

  it('copies the files, also on a rebuild', async () => {
    const root = project({
      'assets/a.css': 'css',
      'assets/a.css.map': 'map',
      'assets/n#1.png': 'hash',
      'up.png': 'up'
    });
    const options = config(
      root,
      [
        page('<link href=a.css><img src=n%231.png><img src=../up.png>'),
        warp(root)
      ],
      { output: { path: path.join(root, 'dist/site') } }
    );

    for (let build = 0; build < 2; build++) {
      await run(options, webpack4);
      assert.equal(read(root, 'dist/site/a.css'), 'css');
      assert.equal(read(root, 'dist/site/a.css.map'), 'map');
      assert.equal(read(root, 'dist/site/n#1.png'), 'hash');
      assert.equal(read(root, 'dist/up.png'), 'up');
    }
  });
});

describe('options', () => {
  // Emits pages as assets, without any other plugin.
  const pages = (files) => ({
    apply(compiler) {
      compiler.hooks.thisCompilation.tap('Pages', (compilation) => {
        compilation.hooks.processAssets.tap('Pages', () => {
          for (const [name, html] of Object.entries(files)) {
            compilation.emitAsset(
              name,
              new compiler.webpack.sources.RawSource(html)
            );
          }
        });
      });
    }
  });

  // Builds with logging, and returns what the plugin has printed.
  async function logged(root, files, options) {
    const lines = [];
    const { log, warn } = console;
    console.log = console.warn = (line) => lines.push(String(line));
    try {
      await run(config(root, [pages(files), warp(root, options)]));
    } finally {
      console.log = log;
      console.warn = warn;
    }
    return lines.join('\n');
  }

  it('searches every directory of assetPaths, the first one wins', async () => {
    const root = project({
      'one/a.png': 'one',
      'two/a.png': 'two',
      'two/b.png': 'b'
    });
    await run(
      config(root, [
        pages({ 'index.html': '<img src="a.png"><img src="b.png">' }),
        warp(root, {
          assetPaths: [path.join(root, 'one'), path.join(root, 'two')]
        })
      ])
    );
    assert.equal(read(root, 'dist/a.png'), 'one');
    assert.equal(read(root, 'dist/b.png'), 'b');
  });

  it('copies map files only for the mapExtensions', async () => {
    const root = project(
      Object.fromEntries(
        ['a.css', 'a.css.map', 'b.svg', 'b.svg.map'].map((n) => [
          `assets/${n}`,
          n
        ])
      )
    );
    await run(
      config(root, [
        pages({ 'index.html': '<link href="a.css"><img src="b.svg">' }),
        warp(root, { mapExtensions: '.svg' })
      ])
    );
    assert.ok(exists(root, 'dist/b.svg.map'));
    assert.ok(!exists(root, 'dist/a.css.map'));
  });

  it('warns about a missing file and a missing map file', async () => {
    const root = project({ 'assets/a.css': 'a' });
    const output = await logged(
      root,
      { 'index.html': '<link href="a.css"><img src="gone.png">' },
      { verbose: true }
    );
    assert.match(output, /\[WARNING\].*gone\.png/);
    assert.match(output, /no map file.*a\.css\.map/);
    assert.match(output, /\[OK\] copied file/);
  });

  it('prints nothing if verbose is false', async () => {
    const root = project({ 'assets/a.css': 'a' });
    const output = await logged(
      root,
      { 'index.html': '<link href="a.css"><img src="gone.png">' },
      { verbose: false }
    );
    assert.equal(output, '');
  });

  it('does not touch URLs of other sites, even if a file would match', async () => {
    // The files which would be found if these URLs were treated as paths.
    const root = project({
      'assets/https:/example.com/a.png': 'x',
      'assets/example.com/b.png': 'x',
      'assets/data:x/c.png': 'x'
    });
    const output = await logged(
      root,
      {
        'index.html':
          '<img src="https://example.com/a.png">' +
          '<img src="//example.com/b.png"><img src="data:x/c.png">'
      },
      { verbose: true }
    );
    assert.deepEqual(fs.readdirSync(path.join(root, 'dist')).sort(), [
      'index.html',
      'main.js'
    ]);
    assert.doesNotMatch(output, /WARNING|\[OK\]/);
  });

  it('never replaces a file which Webpack generates', async () => {
    const root = project({ 'assets/main.js': 'not the bundle' });
    await run(
      config(root, [
        pages({ 'index.html': '<script src="main.js"></script>' }),
        warp(root)
      ])
    );
    assert.notEqual(read(root, 'dist/main.js'), 'not the bundle');
  });
});

describe('watch mode', () => {
  it('copies a referenced file which appears later', async () => {
    const root = project({
      'src/page.html': '<img src="late.png">',
      'assets/keep': ''
    });
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    await wait(1200);
    const compiler = webpack(
      config(root, [
        new HtmlWebpackPlugin({
          template: path.join(root, 'src/page.html'),
          inject: false
        }),
        warp(root)
      ])
    );
    const watching = compiler.watch({ aggregateTimeout: 50 }, () => {});
    try {
      await wait(1500);
      fs.writeFileSync(path.join(root, 'assets/late.png'), 'late');
      for (let i = 0; i < 25 && !exists(root, 'dist/late.png'); i++) {
        await wait(200);
      }
      assert.ok(exists(root, 'dist/late.png'));
    } finally {
      await new Promise((resolve) => watching.close(resolve));
    }
  });
});

describe('the published package', () => {
  it('works from the files which npm would publish', async () => {
    const root = project({
      'assets/a.png': 'a',
      'src/page.html': '<img src=a.png>'
    });
    const tarball = execFileSync(
      'npm',
      ['pack', '--silent', '--dry-run=false', '--pack-destination', root],
      { cwd: path.join(__dirname, '..'), encoding: 'utf8' }
    ).trim();
    execFileSync('tar', ['-xzf', path.join(root, tarball), '-C', root]);
    // Only what is needed to use the plugin (npm adds the last three anyway).
    const packed = fs
      .readdirSync(path.join(root, 'package'), { recursive: true })
      .map((name) => name.split(path.sep).join('/'))
      .sort();
    assert.deepEqual(packed, [
      'LICENSE',
      'README.md',
      'lib',
      'lib/entities.json',
      'lib/html-tags.js',
      'lib/ih-warp.js',
      'package.json'
    ]);
    const Packed = require(path.join(root, 'package'));

    await run(
      config(root, [
        new HtmlWebpackPlugin({
          template: path.join(root, 'src/page.html'),
          inject: false
        }),
        new Packed({
          assetPaths: [path.join(root, 'assets')],
          verbose: false
        })
      ])
    );
    assert.equal(read(root, 'dist/a.png'), 'a');
  });
});
