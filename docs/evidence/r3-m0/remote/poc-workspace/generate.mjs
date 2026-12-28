import { WorkspaceTypertGenerator, writePackageArtifacts, findWorkspaceRoot } from '@deepseek-ai/dsh-typert-generator'
import { join } from 'node:path'
const root = findWorkspaceRoot(process.cwd())
console.log('root', root)
const gen = new WorkspaceTypertGenerator(root)
const discovered = gen.discover()
console.log('discovered', JSON.stringify(discovered, null, 2))
const artifacts = gen.generate(['@local/typert-poc'], ['host'])
console.log('artifacts', artifacts.map(a => ({ package: a.package, face: a.face, hasRemote: a.remote !== undefined, bytes: a.js.length })))
for (const artifact of artifacts) writePackageArtifacts(join(root, artifact.packageRoot), [artifact])
console.log('written')
