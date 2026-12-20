import {box,oval,line,path,icon,text,card,group,tag,stand,ticks,ink,paper,teal,orange,yellow,blue} from './art.mjs'
import {key,drift,enter,flash,wipe,zoom} from './scene.mjs'

export const arrow=(x,y,X,Y,c=teal,sw=4)=>{
  const a=Math.atan2(Y-y,X-x),p=(d,o)=>[X-d*Math.cos(a)+o*Math.sin(a),Y-d*Math.sin(a)-o*Math.cos(a)].join(' ')
  return line(x,y,X,Y,c,sw)+path('M'+p(12,6)+'L'+X+' '+Y+' '+p(12,-6),'none',c,sw)
}
export function photo(slug,label,w=156,h=164,c='#d7e4ce') {
  return card(0,0,w-5,h-7,'#fff7e2',4)+box(8,8,w-21,h-55,c,2)+icon(slug,(w-h+52)/2,10,h-60)+text(w/2,h-21,label,Math.min(18,210/label.length),ink,700,'middle')
}
export function note(label,sub,w=218,h=74,c=paper) {
  return card(0,0,w-5,h-6,c,9)+text(13,31,label,Math.min(22,w*1.65/label.length))+text(13,57,sub,16,teal)
}
export const anchor=(x,y)=>oval(x,y,9,9,'#fff4dd',teal,3)+oval(x,y,3,3,orange)
export function meter(x,y,w,h,points,color=teal) {
  return box(x,y,w,h,'#fff6df',8)+box(x+7,y+7,w-14,h-14,'url(#graph)')+
    path(points.map(([u,v],i)=>(i?'L':'M')+(x+10+u*(w-20))+' '+(y+10+(1-v)*(h-20))).join(' '),'none',color,4)
}
export function floorplan(w=336,h=290) {
  return box(3,3,w-6,h-6,'#f6ead2',4,ink,5)+box(12,12,w-24,h-24,'url(#graph)')+
    path(`M${w*.42} 5V${h*.38}m0 45V${h-3} M${w*.42} ${h*.56}H${w*.71}m41 0H${w-4}`,'none',ink,6)+
    [26,61,96].map(y=>box(23,y,w*.27,16,'#b98b5e',2)).join('')+box(w*.52,22,w*.31,40,'#90b9ad',4)+
    Array.from({length:7},(_,i)=>box(w*.66,h*.68+i*6,w*.21,4,'#d5a16c')).join('')
}
export function wheel(cx,cy,r) {
  return oval(cx,cy,r,r,'none',ink,8)+oval(cx,cy,r-7,r-7,'none','#adbaaf',3)+
    Array.from({length:12},(_,i)=>line(cx,cy,cx+Math.cos(i*Math.PI/6)*(r-7),cy+Math.sin(i*Math.PI/6)*(r-7),'#719187',2)).join('')+oval(cx,cy,7,7,orange)
}
export function stick(x,y,size=1,point=false) {
  return group(oval(22,16,12,13,paper,ink,4)+path('M22 30v35l-15 34m15-34 17 32M22 40L3 61M22 41L'+(point?'46 31 68 29':'45 62'),'none',ink,5)+oval(27,15,2,2,ink),`translate(${x} ${y}) scale(${size})`)
}
export function countLabels(s,values,x,y,w,size,color=ink) {
  values.forEach(([start,end,value])=>s.label('Valeur '+start,String(value),x,y,w,size,color,undefined,{start,end}))
}
export const rotate=(turn)=>[key(0),key(86,0,0,1,turn),key(100,0,0,1,turn)]
export function stamp(s,copy,x,y,w,at=68) {s.plate(copy,x,y,w,54,box(0,0,w,48,teal,9)+text(w/2,32,copy,20,paper,700,'middle'),flash(at,Math.min(98,at+23)))}
export function rowOfIcons(items,x,y,step,size) {return items.map((id,i)=>icon(id,x+i*step,y,size)).join('')}
