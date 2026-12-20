import {box,oval,path,line,text,group,icon,card,tag,ticks,pin,roadMap,ink,paper,teal,orange,yellow} from './art.mjs'
import {clip,key,drift,enter,flash,wipe,zoom} from './scene.mjs'
import {arrow,floorplan,photo,note,stick,rotate,countLabels} from './layouts.mjs'
import {routeLine,travel,dot} from './data-art.mjs'
import {mapPage,city,islands,relief,lens,area,contour,island} from './cartography.mjs'

export default [
 clip('3d-globe-network','Panggilan dari Pulau Nila masuk ke penampang kabel laut dan sampai di ponsel Pulau Sari.',s=>{
   mapPage(s,'sky','Telepon antarpulau','Suara di seberang',islands(),'Kabel laut • Nila ke Sari',pin(95,386,'Nila')+pin(334,450,'Sari'))
   const pts=[[91,397],[143,492],[209,516],[282,502],[334,457]]
   s.plate('Kabel bawah laut',34,432,353,131,box(0,38,353,77,'#42748b',8)+path('M0 77q78 54 147 22t206-33','none','#e9be7b',12)+text(17,62,'PENAMPANG',13,paper),enter(0,27,6,40))
   dot(s,'Sinyal panggilan',pts,yellow,21);s.prop('mobile-phone-with-arrow',301,382,69,flash(65,93))
 }),
 clip('ancient-civ-mapboard','Peta lembah mendekat ke pasar tembikar. Jembatan batu mengikat rute dagang dan inset.',s=>{
   mapPage(s,'print','Atlas lembah','Pasar tembikar',relief(),'Lembah Arum • jalur pasar',routeLine([[69,486],[138,440],[220,450],[303,345]],'#9c593c')+pin(208,448,'Jembatan'))
   s.plate('Jembatan batu',167,399,94,65,path('M0 18h91v32H71a23 22 0 0 0-46 0H0Z','#a18c70',ink,2))
   lens(s,234,256,icon('amphora',37,25,75),-74,93,'Pasar')
 }),
 clip('battle-map-tactics','Penumpang feri berkumpul di percabangan dan menyebar ke dua gerbang festival.',s=>{
   const a=[[70,477],[145,432],[210,419],[246,337],[319,306]],b=[...a.slice(0,3),[287,457],[345,467]]
   mapPage(s,'mint','Festival dermaga','Dua gerbang',city(),'Gelombang penumpang',routeLine(a,teal,4)+routeLine(b,orange,4)+pin(318,308,'Barat')+pin(338,466,'Timur'))
   for(const [i,p]of [a,b,a,b].entries()){
     const dx=i%2*9,dy=i*4
     s.plate('Rombongan '+i,p[0][0]+dx,p[0][1]+dy,26,23,oval(7,8,6,6,i%2?orange:teal)+oval(19,15,5,5,i%2?orange:teal),travel(p,76+i*5))
   }
 }),
 clip('bazbattles-war-parchment','Garis kontur muncul di atas kertas lalu jalur tinta menghubungkan pondok dan gardu pandang.',s=>{
   mapPage(s,'print','Peta medan','Menuju puncak',box(22,203,386,363,'#e9d8ae'),'Bukit Kertas • jalur kaki')
   s.plate('Kontur',22,203,386,363,contour(0,0,386,363),wipe(3,48))
   const trail=path('M7 176q60 12 70-37t61-9q48 20 58-21t72-67','none','#91543e',5,'stroke-dasharray="8 4"')
   s.plate('Jalur tinta',51,271,309,222,trail+icon('hut',0,155,56)+icon('triangular-flag',246,7,54),wipe(37,84))
 }),
 clip('border-microcartography','Lensa mengikuti batas kebun bersama dan berhenti pada gerbang dua petak tetangga.',s=>{
   mapPage(s,'cream','Kebun bersama','Gerbang dua petak',city(),'Petak melati • petak serai',
     path('M79 311l109-28 52 86-68 70-96-26Z','#acc492',teal,3)+path('M188 283l101-3 52 94-101-5Z','#d7c996','#927a50',3))
   lens(s,164,304,path('M29 88V60l84-21v50','none','#82664d',5)+line(29,72,113,53,'#82664d',5),-87,44,'Gerbang')
 }),
 clip('eastory-frontline-map','Dua tahun pada peta memperlihatkan perluasan taman di bekas parkir. Air mancur tetap di tengah.',s=>{
   mapPage(s,'mint','Rencana taman','Taman bertambah',city(),'Batas kebun kota')
   area(s,'Kawasan taman',[[65,392],[167,302],[222,347],[207,444],[110,469]],[[65,392],[167,302],[348,315],[351,444],[110,469]],'#97b780')
   s.prop('fountain',134,324,86);countLabels(s,[[0,64,'2023'],[64,150,'2026']],281,620,119,30)
 }),
 clip('empire-territory-timelapse','Toko bunga kedua memperluas jangkauan. Sebuah rumah di tepi peta menerima buket pertamanya.',s=>{
   mapPage(s,'cream','Pengantaran bunga','Sampai ke rumah',city(),'Jangkauan dua toko')
   s.plate('Cakupan',69,287,278,222,oval(72,104,69,67,'#79ad8b88',teal,3)+oval(180,91,84,81,'#91bd8a77',teal,3),zoom(1.28))
   s.prop('bouquet',83,353,64,travel([[83,353],[177,331],[247,389],[294,401]]))
   s.plate('Rumah penerima',286,366,76,77,icon('house-with-garden',0,0,75))
 }),
 clip('flotilla-track-diagram','Posisi roda sepeda dicatat tiap ketukan. Lingkar ukur memperlihatkan lengkung belok di lapangan.',s=>{
   const pts=[[52,490],[114,490],[168,479],[217,457],[246,408],[249,323],[249,260]]
   mapPage(s,'sky','Lapangan latihan','Jejak roda',box(22,203,386,363,'#c6d5bc')+routeLine(pts,'#fff6df',10)+pts.map(([x,y])=>oval(x,y,6,6,ink)).join(''),'Satu titik tiap detik')
   s.prop('bicycle',33,445,79,travel(pts))
   s.plate('Radius belok',146,382,111,110,oval(53,52,47,47,'none',orange,4)+line(53,52,98,52,orange,3),flash(41,75))
 },90),
 clip('geo-puzzle-diagram','Dua potongan peta taman berpisah di sungai. Inset menunjukkan jembatan lalu kedua tepi menyatu.',s=>{
   mapPage(s,'mint','Teka-teki taman','Sambung tepinya',box(22,203,386,363,'#a7cbd1'),'Jembatan pejalan kaki')
   const parts=[path('M0 0h132l-18 50 32 51-40 62 29 52-17 55H0Z','#bfcf9c',ink,2),path('M14 0h167v270H3l17-55-29-52 40-62-32-51Z','#d8d0a2',ink,2)]
   parts.forEach((a,i)=>s.plate('Tepi '+i,68+i*128,243,184,273,a+path('M12 110l68 18 59-6','none','#f9efd2',6),[key(0),key(36,i?35:-35),key(61,i?35:-35),key(90),key(100)]))
   lens(s,182,322,icon('bridge-at-night',34,26,78),-20,14,'Jembatan',28)
 }),
 clip('geohistory-map-chronicle','Bendera pasar desa Nila menyala menurut jam buka pada satu kisi peta pulau.',s=>{
   mapPage(s,'cream','Pasar pulau','Pagi di tiga desa',islands(),'Waktu buka pasar')
   ;[[75,366,'06.00'],[182,301,'07.00'],[304,430,'08.00']].forEach(([x,y,t],i)=>s.plate(t,x,y,87,63,icon('triangular-flag',0,0,46)+text(38,52,t,17),flash(3+i*22,35+i*22)))
 }),
 clip('geopolitics-chokepoint','Peta jalur sepeda mendekat ke jembatan kecil. Ujung jalur dan ukuran bentang mengikuti pembesaran.',s=>{
   mapPage(s,'print','Jalur sepeda','Satu penghubung',city(),'Bentang jembatan • 12 m')
   s.plate('Jembatan dan jalur',54,269,309,222,path('M8 173l73-29 74-54 111-40','none',orange,8)+path('M111 127l56-40m-61 30 57-41','none',ink,5)+text(128,73,'12 m',22)+icon('bicycle',31,101,62),zoom(1.47,9,5))
 }),
 clip('metro-line-growth','Rel trem tumbuh dari depo ke pasar lalu ke museum. Stasiun menetap saat tahun berubah.',s=>{
   const pts=[[66,466],[139,417],[215,417],[277,332],[350,305]]
   mapPage(s,'sky','Trem kota','Rel yang tumbuh',city(),'Depo → Pasar → Museum')
   s.plate('Lintasan',42,267,339,231,routeLine(pts.map(([x,y])=>[x-42,y-267]),'#b95c43',9),wipe(6,84))
   ;[[66,466,'Depo'],[215,417,'Pasar'],[350,305,'Museum']].forEach(([x,y,n],i)=>s.plate(n,x-12,y-35,80,53,oval(12,35,8,8,paper,ink,3)+text(4,20,n,15),flash(i*25,28+i*25)))
   countLabels(s,[[0,50,'2014'],[50,98,'2019'],[98,150,'2026']],283,620,110,29)
 }),
 clip('nation-animated-chronicle','Atlas jalan kaki terbuka satu panel lagi. Sungai menyambung di lipatan menuju kampung berikutnya.',s=>{
   mapPage(s,'print','Atlas jalan kaki','Seberangi lipatan',box(22,203,386,363,'#b5a991'),'Sungai sebagai penunjuk')
   s.plate('Halaman kiri',29,217,185,322,roadMap(0,0,185,322)+text(14,299,'Kampung Hulu',16))
   s.plate('Halaman kanan',214,217,183,322,roadMap(-183,0,366,322)+text(14,299,'Kampung Hilir',16),wipe(17,80))
   s.rect('Lipatan',211,218,4,319,'#927e62')
 }),
 clip('naval-convoy-chart','Feri berpindah dari satu pulau ke pulau lain dengan jejak yang memudar dan bayangan awan yang melintas.',s=>{
   mapPage(s,'sky','Feri antarpulau','Menyeberang ke Sari',islands(),'Jalur feri pagi')
   s.plate('Jejak air',86,384,238,78,path('M0 6q84 7 116 38t116 12','none','#e7f3e5',7,'stroke-dasharray="7 6"'),wipe(6,87))
   s.prop('ferry',61,342,75,travel([[61,342],[112,351],[177,372],[236,388],[288,382]]))
   s.prop('cloud',58,224,103,drift(135,27))
 }),
 clip('ops-room-track','Sapuan radar cuaca menandai awan hujan di kota dan tanjung saat berkas melewatinya.',s=>{
   const circles=[44,82,123,152].map(r=>oval(215,410,r,r,'none','#739b89',2)).join('')
   s.base('forest','Stasiun cuaca','Hujan di pesisir',oval(215,410,159,159,'#173e37')+circles+line(56,410,373,410,'#749d8b')+line(215,251,215,569,'#749d8b')+text(40,623,'Kota',21,paper)+text(298,623,'Tanjung',21,paper))
   s.plate('Berkas radar',62,257,306,306,path('M153 153L153 2A151 151 0 0 1 224 19Z','#a2d79266')+line(153,153,224,19,'#d0e6b1',3),rotate(264))
   ;[[265,317],[119,430]].forEach(([x,y],i)=>s.plate('Hujan '+i,x,y,62,55,icon('cloud-with-rain',0,0,55),flash(13+i*31,41+i*31)))
 }),
 clip('oversimplified-history-stage','Pendaki membuka peta. Garpu jalur yang terlewat disorot sebelum ia membalik petunjuk arah.',s=>{
   mapPage(s,'mint','Komik jalur bukit','Belokan yang lewat',relief(),'Periksa simpang di peta')
   s.plate('Pendaki',38,378,120,142,stick(5,6,1.25,true)+icon('world-map',43,34,75),[key(0),key(34,0,0,.82),key(68,0,0,.82),key(100,0,0,1.05)])
   s.plate('Simpang',155,292,189,142,routeLine([[8,121],[66,79],[116,19]],teal,7)+routeLine([[66,79],[166,58]],orange,6)+text(89,106,'Simpang',17),wipe(17,57))
   s.plate('Penunjuk',257,425,96,65,path('M3 17h52V6l33 24-33 24V42H3Z',orange,ink,2),[key(0),key(60),key(87,0,0,1,170),key(100,0,0,1,170)])
 }),
 clip('polity-year-morph','Batas kebun buah berpindah antar-tahun. Lensa memperbesar baris pohon yang baru ditanam.',s=>{
   mapPage(s,'cream','Catatan kebun','Baris pohon baru',city(),'2022 → 2026')
   area(s,'Petak kebun',[[86,324],[223,301],[253,433],[95,464]],[[86,324],[320,280],[351,431],[95,464]],'#a6bc86')
   s.plate('Baris pohon',103,332,157,107,Array.from({length:6},(_,i)=>icon('deciduous-tree',i%3*47,Math.floor(i/3)*47,45)).join(''))
   lens(s,232,314,icon('deciduous-tree',38,25,73),-26,17,'Baris baru',47)
 }),
 clip('rise-fall-map-essay','Penjual buku bersepeda ke halte baru. Peta berikutnya menambahkan kampung itu ke rute pustaka.',s=>{
   mapPage(s,'print','Pustaka keliling','Kampung berikutnya',city(),'Rute buku • 2024–2026')
   const p=[[51,478],[139,445],[216,385],[293,321]]
   s.plate('Rute baru',45,300,288,200,routeLine(p.map(([x,y])=>[x-45,y-300]),orange,6),wipe(9,79))
   s.prop('woman-biking',27,413,94,travel(p));s.prop('books',283,287,73,flash(64,94))
 }),
 clip('siege-fortress-diagram','Denah pustaka menjadi penampang dua lantai. Tangga kuning menghubungkan ruang baca dan rak.',s=>{
   s.base('sky','Denah pustaka','Dua lantai',card(23,218,385,341)+group(floorplan(317,249),'translate(54 254)'))
   const floors=box(7,20,324,226,'#f1e5c7',3,ink,4)+line(8,130,330,130,ink,5)+icon('books',44,35,75)+icon('chair',63,162,67)+path('M177 217h16v-17h16v-17h16v-17h16v-17h16v-17h16','none','#c89637',8)+text(175,82,'Rak buku',21)+text(104,239,'Ruang baca',16)
   s.plate('Penampang pustaka',51,255,338,253,floors,wipe(22,79))
 }),
 clip('spotlight-map-flyover','Sorot menyusuri punggung bukit dan berhenti di tempat jalur berbelok mengitari lereng.',s=>{
   mapPage(s,'forest','Catatan penjelajah','Mengitari lereng',relief(),'Belokan di punggung bukit')
   const p=[[53,480],[111,445],[179,428],[207,363],[253,329],[328,347]]
   s.plate('Jalur',45,297,294,204,routeLine(p.map(([x,y])=>[x-45,y-297]),'#98573c',6),wipe(6,83))
   s.plate('Sorotan',21,435,92,88,oval(46,44,39,39,'#ffe29b59','#e4ae45',3),travel(p.slice(0,4),67))
 })
]
