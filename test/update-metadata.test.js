import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { dump } from 'js-yaml'
import { validateUpdateMetadata } from '../scripts/validate-update-metadata.mjs'

const version = '1.2.3'
const windowsAsset = `QSAR-Evo-Desktop-${version}-windows-x64.exe`
const linuxAsset = `QSAR-Evo-Desktop-${version}-linux-x86_64.AppImage`
const linuxDeb = `QSAR-Evo-Desktop-${version}-linux-amd64.deb`

function createFixture(t) {
  const distDir = mkdtempSync(path.join(tmpdir(), 'dsh-update-metadata-'))
  t.after(() => rmSync(distDir, { recursive: true, force: true }))
  const files = new Map([windowsAsset, linuxAsset, linuxDeb].map(name => {
    const content = Buffer.from(`fixture package: ${name}`)
    writeFileSync(path.join(distDir, name), content)
    return [name, {
      url: name,
      size: content.length,
      sha512: createHash('sha512').update(content).digest('base64'),
    }]
  }))
  const metadata = {
    'latest.yml': {
      version,
      files: [files.get(windowsAsset)],
      path: windowsAsset,
      sha512: files.get(windowsAsset).sha512,
    },
    'latest-linux.yml': {
      version,
      files: [files.get(linuxAsset), files.get(linuxDeb)],
      path: linuxAsset,
      sha512: files.get(linuxAsset).sha512,
    },
  }
  const writeMetadata = () => {
    for (const [name, data] of Object.entries(metadata)) {
      writeFileSync(path.join(distDir, name), dump(data))
    }
  }
  writeMetadata()
  writeFileSync(path.join(distDir, `${windowsAsset}.blockmap`), 'fixture blockmap')
  return { distDir, metadata, writeMetadata }
}

test('validates both native update channels against immutable release artifacts', t => {
  const { distDir } = createFixture(t)
  // Public download aliases may coexist, but are never referenced by update metadata.
  writeFileSync(path.join(distDir, 'QSAR-Evo-Desktop-latest-windows-x64.exe'), 'alias')
  assert.deepEqual(validateUpdateMetadata({ distDir, version, releaseTag: 'v1.2.3' }), [
    'latest.yml', 'latest-linux.yml',
  ])
})

test('rejects a tag/package version mismatch before publishing a release', t => {
  const { distDir } = createFixture(t)
  assert.throws(() => validateUpdateMetadata({ distDir, version, releaseTag: 'v1.2.4' }), /does not match/)
})

test('rejects metadata from a different release', t => {
  const { distDir, metadata, writeMetadata } = createFixture(t)
  metadata['latest.yml'].version = '1.2.2'
  writeMetadata()
  assert.throws(() => validateUpdateMetadata({ distDir, version }), /must describe version/)
})

test('rejects missing artifacts and missing update channels', t => {
  const { distDir } = createFixture(t)
  rmSync(path.join(distDir, linuxAsset))
  assert.throws(() => validateUpdateMetadata({ distDir, version }), /ENOENT/)
  rmSync(path.join(distDir, 'latest.yml'))
  assert.throws(() => validateUpdateMetadata({ distDir, version }), /ENOENT/)
})

test('rejects aliases, external URLs and traversal paths in update metadata', t => {
  const { distDir, metadata, writeMetadata } = createFixture(t)
  for (const url of [
    'QSAR-Evo-Desktop-latest-windows-x64.exe',
    `https://example.com/${windowsAsset}`,
    `../${windowsAsset}`,
  ]) {
    metadata['latest.yml'].files[0].url = url
    writeMetadata()
    assert.throws(() => validateUpdateMetadata({ distDir, version }), /unexpected update asset/)
  }
})

test('rejects corrupt file sizes and hashes before upload', t => {
  const { distDir, metadata, writeMetadata } = createFixture(t)
  const file = metadata['latest.yml'].files[0]
  file.size += 1
  writeMetadata()
  assert.throws(() => validateUpdateMetadata({ distDir, version }), /incorrect size/)
  file.size -= 1
  file.sha512 = 'invalid hash'
  writeMetadata()
  assert.throws(() => validateUpdateMetadata({ distDir, version }), /incorrect checksum/)
})

test('requires the AppImage payload when deb is also published', t => {
  const { distDir, metadata, writeMetadata } = createFixture(t)
  metadata['latest-linux.yml'].files.shift()
  writeMetadata()
  assert.throws(() => validateUpdateMetadata({ distDir, version }), /missing the native update asset/)
})

test('rejects inconsistent legacy paths and missing NSIS blockmaps', t => {
  const { distDir, metadata, writeMetadata } = createFixture(t)
  metadata['latest.yml'].path = 'not-published.exe'
  writeMetadata()
  assert.throws(() => validateUpdateMetadata({ distDir, version }), /inconsistent legacy/)
  metadata['latest.yml'].path = windowsAsset
  writeMetadata()
  rmSync(path.join(distDir, `${windowsAsset}.blockmap`))
  assert.throws(() => validateUpdateMetadata({ distDir, version }), /ENOENT/)
})

test('custom build has its own identity and no inferred upstream publishing channel', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'))
  assert.equal(manifest.name, 'qsar-evo-desktop')
  assert.equal(manifest.author.name, 'AIDD-LiLab')
  assert.match(manifest.author.email, /^[^\s@]+@ufl\.edu$/)
  assert.equal(lock.name, manifest.name)
  assert.equal(lock.packages[''].name, manifest.name)
  assert.equal(manifest.build.productName, 'QSAR-Evo')
  assert.equal(manifest.build.appId, 'org.qsarevo.desktop')
  assert.equal(manifest.build.linux.executableName, 'qsar-evo')
  assert.equal(manifest.build.publish, null)
  for (const artifact of [manifest.build.artifactName, manifest.build.win.artifactName, manifest.build.linux.artifactName]) {
    assert.ok(artifact.startsWith('QSAR-Evo-Desktop-'))
  }
  for (const command of ['dist', 'dist:win', 'dist:linux', 'dist:mac:arm64', 'dist:mac:x64']) {
    assert.match(manifest.scripts[command], /--publish never/)
  }
  assert.equal(manifest.license, 'AGPL-3.0-only')
  assert.equal(lock.packages[''].license, manifest.license)
  assert.match(manifest.repository.url, /github\.com\/AIDD-LiLab\/QSAR-Evo/)
  assert.match(readFileSync(new URL('../LICENSE', import.meta.url), 'utf8'), /GNU AFFERO GENERAL PUBLIC LICENSE\s+Version 3,/)
})
