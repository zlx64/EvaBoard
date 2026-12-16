# EvaBoard

A monitoring dashboard for a self-hosted server in the style of an Evangelion command console. It shows host resources, every Docker container with its Caddy or LAN link, and which AI models llama-swap has available and loaded.

Nothing in the code is tied to one machine: every connection is an environment variable, and a source that isn't configured is left off the page.

The menu has three pages: **System resources**, **AI models** and **Containers** (with any other Caddy sites under it). On the AI page, a click on a llama-swap model (for example the llama.cpp router) opens it: a system map of all its models and which one is in memory. The design switch in the menu bar picks EVA-UI's Original, Modern or Mono style; the choice is kept in the browser.

Storage is shown with EVA-UI's Hex Field: one field per `DISKS` path, where the share of cells taken is the share of space used, with free space, read/write rate, filesystem and device or ZFS dataset. At 90% it raises a caution plate. The field moves with the disk's traffic: an idle disk holds still, and the more it reads and writes (log scale, flat out from about 500 MiB/s) the faster and wider its cells flicker.

While the dashboard starts, one loading screen covers it: it is plain HTML in `index.html`, so it shows on the first paint, and it lists the interface, the data link and the display as each comes up. It asks for the first data before the app's script has finished downloading, and it stays until the page behind it has fully settled: the data is drawn, every file and font has loaded, and in Modern and Mono the post-processing layer has drawn its first frame (each wait gives up after a few seconds, so nothing holds it up for good). The same screen comes back on every page change, including opening an AI unit and Back/Forward: it closes over the content under the header and menu, the new page is drawn behind it, and the page powers on as it opens. If the API does not answer, the screen stays and shows the error while it retries.

Pages power on block by block, the way EVA-UI's charts do (stepped in Original, eased in Modern and Mono; off under the system's reduced-motion setting). A new red alarm takes over the screen for four seconds with EVA-UI's Alert Flash; Escape or a click closes it, and the same alarm is not shown again in that tab. The **Sound** switch turns on EVA-UI's synthesized sound cues (page change, style change, opening a model, alarms); it is off until switched on and kept in the browser.

In Modern and Mono, EVA-UI's recommended post-processing layer draws film grain, a vignette and bloom over the page with WebGPU (Original keeps its CSS halation and never draws it). The **FX** switch, or the P key, turns it off and on; the choice is kept in the browser, and `?post=0` in the address starts with it off. In a browser without WebGPU the layer is skipped and the page looks as before. The sticky header is marked `data-bloom-occlude` so the glow of the page does not show through it.

The UI is built from [EVA-UI](https://www.ff.bio/ui/evangelion) components (MIT, Soham Waychal), vendored into `src/components/evangelion/`.

## What it reads

| Data | Source | Notes |
| --- | --- | --- |
| CPU, per-core load, memory, swap, load average, uptime | `/proc` | Run on the host network (or bare metal) to see host values. Memory "used" leaves out the ZFS ARC, which is shown on its own. |
| Network rate | `/proc/net/dev` | The busiest physical interface, or `NET_IFACE`. |
| Disk usage | `statfs` on the paths in `DISKS` | |
| Filesystem, device and disk I/O | `/proc/self/mountinfo`, `/proc/diskstats`, and for ZFS `/proc/spl/kstat/zfs/<pool>/objset-*` | The mount each `DISKS` path lives on gives its filesystem and device; the device's (or ZFS dataset's) byte counters give read/write per second. Filesystems with neither (btrfs, overlay) show no rate. |
| ZFS | `/proc/spl/kstat/zfs` | ARC size and pool state, when ZFS is loaded. |
| Temperatures | `/sys/class/hwmon` | Chips whose driver or name is in `HWMON_SKIP` are never read (some GPUs wake from runtime suspend on any sysfs read). The driver is found with `readlink`, which does not touch the device. |
| Containers, CPU and memory per container | Docker Engine API at `DOCKER_URL` | Only `GET /containers/json` and `GET /containers/{id}/stats`, so a read-only socket proxy (`CONTAINERS=1`, `POST=0`) is enough. |
| AI models | llama-swap at `LLAMA_SWAP_URL`: `GET /v1/models` and `GET /running` | Neither loads a model. Aliases and TTL come from `llama-swap.yaml` when it is mounted. |
| Which preset a llama.cpp router holds | llama-swap's log of that model, `GET /logs/stream/<model>`, read for about a second | Only while the router is running. The router's own `spawning server instance` / `model loaded` / `exited` lines say which preset is in memory. Reading the log is not a request to the model, so its idle timer is not reset. Routers are the models whose `cmd` uses `--models-preset`, `--models-dir` or `--models-max`, or the ones listed in `LLAMA_SWAP_ROUTERS`. |
| Links | Caddyfile at `CADDYFILE` | Each `reverse_proxy` upstream that is a container name becomes an `https://` link to the site; a site filtered by `remote_ip` (directly or through an imported snippet) is marked LAN-only. A container named `<prefix><name>` (prefixes in `LINK_PROXY_PREFIXES`) also links `<name>`. Containers with a port published on all interfaces get `http://LAN_HOST:port`. `links.json` adds more. |

Host samples are taken every 5 s and the last hour is kept in memory for the charts. Containers are polled every 10 s.

