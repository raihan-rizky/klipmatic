import {box,oval,path,line,text,group,card,icon,ticks,ink,teal,paper,orange,yellow} from './art.mjs'
import {key,flash} from './scene.mjs'

const outline=(points,color,width=4)=>({points,color,stroke:width})
const fill=(points,color)=>({points,color,closed:true})
function circle(x,y,r,color) {
  return fill(Array.from({length:20},(_,i)=>[x+Math.cos(i*Math.PI/10)*r,y+Math.sin(i*Math.PI/10)*r]),color)
}
function poses(s,name,count,draw) {
  for(let i=0;i<count;i++) {
    const start=Math.round(i*150/count),end=Math.round((i+1)*150/count)
    s.drawing(name+' '+(i+1),0,0,432,768,draw(i/(count-1)),{start,end})
  }
}
export function lamp(s,measure=true) {
  s.base(measure?'cream':'mint',measure?'Studi gerak • lampu meja':'Meja gambar','Lengan lampu',box(0,558,432,38,'#b28f69')+
    card(169,516,187,44,'#fff7de',3)+path('M229 535q32-28 53-1q-13-9-20-3l-12 9Z','#718679')+oval(107,546,47,12,ink)+
    (measure?ticks(96,600,251,10):''))
  const origin=[106,537]
  poses(s,'Lengan dan sambungan',32,t=>{
    const u=Math.min(1,t/.76),phase=measure?u*u*(3-2*u):1-Math.exp(-5*u)*Math.cos(8*u)
    const a=(-110+49*phase)*Math.PI/180,b=(-34+37*phase)*Math.PI/180
    const elbow=[origin[0]+143*Math.cos(a),origin[1]+143*Math.sin(a)]
    const head=[elbow[0]+131*Math.cos(b),elbow[1]+131*Math.sin(b)]
    const [hx,hy]=head
    return [fill([[hx-18,hy+41],[hx+35,hy+44],[hx+78,534],[hx-37,534]],'#e9d592'),
      outline([origin,elbow,head],ink,13),outline([[origin[0]+8,origin[1]-1],[elbow[0]+8,elbow[1]+7],[hx+7,hy+5]],'#789f92',5),
      circle(...elbow,11,orange),circle(...origin,9,yellow),fill([[hx-13,hy-4],[hx+12,hy-6],[hx+36,hy+43],[hx-28,hy+43]],teal),
      outline([[hx-27,hy+43],[hx+35,hy+43]],ink,4),
      ...(measure?[fill([[hx-7,585],[hx+7,585],[hx,598]],orange)]:[])]
  })
  if(measure)s.label('Jarak','Perpindahan kepala lampu',40,635,355,24)
}
export function sewing(s) {
  const wheel=[266,311],sliderX=168
  s.base('cream','Atelier jahit','Satu putaran',box(18,211,398,370,'#d9e6d8',13)+box(18,211,398,370,'url(#graph)')+
    path('M75 500h238V324q0-72-60-72h-90q-42 0-42 37v64h41v-37q0-16 20-16h42q36 0 36 33v134H75Z','#74a397',ink,4)+
    oval(...wheel,49,49,'#d7d6ae',ink,5)+box(45,486,193,13,'#d78678',4)+line(53,492,230,492,'#875546',2,'4 4')+
    text(30,639,'Engkol',20)+text(245,639,'Batang jarum',20))
  poses(s,'Engkol dan jarum',36,t=>{
    const a=t*Math.PI*4-Math.PI/2,r=33,rod=160,p=[wheel[0]+r*Math.cos(a),wheel[1]+r*Math.sin(a)]
    const y=p[1]+Math.sqrt(rod*rod-(sliderX-p[0])**2)
    return [outline([wheel,p],ink,9),outline([p,[sliderX,y]],'#b5714c',8),circle(...p,7,yellow),circle(sliderX,y,6,ink),
      outline([[sliderX,y-7],[sliderX,y+48]],'#47565a',5),outline([[sliderX,y+46],[sliderX,y+62]],'#818a8a',2)]
  })
  s.rect('Benang jahitan',98,486,72,4,'#854637',[key(0,0,0,1,0,1,0),key(37,0,0,1,0,1,.48),key(68,0,0,1,0,1,.48),key(95),key(100)])
}
export function springScale(s) {
  s.base('sky','Meja ukur','Tarikan pegas',card(21,201,388,396,'#f2e9ce',12)+box(161,260,115,211,'#cfddd5',13,ink,3)+line(222,232,222,270,ink,5)+
    Array.from({length:8},(_,i)=>line(254,296+i*21,270,296+i*21,ink,2)).join('')+icon('handbag',167,490,103))
  poses(s,'Panjang pegas',24,t=>{
    const end=375+60*Math.min(1,t/.78),pts=Array.from({length:17},(_,i)=>[i===0||i===16?212:212+(i%2?19:-19),283+(end-283)*i/16])
    return [outline(pts,'#697d7a',4),outline([[212,end],[212,end+27],[225,end+32]],ink,4),outline([[135,289],[135,end]],orange,5),
      fill([[128,end-9],[142,end-9],[135,end+4]],orange),outline([[224,end],[248,end]],teal,4)]
  })
}
