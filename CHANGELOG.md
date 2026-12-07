# Changelog

## 1.1.4

### Fixed

- Documentation: Rsbuild support (tested with `@rsbuild/core` 2.3.8, build and dev server).

## 1.1.3

### Fixed

- A relative `assetPaths` is relative to the Webpack `context` now, so the files are found also when the build is started from another directory. The current directory is still searched after it.

### Check before upgrading

- If a build is started from another directory, and a file of the same name exists both under the `context` and under the current directory, the one under the `context` is copied now.

## 1.1.2

### Fixed

- Documentation: Webpack or Rspack has to be installed in the project, the plugin does not install it. The README states the required npm version.
- Comments in the source name Rspack too, and the example in them uses the right package name.

## 1.1.1

### Fixed

- Installing the plugin no longer installs `webpack`: it is an optional peer dependency now. A Webpack project has to list `webpack` among its own dependencies.

### Added

- Rspack 1 and 2 support. The plugin is used the same way as with Webpack.

## 1.1.0

### Check before upgrading

- **Pages in subdirectories:** a relative reference is now resolved like the browser does it. `<img src="img/a.png">` in `en/index.html` is copied to `en/img/a.png`; version 1.0.2 copied it to `img/a.png`. If something else uses the old place, refer to it as `/img/a.png` or `../img/a.png`.
- A reference with `#` or `?` as part of the file name must be percent encoded (`n%231.png`), as the browser requires it.

### Added

- Unquoted and single quoted attributes (so also minified HTML), `srcset`, `imagesrcset` and `poster`.
- Query strings, fragments, percent encoding and HTML character references in the references.
- `<base href>` and `output.publicPath` are taken into account.
- Copied files are Webpack assets: the dev server serves them, and watch mode follows their changes.

### Fixed

- Nothing was copied from minified HTML, for example in production mode with Webpack 5.113.
- `output.clean` removed the copied files.
- Local files whose names start with `http` were skipped.
