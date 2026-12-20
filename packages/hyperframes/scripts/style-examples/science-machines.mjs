import {box,oval,path,line,text,group,icon,tag,card,stand,ticks,mountains,roadMap,ink,paper,teal,orange,yellow} from './art.mjs'
import {clip,key,drift,flash,enter,wipe,zoom} from './scene.mjs'
import {arrow,wheel,floorplan,meter,rotate} from './layouts.mjs'
import {dot,travel,routeLine} from './data-art.mjs'
import {arch} from './documentary.mjs'
import {sewing} from './mechanisms.mjs'

const torchLens=oval(47,48,39,43,'#82918b',ink,3)+oval(45,47,30,34,'#b6dcdb','#6f9f9b',4)+oval(37,34,9,14,'#e5f0d9')
const waterways=path('M18 16h101q17 0 23 20l16 83 94-65 24 24-99 103q-18 21-43 21H51q-26 0-29-28Z','#95b0a0',ink,4)+path('M36 78h80l13 84-7 16H48Z','#86c4cc')+path('M24 43q-58-31-47 45t66 36','none',ink,8)
const bridge=path('M4 104h330v11H4Z','#a18a72',ink,3)+path('M19 102l48-59 57 59 54-58 55 58 54-59 34 59M68 44h219','none',ink,5)+box(34,117,19,52,'#a19981')+box(283,117,19,52,'#a19981')

