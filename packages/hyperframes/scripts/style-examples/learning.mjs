import {box,oval,path,line,text,group,icon,card,tag,stand,ticks,mountains,roadMap,ink,paper,orange,teal,yellow} from './art.mjs'
import {clip,key,drift,enter,flash,wipe,zoom} from './scene.mjs'
import {arrow,stick,rotate,photo} from './layouts.mjs'
import {travel,balance} from './data-art.mjs'

export default [
 clip('cgpgrey-stick-logic','Pustakawan menunjuk kotak biru. Buku mengikuti pilihan tersebut menuju rak yang tepat.',s=>{
   s.base('cream','Meja sirkulasi','Kotak yang mana?',stick(29,302,1.45,true)+box(156,397,96,92,'#86afa8',7)+box(285,397,96,92,'#c5957c',7)+text(202,452,'Buku',20,ink,700,'middle')+text(333,452,'Majalah',18,ink,700,'middle')+stand(221,304,165))
   s.prop('blue-book',92,336,66,travel([[92,336],[164,366],[211,325],[263,235]]))
   s.plate('Cabang pilihan',158,283,148,116,path('M22 108v-38l98-58','none',teal,4,'stroke-dasharray="5 4"'),wipe(48,82))
 }),
 clip('desktop-stickman-studio','Figur ilustrator memilih kuas lebar pada tablet. Goresan berikutnya menjadi sapuan biru tebal.',s=>{
   s.base('mint','Meja ilustrator','Ganti kuas',box(65,243,343,296,ink,17)+box(78,255,316,263,paper,11)+box(85,267,50,235,'#d5d9c4',5)+line(97,293,123,293,ink,2)+line(97,328,123,328,ink,9)+stick(14,413,1.08,true))
   s.plate('Sapuan biru',149,316,215,126,path('M6 85q49-83 100-23t100-32','none','#4c86ad',24),wipe(32,82))
   s.prop('paintbrush',99,306,73,travel([[99,306],[147,349],[211,333],[264,350],[305,295]]))
 }),
 clip('domain-knowledge-poster','Kamera menyusuri peta rasa dari secangkir kopi melalui cabang buah sampai ke ceri.',s=>{
   s.base('print','Kamus rasa kopi','Mengikuti aroma',card(17,231,398,310,'#f8efda',10)+path('M87 410l117-66 118 69M204 344l61-66M204 344l-15 115','none','#a88e6d',4)+icon('hot-beverage',41,373,80)+tag(162,310,'Buah',teal)+icon('cherries',287,372,75)+text(294,485,'Ceri',22))
   s.plate('Jejak aroma',70,315,270,121,path('M10 89l120-66 124 72','none',orange,6,'stroke-dasharray="6 5"'),wipe(6,80))
   s.prop('cherries',265,370,87,zoom(1.32,-10,-6))
 }),
 clip('domino-chain-3d','Domino kayu tersentuh satu per satu. Satu kontak melambat sebelum balok terakhir membunyikan bel.',s=>{
   s.base('peach','Meja permainan','Sampai ke bel',stand(10,510,410)+icon('bell',335,425,72))
   const spacing=48
   for(let i=0;i<7;i++){
     const pct=8+i*10
     const keys=[key(0),key(pct),key(pct+(i===2?17:10),22,17,1,64),key(100,22,17,1,64)]
     if(i%2===0)s.plate('Domino '+(i+1),18+i*spacing,432,26,78,box(0,0,26,77,i%4?teal:'#ca8358',4)+[16,38,60].map(y=>oval(13,y,3,3,paper)).join(''),keys)
     else s.rect('Domino '+(i+1),18+i*spacing,432,26,78,'#a67650',keys)
   }
   s.label('Bunyi','Ting!',303,370,104,27,teal,flash(73,94))
 }),
 clip('illustrated-civilization-story','Kapur menggambar desa tepi air. Saat feri datang seorang warga melangkah ke dermaga.',s=>{
   const houses=[0,1,2].map((_,i)=>path(`M${20+i*59} 157v-50l23-22 25 22v50Zm-4-48 27-27 29 27`,'none',paper,3)).join('')
   s.base('forest','Papan tulis','Desa tepi air',box(15,218,402,352,'url(#grain)')+path('M0 479q101-28 192 0t240-8','none','#a8d7c2',4))
   s.plate('Desa kapur',25,282,209,172,houses,wipe(4,50))
   s.prop('ferry',281,397,106,enter(74,3,26,69))
   s.plate('Warga',146,380,67,95,stick(5,2,.86,true),drift(48,13))
 }),
 clip('mindset-minimal-ink','Kuncup tinta berkembang perlahan. Daun kelopak terpisah dan bunga terbuka di ujung batang.',s=>{
   s.base('cream','Catatan botani','Mekar',path('M204 561q51-102 1-191','none',ink,5)+path('M215 473q-65-4-68-59 57 4 68 59Z','#769575',ink,2)+line(80,573,350,573,'#b8ae94',2))
   const petal=path('M58 112Q-3 82 18 21Q62 39 58 112Z','#d99684',ink,2)
   s.plate('Kelopak kiri',146,270,73,113,petal,[key(0,29,11,.65,27),key(28,29,11,.65,27),key(73,-8,0,1.06,-24),key(100,-8,0,1.06,-24)])
   s.plate('Kelopak kanan',190,271,83,113,group(petal,'translate(78 0) scale(-1 1)'),[key(0,-14,10,.65,-25),key(28,-14,10,.65,-25),key(73,7,0,1.06,24),key(100,7,0,1.06,24)])
   s.plate('Pusat bunga',182,308,53,68,oval(26,39,15,21,'#ba9656',ink,2),flash(41,72))
 }),
 clip('pareto-80-20-lever','Token kerja penjilid bergeser pada tuas. Dua pekerjaan yang memakan enam jam menurunkan sisi kanan.',s=>{
   balance(s,'cream','Hari kerja penjilid','Dua tugas terlama',['page-facing-up','Lipat · 2 jam'],['books','Jahit + jilid · 6 jam'],'6 dari 8 jam kerja')
 }),
 clip('schooloflife-vintage-collage','Matahari kertas menjadi label piringan hitam pada posisi yang sama. Pendengar menoleh ketika jarum turun.',s=>{
   s.base('print','Kolase sore','Piringan senja',mountains(20,257,392,251)+oval(212,375,59,59,'#dba358'))
   s.plate('Piringan',91,254,243,243,oval(122,122,117,117,'#3b3936')+[105,96,85,76].map(r=>oval(122,122,r,r,'none','#655b50',2)).join('')+oval(122,122,55,55,'#dba358')+oval(122,122,5,5,ink),[key(0,0,0,.46,0,0),key(32,0,0,.46,0,0),key(60,0,0,1,30),key(100,0,0,1,95)])
   s.plate('Lengan pemutar',259,261,107,111,path('M91 7L72 70 16 93','none','#bda88a',8)+box(6,85,24,15,ink,3),[key(0,16,-19,1,-18,0),key(43,16,-19,1,-18,0),key(65),key(100)])
   s.prop('person',51,509,82,[key(0),key(67),key(80,0,-5,1,9),key(100,0,-5,1,9)])
 }),
 clip('stick-qa-history','Seorang figur mempertanyakan arah utara. Jarum kompas menetap dan peta ikut diputar.',s=>{
   s.base('sky','Tanya arah','Mana utara?',stick(32,326,1.24,true)+oval(312,318,55,55,paper,ink,3)+text(312,282,'U',14,ink,700,'middle'))
   s.plate('Peta',112,382,232,180,roadMap(0,0,232,180)+text(185,27,'U ↑',18),[key(0,0,0,1,-27),key(49,0,0,1,-27),key(81),key(100)])
   s.plate('Jarum',280,285,65,66,path('M32 2l8 32-8 27-9-27Z',orange,ink,2),[key(0,0,0,1,71),key(39,0,0,1,-8),key(55),key(100)])
 })
]
