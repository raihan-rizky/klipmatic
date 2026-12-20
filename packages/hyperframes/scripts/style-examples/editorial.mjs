import {box,oval,path,line,text,group,icon,card,tag,mountains,ink,paper,teal,orange,yellow} from './art.mjs'
import {clip,key,drift,enter,flash,wipe,zoom} from './scene.mjs'
import {meter,stick,rotate,wheel} from './layouts.mjs'
import {travel} from './data-art.mjs'
import {fox} from './fox.mjs'
import {lamp} from './mechanisms.mjs'

export default [
 clip('animation-diagram','Kedua ruas lengan lampu bergerak dari pangkal yang tetap. Penggaris menunjukkan perpindahan kepalanya.',s=>lamp(s,true),107),
 clip('editorial-cutout','Pesepeda kertas melintas di depan rumah. Bentuk rodanya memenuhi bingkai lalu menjadi jam stasiun.',s=>{
   s.base('print','Kolase perjalanan','Mengejar kereta',mountains(0,217,432,302)+[0,1,2].map((_,i)=>box(8+i*151,373,97,114,'#bca083')+path(`M${i*151} 378l55-51 55 51Z`,'#965f50')).join(''))
   s.prop('woman-biking',25,341,156,[key(0),key(41,137,-3),key(70,174,-11,1.31),key(100,174,-11,1.31)])
   s.plate('Roda menjadi jam',131,270,191,191,wheel(95,95,83),[key(0,21,113,.3,0,0),key(39,21,113,.3,0,0),key(64,0,0,1,83),key(100,0,0,1,83)])
   s.plate('Jam stasiun',131,270,191,191,oval(95,95,84,84,paper,ink,7)+[12,3,6,9].map((v,i)=>text(95+[0,57,0,-57][i],103+[-54,0,54,0][i],v,19,ink,700,'middle')).join('')+path('M95 44v51l39 19','none',ink,5),wipe(57,84))
 }),
 clip('cyberpunk-glitch','Lampu Siaran hidup dan panel logam bergeser membuka meter mikrofon yang aktif.',s=>{
   s.base('night','Studio radio','Siaran langsung',card(21,225,390,341,'#384956',8)+icon('studio-microphone',43,304,124)+text(185,304,'MIKROFON 1',18,paper)+box(185,328,175,98,'#1e3030',4)+tag(41,480,'SIARAN','#b84741',paper))
   for(let i=0;i<10;i++){const h=14+(i*37)%65;s.rect('Meter '+i,192+i*16,411-h,10,h,i>7?'#efb76a':'#82bda1',[key(0,0,0,1,0,.1),key(27),key(45,0,0,.72),key(67),key(100)])}
   s.plate('Penutup geser',173,307,211,146,box(0,0,209,139,'#63777b',7)+[24,40,56,72].map(y=>line(20,y,184,y,'#485e62',3)).join(''),[key(0),key(18),key(46,0,124),key(100,0,124)])
 }),
 clip('liquid-glass-manifesto','Pelat transparan berwarna melewati spesimen paku. Nama serif menetap ketika detail anak daun terlihat.',s=>{
   s.base('cream','Herbarium kecil','Daun paku',card(24,187,386,410,'#eee1bf',8)+icon('herb',86,235,247))
   s.plate('Prisma kaca',42,220,147,323,path('M8 35l113-29 20 270-111 36Z','#86b4bd77','#b2d4ce',4)+path('M19 43l90-23 2 10-90 29Z','#e1f0dfaa'),drift(181,0))
   s.plate('Rincian daun',262,461,114,118,oval(54,54,52,52,'#d3dfbf',teal,2)+icon('herb',17,15,80),flash(49,80))
   s.label('Nama spesimen','Pteris',37,614,353,44,ink,undefined,{font:'Instrument Serif',weight:400})
 }),
 clip('quantum-fluid-shader','Dua tetes jatuh ke kolam. Cincin tumbuh dari dua pusat hingga puncaknya bertemu.',s=>{
   s.base('navy','Permukaan kolam','Dua riak',box(18,223,397,333,'#234c5c',18)+Array.from({length:17},(_,i)=>line(29+i*19,247+i*17%255,44+i*19,247+i*17%255,'#477283',2)).join(''))
   for(const [i,x]of [132,286].entries())s.plate('Riak '+i,x-91,300,182,182,[23,42,62,85].map(r=>oval(91,91,r,r,'none',i?'#efc489':'#91d5c8',3)).join(''),[key(0,0,0,.12,0,0),key(12+i*9,0,0,.12,0,.1),key(62+i*7,0,0,1),key(83,0,0,1.11),key(100,0,0,1.11)])
   s.label('Pertemuan','Puncak bertemu',63,612,315,24,paper,flash(61,91))
 }),
 clip('sports-telestrator','Pemain bulu tangkis berhenti sebelum pukulan pelan. Lintasan ditarik lalu kok mendarat dekat net.',s=>{
   s.base('forest','Ulang pertandingan','Drop shot',box(20,252,391,292,'#689484',7)+box(38,267,354,258,'none',0,paper,3)+line(215,266,215,525,paper,3)+line(38,396,391,396,paper,2)+line(145,268,145,526,paper,2)+line(286,268,286,526,paper,2)+stick(52,344,.8,true))
   s.plate('Garis pelatih',117,275,183,134,path('M3 115q52-148 158-10','none','#f4c96d',4,'stroke-dasharray="7 5"'),wipe(22,63))
   s.prop('badminton',88,342,49,[key(0,-26,14),key(18),key(51),key(68,63,-47),key(87,144,19),key(100,144,19)],{easing:'linear'})
 },96),
 clip('swiss-kinetic','Kata Pasar bergerak mendatar dan Minggu naik dari bawah. Keduanya mengunci pada kisi di atas jam buka.',s=>{
   s.base('print','Agenda kota','Pasar akhir pekan',box(18,208,395,396,'#e4d8b6')+box(18,208,395,396,'url(#graph)')+line(42,458,387,458,ink,4)+text(46,551,'07.00 — 12.00',27,ink,700,'start','monospace'))
   s.label('Pasar','PASAR',41,256,349,81,'#a54a39',enter(-156,0,0,45),{font:'Archivo Black',weight:400})
   s.label('Minggu','MINGGU',41,359,350,68,ink,enter(0,119,14,68),{font:'Archivo Black',weight:400})
 }),
 clip('teded-editorial-cutout','Rubah kertas bergerak melewati lapisan hutan. Ujung ekornya menjadi daun yang jatuh di sampingnya.',s=>{
   s.base('forest','Dongeng Rubah Kecil','Daun terakhir',mountains(0,205,432,345)+path('M0 487q98-49 198 4t234-12v95H0Z','#42755b'))
   s.plate('Rubah kertas',34,345,178,196,group(fox(),'scale(.62)'),[key(0),key(24,36,-7),key(42,73,3),key(62,110,-9),key(78,139,1),key(100,139,1)])
   s.plate('Ranting depan',0,215,145,303,path('M-9 303Q28 196 13 12l15-15q-4 83 29 111l73-61-11 28-51 47 28 26-11 11-42-32q13 116-11 181Z','#315341'),drift(-38,0))
   s.prop('fallen-leaf',238,326,64,[key(0,0,0,.37,0,0),key(47,0,0,.37,0,0),key(60,1,4,.76,-23),key(75,39,51,1,25),key(91,20,151,1,-14),key(100,23,156)])
 })
]
