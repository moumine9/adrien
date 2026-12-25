# Self-hosting Adrien

`adrien serve` is the same server you run on a laptop, put where your team can reach it: the read-only HTTP API and the
web visualizer for one or more decision logs. Nothing here changes how decisions are made. They are still proposed in
merge requests and approved by merging, and the server only shows what is in git.

## What you need

- A decision log in git, either a repository checkout on the server or a git URL the server can read.
- A secret token, so that not everyone who can reach the server can read your decisions.
- A name for the server and, for anything beyond a trial, TLS in front of it (see below).

## With Docker

Each release publishes a prebuilt image to GitHub Container Registry as `ghcr.io/moumine9/adrien:<version>`, for amd64
and arm64 (Apple Silicon), and `:latest` points at the newest release. Releases 0.5.0 to 0.11.0 have an amd64 image
only, and earlier ones have none. From 0.12.1, the same images are also on Docker Hub as `doris73/adrien:<version>` and
`doris73/adrien:latest`, with the same digests. Use either image in place of `adrien` in the commands below, or build
it yourself from the Dockerfile as shown here. The build needs the version of the npm package to install, such as
`adrien@0.12.1`, or `adrien@latest` for the newest release; without `ADRIEN_PACKAGE` it stops.

```sh
docker build -t adrien --build-arg ADRIEN_PACKAGE=adrien@<version> https://github.com/moumine9/adrien.git
```

Read a log from a git URL. The server fetches it every five minutes (`--sync-every`), and the same for a common log that a product names by a
git URL:

```sh
docker run -d --name adrien -p 4310:4310 -v adrien-data:/data \
  -e ADRIEN_TOKEN="$(openssl rand -hex 24)" \
  -e ADRIEN_ALLOWED_HOSTS=adr.example.com \
  -e ADRIEN_LOG=https://git.example.com/acme/decisions.git \
  adrien
```

Or mount a checkout that you keep up to date yourself. The mount must be writable, because the search index lives in
`.adrien/` inside the log. The image runs as uid 1000 (`node`), so the checkout must be writable by that user, or run the
container with `--user "$(id -u):$(id -g)"`:

```sh
docker run -d --name adrien -p 4310:4310 -v /srv/decisions:/log \
  -e ADRIEN_TOKEN=… -e ADRIEN_ALLOWED_HOSTS=adr.example.com adrien
```

Mount the checkout at `/log` itself. Git in the image trusts a checkout that another user owns only at `/log` (and
`/data`), so one mounted in a folder below it, such as `/log/web`, is refused unless it belongs to the user the
container runs as.

The image checks itself with `GET /healthz`, which needs no token and shows nothing.

## On your own computer

To have the visualizer start with your computer and keep everything inside Docker, use the `compose.yaml` at the root
of this repository. It runs the published image, starts it again whenever Docker starts (`restart: unless-stopped`),
publishes the port on this computer only, and keeps the cloned logs and their search index in a Docker volume named
`adrien-data`. Fetch it into an empty folder with
`curl -O https://raw.githubusercontent.com/moumine9/adrien/main/compose.yaml`.

1. Turn on "Start Docker Desktop when you sign in" in Docker Desktop's settings (on Linux, enable the Docker service at
   boot).
