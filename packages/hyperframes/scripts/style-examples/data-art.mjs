import {box,oval,line,path,icon,text,card,group,teal,ink,orange,paper,blue,yellow,ticks} from './art.mjs'
import {key,enter,flash} from './scene.mjs'
import {arrow} from './layouts.mjs'

export function network(nodes,edges) {
  return edges.map(([a,b])=>line(nodes[a][0],nodes[a][1],nodes[b][0],nodes[b][1],'#8fa898',5)).join('')+
    nodes.map(([x,y,slug,n])=>oval(x,y,39,39,'#fff5dc',teal,2)+icon(slug,x-31,y-32,62)+text(x,y+63,n,17,ink,700,'middle')).join('')
}
export function travel(points,end=82) {
  const [ox,oy]=points[0]
  const keys=points.map(([x,y],i)=>key(Math.round(i*end/(points.length-1)),x-ox,y-oy))
  return [...keys,[100,...keys.at(-1).slice(1)]]
}
export function dot(s,name,points,color=orange,size=18,options) {
  s.plate(name,points[0][0]-size/2,points[0][1]-size/2,size,size,oval(size/2,size/2,size*.42,size*.42,color,paper,2),travel(points),options)
}
export function race(s,{theme,eyebrow,title,labels,props,values,final,unit,periods}) {
  const colors=['#399383','#d57b54','#7c85af']
  const initialRank=values.map((_,i)=>i).sort((a,b)=>values[b]-values[a])
  const endRank=final.map((_,i)=>i).sort((a,b)=>final[b]-final[a])
  const maximum=Math.max(...values,...final)
  s.base(theme,eyebrow,title,card(18,215,395,371,'#fff6df',10)+ticks(66,546,321,8)+text(68,575,unit,16))
  for(let i=0;i<labels.length;i++){
    const y=254+initialRank.indexOf(i)*96,dy=(endRank.indexOf(i)-initialRank.indexOf(i))*96
    const amount=Math.max(values[i],final[i])
    const width=207*amount/maximum
    const keys=[key(0,0,0,1,0,1,values[i]/amount),key(26,0,0,1,0,1,values[i]/amount),key(79,0,dy,1,0,1,final[i]/amount),key(100,0,dy,1,0,1,final[i]/amount)]
    s.rect(labels[i],91,y+28,width,23,colors[i],keys)
    s.label(labels[i]+' label',labels[i],91,y-6,215,22,ink,[key(0),key(26),key(79,0,dy),key(100,0,dy)])
    s.prop(props[i],28,y-2,57,[key(0),key(26),key(79,0,dy),key(100,0,dy)])
    s.label('Awal '+i,String(values[i]),330,y+10,67,23,ink,undefined,{end:54})
    s.label('Akhir '+i,String(final[i]),330,y+dy+10,67,23,ink,enter(0,9,0,27),{start:94})
  }
  s.label('Waktu awal',periods[0],28,154,360,27,theme==='navy'?paper:ink,undefined,{end:75})
  s.label('Waktu akhir',periods[1],28,154,360,27,theme==='navy'?paper:ink,undefined,{start:75})
}
export function routeLine(points,c=teal,width=6) {
  return path(points.map(([x,y],i)=>(i?'L':'M')+x+' '+y).join(' '),'none',c,width)
}
export function balance(s,theme,eyebrow,title,left,right,summary) {
  s.base(theme,eyebrow,title,card(20,196,390,395,'#fff5db',14)+path('M216 393l-44 140h88Z','#69877b')+box(146,530,141,13,ink,5))
  const pan=(x,slug,name)=>line(x,27,x-43,124,ink,2)+line(x,27,x+43,124,ink,2)+path(`M${x-49} 123h98q-9 29-49 29t-49-29Z`,teal)+icon(slug,x-35,50,70)+text(x,178,name,16,ink,700,'middle')
  s.plate('Neraca',47,329,337,194,line(30,27,307,27,ink,9)+oval(168,27,9,9,orange)+pan(60,...left)+pan(277,...right),[key(0,0,0,1,-7),key(37,0,0,1,-7),key(74,0,0,1,9),key(100,0,0,1,9)])
  s.label('Hasil',summary,33,607,367,26,ink,enter(0,19,46,78))
}
