// Copies a release's images from ghcr to Docker Hub, tag for tag and with the same digests (.github/workflows/docker.yml).
// It reads TAGS (the tags pushed to ghcr, one per line, as docker/metadata-action prints them), SOURCE (the ghcr image
// to copy, `ghcr.io/<owner>/adrien:<version>`) and HUB (the Docker Hub repository, `docker.io/<user>/adrien`).
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The Docker Hub tags for the ghcr `tags` of `source`'s repository: the same tag names, under `hub`, lower-cased. */
export function hubTags(tags, source, hub) {
  const repo = source.slice(0, source.lastIndexOf(':'));
  const lines = tags
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) throw new Error('no tags to copy');
  return lines.map((tag) => {
    if (!tag.startsWith(`${repo}:`)) throw new Error(`not a tag of ${repo}: ${tag}`);
    return `${hub.toLowerCase()}${tag.slice(repo.length)}`;
  });
}

if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])) {
  const { TAGS = '', SOURCE = '', HUB = '' } = process.env;
  try {
    if (!SOURCE || !HUB) throw new Error('SOURCE and HUB must be set');
    const args = ['buildx', 'imagetools', 'create', ...hubTags(TAGS, SOURCE, HUB).flatMap((t) => ['--tag', t]), SOURCE];
    console.log(`docker ${args.join(' ')}`);
    if (process.env.DRY_RUN !== '1') execFileSync('docker', args, { stdio: 'inherit' });
  } catch (error) {
    console.error(`adrien: ${error.message}`);
    process.exit(1);
  }
}
