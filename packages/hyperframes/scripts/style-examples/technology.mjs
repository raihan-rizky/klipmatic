import {box,oval,path,line,text,group,icon,tag,card,mountains,stand,ink,paper,orange,teal,yellow,blue} from './art.mjs'
import {clip,key,drift,enter,flash,wipe,zoom} from './scene.mjs'
import {arrow,photo,note,rotate,meter,countLabels} from './layouts.mjs'
import {network,travel,dot,race,balance,routeLine} from './data-art.mjs'

export default [
 clip('agent-swarm-orch','Pesanan toko roti mencapai pembuat, penghias, dan pengemas lalu menjadi sekotak kue.',s=>{
   const nodes=[[216,236,'memo','Pesanan'],[73,405,'cook','Buat'],[216,405,'shortcake','Hias'],[353,405,'package','Kemas'],[216,590,'birthday-cake','Siap diambil']]
   s.base('mint','Buku pesanan','Satu kue ulang tahun',network(nodes,[[0,1],[0,2],[0,3],[1,4],[2,4],[3,4]]))
   for(let i=1;i<=3;i++)dot(s,'Tugas '+i,[nodes[0],nodes[i],nodes[4]],['#d57951','#e4b65d','#438899'][i-1],20)
   s.plate('Kue siap',163,537,106,106,oval(53,53,51,51,'#f8e5bd')+icon('birthday-cake',5,3,96),flash(68,93))
 }),
 clip('ai-automation-pipeline','Foto vertikal melewati keputusan ukuran, menuju printer, lalu keluar sebagai kartu pos.',s=>{
   const nodes=[[78,264,'framed-picture','Foto'],[217,375,'straight-ruler','Vertikal?'],[104,523,'printer','Kartu pos'],[341,520,'file-folder','Album']]
   s.base('cream','Antrean percetakan','Dari foto ke kartu',network(nodes,[[0,1],[1,2],[1,3]]))
   s.plate('Foto bergerak',55,245,47,41,mountains(0,0,47,41),travel([[55,245],[193,354],[80,504]]))
   s.plate('Hasil cetak',161,517,197,120,card(0,0,189,109)+mountains(6,7,135,92)+line(151,26,182,26)+line(151,40,182,40),enter(-64,-20,62,89))
 }),
 clip('ai-risk-creature-fable','Tikus membayangkan genangan dan batu kering lalu melompat ke batu pilihannya.',s=>{
   s.base('sky','Fabel di tepi jalan','Lewat mana?',mountains(0,210,432,330)+oval(108,548,78,21,'#87b8ca')+oval(328,510,49,17,'#91a291')+tag(32,604,'Genangan')+tag(266,604,'Batu kering',teal))
   s.prop('mouse',151,370,114,[key(0),key(35,0,0,1,-7),key(53,50,-70,1.03,8),key(74,121,28),key(100,121,28)])
   s.plate('Dua kemungkinan',53,187,329,108,oval(67,57,61,45,paper)+icon('droplet',41,27,60)+oval(263,53,61,45,paper)+icon('rock',233,22,65),[key(0,0,8,.9,0,0),key(18),key(38),key(62,0,-15,.9,0,0),key(100,0,-15,.9,0,0)])
 }),
 clip('algorithm-manim-canvas','Rentang pencarian menyempit di rak benih alfabetis hingga bungkus Melati terangkat.',s=>{
   const seeds=['Aster','Bayam','Kacang','Melati','Tomat']
   s.base('cream','Rak benih A—Z','Cari: Melati',stand(15,482,401)+seeds.map((n,i)=>group(box(0,0,72,113,'#d4c89d',5)+icon(i===3?'blossom':'seedling',7,9,59)+text(35,93,n,14,ink,700,'middle'),`translate(${19+i*79} 363)`)).join(''))
   s.rect('Rentang kanan',248,352,156,4,'#c46439',enter(-137,0,13,40))
   s.plate('Melati ditemukan',257,362,76,116,box(0,0,72,113,'#e7daa9',5)+icon('blossom',5,6,61)+text(35,93,'Melati',15,ink,700,'middle'),[key(0),key(46),key(74,0,-86,1.18),key(100,0,-86,1.18)])
   countLabels(s,[[0,45,'5 bungkus'],[45,91,'Kacang → kanan'],[91,150,'Melati ditemukan']],31,578,375,27)
 }),
 clip('api-cost-showdown','Dua penawaran cetak zine ditimbang. Biaya jilid membuat paket kanan lebih mahal.',s=>{
   balance(s,'cream','Dua penawaran','Ongkos cetak',['open-book','Rp18.000'],['notebook','Rp18.000 + jilid'],'Jilid menambah Rp4.000')
 }),
 clip('branch-hardware-3d','Tuts ditekan pada papan musik mainan. Pulsa dari chip suara mencapai pengeras suara.',s=>{
   const keys=Array.from({length:8},(_,i)=>box(25+i*47,483,45,99,paper,4,ink,2)+(i%3!==2?box(54+i*47,484,20,53,ink,2):'')).join('')
   s.base('navy','Papan suara mainan','Satu tuts, satu nada',box(17,232,397,372,'#a5c9b4',23)+keys+box(104,300,101,84,'#374b49',8)+text(153,349,'SUARA',19,paper,700,'middle')+icon('speaker-high-volume',277,274,100)+routeLine([[85,477],[85,344],[114,344],[194,343],[249,343],[314,327]],teal,6))
   dot(s,'Sinyal',[[85,479],[85,344],[114,344],[194,344],[246,344],[314,327]],yellow,22)
   s.prop('musical-note',286,195,60,flash(64,87))
 }),
 clip('cinema-code-diff','Dua cuplikan fade memakai 500 dan 1000 milidetik. Penunjuk waktu memperlihatkan perbedaannya.',s=>{
   s.base('night','Diff animasi judul','Durasi fade',card(24,234,383,146,'#394052',12)+card(24,417,383,146,'#304c4d',12)+text(45,278,'−  fadeMs = 500',27,'#ffbd9d')+text(45,461,'+  fadeMs = 1000',27,'#a6e4be'))
   ;[0,1].forEach(i=>{const y=314+i*183;s.rect('Penggaris '+i,48,y,321,5,'#899594');s.rect('Waktu '+i,48,y-10,5,25,'#efc677',[key(0),key(i?86:45,310,0),key(100,310,0)],{easing:'linear'});s.label('Judul '+i,'Sore',52,y+16,140,20,paper,flash(1,i?84:43))})
 }),
 clip('cli-terminal-launch','Terminal mengekspor tiga foto lokal. Tiga cetakan muncul bersama jumlah file selesai.',s=>{
   s.base('navy','Ekspor album','Tiga foto perjalanan',card(19,206,395,200,'#182123',14)+text(40,263,'$ cetak album-pagi',23,'#b8e0aa',700,'start','monospace')+line(38,285,390,285,'#567666',2))
   s.label('Keluaran','3 foto tersimpan',40,308,346,25,'#f4d495',wipe(28,67))
   ;[['sunrise','Pagi'],['mountain','Bukit'],['sailboat','Danau']].forEach(([id,n],i)=>s.plate(n,23+i*131,454,126,135,photo(id,n,125,129),enter(0,44,12+i*15,55+i*14)))
 }),
 clip('intuitive-3d-physics','Magnet berputar di meja dan jarum kompas berputar mengikutinya.',s=>{
   s.base('mint','Meja fisika','Medan magnet',box(18,217,396,350,'url(#graph)')+oval(313,399,65,65,paper,ink,4)+text(314,354,'U',16,ink,700,'middle')+Array.from({length:4},(_,i)=>path(`M70 408q106 ${-190+i*35} 206 -14M70 411q105 ${180-i*34} 206 4`,'none','#82a99e',2)).join(''))
   s.plate('Magnet batang',43,364,155,67,box(1,6,76,52,'#ca6453',6)+box(76,6,76,52,'#446f94',6)+text(27,42,'U',21,paper)+text(103,42,'S',21,paper),rotate(99))
   s.plate('Jarum',268,387,92,24,path('M0 12l46-10v20Z','#bf563f')+path('M92 12L46 2v20Z',ink)+oval(46,12,5,5,yellow),rotate(94))
 }),
 clip('kinetic-data-poster','Rak sepeda tiga kampung menyusun ulang posisi saat jumlah perjalanan sore tercatat.',s=>{
   race(s,{theme:'mint',eyebrow:'Sepeda bersama',title:'Perjalanan kampung',labels:['Cemara','Pandan','Melati'],props:['bicycle','bicycle','bicycle'],values:[14,10,7],final:[19,28,12],unit:'Jumlah perjalanan',periods:['Pagi','Sore']})
 }),
 clip('llm-transformer-3d','Dua titik pada matriks halte menandai sambungan bus A dan B di Pasar.',s=>{
   s.base('cream','Jadwal bus kota','Ganti di Pasar',card(17,247,399,272)+['Kota','Pasar','Taman'].map((v,i)=>text(124+i*102,291,v,18,ink,700,'middle')).join('')+
     ['A','B'].map((v,i)=>text(44,367+i*83,v,28)+line(70,372+i*83,396,372+i*83,'#abb8a5',2)).join('')+icon('bus',35,548,95))
   ;[0,1].forEach(i=>s.plate('Sambungan '+i,205,332+i*83,43,43,oval(21,21,18,18,i?orange:teal)+oval(21,21,7,7,paper),flash(8+i*30,47+i*30)))
   s.label('Rute','A → Pasar → B',146,566,260,28,ink,enter(0,12,56,82))
 }),
 clip('local-vs-cloud-stack','Satu foto mengikuti rute album ponsel dan album awan. Jam menandai dua waktu tiba.',s=>{
   s.base('sky','Album perjalanan','Dua salinan',card(26,241,380,149)+card(26,425,380,149)+text(47,281,'Di perangkat',23)+text(47,467,'Di awan',23)+icon('mobile-phone',311,287,71)+icon('cloud',306,471,78)+arrow(66,332,298,332)+arrow(66,516,298,516))
   ;[0,1].forEach(i=>s.plate('Foto '+i,46,307+i*184,60,47,mountains(0,0,60,47),[key(0),key(i?82:47,241,0),key(100,241,0)],{easing:'linear'}))
   countLabels(s,[[0,70,'00.0 dtk'],[70,123,'00.8  •  lokal'],[123,150,'01.4  •  awan']],40,625,360,28)
 }),
 clip('old-vs-new-workflow','Dua kartu pos mulai sejajar. Cap tangan dan rol cetak meninggalkan tanda yang sama.',s=>{
   s.base('print','Percetakan kota','Dua cara mengecap',card(20,278,189,202)+card(223,278,189,202)+mountains(32,315,158,93)+mountains(236,315,157,93)+text(39,449,'Cap tangan',20)+text(240,449,'Rol cetak',20))
   s.plate('Cap tangan',63,216,111,94,oval(53,27,21,22,'#875d43')+box(39,37,29,37,'#a4754d',5)+box(11,66,84,23,ink,5),[key(0),key(38,0,49),key(63,0,-24),key(100,0,-24)])
   s.plate('Rol',244,266,83,57,box(4,9,69,37,teal,15)+line(50,7,72,-4,ink,5),drift(77,0))
   s.label('Cap A','POS',137,292,57,19,orange,flash(37,64));s.label('Cap B','POS',338,292,59,19,orange,flash(49,79))
 }),
 clip('prompt-to-profit-loop','Slip pesanan mengitari roda, glasir, dan rak. Secangkir keramik selesai lalu slip kembali ke roda.',s=>{
   const n=[[90,364,'amphora','Roda'],[331,364,'artist-palette','Glasir'],[213,560,'hot-beverage','Rak']]
   s.base('peach','Bengkel keramik','Satu cangkir',network(n,[[0,1],[1,2],[2,0]]))
   s.prop('memo',59,283,58,travel([[59,283],[294,283],[182,485],[59,283]]))
 }),
 clip('side-hustle-scoreboard','Papan festival menghitung pilihan tiga rasa es krim. Mangga menyalip cokelat.',s=>{
   race(s,{theme:'peach',eyebrow:'Festival es krim',title:'Pilihan pengunjung',labels:['Cokelat','Mangga','Stroberi'],props:['chocolate-bar','mango','strawberry'],values:[13,8,7],final:[16,22,12],unit:'Suara pengunjung',periods:['Siang','Hasil akhir']})
 }),
 clip('stat-chart-race','Batang genre bacaan berpindah urutan antara Senin dan Jumat. Sampul bergerak bersama labelnya.',s=>{
   race(s,{theme:'sky',eyebrow:'Perpustakaan kota',title:'Buku yang dipinjam',labels:['Novel','Komik','Sains'],props:['blue-book','orange-book','green-book'],values:[8,5,3],final:[13,18,9],unit:'Peminjaman',periods:['Senin','Jumat']})
 }),
 clip('system-arch-iso','Di lantai kafe isometrik, nota menuju dapur dan tanda siap kembali saat cangkir tiba di kasir.',s=>{
   const floor=path('M20 454l190-168 204 136-191 164Z','#dfc59f',ink,3)+path('M20 454V390l190-166v62Z','#9da890')+path('M210 224l204 134v64L210 286Z','#c1bba1')
   s.base('cream','Kafe sudut','Pesanan di lantai kafe',floor+icon('desktop-computer',55,371,99)+icon('cook',270,310,86)+text(48,520,'Kasir',20)+text(303,453,'Dapur',20)+arrow(141,423,291,370,teal))
   s.prop('memo',109,385,56,[key(0),key(43,169,-56),key(54,169,-56,.8,0,0),key(100,169,-56,.8,0,0)])
   s.prop('hot-beverage',271,341,74,[key(0,0,0,1,0,0),key(43,0,0,1,0,0),key(58),key(85,-151,81),key(100,-151,81)])
 }),
 clip('tool-stack-blueprint','Lapisan kamera saku terpisah sepanjang rel lalu lubang lensa kembali berimpit.',s=>{
   s.base('navy','Cetak biru kamera','Sumbu lensa',box(15,206,402,405,'url(#graph)')+line(40,485,389,319,'#9cd1c1',2,'7 6'))
   ;[['#6c8e94','Layar'],['#c6a568','Pelat'],['#6e9293','Bodi']].forEach(([c,label],i)=>s.plate(label,130,348,172,128,box(4,12,161,100,c,12,'#e7e1c9',3)+(i!==0?oval(88,60,35,35,'#244350','#abc5bc',5):box(19,25,129,71,'#263e4a',5))+text(85,124,label,13,paper,700,'middle'),[key(0),key(46,(i-1)*91,(1-i)*60),key(68,(i-1)*91,(1-i)*60),key(94),key(100)]))
 },82)
]
