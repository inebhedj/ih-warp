const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
// test/rspack.test.js runs these tests with Rspack.
const webpack = process.env.IHWARP_RSPACK
  ? require(process.env.IHWARP_RSPACK).rspack
  : require('webpack');
const ihWARP = require('../lib/ih-warp.js');

const tempDirs = [];

afterEach(() => {
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

function write(root, files) {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
}

function listFiles(dir) {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path
        .relative(dir, path.join(entry.parentPath ?? entry.path, entry.name))
        .split(path.sep)
        .join('/')
    )
    .sort();
}

// Emits the given HTML files as webpack assets, like HtmlWebpackPlugin does.
class EmitHtml {
  constructor(pages) {
    this.pages = pages;
  }

  apply(compiler) {
    const { Compilation, sources } = compiler.webpack;
    compiler.hooks.thisCompilation.tap('EmitHtml', (compilation) => {
      compilation.hooks.processAssets.tap(
        {
          name: 'EmitHtml',
          stage: Compilation.PROCESS_ASSETS_STAGE_OPTIMIZE_INLINE
        },
        () => {
          for (const [name, html] of Object.entries(this.pages)) {
            compilation.emitAsset(name, new sources.RawSource(html));
          }
        }
      );
    });
  }
}

// Builds a project in a temporary directory. The output is `<root>/out/site`,
// so anything written next to it is detected as an escape.
async function build({
  pages,
  files,
  options = {},
  output = {},
  performance = false,
  plugins = []
}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ihwarp-'));
  tempDirs.push(root);
  write(root, { 'src/index.js': '', ...files });

  const compiler = webpack({
    mode: 'development',
    devtool: false,
    context: path.join(root, 'src'),
    entry: './index.js',
    performance,
    output: { path: path.join(root, 'out', 'site'), ...output },
    plugins: [
      new EmitHtml(pages),
      ...plugins,
      new ihWARP({
        assetPaths: [path.join(root, 'assets')],
        verbose: false,
        ...options
      })
    ]
  });

  const stats = await new Promise((resolve, reject) => {
    compiler.run((error, result) => (error ? reject(error) : resolve(result)));
  });
  await new Promise((resolve) => compiler.close(resolve));
  // Rspack gives an array like object, so it is copied into an array.
  assert.deepEqual([...stats.compilation.errors], []);

  const outDir = path.join(root, 'out', 'site');
  return {
    root,
    stats,
    // Copied files only: the bundle and the HTML pages are left out.
    copied: listFiles(outDir).filter(
      (name) => name !== 'main.js' && !(name in pages)
    )
  };
}

function assets(...names) {
  return Object.fromEntries(names.map((name) => [`assets/${name}`, name]));
}

describe('reference detection', () => {
  const cases = {
    'double quoted attributes': '<img src="a.png">',
    'single quoted attributes': "<img src='a.png'>",
    'unquoted attributes (minified HTML)': '<img src=a.png>',
    'poster attribute': '<video poster="a.png"></video>',
    'data-src attribute': '<img data-src="a.png">',
    'og:image meta': '<meta property="og:image" content="a.png">',
    'twitter:image meta, content first':
      '<meta content=a.png name=twitter:image>',
    'query string': '<img src="a.png?v=1">',
    fragment: '<svg><use href="a.png#icon"/></svg>',
    'root relative path': '<img src="/a.png">'
  };

  for (const [title, html] of Object.entries(cases)) {
    it(`copies the file referenced with ${title}`, async () => {
      const { copied } = await build({
        pages: { 'index.html': html },
        files: assets('a.png')
      });
      assert.deepEqual(copied, ['a.png']);
    });
  }

  const embedded = {
    'an HTML comment': '<!-- <img src="a.png"> -->',
    'an inline script': '<script>image.src = "a.png";</script>',
    'a script template':
      '<script type="text/template"><a href="a.png"></a></script>',
    'an attribute value': '<div data-html=\'<img src="a.png">\'></div>',
    'a meta tag in a comment':
      '<!-- <meta property="og:image" content="a.png"> -->'
  };

  for (const [title, html] of Object.entries(embedded)) {
    it(`copies the file referenced inside ${title}`, async () => {
      const { copied } = await build({
        pages: { 'index.html': html },
        files: assets('a.png')
      });
      assert.deepEqual(copied, ['a.png']);
    });
  }

  it('copies a file whose name really contains "%20"', async () => {
    const { copied } = await build({
      pages: { 'index.html': '<img src="b%20c.png">' },
      files: assets('b%20c.png')
    });
    assert.deepEqual(copied, ['b%20c.png']);
  });

  it('finds a "../" source relative to the directory of the page', async () => {
    const { copied } = await build({
      pages: { 'en/index.html': '<img src="../img/a.png">' },
      files: { 'src/img/a.png': 'x' }
    });
    assert.deepEqual(copied, ['img/a.png']);
  });

  it('copies every candidate of srcset and imagesrcset', async () => {
    const { copied } = await build({
      pages: {
        'index.html':
          '<img srcset="a.png 1x, b.png 2x"><source srcset="c.png, d.png 2x">' +
          '<link imagesrcset="e.png?v=2 100w">'
      },
      files: assets('a.png', 'b.png', 'c.png', 'd.png', 'e.png')
    });
    assert.deepEqual(copied, ['a.png', 'b.png', 'c.png', 'd.png', 'e.png']);
  });

  it('decodes percent encoded and entity encoded references', async () => {
    const { copied } = await build({
      pages: {
        'index.html': '<img src="my%20a.png"><img src="b&amp;c.png">'
      },
      files: assets('my a.png', 'b&c.png')
    });
    assert.deepEqual(copied, ['b&c.png', 'my a.png']);
  });

  it('ignores URLs with a scheme and protocol relative URLs', async () => {
    const { copied } = await build({
      pages: {
        'index.html':
          '<a href="mailto:a@b.com"></a><img src="data:image/png;base64,x">' +
          '<img src="https://example.com/a.png"><img src="//example.com/a.png">'
      },
      files: assets('a.png')
    });
    assert.deepEqual(copied, []);
  });

  it('copies a local file whose name starts with "http"', async () => {
    const { copied } = await build({
      pages: { 'index.html': '<img src="http-logo.png">' },
      files: assets('http-logo.png')
    });
    assert.deepEqual(copied, ['http-logo.png']);
  });
});

describe('output', () => {
  const project = {
    pages: { 'index.html': '<link href="a.css">' },
    files: assets('a.css', 'a.css.map')
  };

  it('registers copied files and map files as webpack assets', async () => {
    const { stats, copied } = await build(project);
    assert.deepEqual(copied, ['a.css', 'a.css.map']);
    assert.ok(stats.compilation.getAsset('a.css'));
    assert.ok(stats.compilation.getAsset('a.css.map'));
  });

  it('keeps the copied files with output.clean', async () => {
    const { copied } = await build({ ...project, output: { clean: true } });
    assert.deepEqual(copied, ['a.css', 'a.css.map']);
  });

  it('does not count copied files in the performance size hints', async () => {
    const { copied } = await build({
      pages: { 'index.html': '<img src="big.png">' },
      files: { 'assets/big.png': 'x'.repeat(400000) },
      performance: { hints: 'error' }
    });
    assert.deepEqual(copied, ['big.png']);
  });

  it('copies above the output directory if the reference points there', async () => {
    const { root } = await build({
      pages: { 'index.html': '<img src="../up.png">' },
      files: { 'up.png': 'x', 'assets/keep': '' },
      output: { clean: true }
    });
    assert.deepEqual(listFiles(path.join(root, 'out')), [
      'site/index.html',
      'site/main.js',
      'up.png'
    ]);
  });

  it('resolves "../" from a page in a subdirectory', async () => {
    const { copied } = await build({
      pages: { 'en/index.html': '<img src="../img/a.png">' },
      files: assets('img/a.png')
    });
    assert.deepEqual(copied, ['img/a.png']);
  });

  const subPages = {
    'a relative reference': ['<img src="img/a.png">', 'en/img/a.png'],
    'a root relative reference': ['<img src="/img/a.png">', 'img/a.png'],
    '<base href="/">': ['<base href="/"><img src="img/a.png">', 'img/a.png'],
    'a relative <base href>': [
      '<base href="sub/"><img src="img/a.png">',
      'en/sub/img/a.png'
    ]
  };

  for (const [title, [html, expected]] of Object.entries(subPages)) {
    it(`copies where the browser looks: ${title} in a subdirectory`, async () => {
      const { copied } = await build({
        pages: { 'en/index.html': html },
        files: assets('img/a.png')
      });
      assert.deepEqual(copied, [expected]);
    });
  }

  const published = {
    // [publicPath, HTML, expected files]
    'no publicPath, <base href="/my-app/">': [
      undefined,
      '<base href="/my-app/"><img src="img/a.png">',
      ['img/a.png']
    ],
    'publicPath matching the <base href>': [
      '/my-app/',
      '<base href="/my-app/"><img src="img/a.png">',
      ['img/a.png']
    ],
    'publicPath "/" and a deeper <base href>': [
      '/',
      '<base href="/my-app/"><img src="img/a.png">',
      ['img/a.png', 'my-app/img/a.png']
    ],
    'a reference starting with publicPath': [
      '/my-app/',
      '<img src="/my-app/img/a.png?v=1">',
      ['img/a.png']
    ],
    'a full URL starting with publicPath': [
      'https://cdn.example.com/x/',
      '<img src="https://cdn.example.com/x/img/a.png">',
      ['img/a.png']
    ],
    'a reference outside publicPath': [
      '/static/',
      '<img src="/img/a.png">',
      ['img/a.png']
    ],
    'a relative publicPath': ['img/', '<img src="img/a.png">', ['img/a.png']],
    '<base href=".">': [
      undefined,
      '<base href="."><img src="img/a.png">',
      ['img/a.png']
    ]
  };

  for (const [title, [publicPath, html, expected]] of Object.entries(
    published
  )) {
    it(`handles ${title}`, async () => {
      const { copied } = await build({
        pages: { 'index.html': html },
        files: assets('img/a.png'),
        output: publicPath ? { publicPath } : {}
      });
      assert.deepEqual(copied, expected);
    });
  }

  it('resolves a <base href> without trailing slash like the browser', async () => {
    for (const [base, expected] of [
      ['.', 'a/b/img/a.png'],
      ['..', 'a/img/a.png'],
      ['?v', 'a/b/img/a.png'],
      ['page.html', 'a/b/img/a.png']
    ]) {
      const { copied } = await build({
        pages: {
          'a/b/index.html': `<base href="${base}"><img src="img/a.png">`
        },
        files: assets('img/a.png')
      });
      assert.deepEqual(copied, [expected], `<base href="${base}">`);
    }
  });

  it('prefers the source that matches the directory of the page', async () => {
    const { root } = await build({
      pages: { 'en/index.html': '<img src="img/a.png">' },
      files: assets('img/a.png', 'en/img/a.png')
    });
    assert.equal(
      fs.readFileSync(path.join(root, 'out/site/en/img/a.png'), 'utf8'),
      'en/img/a.png'
    );
  });

  it('copies files whose names contain "#" or "?"', async () => {
    const { copied } = await build({
      pages: {
        'index.html': '<img src="n%231.png"><img src="sub/q%3F1.png?v=2">'
      },
      files: assets('n#1.png', 'sub/q?1.png'),
      output: { clean: true }
    });
    assert.deepEqual(copied, ['n#1.png', 'sub/q?1.png']);
  });

  it('decodes named character references', async () => {
    const { copied } = await build({
      pages: {
        'index.html':
          '<img src="caf&eacute;.png"><img src="&Odblac;r.png">' +
          '<!-- <img src="t&uuml;z.png"> -->'
      },
      files: assets('café.png', 'Őr.png', 'tüz.png')
    });
    assert.deepEqual(copied, ['café.png', 'tüz.png', 'Őr.png'].sort());
  });

  it('honours exceptHTML and exceptAssets', async () => {
    const { copied } = await build({
      pages: {
        'index.html': '<img src="a.png?v=1"><img src="b.png">',
        'skip.html': '<img src="c.png">'
      },
      files: assets('a.png', 'b.png', 'c.png'),
      options: { exceptHTML: 'skip.html', exceptAssets: 'a.png' }
    });
    assert.deepEqual(copied, ['b.png']);
  });
});

describe('HTML created or changed in the emit hook', () => {
  // The old way of adding assets, used by older plugins.
  const lateHtml = (name, html) => ({
    apply(compiler) {
      compiler.hooks.emit.tap('LateHtml', (compilation) => {
        compilation.assets[name] = new compiler.webpack.sources.RawSource(html);
      });
    }
  });

  for (const [title, pages] of [
    ['created', {}],
    ['changed', { 'late.html': '<p></p>' }]
  ]) {
    it(`copies the files of a page ${title} there`, async () => {
      const { root } = await build({
        pages,
        files: assets('a.css', 'a.css.map'),
        plugins: [lateHtml('late.html', '<link href="a.css">')],
        output: { clean: true }
      });
      assert.deepEqual(listFiles(path.join(root, 'out/site')), [
        'a.css',
        'a.css.map',
        'late.html',
        'main.js'
      ]);
    });
  }
});

describe('watch mode', () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // Runs a real watching compiler, then reports how many builds it made.
  async function watch({ files, reference, assetDir, during }) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ihwarp-'));
    tempDirs.push(root);
    write(root, { 'src/index.js': '', ...files });
    // Fresh files would look changed to the watcher.
    await wait(1200);

    let builds = 0;
    const compiler = webpack({
      mode: 'development',
      devtool: false,
      context: path.join(root, 'src'),
      entry: './index.js',
      output: { path: path.join(root, 'out', 'site') },
      plugins: [
        new EmitHtml({ 'index.html': `<img src="${reference}">` }),
        new ihWARP({
          assetPaths: [path.join(root, assetDir)],
          verbose: false
        })
      ]
    });
    const watching = compiler.watch({ aggregateTimeout: 50 }, () => builds++);
    try {
      await wait(1500);
      await during?.(root);
      await wait(2000);
    } finally {
      await new Promise((resolve) => watching.close(resolve));
    }
    return { root, builds };
  }

  it('updates the output when a referenced file changes', async () => {
    const { root } = await watch({
      files: { 'assets/a.txt': 'one' },
      reference: 'a.txt',
      assetDir: 'assets',
      during: (dir) => write(dir, { 'assets/a.txt': 'two' })
    });
    assert.equal(
      fs.readFileSync(path.join(root, 'out/site/a.txt'), 'utf8'),
      'two'
    );
  });

  it('does not rebuild forever if the source is the destination', async () => {
    const { builds } = await watch({
      files: { 'out/logo.png': 'x' },
      reference: '../logo.png',
      assetDir: 'out/site'
    });
    assert.ok(
      builds >= 1 && builds <= 2,
      `${builds} builds without any change`
    );
  });

  // Such a name is written by the plugin itself, not by Webpack.
  it('does not rebuild forever if a directly written file is its source', async () => {
    const { builds } = await watch({
      files: { 'out/site/n#1.png': 'x' },
      reference: 'n%231.png',
      assetDir: 'out/site'
    });
    assert.ok(
      builds >= 1 && builds <= 2,
      `${builds} builds without any change`
    );
  });
});