export default [
 clip('exploded-3d','Senter terurai sepanjang satu poros. Irisan memperlihatkan kontak baterai sebelum lensa dan tutup dipasang.',s=>{
   s.base('navy','Meja perakitan','Di dalam senter',line(35,401,404,401,'#9bc3b5',2,'8 6')+text(45,592,'Lensa',20,paper)+text(265,592,'Baterai',20,paper))
   const body=box(0,12,174,79,'#558a7e',14,ink,3)+box(19,24,132,52,'#233f42',9)+box(48,37,78,23,'#a7aa93',5)+box(122,43,10,12,yellow)
   const phase=dx=>[key(0),key(39,dx),key(64,dx),key(91),key(100)]
   s.plate('Rumah dan kontak',133,354,175,99,body)
   s.plate('Reflektor',105,350,92,100,torchLens,phase(-72))
   s.plate('Baterai',191,378,91,47,box(0,7,79,30,'#d7ac59',6)+box(76,15,10,14,'#bfc3af')+text(17,29,'+',21),phase(92))
   s.plate('Tutup',291,359,45,83,box(1,8,38,67,'#597d74',8,ink,3)+line(11,12,11,70,ink,2),phase(76))
 },80),
 clip('globaldata-3d-scale','Kereta mini melintas di depan figur mainan. Sebuah tiket nyata masuk bingkai sebagai pembanding.',s=>{
   s.base('peach','Meja miniatur','Besar atau kecil?',stand(18,513,396)+line(28,495,406,495,ink,3)+icon('person-standing',181,379,97)+ticks(39,595,334,12))
   s.prop('locomotive',23,398,108,drift(115,0))
   s.plate('Tiket pembanding',246,289,154,194,card(0,0,148,181,'#f7d392',6)+text(16,44,'TIKET',27)+line(12,69,132,69,ink,2,'4 4')+text(15,112,'KA 07',26)+text(15,148,'Bandung',18),enter(96,-34,34,76))
 }),
 clip('heritage-architecture-walk','Pintu biru pada denah museum mengantar ke galeri. Satu lukisan besar berada di balik pintu yang sama.',s=>{
   s.base('cream','Museum kecil','Lewat pintu biru',group(floorplan(329,288),'translate(51 256)')+box(194,345,21,53,'#487797',3)+tag(31,619,'Galeri utama'))
   s.plate('Ruang lukisan',46,235,342,338,box(0,0,341,337,'#dfcfae')+path('M0 337l54-52h229l58 52Z','#a88b67')+box(24,108,48,170,'#487797',3)+box(113,54,192,145,'#8b6848',3)+mountains(123,65,172,123),[key(0,0,0,.18,0,0),key(25,0,0,.2,0,0),key(75),key(100)])
 }),
 clip('hoog-3d-monolith','Satu irisan membuka sisi lengkung batu. Penopang tetap terlihat saat tampak utuh kembali.',s=>{
   s.base('print','Batu dan beban','Penopang lengkung',arch(35,249,359,303)+line(25,555,407,555,ink,3))
   s.plate('Irisan tumpuan',53,333,126,172,box(0,0,112,162,'#ddc399',4,ink,2)+[0,1,2,3,4].map((i)=>line(0,i*30+15,110,i*30+15,'#806b50',3)+line(i%2?30:70,i*30+15,i%2?30:70,i*30+45,'#806b50',3)).join(''),[key(0,0,0,1,0,0),key(25,0,0,1,0,0),key(50),key(72),key(93,0,0,1,0,.15),key(100,0,0,1,0,.15)])
   s.label('Label','Tumpuan',63,610,250,26,ink,flash(20,53))
 },85),
 clip('industrial-flow-cutaway','Dalam irisan penyiram, pita air bergerak dari wadah ke cerat dengan dinding terlihat sepanjang gerak.',s=>{
   s.base('mint','Kebun • penampang','Air menuju cerat',group(waterways,'translate(73 288)')+tag(54,600,'Wadah')+tag(269,600,'Cerat'))
   s.plate('Pita aliran',103,363,236,105,path('M5 60q53 49 91 1t67-8l67-49','none','#4b98ae',9),wipe(10,78))
   s.prop('droplet',334,343,36,[key(0,0,0,.4,0,0),key(59,0,0,.4,0,0),key(70),key(93,12,72,.8),key(100,12,72,.8,0,0)])
 }),
 clip('kurzgesagt-cosmos','Napas mengenai jendela dingin. Embun muncul, dua tetes menyatu dan meluncur ke bawah.',s=>{
   s.base('sky','Pagi yang dingin','Embun di kaca',box(40,205,353,372,'#9b8060',8)+mountains(53,218,327,346)+line(218,218,218,561,'#937d61',8))
   s.plate('Kabut napas',75,286,278,174,oval(135,87,132,77,'#f1f9edbb')+oval(115,92,98,57,'#f1f9ed99'),flash(4,44))
   s.prop('droplet',164,329,48,[key(0,0,0,.1,0,0),key(39),key(57,20,23,.9),key(64,20,23,.4,0,0),key(100,20,23,.4,0,0)])
   s.prop('droplet',204,350,49,[key(0,0,0,.1,0,0),key(45),key(65,-13,11,1.22),key(94,-14,119,1.1),key(100,-14,119,1.1)])
 }),
 clip('lesics-engineering-3d','Roda sepeda memutar dinamo di tepinya. Penanda fase dan lampu depan menyala bersamaan.',s=>{
   s.base('navy','Sepeda malam','Putaran jadi cahaya',box(19,215,393,373,'#d1d9c4',11)+path('M187 413l68-114 91 19','none','#71887b',9)+box(234,319,31,75,'#728887',8)+path('M259 340q43-49 68-6','none',ink,3)+tag(31,619,'Dinamo'))
   s.plate('Roda',61,319,194,194,wheel(96,96,87)+oval(96,34,6,6,orange),rotate(320))
   s.plate('Rotor',223,371,47,47,wheel(23,23,18),rotate(-320))
   s.plate('Sorot lampu',287,284,117,99,path('M26 48l86-32v68Z','#f4cd68')+box(1,32,30,32,ink,7),[key(0,0,0,1,0,.12),key(24),key(39,0,0,1,0,.52),key(64),key(100)])
 }),
 clip('machine-cutaway-3d','Roda tangan, engkol, dan batang jarum bergerak sesuai sambungannya saat benang membentuk jahitan.',sewing,94),
 clip('motorsport-crash-replay','Pemutaran ulang seluncur membekukan tikungan. Kursor grafik mencapai lembah kurva laju tepat pada belokan.',s=>{
   const pts=[[79,376],[126,325],[204,293],[260,316],[293,372],[245,441],[163,463]]
   s.base('sky','Ulang gerak seluncur','Laju di tikungan',card(18,195,396,320,'#d8e0cf')+routeLine(pts,'#8fa798',7)+meter(30,548,372,94,[[0,.8],[.27,.62],[.5,.23],[.71,.53],[1,.84]])+text(33,678,'Laju terhadap waktu',19))
   s.prop('roller-skate',50,337,71,[key(0),key(22,66,-67),key(42,143,-81),key(55,143,-81),key(70,209,-24),key(86,173,67),key(100,91,91)])
   s.rect('Kursor waktu',39,557,3,75,'#c76d44',[key(0),key(42,174,0),key(55,174,0),key(100,342,0)])
 },74),
 clip('nasa-cosmos-sim','Satelit melalui titik terdekat pada orbit elips saat grafik jaraknya mencapai dasar.',s=>{
   const pts=[[91,371],[150,310],[265,316],[323,372],[276,431],[166,440],[91,371]]
   s.base('night','Panel orbital','Jarak satelit',oval(213,374,122,68,'none','#98b7c2',3)+oval(153,375,29,29,'#84aaa0')+meter(34,524,357,90,[[0,.15],[.25,.61],[.5,.98],[.74,.62],[1,.15]],orange)+text(36,649,'Jarak terhadap planet',20,paper))
   s.prop('satellite',59,336,67,travel(pts,94))
   s.rect('Jarak saat ini',48,534,3,73,'#c56148',[key(0),key(94,330,0),key(100,330,0)])
 }),
 clip('nautical-diagram-cutaway','Balok dimasukkan ke perahu mainan. Garis cat perahu turun terhadap permukaan air yang tetap.',s=>{
   s.base('sky','Bak air • percobaan','Garis air',box(14,254,404,319,'#e6eedf',14)+box(20,446,392,121,'#acd4d2')+line(20,446,412,446,'#3b8886',3)+text(28,635,'Permukaan tetap',23))
   const down=[key(0),key(29),key(71,0,28),key(100,0,28)]
   s.plate('Lambung perahu',61,360,309,142,path('M3 41h299l-53 72H56Z','#b08a62',ink,4)+path('M24 55h256l-30 38H59Z','#e1cba1',ink,2)+line(58,87,254,87,'#ba564d',4),down)
   s.plate('Muatan',132,235,124,87,box(0,10,54,58,'#cd8658',5)+box(57,4,60,64,'#7eab96',5),[key(0),key(32,0,111),key(69,0,151),key(100,0,151)])
 }),
 clip('organ-physiology-anim','Air irigasi membelah dua. Inset mengikuti aliran cabang kanan sampai ke bunga yang disiram.',s=>{
   const trunk=path('M77 254v119l102 52 115-110m-115 110 125 89','none','#769782',28)+path('M77 254v119l102 52 115-110m-115 110 125 89','none','#c2d8ca',18)
   s.base('cream','Taman • irigasi','Dua cabang air',trunk+icon('tulip',292,250,75)+icon('seedling',297,468,66))
   dot(s,'Paket air',[[77,268],[77,370],[178,425],[230,374],[292,317]],'#4ca1b1',21)
   s.plate('Tujuan cabang',193,514,201,100,card(0,0,194,93,'#dce5c9',12)+icon('tulip',8,4,76)+text(90,54,'Petak A',23),enter(32,17,56,86))
 }),
 clip('pharma-moa-whiteboard','Dua bagian gesper ransel bertemu. Tanda berubah menjadi Terkunci ketika kait masuk.',s=>{
   s.base('print','Meja kerja','Kait ransel',card(21,230,391,308,'#dfd9be',16)+line(37,393,393,393,'#9aa396',2,'5 7'))
   const male=box(0,25,63,49,'#688779',5)+path('M57 21h43l22 11-19 6H71v24h33l19 7-21 12H57Z','#354c46',ink,3)+box(65,46,51,8,ink)
   s.plate('Kait',19,338,134,100,male,[key(0),key(68,93,0),key(100,93,0)])
   s.plate('Rumah kait',266,342,138,91,box(0,12,91,68,'#526b61',11,ink,4)+box(9,26,17,37,ink,4)+box(92,25,42,43,'#688779',3),[key(0),key(68,-65,0),key(100,-65,0)])
   s.label('Status awal','Terbuka',129,589,211,31,ink,undefined,{end:92})
   s.label('Status kait','✓  Terkunci',101,589,255,31,teal,flash(0,37),{start:92})
 }),
 clip('science-scale-journeys','Takik pada daun yang sama mengikat tampak cabang, urat daun, lalu seluruh tajuk.',s=>{
   const leaf=path('M5 101Q25 20 112 4l-2 35-14 5 12 6q-13 59-103 51Z','#80a16b',ink,2)+path('M5 101L95 20m-61 58 9-31m12 12 28-4','none','#d1d8a5',3)
   s.base('mint','Pengamatan pohon','Jejak pada daun',path('M27 522q103-10 167-86t185-91','none','#867256',14)+icon('deciduous-tree',277,203,108))
   s.plate('Daun bertakik',162,343,128,116,leaf,[key(0),key(39,-9,4,2.01),key(61,-9,4,2.01),key(91,41,-30,.62),key(100,41,-30,.62)])
   s.plate('Penanda takik',188,326,130,68,arrow(120,5,77,38,orange,3)+text(14,60,'Takik daun',17),flash(23,55))
 }),
 clip('speculative-ship-systems','Rangka, roda, dan penggerak sepeda terpisah. Jejak mengikuti rantai sampai poros belakang sebelum dirakit.',s=>{
   const spread=(dx,dy)=>[key(0),key(37,dx,dy),key(68,dx,dy),key(91),key(100)]
   s.base('cream','Bengkel sepeda','Jalur penggerak',box(20,219,394,345,'url(#graph)'))
   s.plate('Dua roda',42,335,344,161,wheel(79,80,68)+wheel(265,80,68),spread(0,41))
   s.plate('Rangka',89,294,238,159,path('M32 123l64-88 46 88H32L178 34l38 89M90 35l-9-20h-30m110 20 11-20h25','none',teal,9),spread(0,-43))
   s.plate('Rantai',109,387,150,55,path('M14 29l110-21q24 9 8 26L16 40q-16 0-2-11Z','none','#a67442',5)+oval(124,22,15,15,'none',ink,2),spread(0,6))
 },87),
 clip('structural-load-sketch','Truk mainan berada di jembatan model. Garis menelusuri beban dari dek sampai ke dua penyangga.',s=>{
   s.base('print','Sketsa jembatan','Dari dek ke tumpuan',group(bridge,'translate(47 339)')+box(23,228,387,328,'url(#graph)'))
   s.prop('delivery-truck',42,366,83,drift(128,0))
   s.plate('Jalur beban',80,400,277,144,path('M125 1v38H4v64m121-64h121v64','none',orange,5)+arrow(4,79,4,110,orange)+arrow(246,79,246,110,orange),wipe(41,86))
 }),
 clip('wealth-scale-skyscraper','Panjang bus di tepi trotoar menjadi satuan pembanding. Pandangan melebar ke satu ruas jalan.',s=>{
   s.base('sky','Ukuran kota','Sepanjang satu blok',roadMap(18,206,397,350)+box(32,373,369,81,'#687e7f')+line(32,422,397,422,paper,3,'11 9')+ticks(38,526,354,12))
   s.plate('Bus dan ukuran',36,335,122,112,icon('bus',6,0,110)+line(7,99,114,99,orange,3),[key(0,109,6,2.18),key(62),key(100)])
   s.plate('Bus pembanding',151,337,250,111,icon('bus',0,0,109)+icon('bus',120,0,109)+line(3,98,229,98,orange,3),wipe(48,87))
   s.label('Ukuran blok','≈ 3 panjang bus',46,616,340,27)
 })
]