## Run it

```sh
npm install
npm run dev:demo   # sample data, UI on http://localhost:5173
npm run dev        # real data from this machine (set the variables below)
npm run build && npm start   # production build served on :7660
```

`npm run demo` serves the built UI with sample data on :7660.

## Settings

All environment variables, defaults in `server/config.ts`:

| Variable | Default | |
| --- | --- | --- |
| `EVABOARD_HOST` / `EVABOARD_PORT` | `0.0.0.0` / `7660` | Bind address. Behind a reverse proxy, bind to an address only the proxy reaches. |
| `DOCKER_URL` | `http://127.0.0.1:2375` | Docker Engine API over HTTP. Empty hides the containers panel. |
| `LLAMA_SWAP_URL` | unset | llama-swap as the server reaches it. Unset hides the AI page. |
| `LLAMA_SWAP_PUBLIC_URL` | unset | llama-swap as a browser reaches it, for links. |
| `LLAMA_SWAP_UI_MODELS` | unset | Models that serve a web UI under `/upstream/<model>/`, comma separated. |
| `LLAMA_SWAP_CONFIG` | `/config/llama-swap.yaml` | Optional. |
| `LLAMA_SWAP_ROUTERS` | from `llama-swap.yaml` | llama-swap models that are llama.cpp routers, comma separated. Set it empty to turn off reading their logs. |
| `CADDYFILE` | `/config/Caddyfile` | Optional. |
| `LINKS_FILE` | `/config/links.json` | Optional, see `config/links.example.json`. |
| `LINK_PROXY_PREFIXES` | `anubis-` | |
| `LAN_HOST` | unset | Host for published-port links. Unset: the host name the dashboard was opened with. |
| `LAN_PORTS_IGNORE` | `80,443,6881,22000,21027` | Published ports that are not web UIs. |
| `DISKS` | `root=/` | `label=path` pairs, comma separated. |
| `HWMON_SKIP` | unset | hwmon drivers or chip names to never read, e.g. `amdgpu`. |
| `NET_IFACE` | busiest physical interface | |
| `SAMPLE_MS`, `HISTORY_LENGTH`, `DOCKER_MS`, `AI_MS` | `5000`, `720`, `10000`, `10000` | |
| `EVABOARD_DEMO` | unset | `1` serves sample data. |

## Deploy

`.github/workflows/docker.yml` type-checks and builds the app, then builds a multi-arch image (`linux/amd64`, `linux/arm64`) and publishes it to GitHub Container Registry:

| Trigger | Tags pushed |
|---|---|
| push to `main` | `latest`, `main`, `sha-<short>` |
| tag `v1.2.3` | `1.2.3`, `1.2`, `1`, `latest` |
| pull request | none (build only) |

It uses the built-in `GITHUB_TOKEN`, so no secrets are needed. After the first run, the package is private by default: make it public under the repository's **Packages → Package settings**, or log the server in with `docker login ghcr.io` using a token with `read:packages`.

An example compose service (host network, so `/proc/net` and `127.0.0.1` services are the host's):

```yaml
evaboard:
  image: ghcr.io/<owner>/evaboard:latest
  network_mode: host
  restart: unless-stopped
  environment:
    - EVABOARD_HOST=127.0.0.1            # or a bridge IP your reverse proxy can reach
    - DOCKER_URL=http://127.0.0.1:2375   # a read-only socket proxy
    - LLAMA_SWAP_URL=http://127.0.0.1:8080
    - LLAMA_SWAP_PUBLIC_URL=https://ai.example.com
    - DISKS=root=/hostfs/root,data=/hostfs/data
  volumes:
    - /etc/hostname:/hostfs/root:ro      # any file on the root filesystem, for statfs
    - /data:/hostfs/data:ro
    - ./Caddyfile:/config/Caddyfile:ro
    - ./llama-swap.yaml:/config/llama-swap.yaml:ro
```

## EVA-UI components

The post-processing layer (`eva-post`) is in `post/`: its shaders are `.wgsl` files that Vite loads through `@vgpu/wgsl`'s plugin (`vite.config.ts`), and it runs on `vgpu`. Both are only needed to build; the Docker image ships the built files. `npm audit` flags a dependency of the `vgpu` command-line tools (`@modelcontextprotocol/server`); it is not part of the built page or the image.

Copied from the EVA-UI registry (`https://www.ff.bio/r/eva-*.json`) unchanged, except:

- `system-map.tsx`: the triad layout takes 1 to 6 slabs instead of exactly 3 (`triadSlots`: three keep the reference composition, more go in a top and a bottom row), a long slab name steps its font down before it is cut, and the centre plate widens to fit its name. The AI pages use it so every llama-swap model, and every preset of a router, is a decision-screen slab with its verdict plate (可決 in memory, 審議 loading or unloading).
- `hex-field.tsx`: an `activity` prop (0 to 1) sets how fast and how wide the spread field's cells flicker; without it the field boils as upstream.
- `fonts.ts`: upstream uses `next/font`; here the faces are self-hosted with `@fontsource` and the CSS variables are set in `styles/evangelion-fonts.css`.

To add another component: `npx shadcn@latest add https://www.ff.bio/r/eva-<name>.json`, or copy its files from the registry JSON.
