# TODO

## Fix the install command on the social image

**Problem:** the social image of the package (the picture shown when a link to https://inebhedj.hu/ih-warp is shared) says `npm install ih-warp`. This is not the name of the package, so whoever types it does not get this plugin.

**Task:** change the text on the image to `npm install @inebhedj/ih-warp`.

**How**

1. Open `ih-doc/resources/logo/ih-warp.logo.full.kra` in Krita (the source of the image, 1200×630).
2. Change the text `npm install ih-warp` to `npm install @inebhedj/ih-warp`. The longer line has to fit into the picture.
3. Save, and export it as `ih-doc/resources/logo/ih-warp.png`.
4. Copy the exported file over `ih-doc/public/ih-warp.png`.

**Done when:** both PNG files show the new command, and their size is still 1200×630.
