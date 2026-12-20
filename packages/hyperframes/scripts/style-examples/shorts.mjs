import {box,oval,path,line,text,group,icon,card,tag,stand,mountains,ink,paper,teal,orange,yellow} from './art.mjs'
import {clip,key,drift,enter,flash,wipe,zoom} from './scene.mjs'
import {countLabels,rowOfIcons,photo} from './layouts.mjs'

export default [
 clip('casually-minimal-doodle','Kucing mendorong pensil dari meja dan menatap lurus ketika pensil menggelinding di bawahnya.',s=>{
   const cat=path('M31 99Q10 73 21 52L17 15l28 16q22-9 43 1l27-23-2 43q15 21-1 50q-6 37-54 38Q32 137 31 99Z','#faf3db',ink,4)+line(37,65,50,65)+line(79,65,92,65)+path('M58 75l8 3-6 5Z',ink)+path('M20 91L3 85m12 21L2 109m99-20 16-6','none',ink,2)
   s.base('cream','Cerita meja gambar','Bukan aku.',stand(26,426,267)+group(cat,'translate(100 253) scale(1.2)'))
   s.plate('Kaki kucing',202,375,61,45,oval(27,23,23,15,paper,ink,3),[key(0),key(23,26,4),key(34),key(100)])
   s.plate('Pensil',237,401,104,25,box(2,9,78,10,'#bd6a42',2)+path('M80 9l18 5-18 5Z','#8d7653'),[key(0),key(19),key(32,42,0),key(47,72,105,1,52),key(61,66,186,1,114),key(84,32,197,1,180),key(100,32,197,1,180)])
 },82),
 clip('day30-challenge-tracker','Halaman latihan berganti sampai jejak sepatu berhenti pada lari lima kilometer pertama.',s=>{
   s.base('mint','Jurnal latihan','Lima kilometer',card(47,223,338,339,'#fff8e7',13)+box(47,223,338,52,teal,12)+text(72,258,'DESEMBER',21,paper)+stand(48,581,338))
   ;[['06','2 km'],['12','3 km'],['20','5 km pertama']].forEach(([d,km],i)=>s.plate(km,60,299,311,236,text(15,100,d,108)+text(19,163,km,29,teal)+icon('running-shoe',183,23,108),enter(0,-29,0,20),{start:i*43,end:i===2?150:(i+1)*43}))
 }),
 clip('infographics-flat-motion','Buah, roti, dan minuman dari baki kantin masuk ke kelompoknya dan jumlahnya bertambah.',s=>{
   const items=[['red-apple','Buah',3],['bread','Roti',2],['cup-with-straw','Minum',1]]
   s.base('peach','Kantin sekolah','Isi baki hari ini',items.map(([,n],i)=>card(24+i*130,417,123,166,['#edc8a7','#c5dfca','#e7daa5'][i],12)+text(85+i*130,549,n,21,ink,700,'middle')).join(''))
   items.forEach(([a,,n],i)=>{s.plate(a,33+i*130,438,107,86,rowOfIcons(Array(n).fill(a),0,4,n===3?22:30,60),enter(115-i*99,-143,2+i*12,48+i*12));s.label(a+' hitungan',String(n),67+i*130,568,71,33,ink,flash(35+i*12,66+i*12))})
 }),
 clip('kinetic-stomp-drums','Pukulan stik mengantar kata Satu, Dua, lalu Mulai pada ketukan terakhir.',s=>{
   s.base('night','Hitungan masuk','Ketuk bersama',icon('drum',94,331,243))
   const k=[key(0,0,0,1,-13),key(18,0,37,1,12),key(31,0,0,1,-13),key(46,0,37,1,12),key(62,0,0,1,-13),key(77,0,37,1,12),key(100)]
   s.plate('Stik',75,293,249,81,path('M14 3L101 65M229 4l-83 63','none','#edb684',9),k)
   ;['SATU','DUA','MULAI'].forEach((t,i)=>s.label(t,t,32,163,370,62,[paper,yellow,'#8ee0cf'][i],enter(0,18,0,24),{start:i*43,end:i===2?150:(i+1)*43,align:'center'}))
 }),
 clip('quiz-countdown-hook','Ekor belang muncul dari kardus. Setelah hitung mundur, lemur mengintip keluar.',s=>{
   const tail=path('M15 146Q97 102 68 56Q38 11 86 10','none','#433d47',26)+path('M15 146Q97 102 68 56Q38 11 86 10','none','#eee9dd',26,'stroke-dasharray="19 24"')
   s.base('pink','Kuis satwa','Ekor siapa?',stand(38,580,354))
   s.plate('Ekor belang',206,298,116,165,tail,[key(0),key(22,0,-12,1,9),key(45,0,0,1,-7),key(100)])
   s.plate('Lemur',102,317,165,144,oval(23,50,20,22,'#817a82')+oval(141,50,20,22,'#817a82')+oval(83,69,64,58,'#c5babe')+oval(55,65,23,20,'#49414a')+oval(109,65,23,20,'#49414a')+oval(56,65,10,10,yellow)+oval(108,65,10,10,yellow)+oval(56,65,5,5,ink)+oval(108,65,5,5,ink)+oval(82,93,15,11,ink),enter(0,90,60,81))
   s.plate('Kardus',52,430,322,145,box(5,9,307,128,'#c89463',5)+path('M5 10l34-25h265l10 25Z','#e0b785')+line(162,12,162,134,'#987349',5))
   countLabels(s,[[0,31,'3'],[31,62,'2'],[62,93,'1'],[93,150,'Lemur!']],46,169,330,50)
 }),
 clip('quote-highlighter-reel','Pensil kuning mengikuti kalimat Mulai dari satu garis dan berhenti pada kata terakhir.',s=>{
   s.base('print','Buku sketsa','Satu garis',card(25,229,378,320,'#fff9e8',7)+Array.from({length:8},(_,i)=>line(44,267+33*i,387,267+33*i,'#dddac4')).join(''))
   s.rect('Sorot',49,349,328,43,'#f8d675',wipe(12,78))
   s.label('Kalimat','Mulai dari satu garis',49,347,349,34,ink)
   s.prop('pencil',34,380,93,[key(0),key(20,52,-19),key(65,224,-20),key(87,267,-2,1,15),key(100,267,-2,1,15)])
 }),
 clip('receipt-expose-scroll','Struk kopi dan roti keluar perlahan. Diskon Rp2.000 mengubah total menjadi Rp26.000.',s=>{
   const rows=[['2 kopi','20.000'],['Roti','8.000'],['Diskon','−Rp2.000']]
   const receipt=card(58,204,314,345,'#fff6dc',3)+text(215,251,'KEDAI PAGI',25,ink,700,'middle')+
     line(76,267,351,267,ink,2,'4 5')+text(81,320,'@ Rp10.000',16,teal,500)+
     rows.map(([a,b],i)=>text(81,301+i*55,a,24)+text(349,301+i*55,b,24,i===2?teal:ink,700,'end')).join('')+
     line(77,434,351,434,ink,2,'4 4')+text(81,479,'Total',28)+text(349,479,'Rp26.000',30,ink,700,'end')
   s.base('forest','Kedai Pagi','Struk sarapan',receipt)
   s.plate('Tepi kertas keluar',54,204,324,354,box(0,0,324,354,'#16443e')+box(0,0,324,354,'url(#grain)'),
     [key(0),key(16,0,61),key(39,0,164),key(53,0,218),key(71,0,218),key(93,0,355),key(100,0,355)])
   s.plate('Mulut printer',30,165,372,48,box(4,0,364,46,'#a1b1a0',12)+box(20,27,332,15,ink,6)+oval(344,14,3,3,yellow))
 }),
 clip('satire-punch-explainer','Anjing menarik pita hadiah. Tutup melompat dan konfeti membuat hidungnya bersin.',s=>{
   s.base('sky','Cerita ulang tahun','Tarik pitanya!',stand(30,551,371))
   s.prop('dog-face',35,357,159,[key(0),key(30,-9,9,1,-9),key(67),key(78,-8,-10,1.12,-10),key(86,6,7),key(100)])
   s.plate('Kotak',223,417,144,125,box(0,15,140,102,'#c06456',7)+box(59,15,20,101,yellow))
   s.plate('Tutup',214,387,158,55,box(0,15,154,32,'#da7965',6)+path('M78 15q-47-30-36 0h36q46-32 36 0Z',yellow),[key(0),key(34),key(58,15,-108,1,21),key(100,20,-110,1,25)])
   s.plate('Pita dan konfeti',65,259,200,134,Array.from({length:20},(_,i)=>box(i*39%189,i*23%120,6,12,[teal,orange,yellow][i%3],2)).join(''),enter(100,69,38,73))
 }),
 clip('social-thread-viral','Pesan Piknik di mana membuka balasan bergambar danau dan taman pada dua cabang.',s=>{
   s.base('mint','Grup akhir pekan','Piknik di mana?',card(42,207,321,87)+text(64,261,'Sabtu kita ke mana?',25)+path('M80 294v247h59 M80 357h57','none',teal,4))
   s.plate('Danau',111,319,259,126,card(0,0,250,116,'#b6dcd9',12)+group(mountains(0,0,90,80),'translate(11 13)')+text(117,68,'Ke danau!',22),enter(-35,0,9,51))
   s.plate('Taman',111,499,259,126,card(0,0,250,116,'#d4dfaa',12)+icon('deciduous-tree',12,12,84)+text(112,68,'Taman saja',22),enter(-35,0,43,82))
 }),
 clip('viral-retention-hook','Amplop masuk ke kotak surat dan seekor burung kertas membuka sayap di sisi lain.',s=>{
   s.base('peach','Surat sore','Pos udara',icon('closed-mailbox-with-raised-flag',123,359,207))
   s.prop('envelope',31,211,107,[key(0),key(35,109,115,1,-18),key(54,127,155,.35,-29,0),key(100,127,155,.35,-29,0)])
   s.plate('Burung kertas',224,221,142,128,path('M5 86l46-48 29 18 49-48-31 70-43 24-26-7Z','#fff6da',ink,2)+path('M28 95l50-39-27-18','none',teal,3),[key(0,-64,162,.28,0,0),key(45,-64,162,.28,0,0),key(66,0,20,.85,-12),key(88,31,-19,1.16,5),key(100,31,-19,1.16,5)])
 }),
 clip('year-wrapped-recap','Sampul buku menyusun rekap bacaan. Jumlah halaman berganti menjadi buku favorit pembaca.',s=>{
   s.base('cobalt','Jurnal baca','Tahun dalam buku',stand(25,534,381))
   ;[['blue-book','Laut'],['green-book','Kebun'],['orange-book','Pagi']].forEach(([id,n],i)=>s.plate(n,34+i*125,339,115,164,icon(id,0,0,114)+text(57,145,n,22,paper,700,'middle'),i===1?[key(0,0,36),key(30),key(65),key(86,0,-40,1.36),key(100,0,-40,1.36)]:enter(0,42,0,33+i*8)))
   countLabels(s,[[0,48,'3 buku'],[48,98,'620 halaman'],[98,150,'Favorit  ·  Kebun']],32,165,380,36,paper)
 })
]
