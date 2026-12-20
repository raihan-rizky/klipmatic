export const W=432,H=768,ink='#243e38',paper='#fff4dd',orange='#ea7049',teal='#268678',yellow='#f0cf73',blue='#456e9e'
export const esc=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
export function box(x,y,w,h,fill,r=0,stroke='none',sw=1) {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`
}
export function oval(x,y,rx,ry,fill,stroke='none',sw=1) {
  return `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`
}
export function path(d,fill='none',stroke='none',sw=1,extra='') {
  return `<path d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" ${extra}/>`
}
export function line(x,y,X,Y,c=ink,sw=2,dash='') {
  return path(`M${x} ${y} L${X} ${Y}`,'none',c,sw,dash ? `stroke-dasharray="${dash}"` : '')
}
export function text(x,y,copy,size=22,fill=ink,weight=700,align='start',family='Arial') {
  return `<text x="${x}" y="${y}" fill="${fill}" font-family="${family},sans-serif" font-size="${size}" font-weight="${weight}" text-anchor="${align}">${esc(copy)}</text>`
}
export const group=(content,transform='',opacity=1)=>`<g transform="${transform}" opacity="${opacity}">${content}</g>`
export const icon=(slug,x,y,size)=>`<image href="fluent:${slug}" x="${x}" y="${y}" width="${size}" height="${size}"/>`
export function tag(x,y,copy,fill=ink,color=paper) {
  const w=Math.max(58,copy.length*8.9+24)
  return box(x,y,w,29,fill,14)+text(x+w/2,y+20,copy,14,color,700,'middle')
}
export const card=(x,y,w,h,fill=paper,r=16)=>box(x+3,y+6,w,h,'#24373026',r)+box(x,y,w,h,fill,r)
export function svg(w,h,body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs><pattern id="grain" width="9" height="11" patternUnits="userSpaceOnUse"><circle cx="2" cy="3" r=".85" fill="#3c3222" opacity=".16"/><circle cx="7" cy="8" r=".65" fill="white" opacity=".22"/></pattern><pattern id="graph" width="24" height="24" patternUnits="userSpaceOnUse"><path d="M24 0H0V24" fill="none" stroke="#458080" opacity=".22" stroke-width="1.2"/></pattern></defs>${body}</svg>`
}
export const palettes={
  cream:['#f7ecd8',ink,'#ad5033'],mint:['#deebe0','#174c46','#a05431'],peach:['#f8dbbf','#4a302c','#944b32'],
  sky:['#dbe9ef','#203e56','#166d79'],navy:['#172e42','#fff2d6','#8fddcf'],night:['#252539','#ffefd5','#ffa887'],
  print:['#f1e4c8','#342d30','#923d3c'],forest:['#16443e','#fff3cf','#f8bb74'],cobalt:['#23468a','#fff7dc','#aee4e4'],pink:['#f8dce4','#48293d','#943b55'],
}
export function heading(theme,eyebrow,title) {
  const [bg,fg,accent]=palettes[theme]
  return box(0,0,W,H,bg)+box(0,0,W,H,'url(#grain)')+text(26,48,eyebrow.toLocaleUpperCase('id'),16,accent,700)+
    title.split('\n').map((s,i)=>text(25,104+i*48,s,Math.min(46,557/Math.max(10,s.length)),fg,800)).join('')
}
export function mountains(x,y,w,h,theme='day') {
  const n=theme==='night'
  return group(box(0,0,400,230,n?'#354662':'#b8dcd6')+oval(326,48,24,24,n?'#ffdfaa':'#ffe2a0')+
    path('M0 142L71 59l39 45 62-67 88 98 64-61 76 74V230H0Z',n?'#687287':'#84ada5')+
    path('M0 161Q70 119 148 158T290 145Q355 116 400 143V230H0Z',n?'#41556a':'#4e897e')+
    path('M0 188Q83 159 169 187T400 173V230H0Z',n?'#2b4554':'#2f6456')+
    path('M159 230Q229 202 212 189T234 169Q204 180 205 189T110 230Z',n?'#839aab':'#c4ded2'),`translate(${x} ${y}) scale(${w/400} ${h/230})`)
}
export function roadMap(x=0,y=0,w=432,h=420,water='#96c8c7') {
  const blocks=Array.from({length:36},(_,i)=>box(12+i%6*77,8+Math.floor(i/6)*74,42+i%4*4,35,'#d5cdb3',5)).join('')
  const streets='M-10 139L117 143 221 212 440 221 M85 -10L130 137 135 428 M309 -10L271 181 352 425'
  return group(box(0,0,432,420,'#e8e2c9')+blocks+path('M-30 345Q75 212 158 260T300 183Q327 84 465 45','none',water,53)+
    path(streets,'none','#b4aa8d',16)+path(streets,'none','#fff6de',11)+path('M20 246L68 202 99 227 83 285 33 278Z M326 54l72-16 20 41-58 18Z','#9ab99a')+
    box(0,0,432,420,'url(#grain)'),`translate(${x} ${y}) scale(${w/432} ${h/420})`)
}
export const pin=(x,y,label,color=orange)=>oval(x,y,8,8,color,'#fff7df',3)+text(x+12,y-10,label,16)
export const stand=(x,y,w,c='#936643')=>box(x,y,w,13,c,3)+box(x+7,y+12,11,30,c)+box(x+w-19,y+12,11,30,c)
export const ticks=(x,y,w,n=10,c=ink)=>line(x,y,x+w,y,c,2)+Array.from({length:n+1},(_,i)=>line(x+i*w/n,y,x+i*w/n,y+(i%5?6:12),c,2)).join('')
export const sheet=(x,y,w,h,title,sub='')=>card(x,y,w,h,'#fffaf0',5)+text(x+14,y+33,title,20)+(sub?text(x+14,y+57,sub,15,teal):'')
