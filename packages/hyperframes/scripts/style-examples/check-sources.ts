import {catalog,compose} from './catalog.mjs'
import {parseComposition} from '../../src/layers'

let failed=0
for(const [id,entry] of catalog) {
  const {document,assets}=compose(entry)
  try {
    parseComposition(document)
    if(!Object.keys(assets).length) throw Error('No illustrated artwork')
  } catch(error) {
    failed++
    console.error(id, error instanceof Error?error.message:error)
    for(const layer of document.layers) {
      try {parseComposition({...document,layers:[layer]})}
      catch {console.error('  '+layer.name)}
    }
  }
}
if(failed) process.exitCode=1
else console.log(catalog.size+' valid Klipmatic example sources')
