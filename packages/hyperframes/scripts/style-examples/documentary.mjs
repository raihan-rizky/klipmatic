import {box,oval,path,line,text,group,icon,card,tag,stand,ticks,mountains,roadMap,pin,ink,paper,orange,teal,yellow} from './art.mjs'
import {clip,key,drift,enter,flash,wipe,zoom} from './scene.mjs'
import {floorplan,stick,photo,note,rotate,meter,arrow} from './layouts.mjs'
import {travel,routeLine,dot} from './data-art.mjs'

const harbor=()=>mountains(0,0,560,250)+box(0,163,560,87,'#80b7b8')+
  [15,81,160,405].map((x,i)=>box(x,127-i*5,53,53,'#d6a97a')+path(`M${x-5} ${129-i*5}l32-27 32 27Z`,'#9e6456')+box(x+19,146-i*5,15,32,ink)).join('')+
  icon('bell',259,70,65)+stand(227,139,135,'#a17553')+icon('sailboat',360,145,89)
const arch=(x,y,w,h)=>group(path('M3 159V12h174v147h-34V91a53 54 0 0 0-106 0v68Z','#bd9c74',ink,3)+
  path('M24 84a66 68 0 0 1 132 0M87 14v24m19-23-4 25m-36-25 7 26','none','#836e58',3)+path('M77 14h27l-4 31H82Z','#e8c18c',ink,2),`translate(${x} ${y}) scale(${w/180} ${h/162})`)
export {arch,harbor}

