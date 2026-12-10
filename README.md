# Photo Studio Next

Desktop app for making store-ready product pictures:

- **3D models → product shots.** Open a folder of 3MF (including painted Bambu Studio projects), STL, OBJ, GLB/GLTF or PLY files and render a consistent set of angles for every product, with studio lighting, a soft floor shadow or glossy reflection, and your logo.
- **Photo cleanup.** Open a folder of real product photos and get clean copies: background removed on your PC (no paid service), product centred and cropped, white balance and brightness fixed.
- **Store-ready output.** JPEG, WebP or PNG at 1000–3000 px, in square or portrait shapes. 2500 px JPEG is the default, sized for Squarespace.

## Using it

1. **3D models tab:** *Open folder…*, pick a model, turn it so its front faces you (remembered per model), choose lighting / finish / floor, tick the shots you want, choose a save folder and press **shots of this model** (or render all models).
2. **Photos tab:** *Open folder…*, press **Auto fix**, adjust framing, then **This photo** or **All photos**. Originals are never changed.
3. **Saved looks** stores lighting, output and shot list so every product matches.

The first time you remove a background the app downloads the model (BiRefNet-lite, MIT license, about 115 MB) and caches it.

## Painting

In the *Paint & colors* panel: brush, fill an area, fill a flat face, or the whole part. Changing a swatch recolors that color everywhere, which makes colorway renders quick. **Save 3MF** writes standard 3MF colors plus Bambu paint data, with one filament slot per color (up to 16).

## Development

```bash
npm install
npm run dev        # Vite + Electron with hot reload
npm test           # unit tests (3MF reader/writer)
npm run build      # type-check + production build
npm run dist       # Windows installer in release/ (on Windows, or via CI)
node scripts/make-fixtures.mjs fixtures   # sample models for testing
```

Built with Electron, React, three.js / react-three-fiber, zustand, JSZip and Transformers.js.

### Releases and updates

Pushing a tag like `v2.0.1` runs `.github/workflows/release.yml`, which builds the Windows installer and attaches it to a GitHub release. The installed app checks those releases on launch and every 6 hours, downloads updates in the background and offers to restart. This works because the repository is public; if it ever goes private again, point `build.publish` in `package.json` at a public releases repository.

### Security

The window can only read and write inside folders you picked in a file dialog (remembered in `granted-paths.json` in the app's data folder). The page runs sandboxed with a strict content security policy.
