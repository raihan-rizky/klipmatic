import {W,H,svg,heading,palettes,text,ink,icon} from './art.mjs'

export const key=(at,dx=0,dy=0,scale=1,angle=0,opacity=1,reveal=1)=>[at,dx/W,dy/H,scale,angle,opacity,reveal]
export const drift=(dx,dy)=>[key(0),key(84,dx,dy),key(100,dx,dy)]
export const enter=(dx,dy,at=0,land=54)=>[key(0,dx,dy,.94,0,0),...(at?[key(at,dx,dy,.94,0,0)]:[]),key(land),key(100)]
export const wipe=(begin=8,end=83)=>[key(0,0,0,1,0,1,0),key(begin,0,0,1,0,1,0),key(end),key(100)]
export const zoom=(factor,dx=0,dy=0)=>[key(0),key(82,dx,dy,factor),key(100,dx,dy,factor)]
export const flash=(begin=0,end=70)=>[key(0,0,0,.84,0,0),...(begin?[key(begin,0,0,.84,0,0)]:[]),key(end-10,0,0,1.06),key(end),key(100)]
export function clip(id,description,paint,frame=132) {return {id,description,paint,frame}}

export class Scene {
  constructor(profile) {
    this.profile=profile
    this.assets={}
    this.document={version:1,output:{width:1080,height:1920,duration:10,fps:30},groups:[],layers:[]}
  }
  layer(kind,name,[x,y,w,h],keys,options={}) {
    const layer={id:'layer-'+(this.document.layers.length+1),name,kind,groupId:null,hidden:false,opacity:1,
      start:options.start??0,end:options.end??150,x:x/W,y:y/H,width:w/W,height:h/H}
    if(keys) Object.assign(layer,{keyframes:keys,easing:options.easing??'smooth'})
    this.document.layers.push(layer)
    return layer
  }
  plate(name,x,y,w,h,art,keys,options) {
    const number=Object.keys(this.assets).length+1
    if(number>5) throw Error(this.profile.name+' has too many image plates')
    const id='00000000-0000-4000-8000-'+String(number).padStart(12,'0')
    this.assets[id]={w,h,svg:svg(w,h,art)}
    Object.assign(this.layer('image',name,[x,y,w,h],keys,options),{assetId:id,fit:'contain'})
  }
  prop(slug,x,y,size,keys,options) { this.plate(slug,x,y,size,size,icon(slug,0,0,size),keys,options) }
  base(theme,eyebrow,title,illustration='',footer='') {
    this.plate(title,0,0,W,H,heading(theme,eyebrow,title)+illustration+(footer?text(26,732,footer,18,palettes[theme][1],500):''))
  }
  drawing(name,x,y,w,h,paths,options={}) {
    const drawing=paths.map(({points,color,stroke=0,closed=false})=>({
      color,stroke:stroke/Math.min(w,h),
      commands:[...points.map(([px,py],i)=>[i?'L':'M',px/w,py/h]),...(closed?[['Z']]:[])],
    }))
    Object.assign(this.layer('shape',name,[x,y,w,h],options.keys,options),{shape:'rectangle',color:ink,drawing})
  }
  label(name,copy,x,y,w,size,color=ink,keys,options={}) {
    Object.assign(this.layer('text',name,[x,y,w,options.h??size*1.7],keys,options),
      {text:copy,font:options.font??'Barlow',weight:options.weight??700,size:size/W,color,align:options.align??'left'})
  }
  rect(name,x,y,w,h,color,keys,options) {
    Object.assign(this.layer('shape',name,[x,y,w,h],keys,options),{shape:'rectangle',color})
  }
}
