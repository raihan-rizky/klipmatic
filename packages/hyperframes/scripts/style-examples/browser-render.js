import {parseComposition} from '../../src/layers'
import {createLayerCanvasRenderer} from '../../src/layer-canvas'
import {prepareLayerCanvasMedia} from '../../src/layer-canvas-media'
import {openBrowserMp4} from '../../../../apps/web/lib/browserMp4'

const canvas=(width,height)=>Object.assign(document.createElement('canvas'),{width,height})
const blob=(surface,type)=>new Promise((resolve,reject)=>surface.toBlob(value=>value?resolve(value):reject(Error(type+' encoding failed')),type,.91))
const dataUrl=value=>new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(r.error);r.readAsDataURL(value)})
async function raster(plate) {
  const img=new Image()
  const url=URL.createObjectURL(new Blob([plate.svg],{type:'image/svg+xml'}))
  try {
    img.src=url
    await img.decode()
    const out=canvas(Math.ceil(plate.w*2.5),Math.ceil(plate.h*2.5))
    out.getContext('2d').drawImage(img,0,0,out.width,out.height)
    return URL.createObjectURL(await blob(out,'image/png'))
  } finally {URL.revokeObjectURL(url)}
}
globalThis.renderStyleExample=async ({document:input,assets,frame})=>{
  const scene=parseComposition(input)
  const urls={}
  let media,renderer,sink,finished=false
  try {
    for(const [id,plate] of Object.entries(assets)) urls[id]=await raster(plate)
    media=await prepareLayerCanvasMedia(scene,urls,new AbortController().signal)
    const source=canvas(1080,1920), out=canvas(432,768)
    renderer=createLayerCanvasRenderer(source.getContext('2d'),scene,media)
    const target=out.getContext('2d')
    target.imageSmoothingQuality='high'
    sink=await openBrowserMp4(out,{width:432,height:768,fps:30,withAudio:false})
    let poster
    for(let i=0;i<150;i++) {
      await media.prepareFrame(i)
      renderer.draw(i)
      target.drawImage(source,0,0,432,768)
      if(i===frame) poster=await dataUrl(await blob(out,'image/webp'))
      await sink.addFrame(i/30,1/30)
    }
    const mp4=await sink.finish()
    finished=true
    return {poster,clip:await dataUrl(new Blob([mp4],{type:'video/mp4'}))}
  } finally {
    if(sink&&!finished) await sink.cancel().catch(()=>{})
    renderer?.dispose();media?.dispose()
    Object.values(urls).forEach(u=>URL.revokeObjectURL(u))
  }
}