2. Next to `compose.yaml`, write a `.env` file, and keep it out of git:

   ```sh
   ADRIEN_TOKEN=<a long random string, for example from: openssl rand -hex 24>
   ADRIEN_LOG=https://github.com/acme/decisions.git
   # Only for a private log: a token that can read it (GitHub or GitLab).
   ADRIEN_GIT_TOKEN=<token>
   ```

   `ADRIEN_LOG` takes the entries described in [Several logs](#several-logs), separated by `;`. Each one is a git URL,
   cloned into the volume and fetched every five minutes, so nothing is kept on your disk outside Docker.

3. Run `docker compose up -d` and open `http://localhost:4310`. The browser asks for the token once per session: any
   user name, and the token as the password.

If `docker compose up` or `docker compose pull` reports `no matching manifest for linux/arm64` (Apple Silicon), the
release you pull predates the arm64 images: pull a newer one, or build the image yourself with
`docker build -t ghcr.io/moumine9/adrien:latest --build-arg ADRIEN_PACKAGE=adrien@latest https://github.com/moumine9/adrien.git`,
then run `docker compose up -d`.

- Update to the newest release: `docker compose pull && docker compose up -d`. To stay on one release instead, replace
  `latest` in `compose.yaml` with its version, such as `0.12.0`.
- Stop it: `docker compose stop`. It then stays stopped, even after a restart, until `docker compose up -d`.
- Erase its data: `docker compose down -v` removes the container and the `adrien-data` volume.

The git token reaches git through a credential helper, so it never becomes part of a log's URL. Git offers it to every
host your logs are on, a common log named by URL included, so give it read access to those repositories only. The
server stays read-only: decisions are still proposed and approved in your forge.

## Without Docker

```sh
ADRIEN_TOKEN=… adrien serve --host 0.0.0.0 --allowed-host adr.example.com --log https://git.example.com/acme/decisions.git
```

## The settings

| Setting                             | Flag                                 | Environment                              | Default                                  |
| ----------------------------------- | ------------------------------------ | ---------------------------------------- | ---------------------------------------- |
| Log to serve                        | `--log [name=]<path or url>`         | `ADRIEN_LOG` (`;`-separated)             | the log found from the working directory |
| Address to bind                     | `--host <host>`                      |                                          | `127.0.0.1`                              |
| Port                                | `--port <n>`                         |                                          | `4310`                                   |
| Access token                        |                                      | `ADRIEN_TOKEN`                           | none: loopback only                      |
| Names requests may carry            | `--allowed-host <name>` (repeatable) | `ADRIEN_ALLOWED_HOSTS` (comma-separated) | loopback names and the bound host        |
| Skip the token                      | `--no-auth`                          |                                          | off                                      |
| Fetch a git-URL log every N seconds | `--sync-every <n>`                   |                                          | `300` (0 turns it off)                   |

## Several logs

`adrien serve` can serve several logs at once. Repeat `--log`, or separate the entries with `;` in `ADRIEN_LOG`. Each
entry is `name=<path or url>`, or just `<path or url>`:

```sh
ADRIEN_TOKEN=… adrien serve --host 0.0.0.0 --allowed-host adr.example.com \
  --log billing=https://git.example.com/acme/billing-decisions.git \
  --log web=/srv/web-decisions
```

Each log is served as a workspace under `/api/w/<name>/`, and the web app shows a chooser. A name given after `=` is the
workspace's name. Without one, the name is the `workspace` field of the log's `adrien.config.yaml`, then its product
name. A log whose name cannot be worked out, a repeated name, or the same log twice is a usage error at startup.

One token covers every workspace. A team that needs products isolated from each other runs a separate instance for each.
The other commands (`list`, `check`, `mcp`, `init --code-repo` and the rest) still take one log: give them several and
they refuse.

## Safety rules

- **No token, no network.** Bound to anything but a loopback address, `adrien serve` refuses to start without
  `ADRIEN_TOKEN`. Pass `--no-auth` only when a reverse proxy in front already authenticates every request.
- **Behind a proxy that authenticates, reach the server only through it.** With `--no-auth`, anyone who can reach the
  port skips the proxy's checks. Bind the server to loopback (the default) or to a private network, and let the proxy be
  the only route to it.
- **A proxy that also uses the shared token** adds `Authorization: Bearer <token>` to each request it forwards. People
  then are not asked for the token again after they sign in to the proxy.
- **The token travels as a Bearer token or as the password of Basic authentication** (any user name). Browsers ask for it
  once. The token is read from the environment, never from a flag, so it does not show up in process listings.
- **Host names are checked before the token.** A request must carry a name you allowed, or it gets 403 whoever it is.
  This stops a web page from reaching the server through a name that points at it.
- **Put TLS in front.** Basic and Bearer credentials are readable on plain HTTP. Terminate TLS in a reverse proxy
  (Caddy, nginx, Traefik) and forward to port 4310, passing the original `Host` header.
- **It is read-only.** Nothing here can accept, edit or delete a decision.

## Reverse proxy sketch (Caddy)

```text
adr.example.com {
    reverse_proxy 127.0.0.1:4310
}
```

To serve it under a path instead, let the proxy remove that path, and keep the last slash in the address people open:

```text
example.com {
    redir /adrien /adrien/
    handle_path /adrien/* {
        reverse_proxy 127.0.0.1:4310
    }
}
```

Caddy passes the original `Host` header, so set `ADRIEN_ALLOWED_HOSTS` to the name people open: `adr.example.com` in the
first example, `example.com` in the second. Under a path, the other applications of that host share the page's origin, so
their scripts can read Adrien's API with the visitor's saved login.
