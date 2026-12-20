import {box,oval,path,line,text,group,card,icon,roadMap,mountains,tag,ticks,ink,teal,paper,yellow,orange} from './art.mjs'
import {key,enter,flash,wipe,zoom} from './scene.mjs'
import {routeLine} from './data-art.mjs'

export function island(x,y,w,h) {
  const shape='M12 133Q27 124 36 81L72 75 94 37 148 20 184 33 189 63 169 82 191 125 165 163 113 177 69 160 31 175Z'
  return group(box(0,0,360,251,'#a6cacc')+Array.from({length:29},(_,i)=>path(`M${i*53%342} ${i*37%246}q4 4 9 0t9 0`,'none','#cfe0d8',2)).join('')+
    path(shape,'#e8dbab','#688d80',3)+group(path(shape,'#dac88d','#688d80',3),'translate(185 110) scale(.8 .65)')+
    path('M61 123l18-27 19 17 20-32 30 42 M71 126l17-17 7 12','none','#9d9c75',3)+
    path('M57 141l44-18 46 13 19 10 M250 179l36-22 34 9','none','#fff2cc',5)+
    text(100,62,'NILA',13,ink,700,'middle')+text(278,208,'SARI',13,ink,700,'middle')+
    box(0,0,360,251,'url(#grain)'),`translate(${x} ${y}) scale(${w/360} ${h/251})`)
}
export function contour(x,y,w,h) {
  const rings=Array.from({length:9},(_,i)=>{
    const scale=1-i*.09
    return group(path('M10 150Q2 107 62 90T145 35Q225-8 261 57T343 100Q397 166 321 196T204 238Q111 266 92 218T10 150Z',
      ['#ddd7ac','#d2d1a5','#c5c79c','#b7bc91','#a9b18a','#9aa67e','#889875','#7a8a68','#6c7f61'][i],'#738569',1.4),`translate(${181*(1-scale)} ${135*(1-scale)}) scale(${scale})`)
  }).join('')
  return group(box(0,0,380,258,'#f2e4bd')+rings+box(0,0,380,258,'url(#grain)'),`translate(${x} ${y}) scale(${w/380} ${h/258})`)
}
export function mapPage(s,theme,eyebrow,title,art,legend,mark='') {
  s.base(theme,eyebrow,title,card(15,195,402,387,paper,9)+art+mark+ticks(28,631,85,4,theme==='navy'?paper:ink)+text(28,669,legend,19,theme==='navy'?paper:ink))
}
export const city=()=>roadMap(22,203,386,363)
export const islands=()=>island(22,203,386,363)
export const relief=()=>contour(22,203,386,363)
export function lens(s,x,y,art,fromX,fromY,label,delay=15) {
  s.plate(label,x,y,151,149,oval(73,71,66,66,'#faf1d7',ink,5)+art+text(74,124,label,14,ink,700,'middle'),enter(fromX,fromY,delay,Math.min(90,delay+46)))
}
export function area(s,name,start,end,fill) {
  for(let i=0;i<20;i++){
    const t=i/19
    const points=start.map(([x,y],j)=>[x+(end[j][0]-x)*t,y+(end[j][1]-y)*t])
    const from=i===0?0:19+i*4
    s.drawing(name+' '+i,0,0,432,768,[{points,color:fill,closed:true}],{start:from,end:i===19?150:23+i*4})
  }
}
