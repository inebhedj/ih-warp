// Copyright (c) 2024 inebhedj

/**
 *
 * INEBHEDJ - Webpack Assets Replicator Plugin (ihWARP)
 *
 * @fileoverview
 * ENG: Webpack and Rspack plugin for copying assets referenced in HTML files.
 *       This plugin scans through Webpack's output assets for HTML files,
 *       extracts asset references (from src, href, srcset, poster, meta tags),
 *       and adds the referenced files from specified directories (assetPaths)
 *       to the Webpack assets, so they get into the output directory. Files can be excluded from processing
 *       via exceptHTML (for HTML files) and exceptAssets (for asset paths). Additionally,
 *       if the asset file's extension is listed in mapExtensions, a corresponding .map file
 *       will also be copied. Where the comments say Webpack, it applies to Rspack too.
 *
 * HUN: Webpack és Rspack bővítmény a HTML fájlokban hivatkozott eszközök másolására.
 *       A bővítmény végigkeresi a Webpack által generált asseteket, kiszűri a HTML fileokat,
 *       majd az ezekben szereplő asset referenciákat (src, href, srcset, poster, meta tag) feldolgozva
 *       a megadott assetPaths könyvtárakból felveszi a fájlokat a Webpack assetek közé,
 *       így azok bekerülnek az output mappába.
 *       Az exceptHTML tömbben megadott HTML fájlokat, illetve az exceptAssets tömbben szereplő asset-eket kihagyja.
 *       Amennyiben egy fájl kiterjesztése szerepel a mapExtensions listában, a hozzá tartozó .map fájl is
 *       átmásolásra kerül. Ahol a megjegyzések Webpacket mondanak, az az Rspackre is érvényes.
 *
 * @class ihWARP
 * @param {Object} [options={}] - Plugin konfigurációs objektum.
 * @param {string|Array[]} [options.assetPaths] - ENG: Array of directory/directories where the asset files are searched.
 *                                                 HUN: Könyvtárak tömbje, ahol az eszközök kereshetők.
 * @param {string|Array[]} [options.exceptHTML] - ENG: Array of HTML file paths (relative) to be excluded.
 *                                                 HUN: Azoknak a HTML fájloknak az elérési útjaiból álló tömb, melyek kizárásra kerülnek.
 * @param {string|Array[]} [options.exceptAssets] - ENG: Array of asset paths to be omitted from processing.
 *                                                   HUN: A feldolgozásból kihagyandó asset útvonalait tartalmazó tömb.
 * @param {string|Array[]} [options.mapExtensions=['.css', '.js']] - ENG: Array of file extensions for which associated .map files are copied. (default: ['.css', '.js'])
 *                                                                   HUN: Fájlkiterjesztések tömbje, melyekhez a .map fájlokat is átmásolja. (alapértelmezés: ['.css', '.js'])
 * @param {boolean} [options.verbose=true] - ENG: Enables verbose logging output.
 *                                           HUN: Bekapcsolja a részletes logolást.
 *
 * @example
 * // const ihWARP = require('@inebhedj/ih-warp');
 * // module.exports = {
 * //   plugins: [
 * //     new ihWARP({
 * //       assetPaths: ['./src/assets'],
 * //       exceptHTML: ['ignore-this.html'],
 * //       exceptAssets: ['ignore-this.png'],
 * //       mapExtensions: ['.css', '.js'],
 * //       verbose: true
 * //     })
 * //   ]
 * // };
 */

const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');
const { forEachTag, decodeEntities } = require('./html-tags.js');

// ANSI escape sequences for colors
const COLOR_GREEN = '\x1b[32m';
const COLOR_RESET = '\x1b[0m';

const META_IMAGES = ['og:image', 'twitter:image'];
// Finds double quoted references anywhere in the text, so also in comments,
// inline scripts and attribute values, where the reader sees no tags.
const QUOTED_REFERENCE = /(?:src|href)\s*=\s*"([^"]+)"/g;
// URLs with a scheme (http:, data:, mailto:, ...) or protocol relative ones.
const EXTERNAL_URL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
// Stands for the host of the page when URLs are resolved.
const PAGE_HOST = 'http://ihwarp.invalid';

