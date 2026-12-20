import {box,oval,path,line,text,group,mountains} from './art.mjs'

// All three fox plates use this model sheet. The nose, eyes and paws register
// exactly across the pencil and painted editions.
export function fox(pencil=false,withPaw=true) {
  const edge=pencil?'#766e66':'#4f302e',gold=pencil?'#f7ecd6':'#e88d42'
  const part=(d,c)=>path(d,pencil?'#f8f0dc':c,edge,pencil?2:3.2)
  let body=part('M167 247Q217 242 229 157Q267 181 263 224Q260 278 193 282L157 267Z','#db6440')+
    part('M229 157Q256 174 261 201L246 196 247 209 236 202 228 210 222 197Z','#fff0d5')+
    part('M100 185Q77 213 80 260L69 286Q72 295 91 293L113 282Q136 292 163 282L185 292Q201 289 190 276L180 256Q186 207 158 184Z',gold)+
    part('M104 197Q129 209 153 195L147 216 155 217 139 237 141 247 127 243 117 254 109 234 102 230Z','#fff0d5')+
    part('M70 101L59 27Q57 15 68 25L111 63Q130 54 155 62L202 26Q210 20 207 33L197 102Q206 121 205 140L216 142 200 155 210 157 177 178Q152 198 127 196Q101 194 78 177L53 162 62 156 46 149 58 140Q55 121 70 101Z',gold)+
    part('M65 35L78 85 97 68Z','#6a4641')+part('M196 39L185 86 168 70Z','#6a4641')+
    part('M61 143Q82 134 101 149Q115 159 128 172Q142 156 157 149Q182 135 201 145Q191 167 162 182Q144 196 127 195Q88 185 61 156Z','#fff0d5')+
    oval(100,132,8,10,edge)+oval(157,132,8,10,edge)+oval(102,130,2.8,3,'#fff9e9')+oval(159,130,2.8,3,'#fff9e9')+
    part('M118 164Q128 160 138 164Q136 172 128 174Q121 172 118 164Z','#493538')+
    path('M128 174q0 12-11 8m11-8q0 10 10 7','none',edge,2)+path('M89 116q9-7 17-3m39 0q8-4 17 3','none',edge,3)+
    part('M93 191Q129 207 166 188L161 202 138 209 154 227 134 221 124 208 100 201Z','#498879')+
    path('M166 218q10 14 3 31','none',edge,4)
  if(withPaw) body+=foxPaw(pencil)
  if(pencil) body+=path('M72 53l6 17m-2-21 8 22m79 2 17-14m-6 12 15-13M91 221l6 12m-9-3 8 16m89 20 13-5m-9 8 14-6','none','#a9a08c',1.5)
  return body
}
export function foxPaw(pencil=false) {
  return path('M94 218Q84 216 75 208L59 183Q55 174 49 177Q43 179 47 186Q39 175 35 180Q31 187 40 197Q32 191 30 196Q31 205 41 215L65 237Q83 252 98 235Z',pencil?'#f8f0dc':'#e88d42',pencil?'#766e66':'#4f302e',3)
}
export function episode(w,h,kite=false) {
  const base=mountains(0,0,200,130,kite?'day':'night')
  const art=kite?path('M129 29l16-16 19 14-13 24Z','#e57554','#783e3b',2)+path('M149 49q10 19-16 30t-10 33','none','#fff4d5',2):
    box(19,61,46,5,'#e2b568')+box(22,65,4,34,'#f5dcad')+box(58,65,4,34,'#f5dcad')+box(25,86,32,5,'#d09870')+
    Array.from({length:18},(_,i)=>line(i*14%200,i*11%115,i*14%200-3,i*11%115+7,'#cee5e5',1.6)).join('')
  return group(base+art,`scale(${w/200} ${h/130})`)
}
