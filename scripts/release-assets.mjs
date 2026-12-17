import {createHash} from 'node:crypto'
import {copyFile, readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import assert from 'node:assert/strict'

// Publish only the archives already tested by verify:packages.
const file = name => join(process.argv[2], name)
const commit = (await readFile(file('SOURCE_COMMIT'), 'utf8')).trim()
assert.match(commit, /^[a-f0-9]{40}$/)
const plugins = {}
const hashes = []
for (const kind of ['deployment', 'testing']) {
  const {name, version} = JSON.parse(await readFile(new URL(`../packages/${kind}/package.json`, import.meta.url)))
  assert.match(version, /^\d+\.\d+\.\d+$/)
  const archive = `${name}-${version}.tgz`
  const sha256 = createHash('sha256').update(await readFile(file(archive))).digest('hex')
  hashes.push(`${sha256}  ${archive}`)
  plugins[kind] = {name, version, archive, alias: `${name}.tgz`, sha256}
}
const {version} = plugins.testing
assert.equal(version, plugins.deployment.version)
assert.equal(await readFile(file('SHA256SUMS'), 'utf8'), hashes.join('\n') + '\n')
const notes = JSON.parse(await readFile(new URL('../release-notes.json', import.meta.url)))
assert.equal(notes.version, version, 'Update release-notes.json for this version')
for (const {archive, alias, sha256} of Object.values(plugins)) {
  await copyFile(file(archive), file(alias))
  hashes.push(`${sha256}  ${alias}`)
}
const manifest = {version, tag: `ascend-v${version}`, commit, plugins, changelog: notes.changelog}
await writeFile(file('latest.json'), JSON.stringify(manifest, null, 2) + '\n')
await writeFile(file('SHA256SUMS'), hashes.join('\n') + '\n')
