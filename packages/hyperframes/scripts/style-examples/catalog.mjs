import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {Scene} from './scene.mjs'
import products from './products.mjs'
import shorts from './shorts.mjs'
import technology from './technology.mjs'
import documentary from './documentary.mjs'
import atlas from './atlas.mjs'
import economy from './economy.mjs'
import scienceLife from './science-life.mjs'

import machines from './science-machines.mjs'

import learning from './learning.mjs'

import editorial from './editorial.mjs'

export const root=new URL('../../../../',import.meta.url)
export const profiles=JSON.parse(await readFile(new URL('packages/hyperframes/assets/luna-profiles.json',root),'utf8')).profiles
const recipes=[...products,...shorts,...technology,...documentary,...atlas,...economy,...scienceLife,...machines,...learning,...editorial]
export const catalog=new Map(recipes.map(recipe=>{
  const profile=profiles.find(p=>(p.sourceId??p.id)===recipe.id)
  if(!profile) throw Error('Unknown profile '+recipe.id)
  return [profile.id,{recipe,profile}]
}))
if(catalog.size!==recipes.length) throw Error('Duplicate example ID')
export function compose({recipe,profile}) {
  const scene=new Scene(profile)
  recipe.paint(scene)
  return scene
}
if(process.argv[1]===fileURLToPath(import.meta.url)) {
  const props=new Set()
  for(const entry of catalog.values()) {
    const scene=compose(entry)
    for(const plate of Object.values(scene.assets))
      for(const match of plate.svg.matchAll(/href="fluent:([a-z0-9-]+)"/g)) props.add(match[1])
  }
  console.log(JSON.stringify([...props].sort()))
}