class ihWARP {
  constructor(options = {}) {
    // Parse assetPaths and mapExtensions options using helper method.
    this.assetPaths = ihWARP._parseOption(options?.assetPaths);
    this.exceptHTML = ihWARP._parseOption(options?.exceptHTML);
    this.exceptAssets = ihWARP._parseOption(options?.exceptAssets);
    this.mapExtensions = ihWARP._parseOption(options?.mapExtensions, [
      '.css',
      '.js'
    ]);
    this.swName = 'ihWARP';
    // What was processed, per compilation.
    this._states = new WeakMap();
    this.verbose = options?.verbose === false ? false : true;
  }

  /**
   * ENG: Helper function to parse string or array options.
   * HUN: Segédfüggvény az opciók (string vagy tömb) normalizálására.
   */
  static _parseOption(option, defaultValue = []) {
    if (Array.isArray(option)) {
      return option;
    } else if (typeof option === 'string' && option.trim() !== '') {
      return [option.trim()];
    }
    return defaultValue;
  }

  /**
   * ENG: Returns the URLs of a srcset value. A URL may contain commas, so the
   *      value cannot simply be split at them.
   * HUN: Visszaadja egy srcset érték URL-jeit. Az URL is tartalmazhat vesszőt,
   *      ezért az érték nem vágható szét egyszerűen a vesszőknél.
   */
  static _parseSrcset(value) {
    const urls = [];
    const candidate = /[\s,]*(\S+)/y;
    let match;
    while ((match = candidate.exec(value)) !== null) {
      let end = match[1].length;
      while (match[1][end - 1] === ',') {
        end--;
      }
      const url = match[1].slice(0, end);
      urls.push(url);
      if (url === match[1]) {
        // Skip the descriptor (e.g. "2x") up to the next candidate.
        const comma = value.indexOf(',', candidate.lastIndex);
        candidate.lastIndex = comma === -1 ? value.length : comma + 1;
      }
    }
    return urls;
  }

  /**
   * ENG: Collects the asset references of an HTML document.
   * HUN: Összegyűjti egy HTML dokumentum asset hivatkozásait.
   */
  static _findReferences(html) {
    const references = new Set();
    let baseHref;
    const addImageMeta = (attributes) => {
      if (
        attributes.content &&
        META_IMAGES.includes(attributes.property ?? attributes.name)
      ) {
        references.add(attributes.content.trim());
      }
    };
    forEachTag(html, (tag, attributes) => {
      if (tag === 'base') {
        // Only the first <base href> counts.
        baseHref ??= attributes.href?.trim();
        return;
      }
      for (const [name, value] of Object.entries(attributes)) {
        if (name.endsWith('srcset')) {
          for (const url of ihWARP._parseSrcset(value)) {
            references.add(url);
          }
        } else if (/(?:src|href|poster)$/.test(name)) {
          references.add(value.trim());
        }
      }
      if (tag === 'meta') {
        addImageMeta(attributes);
      }
    });
    for (const [, value] of html.matchAll(QUOTED_REFERENCE)) {
      references.add(decodeEntities(value).trim());
    }
    // Image meta tags in the same places: every "<" may start one. Each part is
    // read once, and no regular expression has to remember the whole of it.
    for (const part of html.split('<')) {
      if (part.includes(':image')) {
        forEachTag(`<${part}`, (name, attributes) => addImageMeta(attributes));
      }
    }
    return { references: Array.from(references).sort(), baseHref };
  }

