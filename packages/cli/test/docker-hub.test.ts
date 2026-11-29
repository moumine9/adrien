import { hubTags } from '../../../scripts/copy-to-docker-hub.mjs';

const SOURCE = 'ghcr.io/moumine9/adrien:0.12.0';

test('each ghcr tag of the release becomes the same tag on Docker Hub', () => {
  const tags = 'ghcr.io/moumine9/adrien:0.12.0\nghcr.io/moumine9/adrien:latest\n';
  expect(hubTags(tags, SOURCE, 'docker.io/someone/adrien')).toEqual([
    'docker.io/someone/adrien:0.12.0',
    'docker.io/someone/adrien:latest',
  ]);
});

test('the Docker Hub repository is lower-cased, as registries require', () => {
  expect(hubTags(SOURCE, SOURCE, 'docker.io/SomeOne/adrien')).toEqual(['docker.io/someone/adrien:0.12.0']);
});

test('blank lines and surrounding spaces in the tag list are ignored', () => {
  expect(hubTags('\n  ghcr.io/moumine9/adrien:0.12.0  \n\n', SOURCE, 'docker.io/someone/adrien')).toEqual([
    'docker.io/someone/adrien:0.12.0',
  ]);
});

test('a tag of another image is refused rather than copied under a wrong name', () => {
  expect(() => hubTags('ghcr.io/other/adrien:0.12.0', SOURCE, 'docker.io/someone/adrien')).toThrow(
    'not a tag of ghcr.io/moumine9/adrien',
  );
});

test('an empty tag list is refused', () => {
  expect(() => hubTags('\n', SOURCE, 'docker.io/someone/adrien')).toThrow('no tags');
});
