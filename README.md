# Soccer Roster Trifold

A web app that turns player photos and a roster into a print-ready **US Letter tri-fold PDF**.

## What it does

1. **Team & branding**: club name, team name, season, club logo and league logo (upload or paste a link). Colours are pulled from the club logo automatically. You can also add an optional **event** (name, location, date) to the cover.
2. **Photos**: upload every player and staff photo. Each photo is analysed in the browser with MediaPipe:
   - **Uniform crop.** The face is detected and every photo is scaled so the face is the same size and the eyes sit on the same line. Framing presets: tight headshot, head & shoulders, chest up. You can fine-tune any photo (zoom or drag).
   - **Background replacement.** The player is cut out (person segmentation plus a guided-filter edge refinement for hair). The background can be the original, white, a colour from the club logo, or any hex colour, with an optional studio gradient.
3. **Roster**: first name, last name, jersey # and position(s), one row per player. Add rows one at a time or paste them from a spreadsheet. Match photos by dragging them from the tray, by clicking a slot, or with **Auto-match**, which matches by filename (e.g. `10_Jane_Smith.jpg`).
4. **Staff**: up to 3 staff members with a photo, title, phone and email.
5. **Layout**: paste links to professional roster pages for **inspiration** and the app derives a matching layout. You can also pick a preset (Pro Club, Classic, Minimal, Matchday Dark) and adjust colours, typeface, photo shape and proportion, number style, name style, sort order and cover style.
6. **Preview & download**: a 2-page PDF.
   - Page 1 (outside): *Roster at a glance* list (inward flap) · coaching staff with contacts (back) · **front cover** with club logo, team name, league logo and event details.
   - Page 2 (inside): the player photo grid across all three panels. The grid size is chosen automatically to give the largest photos that fit, and nothing crosses a fold.

Work is saved automatically in the browser (IndexedDB). Photos never leave your computer.

## Using it (claude.ai Artifact)

The app is published as a private claude.ai Artifact: <https://claude.ai/artifact/EQMiex8ztjcMs69eRV7Vb8>. Sign in to Claude and open that link (it works on a phone too). Running there:

- Your roster, photos, logos and settings are saved to your Claude account and sync between devices. The top bar shows "Saved to your Claude account".
- **Download PDF** goes through Claude's file-save prompt.
- **Generate layout from links** reads the pages with your Parallel Search connector and asks Claude for a matching layout. Claude asks you to allow each the first time.
- Logos are uploaded as files (the in-app "paste an image link" option is only available when running the app yourself).

To publish an update, run `npm run build:artifact` and republish `dist-artifact/index.html` with the files under `dist-artifact/` to the same artifact.

## Running it yourself

```bash
npm install
```

```bash
npm run dev
```

Then open http://localhost:5173.

For production:

```bash
npm run build
```

```bash
npm start
```

### AI layout inspiration (optional)

Set `ANTHROPIC_API_KEY` before starting the server. The server then fetches each inspiration page and sends it to Claude, along with a screenshot when Playwright is installed. Claude picks the layout options that best match the page. Without a key, the server falls back to a quick heuristic analysis of the page's CSS: fonts, colours, uppercase text and circular photos.

The small Node server also proxies logo links so the browser doesn't hit CORS errors. It refuses private or loopback addresses.

## Printing

Print US Letter, landscape, at actual size (100%), double-sided with **flip on short edge**. Fold the narrow right-hand inside panel in first, then fold the cover over it.

## Tech

React + TypeScript + Vite, `pdf-lib` with embedded Barlow / Barlow Condensed / Bebas Neue fonts (SIL OFL, in `public/fonts`), and `@mediapipe/tasks-vision` (face detector + multiclass selfie segmenter). The WASM is served locally and the models load from Google's CDN on first use. Express handles the server.

## Hosting (durable URL)

`render.yaml` is a [Render](https://render.com) Blueprint. In Render choose **New → Blueprint**, connect this GitHub repo and pick the branch to deploy. The app is then available at `https://<service-name>.onrender.com` and redeploys automatically on every push to that branch. On the free plan the service sleeps when idle, so the first visit after a while takes about a minute.