  /**
   * ENG: Removes the query string and the fragment, then decodes the URL.
   * HUN: Levágja a query stringet és a fragmentet, majd dekódolja az URL-t.
   */
  static _toFilePath(reference) {
    const pathname = reference.split(/[?#]/, 1)[0];
    // Decoded part by part: an encoded "/" or "\\" does not separate
    // directories, such a part stays as it is written.
    return pathname
      .split('/')
      .map((part) => {
        try {
          const decoded = decodeURIComponent(part);
          return /[/\\]/.test(decoded) ? part : decoded;
        } catch {
          return part;
        }
      })
      .join('/');
  }

  /**
   * ENG: Returns the directory in the output that relative references of a page
   *      point to. A relative <base href> is followed like the browser does. A
   *      server absolute one ("/app/" or a full URL) counts as the output
   *      directory, as nothing in the HTML tells where that directory is served.
   * HUN: Visszaadja az output azon könyvtárát, amelyre egy oldal relatív
   *      hivatkozásai mutatnak. A relatív <base href> értéket a böngészőhöz
   *      hasonlóan követi. A szerver-abszolút ("/app/" vagy teljes URL) az
   *      output mappának számít, mert a HTML-ből nem derül ki, hogy az a mappa
   *      milyen címen érhető el.
   */
  static _baseDir(htmlFile, baseHref) {
    const pageDir = path.posix.dirname(htmlFile);
    if (!baseHref) {
      return pageDir;
    }
    if (baseHref.startsWith('/') || EXTERNAL_URL.test(baseHref)) {
      return '.';
    }
    const basePath = ihWARP._toFilePath(baseHref);
    // "dir/", "." and ".." are directories, in "dir/page" the last part is a
    // file name.
    const isDirectory = /(?:^|\/)(?:\.\.?)?$/.test(basePath);
    return path.posix.join(
      pageDir,
      isDirectory ? basePath : path.posix.dirname(basePath)
    );
  }

  /**
   * ENG: Returns output.publicPath with its placeholders (e.g. [fullhash])
   *      filled in.
   * HUN: Visszaadja az output.publicPath értékét a helyőrzők (pl. [fullhash])
   *      kitöltésével.
   */
  static _publicPath(compilation) {
    const { publicPath } = compilation.outputOptions;
    if (!publicPath || publicPath === 'auto') {
      return publicPath;
    }
    try {
      return compilation.getPath(publicPath, { hash: compilation.hash });
    } catch {
      return publicPath;
    }
  }

  /**
   * ENG: If the URL of a reference is below output.publicPath, returns the rest
   *      of it: the place of the file in the output directory. Otherwise null.
   * HUN: Ha egy hivatkozás URL-je az output.publicPath alatt van, visszaadja a
   *      maradékát: a fájl helyét az output mappában. Egyébként null.
   */
  static _belowPublicPath(reference, baseHref, publicPath) {
    // Only a server absolute publicPath tells where the output is served.
    const isAbsolute = (url) => /^(?:\/|https?:\/\/)/i.test(url);
    if (typeof publicPath !== 'string' || !isAbsolute(publicPath)) {
      return null;
    }
    const base = baseHref && isAbsolute(baseHref) ? baseHref : null;
    if (!base && !isAbsolute(reference)) {
      return null;
    }
    try {
      let url = new URL(reference, new URL(base ?? '/', PAGE_HOST)).href;
      let root = new URL(publicPath.replace(/\/?$/, '/'), PAGE_HOST).href;
      if (publicPath.startsWith('//')) {
        // Both protocols match a protocol relative publicPath.
        url = url.replace(/^https?:/, '');
        root = root.replace(/^https?:/, '');
      }
      return url.startsWith(root) ? url.slice(root.length) : null;
    } catch {
      return null;
    }
  }

  /**
   * ENG: Returns the file name of a referenced path, relative to the output
   *      directory. It starts with "../" if it points above it, which is valid
   *      when the published directory is a parent of the output directory.
   * HUN: Visszaadja a hivatkozott útvonal fájlnevét az output mappához képest.
   *      "../" kezdetű, ha az output mappa fölé mutat, ami érvényes, ha a
   *      publikált mappa az output mappa valamelyik szülője.
   */
  static _toAssetName(filePath, baseDir) {
    const relative = filePath.replace(/\\/g, '/');
    // A root relative path ignores the directory of the page.
    return path.posix.join(
      relative.startsWith('/') ? '.' : baseDir,
      `./${relative}`
    );
  }

  /**
   * ENG: Asynchronously iterates over the provided search paths to find an existing asset.
   * HUN: Aszinkron módon iterál a keresési utak felett, hogy megtalálja a létező asset-et.
   */
  async _findExistingAssetPath(assetPath, searchPaths, compilation) {
    for (const basePath of searchPaths) {
      const potentialPath = path.resolve(basePath, assetPath);
      try {
        if ((await fs.promises.stat(potentialPath)).isFile()) {
          return potentialPath;
        }
      } catch {
        // Watch mode rebuilds when the missing file appears.
        compilation.missingDependencies.add(potentialPath);
      }
    }
    return null;
  }

  /**
   * ENG: Finds the source file of a reference. Returns its path and the output
   *      file name, or null.
   * HUN: Megkeresi egy hivatkozás forrásfájlját. Visszaadja az útvonalát és az
   *      output fájlnevet, vagy null-t.
   */
  async _findReference(
    candidates,
    baseDir,
    searchPaths,
    compilation,
    otherSources = []
  ) {
    for (const candidate of candidates) {
      const name = ihWARP._toAssetName(candidate, baseDir);
      // The source is looked up by its output name, then as it is written.
      const lookups = [name, candidate, ...otherSources];
      for (const lookup of new Set(lookups.map((l) => l.replace(/^\/+/, '')))) {
        const srcPath = await this._findExistingAssetPath(
          lookup,
          searchPaths,
          compilation
        );
        if (srcPath !== null) {
          return { name, srcPath };
        }
      }
    }
    return null;
  }

  /**
   * ENG: Adds a file to the compilation assets and logs the operation. Assets
   *      generated by Webpack or by other plugins are not overwritten.
   * HUN: Felveszi a fájlt a compilation assetek közé, majd logolja a műveletet.
   *      A Webpack vagy más bővítmény által generált asseteket nem írja felül.
   */
  /**
   * ENG: Maps the file names which the assets are written to, by their lower
   *      case form: "main.js?v=1" is written as "main.js".
   * HUN: Az assetek kiírt fájlneveit adja vissza a kisbetűs alakjuk szerint: a
   *      "main.js?v=1" asset "main.js" néven íródik ki.
   */
  static _fileNames(assetNames) {
    return new Map(
      assetNames.map((assetName) => {
        const file = assetName.split(/[?#]/, 1)[0];
        return [file.toLowerCase(), file];
      })
    );
  }

  async _addAsset(compiler, compilation, name, srcPath, late) {
    compilation.fileDependencies.add(srcPath);
    const { files, added, direct } = this._states.get(compilation);
    const existing = files.get(name.toLowerCase());
    // Written by Webpack, another plugin or an earlier reference.
    if (existing === name || added.has(name)) {
      return;
    }

    const large = (await fs.promises.stat(srcPath)).size > ihWARP.LARGE_FILE;
    // Written directly after the emit, as Webpack cannot do these: it cuts
    // asset names at "?" and "#", it refuses names differing only in case, its
    // assets must not change in the emit hook, and a large file should not be
    // loaded into the memory.
    const isDirect =
      late || large || existing !== undefined || /[?#]/.test(name);
    const content = large ? null : await fs.promises.readFile(srcPath);
    added.add(name);

    if (isDirect) {
      direct.set(name, { srcPath, content });
    } else if (compiler.webpack) {
      const { RawSource } = compiler.webpack.sources;
      // "development" keeps copied files out of the performance size hints.
      compilation.emitAsset(name, new RawSource(content), {
        development: true
      });
    } else {
      // Webpack 4 has no emitAsset with sources.
      compilation.assets[name] = {
        source: () => content,
        size: () => content.length
      };
    }

    if (!isDirect) {
      files.set(name.toLowerCase(), name);
    }

    if (this.verbose) {
      const destPath = path.resolve(compiler.outputPath, name);
      const size = content?.length ?? (await fs.promises.stat(srcPath)).size;
      console.log(
        `${this.swName} - [OK] copied file: ${COLOR_GREEN}${srcPath}${COLOR_RESET} -> ${COLOR_GREEN}${destPath}${COLOR_RESET} (${(size / 1024).toFixed(1)} KiB)`
      );
    }
  }

  /**
   * ENG: Writes a file into the output file system (also the in-memory one of
   *      the dev server).
   * HUN: Kiír egy fájlt az output fájlrendszerbe (a dev server memóriabeli
   *      fájlrendszerébe is).
   */
  async _writeFile(compiler, name, { srcPath, content }) {
    const output = compiler.outputFileSystem;
    const destPath = path.resolve(compiler.outputPath, name);
    const call = (method, ...args) =>
      new Promise((resolve, reject) => {
        output[method](...args, (error) => (error ? reject(error) : resolve()));
      });

    // Rewriting an unchanged file would start a new build in watch mode, if the
    // file is also a source.
    // The output file system of Webpack 4 cannot read, it is the real one.
    const reader = output.readFile ? output : fs;
    const ask = (method) =>
      new Promise((resolve) => {
        reader[method](destPath, (error, result) =>
          resolve(error ? null : result)
        );
      });
    if (content === null) {
      // A large file: compared by size and time, not by content.
      const [source, current] = [
        await fs.promises.stat(srcPath),
        await ask('stat')
      ];
      if (
        path.resolve(srcPath) === destPath ||
        (current?.size === source.size && current.mtime >= source.mtime)
      ) {
        return;
      }
    } else {
      const current = await ask('readFile');
      if (current !== null && content.equals(current)) {
        return;
      }
    }

    // Webpack 4 has its own mkdirp.
    if (output.mkdirp) {
      await call('mkdirp', path.dirname(destPath));
    } else {
      await call('mkdir', path.dirname(destPath), { recursive: true });
    }
    if (content === null) {
      const writer = output.createWriteStream ? output : fs;
      await pipeline(
        fs.createReadStream(srcPath),
        writer.createWriteStream(destPath)
      );
    } else {
      await call('writeFile', destPath, content);
    }
  }

  /**
   * ENG: Copies a found file and its map file.
   * HUN: Átmásolja a megtalált fájlt és a hozzá tartozó map fájlt.
   */
  async _copy(compiler, compilation, { name, srcPath }, searchPaths, late) {
    await this._addAsset(compiler, compilation, name, srcPath, late);

    if (!this.mapExtensions.some((ext) => name.endsWith(ext))) {
      return;
    }
    const mapName = `${name}.map`;
    // The map file next to the source, else the one found by the output name.
    const mapSrcPath =
      (await this._findExistingAssetPath(
        `${path.basename(srcPath)}.map`,
        [path.dirname(srcPath)],
        compilation
      )) ??
      (await this._findExistingAssetPath(mapName, searchPaths, compilation));
    if (mapSrcPath !== null) {
      await this._addAsset(compiler, compilation, mapName, mapSrcPath, late);
    } else if (this.verbose) {
      console.log(
        `${this.swName} - [INFO] no map file ${COLOR_GREEN}${mapName}${COLOR_RESET} found in ${searchPaths.join(', ')}`
      );
    }
  }

  /**
   * ENG: Copies the files referenced by the HTML assets which are new or changed
   *      since the previous call. `late` means the emit hook of Webpack 5.
   * HUN: Átmásolja az előző hívás óta új vagy megváltozott HTML assetek által
   *      hivatkozott fájlokat. A `late` a Webpack 5 emit hookját jelenti.
   */
  async _processAssets(compiler, compilation, late = false) {
    if (!this._states.has(compilation)) {
      this._states.set(compilation, {
        pages: new Map(),
        added: new Set(),
        direct: new Map()
      });
    }
    const state = this._states.get(compilation);
    const { pages, added } = state;
    state.files = ihWARP._fileNames(
      Object.keys(compilation.assets).filter((name) => !added.has(name))
    );

    const htmlFiles = Object.keys(compilation.assets)
      .filter(
        (filename) =>
          filename.endsWith('.html') &&
          // Copied HTML files are not pages of the build.
          !added.has(filename) &&
          !this.exceptHTML.includes(filename) &&
          pages.get(filename) !==
            compilation.assets[filename].source().toString()
      )
      .sort();
    if (late && htmlFiles.length === 0) {
      return;
    }

    if (this.verbose) {
      console.log(`--------- ${this.swName} ---------`);
      console.log(`${this.swName} - [INFO] FILE COPY PROCESSING STARTED`);
    }

    const publicPath = ihWARP._publicPath(compilation);
    // A relative assetPaths is relative to the context, then to the current
    // directory, which was the only one up to version 1.1.2.
    const assetDirs = [compiler.context, process.cwd()].flatMap((directory) =>
      this.assetPaths.map((assetPath) => path.resolve(directory, assetPath))
    );

    for (const htmlFile of htmlFiles) {
      const html = compilation.assets[htmlFile].source().toString();
      pages.set(htmlFile, html);

      // Each directory once, e.g. when the current directory is the context.
      const searchPaths = [
        ...new Set([
          ...assetDirs,
          path.dirname(path.resolve(compiler.context, htmlFile))
        ])
      ];

      const { references, baseHref } = ihWARP._findReferences(html);
      const baseDir = ihWARP._baseDir(htmlFile, baseHref);

      for (const reference of references) {
        const filePath = ihWARP._toFilePath(reference);
        const rest = ihWARP._belowPublicPath(reference, baseHref, publicPath);
        const publicFile = rest === null ? null : ihWARP._toFilePath(rest);
        if (
          [reference, filePath, publicFile].some((value) =>
            this.exceptAssets.includes(value)
          )
        ) {
          continue;
        }

        // A reference may belong to two places: the one given by the written
        // path, and the one given by output.publicPath.
        const targets = [];
        if (!EXTERNAL_URL.test(reference)) {
          // The reference as written is tried too: a file name may really
          // contain "%20".
          const candidates = /[?#]/.test(reference)
            ? [filePath]
            : [filePath, reference];
          targets.push({ candidates, dir: baseDir, otherSources: [] });
        }
        if (publicFile !== null) {
          targets.push({
            candidates: [publicFile],
            dir: '.',
            otherSources: [filePath]
          });
        }

        const wanted = targets.filter((target) =>
          target.candidates.some((value) => path.posix.extname(value))
        );
        let found = false;
        for (const { candidates, dir, otherSources } of wanted) {
          const match = await this._findReference(
            candidates,
            dir,
            searchPaths,
            compilation,
            otherSources
          );
          if (match !== null) {
            found = true;
            await this._copy(compiler, compilation, match, searchPaths, late);
          }
        }

        // No warning for the files which Webpack generates itself.
        const generated = wanted.some(({ candidates, dir }) =>
          state.files.has(ihWARP._toAssetName(candidates[0], dir).toLowerCase())
        );

        if (!found && !generated && wanted.length > 0 && this.verbose) {
          console.warn(
            `${this.swName} - [WARNING] referenced file ${COLOR_GREEN}${filePath}${COLOR_RESET} not found in ${searchPaths.join(', ')}`
          );
        }
      }
    }

    if (this.verbose) {
      console.log(`--------------------------`);
    }
  }

  apply(compiler) {
    // Webpack 4 has no processAssets hook, everything happens in emit.
    if (compiler.webpack) {
      const { Compilation } = compiler.webpack;
      compiler.hooks.thisCompilation.tap(this.swName, (compilation) => {
        compilation.hooks.processAssets.tapPromise(
          {
            name: this.swName,
            // The last stage: the HTML files are generated and minimized.
            stage: Compilation.PROCESS_ASSETS_STAGE_REPORT
          },
          () => this._processAssets(compiler, compilation)
        );
      });
    }

    // Older plugins create or change HTML files only in the emit hook.
    compiler.hooks.emit.tapPromise(this.swName, (compilation) =>
      this._processAssets(compiler, compilation, Boolean(compiler.webpack))
    );

    compiler.hooks.afterEmit.tapPromise(this.swName, async (compilation) => {
      const direct = this._states.get(compilation)?.direct ?? [];
      for (const [name, file] of direct) {
        await this._writeFile(compiler, name, file);
      }
    });
  }
}

// Files above this size are copied as streams, without loading them.
ihWARP.LARGE_FILE = 100 * 1024 * 1024;

module.exports = ihWARP;