export default [
 clip('aviation-blackbox-radar','Sepeda pos berhenti di perpustakaan. Titik rute dan jam 08.12 menyala bersamaan.',s=>{
   const pts=[[43,437],[98,399],[145,326],[216,343],[282,294]]
   s.base('mint','Buku antar pos','Sampai di pustaka',roadMap(16,200,400,346)+routeLine(pts,'#a75f41')+pin(296,301,'Pustaka')+ticks(42,600,345,6)+text(43,635,'08.00',20)+text(305,635,'08.12',20))
   s.prop('bicycle',24,395,76,travel([[24,395],[67,350],[111,283],[179,296],[247,253]],65))
   s.rect('Penanda jam',48,581,7,46,'#b96141',drift(314,0))
   s.label('Serah terima','Paket diterima',41,663,323,23,teal,flash(62,87))
 }),
 clip('aviation-design-chronicle','Gitar kayu terbuka pada posisi yang sama. Penampang memperlihatkan bilah penyangga di bawah jembatan senar.',s=>{
   const shell='M122 32C64 0 32 47 52 85Q72 115 38 132C-7 170 11 240 88 249Q155 269 190 224Q220 168 169 130Q150 113 168 82Q186 40 152 33Z'
   const body=path(shell,'#cf9660','#684832',4)+oval(112,85,23,23,'#46372f')+box(93,184,55,11,'#684832',4)+line(116,48,116,195,'#ead9b6',2)
   s.base('print','Bengkel gitar','Di balik senar',group(body,'translate(93 237) scale(1.15)')+box(207,163,21,145,'#815d46',4)+tag(53,623,'Jembatan senar'))
   s.plate('Irisan kayu',93,237,239,300,group(path(shell,'#efcb94','#684832',4)+path('M63 131l99 67m-96-2 94-65m-73-77 58 19','none','#a47547',9)+box(93,184,55,11,'#684832',4),'scale(1.15)'),wipe(17,79))
   s.plate('Penunjuk bilah',52,529,263,74,path('M211 0l-57 39H4','none',teal,3)+text(5,64,'Bilah penyangga',20),enter(0,8,48,82))
 }),
 clip('coldfusion-empire','Spul kaset berputar lalu berpadu menjadi roda pencari pada editor audio untuk mencari satu nada.',s=>{
   s.base('night','Arsip suara','Mencari satu nada',card(25,247,382,245,'#ccbca0',13)+box(47,278,338,119,'#e9d9b9',10)+oval(117,343,35,35,ink)+oval(304,343,35,35,ink)+text(54,451,'SISI A  /  DEMO PIANO',21))
   s.plate('Spul kaset',78,304,78,78,oval(39,39,33,33,'#e3d8bc')+path('M39 10v17m29 12H50m-11 29V51M9 39h18','none',ink,7),rotate(235))
   s.plate('Editor audio',24,247,384,246,card(0,0,379,237,'#30444b',12)+oval(93,96,40,40,'#91a09b')+oval(93,96,26,26,'#536966')+meter(162,48,178,88,[[0,.4],[.14,.9],[.24,.2],[.43,.6],[.58,.3],[.79,.95],[1,.5]])+text(28,195,'Cari nada  •  00.04',24,paper),wipe(38,65))
   s.plate('Penanda roda',82,309,70,70,line(35,35,35,4,paper,4),[key(0,0,0,1,0,0),key(53,0,0,1,0,0),key(66),key(93,0,0,1,112),key(100,0,0,1,112)])
 }),
 clip('dayone-docu-essay','Kereta terakhir menjauh dari peron tinta, menyisakan jam stasiun yang bergerak satu menit.',s=>{
   s.base('print','Catatan di peron','Kereta terakhir',path('M0 343l432-93v18L0 365Z',ink)+stand(4,506,408,'#373b34')+line(11,577,420,528,ink,5)+oval(264,284,51,51,paper,ink,6)+text(264,252,'12',12,ink,700,'middle')+line(264,284,245,266,ink,4))
   s.prop('tram',25,363,151,[key(0),key(75,287,-49,.62),key(100,311,-55,.52,0,0)])
   s.plate('Jarum menit',224,244,80,80,line(40,40,40,6,ink,4)+oval(40,40,4,4,ink),rotate(6))
 }),
 clip('epichistory-3d-campaign','Gambar relief pelabuhan bergerak menuju lonceng pasar lalu kembali ke panorama dermaga.',s=>{
   s.base('cream','Kronik pelabuhan','Lonceng pasar',tag(25,646,'Gudang → pasar'))
   s.plate('Mural pelabuhan',-38,235,563,265,harbor(),[key(0),key(35,-45,0),key(58,-64,-8,1.36),key(77,-64,-8,1.36),key(100,-22,0)])
 }),
 clip('fern-3d-crime-room','Rak ruang baca menyatu dengan garis denah. Meja pengembalian biru menjadi titik acuan.',s=>{
   s.base('sky','Perpustakaan','Ruang pengembalian',path('M30 438l172-160 196 118-177 163Z','#d2bd98',ink,3)+path('M30 438V331l172-159v106Z','#a7b7a3')+path('M202 172l196 117v107L202 278Z','#d9d1b8')+icon('books',84,326,107)+box(246,372,89,40,'#5c98aa',5))
   s.plate('Denah ruang baca',41,212,350,342,floorplan(346,326)+box(202,157,88,36,'#5c98aa',5)+text(31,300,'Ruang baca',20),wipe(24,77))
   s.label('Penanda meja','Meja pengembalian',44,610,352,26)
 }),
 clip('kento-bento-blueprint','Pensil arsitek mengantar pandangan dari denah teater ke batu kunci di puncak lengkung.',s=>{
   s.base('cream','Sketsa teater','Batu kunci',card(15,196,403,397,'#f3e4c7',4)+group(floorplan(120,125),'translate(28 356)')+arch(166,273,224,221))
   s.prop('pencil',54,349,96,travel([[54,349],[98,310],[167,282],[231,233]]))
   s.plate('Batu kunci',234,187,129,115,oval(61,56,51,51,paper,teal,3)+path('M35 26h53L76 84H48Z','#dbad74',ink,3),flash(56,88))
 }),
 clip('lemmino-noir-dossier','Tiket teater bertanggal Jumat dibaca dalam cahaya sempit. Kursi B12 muncul lagi di foto latihan.',s=>{
   s.base('night','Arsip panggung','Kursi B12',oval(212,393,166,185,'#47404a'))
   s.plate('Tiket Jumat',44,284,344,160,card(0,0,337,145,'#e7c48d',6)+text(18,42,'TEATER • JUMAT',19)+text(21,106,'B12',57)+line(225,12,225,132,ink,2,'4 6')+text(243,84,'19.00',23),[key(0),key(48,-2,-63,.87,-5),key(100,-2,-63,.87,-5)])
   s.plate('Foto latihan',101,405,257,195,photo('performing-arts','Latihan  ·  B12',245,184,'#c6c6b7'),enter(34,80,35,81))
 }),
 clip('macmave-3d-mystery','Sorot suar melewati teluk malam dan menerangi perahu Nila beserta pantulannya.',s=>{
   s.base('navy','Teluk Nila','Di bawah suar',mountains(0,218,432,330,'night')+box(0,502,432,109,'#294857')+icon('sailboat',220,418,108)+line(229,548,328,548,'#78939a',4))
   s.plate('Sapuan cahaya',12,289,385,240,path('M0 43l378 181-22-132Z','#f5dc8c66')+oval(5,42,5,5,yellow),[key(0,-95,-77,1,-22),key(68),key(100)])
   s.label('Nama perahu','NILA',248,497,86,18,paper,flash(54,81))
 }),
 clip('magnates-corkboard','Benang menghubungkan cap perajin pada foto vas dan cap yang sama di kartu museum.',s=>{
   const mark=path('M4 26l12-22 12 22M10 17h12','none','#803d36',4)
   s.base('peach','Koleksi museum','Tanda perajin',box(17,194,399,425,'#bf9368',12)+group(photo('amphora','Vas tembikar',174,195),'translate(32 252) rotate(-4 85 83)')+group(note('No. 047','Arsip pembuat',165,87),'translate(225 389) rotate(3)')+group(mark,'translate(134 378)')+group(mark,'translate(315 484)'))
   s.plate('Benang',138,374,201,142,path('M7 9l172 108','none','#ab4244',4)+oval(8,8,5,5,'#793d36')+oval(181,119,6,6,'#793d36'),wipe(9,71))
   s.plate('Cap diperbesar',233,216,118,112,oval(56,53,47,47,paper,ink,3)+group(mark,'translate(30 25) scale(1.7)'),flash(51,85))
 }),
 clip('ponzi-pyramid-collapse','Balok mainan di atas karpet bergeser. Balok belang terjatuh di samping jerapah kayu.',s=>{
   s.base('cream','Karpet bermain','Balok belang',oval(222,564,202,62,'#dcbf8e')+box(78,472,134,47,'#af7860',5)+box(83,423,57,49,teal,5)+icon('giraffe',286,379,112))
   s.plate('Balok longgar',148,424,67,51,box(1,1,63,48,'#db9e5b',5),drift(73,39))
   s.plate('Balok belang',84,372,133,53,box(0,0,132,50,'#a6b9a0',6)+[12,40,68,96].map(x=>path(`M${x} 0l20 50`,'none',ink,8)).join(''),[key(0),key(34),key(62,77,59,1,32),key(83,137,135,1,83),key(100,137,135,1,83)])
 }),
 clip('split-timeline-heist','Dua jalur menunjukkan roti diantar dan kafe bersiap. Keduanya bertemu di pintu pukul tujuh.',s=>{
   s.base('mint','Pagi di kafe','Tepat pukul tujuh',card(20,233,392,150)+card(20,410,392,150)+text(39,272,'Pengantaran',20)+text(39,451,'Persiapan',20)+arrow(60,332,348,332)+arrow(60,510,348,510)+icon('door',316,294,72)+icon('door',316,468,72))
   s.prop('baguette-bread',41,292,74,drift(258,0));s.prop('hot-beverage',42,466,70,drift(258,0))
   s.label('Jam buka','07.00  •  Buka',47,614,342,33,teal,flash(55,89))
 }),
 clip('sunnyv2-rise-fall','Kurva tiket bioskop naik pada malam perdana dan turun pada hari hujan. Papan jadwal mengikuti tanggal.',s=>{
   s.base('print','Bioskop Merdeka','Kursi terisi',meter(23,391,384,171,[[0,.17],[.32,.53],[.58,.9],[1,.25]],orange)+text(35,600,'Jumat',19)+text(320,600,'Senin',19))
   s.plate('Marquee',39,218,356,143,card(0,0,344,129,'#d3b78e',9)+icon('clapper-board',7,16,89)+text(110,57,'Malam perdana',23)+text(110,94,'86 tiket',24,teal),undefined,{end:84})
   s.plate('Hujan',39,218,356,143,card(0,0,344,129,'#bacccc',9)+icon('umbrella-with-rain-drops',8,14,90)+text(111,59,'Senin hujan',23)+text(111,94,'24 tiket',24,teal),enter(15,0,0,19),{start:84})
   dot(s,'Posisi kurva',[[45,530],[150,464],[244,416],[388,516]],teal,19)
 }),
 clip('vox-halftone','Lup menelusuri peta cetak sampai kios-kios Pasar Sabtu terlihat di alun-alun.',s=>{
   s.base('print','Edisi akhir pekan','Pasar Sabtu',roadMap(16,193,400,413)+pin(236,408,'Alun-alun')+box(16,193,400,413,'url(#grain)'))
   s.plate('Lup pasar',152,311,179,206,line(126,127,170,193,ink,13)+oval(85,85,74,74,'#f6e6bb',ink,7)+[0,1,2].map(i=>box(36+i*34,72,24,42,'#a38766',2)+path(`M${31+i*34} 73l6-14h22l7 14Z`,i%2?teal:orange)).join('')+text(86,131,'Pasar',19,ink,700,'middle'),enter(-111,53,7,69))
 })
]
