# Declutter for Immich

Swipe-to-review cleanup for a self-hosted [Immich](https://immich.app) library. A small server scans each person's
photos every day for likely clutter (duplicates, bursts, blurry or dark shots, screenshots, receipts, big videos…) and
hands them over a few at a time as cards: **swipe left to delete, right to keep, up for later**. There's a web app
and an Android / iPhone app.

<p>
  <img src="mobile/store/out/1-review.png" width="200" alt="A burst of four shots with the sharpest one kept">
  <img src="mobile/store/out/2-categories.png" width="200" alt="Categories to review">
  <img src="mobile/store/out/3-progress.png" width="200" alt="Space freed each week">
  <img src="mobile/store/out/4-deleted.png" width="200" alt="Recently deleted, with Restore and Empty bin">
</p>

Nothing is deleted for good until you say so: "delete" moves the photo to Immich's trash, where it can be restored from
Declutter's Deleted tab or from Immich itself until Immich empties its trash (after the number of days set in Immich).
**Empty bin** on the Deleted tab deletes the photos Declutter trashed for good, straight away, and can't be undone; it
never touches anything you trashed in Immich yourself. Favourites are never trashed.

Declutter is an independent project, not affiliated with Immich.

## What it finds

| Category | What it looks for |
|---|---|
| Duplicates | Immich's own duplicate groups; Immich's suggested copy is kept |
| Bursts | Near-identical shots taken together (perceptual hash); the sharpest one (face-aware) is pre-marked to keep, and shots in an album are kept too (unless the whole burst is in one) |
| Blurry / dark photos | Low centre sharpness or brightness, measured on the preview |
| Dark videos, short videos, big videos | Big videos (over 150 MB) are reviewed biggest first |
| Screenshots, WhatsApp / social saves, collages | From file names, sources and layout |
| Old receipts, documents and notes | From Immich's OCR text |
| Greeting cards and memes | From Immich's smart search |
| New photos | Recent uploads, so they get a quick look before they pile up |

Thresholds learn from your swipes (`server/learn.ts`): once you've kept most of a category's suggestions (20 or more
decisions), it flags only the clearer cases. It never gets looser than the default. Each daily scan adds at most
`DAILY_CAP` cards.

## How it works

- **Accounts:** people sign in with their Immich account. Declutter makes them a scoped Immich API key (read photos and
  move them to the trash or, on Empty bin, delete them for good; nothing else) and keeps a separate database per
  person, so everyone reviews only their own library. The first Immich admin to sign in is Declutter's admin and
  turns other people on.
- **Scanning:** once a day at the admin's chosen time, plus "Scan now" from the app. A scan is skipped while Immich's
  processing jobs (thumbnails, faces, smart search, duplicates, OCR) are still running, because it depends on their
  results. Turn those features on in Immich for the categories that use them.
- **Review:** the server proxies thumbnails and videos for suggested photos only.
- **Reminders:** web push for the web app; on phones, reminders are scheduled on the device.

## Install

Declutter runs as one more service in Immich's own Docker Compose project, so it reaches Immich as
`immich-server:2283`. Add this to Immich's `docker-compose.yml` (or a `docker-compose.override.yml` next to it):

```yaml
services:
  declutter:
    image: ghcr.io/smitvalture/declutter-for-immich:latest
    container_name: declutter
    restart: always
    ports:
      - "127.0.0.1:4747:4747" # put HTTPS in front (see below) rather than opening this port
    environment:
      - TZ=Europe/London # for the scan and reminder times
      # - DECLUTTER_HOST=declutter.example.com # your own domain, if you use one
    env_file:
      - ./declutter.env # IMMICH_API_KEY=… (chmod 600)
    volumes:
      - declutter-data:/data
    depends_on:
      - immich-server

volumes:
  declutter-data:
```

`declutter.env` holds an API key made by an Immich **admin** (Immich → Account settings → API keys). Declutter uses it
only to see whether Immich's job queues are busy, so a key with just the `queue.read` permission is enough
(tested with Immich 3.4).

```bash
docker compose up -d declutter
```

### Reaching it

Declutter answers only to `localhost`, Tailscale names and addresses (`*.ts.net`, `100.64.0.0/10`), and the one
`DECLUTTER_HOST` you set; anything else is refused, which blocks DNS-rebinding pages. Reach it the way you reach Immich:

- **Tailscale:** `tailscale serve --bg --https=8443 http://127.0.0.1:4747`, then use `https://<machine>.<tailnet>.ts.net:8443`.
- **Your own domain:** a reverse proxy (Caddy, nginx, Traefik) with HTTPS in front of port 4747, and
  `DECLUTTER_HOST` set to that name.

Keeping it on a private network (Tailscale or a VPN) is safest: sign-in is rate-limited, but it's still your whole
photo library. Phones need HTTPS for the app and for web push.

Open the address in a browser for the web app, or type it into the app's sign-in screen.

### Configuration

| Variable | Default | |
|---|---|---|
| `IMMICH_URL` | `http://immich-server:2283/api` | Immich API base |
| `IMMICH_API_KEY` / `API_KEY_FILE` | `/run/secrets/immich_api_key` | Admin key, used only to check Immich's job queues |
| `DB_PATH` | `/data/declutter.db` | First admin's data; other people get `users/<id>.db` next to it |
| `ACCOUNTS_DB` | `/data/accounts.db` | Who may sign in, sessions, server-wide settings |
| `PORT` | `4747` | |
| `DAILY_CAP` | `30` | Most new cards a daily scan adds |
| `TZ` | `UTC` | For scan and reminder times |
| `DECLUTTER_HOST` | | The one extra Host name accepted, besides localhost and Tailscale names |
| `JELLYFIN_URL`, `JELLYFIN_API_KEY` | off without a key | Optional light 720p video through Jellyfin (below) |
| `IMMICH_MEDIA_ROOT`, `HOST_MEDIA_ROOT` | `/data/`, empty | Map Immich's file paths to the paths Jellyfin sees |

**Light video (optional):** big videos can stream as a 720p version, which helps away from home. It needs a Jellyfin
server with Immich's library added as a read-only library. Set `JELLYFIN_API_KEY`, and set `HOST_MEDIA_ROOT` to where
Jellyfin sees the files that Immich sees under `IMMICH_MEDIA_ROOT`. Without it, videos play from Immich as they are,
and the app's video quality choice is hidden.

### Public share pages (optional)

The image also carries `share/`, a nicer gallery, viewer and zip download for Immich's public share links. It sits in
front of [immich-public-proxy](https://github.com/alangrainger/immich-public-proxy), which keeps serving everything
it doesn't handle. It needs no API key: Immich is asked with the visitor's own share key. Add it next to `declutter`:

```yaml
services:
  share-web:
    image: ghcr.io/smitvalture/declutter-for-immich:latest
    container_name: share-web
    restart: always
    command: ["node", "share/main.ts"]
    ports:
      - "127.0.0.1:3001:3000" # your public reverse proxy or tunnel points here instead of at immich-public-proxy
    environment:
      - PUBLIC_BASE_URL=https://share.example.com # the address visitors use, for link-preview pictures
      - SHARE_IP_HEADER=cf-connecting-ip # the header your proxy puts the visitor's address in
      - IPP_URL=http://ipp:3000 # immich-public-proxy, as this container reaches it
    depends_on:
      - immich-server
```

| Variable | Default | |
|---|---|---|
| `PUBLIC_BASE_URL` | | Public address of the share pages. Unset: pages work, but link previews have no picture |
| `SHARE_IP_HEADER` | | Header with the visitor's address (`cf-connecting-ip`, `x-real-ip`, `x-forwarded-for`), for password-try limits. Unset: everyone behind the proxy shares one limit |
| `IMMICH_URL` | `http://immich-server:2283` | Immich, without `/api` |
| `IPP_URL` | `http://ipp:3000` | immich-public-proxy |
| `PORT` | `3000` | |

## Apps

- **Web app:** served by Declutter itself; it can be installed as a PWA.
- **Android and iPhone:** the Expo app in `mobile/`. It's not in the stores yet: build it yourself (below). It has a
  demo mode ("Try with sample photos" on the sign-in screen) that needs no server.

## Development

```
server/   Node HTTP server (TypeScript run directly by Node ≥ 26, no build step): scanner, API, accounts, push
shared/   Logic shared by the server and both clients (burst picks, queue, scan, reminders)
web/      React + Vite web app (PWA), served by the server from web/dist
mobile/   Expo app for iOS and Android (expo-router, @expo/ui, Reanimated); talks to the same API
test/     node:test suites for server, shared and client logic
scripts/  Tuning sheets: a dry scan rendered as HTML, to judge the cut-offs by eye
```

Needs Node 26 or later and an Immich server.

```bash
npm ci
npm run build      # web app → web/dist
npm test           # all suites
npm run typecheck
```

Start the server against your Immich:

```bash
IMMICH_URL=http://localhost:2283/api IMMICH_API_KEY=<admin key> \
DB_PATH=./data/declutter.db ACCOUNTS_DB=./data/accounts.db \
npm start
```

Then open http://localhost:4747. `npm run dev` runs the web app with Vite's hot reload. `docker build .` builds the
same image as the one published.

### Mobile app

```bash
cd mobile
npm ci
npx expo run:android      # or run:ios
```

- **Your own builds:** change `owner`, `extra.eas.projectId`, the bundle identifier and the package name in
  `mobile/app.json` to your own, then build with [EAS](https://docs.expo.dev/build/introduction/)
  (`npx eas-cli build -p android --profile preview` gives an APK).
- **iPhone without a paid Apple account:** `DECLUTTER_TEAM=<your team ID> mobile/scripts/reinstall-ios.sh` builds in
  Release and installs on the plugged-in iPhone. Free provisioning expires after 7 days, so run it weekly.
- **Updates:** JavaScript and UI changes ship over the air with `eas update`.

**Widgets:** a home-screen widget (plus iPhone Lock Screen sizes) shows the photos waiting and the space freed, and the
Quick review widget keeps or deletes single photos straight from the home screen. The widget can't reach the server,
so it records taps; the app sends them the next time it opens or runs its background check. They're native code
(`mobile/src/widgets/`, `mobile/modules/widget-props`), so changing them needs a new build.

## Privacy

Declutter has no analytics and talks only to your own server. The app's privacy policy:
https://smitvalture.in/declutter/privacy

## License

[AGPL-3.0](LICENSE), like Immich.
