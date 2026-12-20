import {box,oval,path,line,text,group,icon,card,tag,stand,ticks,mountains,roadMap,ink,paper,teal,orange,yellow} from './art.mjs'
import {clip,key,drift,enter,flash,wipe,zoom} from './scene.mjs'
import {countLabels,arrow,rotate} from './layouts.mjs'
import {race,network,travel} from './data-art.mjs'

export default [
 clip('billion-dark-cinema','Kunci kuningan tua berpindah dari bayangan ke cahaya samping, memperlihatkan gigi aus dan inisial RA.',s=>{
   s.base('night','Benda dari laci','Kunci kuningan',oval(228,478,146,32,'#191b29'))
   const keyArt=oval(57,66,45,43,'#b9945e','#5c4636',4)+oval(57,65,28,27,'#262636','#ebc684',5)+path('M92 54h160v47h-17V83h-18v14h-18V79H92Z','#b6955c','#5e4939',4)+line(98,61,241,61,'#e1bd82',4)+text(42,114,'RA',12,'#e3bc80',700)
   s.plate('Kunci',58,327,276,137,keyArt,[key(0,-15,20,.92,-15),key(72,8,0,1.15,6),key(100,8,0,1.15,6)])
   s.plate('Pantulan',79,341,212,75,path('M0 41q85-24 197-10','none','#f5d79a99',4),enter(-29,0,37,75))
 }),
 clip('empire-rank-timeline','Tiga wilayah fiktif berganti peringkat kunjungan pustaka dari April ke Mei pada peta dan daftar.',s=>{
   race(s,{theme:'cream',eyebrow:'Peta pengunjung',title:'Kunjungan pustaka',labels:['Utara','Timur','Barat'],props:['blue-book','green-book','orange-book'],values:[42,33,25],final:[45,53,39],unit:'Kunjungan tercatat',periods:['April','Mei']})
   s.plate('Wilayah Timur',266,595,137,95,roadMap(0,0,132,86)+path('M70 13l39 20-7 35-31-8Z',orange),flash(52,85))
 }),
 clip('finance-diorama-3d','Pembeli mengambil tiga jeruk di pasar. Lapak bergerak dalam paralaks dan angka penjualan bertambah tiga.',s=>{
   s.base('peach','Pasar pagi','Tiga jeruk',mountains(0,170,432,232)+box(0,493,432,109,'#c4af88'))
   s.plate('Lapak belakang',-8,244,454,237,Array.from({length:3},(_,i)=>box(12+i*145,67,117,128,'#dbc098',5)+path(`M${4+i*145} 72l20-47h95l19 47Z`,[teal,'#b87960','#85936e'][i])).join(''),drift(-20,0))
   s.plate('Keranjang depan',28,424,218,146,icon('basket',12,0,131)+icon('tangerine',64,19,59)+icon('tangerine',20,14,56),drift(22,0))
   s.plate('Tiga jeruk',203,423,132,77,[0,1,2].map(i=>icon('tangerine',i*31,0,64)).join(''),drift(71,-91))
   countLabels(s,[[0,74,'Terjual  12'],[74,150,'Terjual  15']],42,622,351,36)
 }),
 clip('inflation-basket-shrink','Tiga mangga menjadi lima pada keranjang yang sama. Total Rp12.000 naik menjadi Rp20.000.',s=>{
   s.base('cream','Kios buah','Mangga per buah',icon('basket',67,283,293)+icon('mango',101,340,76)+icon('mango',151,321,83)+icon('mango',203,338,81)+tag(28,203,'Rp4.000 / buah'))
   s.prop('mango',188,281,82,enter(90,-91,17,56));s.prop('mango',241,314,75,enter(76,-91,35,71))
   countLabels(s,[[0,67,'3 buah  ·  Rp12.000'],[67,92,'4 buah  ·  Rp16.000'],[92,150,'5 buah  ·  Rp20.000']],29,608,380,32)
 }),
 clip('macro-cycle-clock','Jarum pasang naik dari surut ke pasang. Perahu terikat naik di samping tiang dermaga.',s=>{
   s.base('sky','Dermaga Nila','Pasang dan surut',mountains(0,207,432,293)+box(0,490,432,128,'#8bbec4')+box(63,337,15,249,'#926e52',4)+line(78,379,172,459,ink,3)+oval(330,274,60,60,paper,ink,3)+text(330,309,'Pasang',14,ink,700,'middle'))
   s.rect('Air pasang',0,505,432,104,'#8bbec4',drift(0,-49))
   s.prop('canoe',105,410,157,drift(0,-49))
   s.plate('Jarum pasang',294,237,74,74,line(37,37,9,41,teal,5)+oval(37,37,5,5,ink),rotate(153))
 }),
 clip('military-toe-cards','Cabang teater terbuka dari sutradara ke kostum dan lampu. Lencana jahit menandai peran kostum.',s=>{
   s.base('print','Teater warga','Tim di balik panggung',card(119,241,196,87)+icon('performing-arts',128,249,63)+text(198,293,'Sutradara',20)+path('M216 333v41H98v63m118-63h115v63','none',ink,4))
   ;[['thread','Kostum'],['light-bulb','Lampu']].forEach(([id,n],i)=>s.plate(n,32+i*210,418,156,160,card(0,0,149,149,'#dce5c9',12)+icon(id,34,8,82)+text(74,124,n,21,ink,700,'middle'),enter(0,-32,12+i*24,49+i*24)))
 }),
 clip('polymatter-vector-econ','Buah kakao terbuka, bijinya meluncur menuju cokelat yang terbungkus di meja toko.',s=>{
   const pod=path('M5 60Q26-5 87 12Q114 51 65 101Q18 119 5 60Z','#c58547',ink,3)+path('M13 69Q48 45 80 19M27 94q33-31 51-60','none','#94562f',3)
   s.base('cream','Dari kebun','Sebatang cokelat',stand(23,501,385)+arrow(83,403,339,403,'#a8875d')+group(pod,'translate(25 331)'))
   s.plate('Biji kakao',77,357,94,64,[0,1,2].map((_,i)=>oval(18+i*25,26+i%2*14,14,8,'#81523c',ink,2)).join(''),[key(0,0,0,.3,0,0),key(19),key(68,171,0),key(83,185,0,.4,0,0),key(100,185,0,.4,0,0)])
   s.prop('chocolate-bar',247,316,144,flash(52,83))
 }),
 clip('realdata-3d-columns','Tiga jam kota berjajar di garis dasar yang sama. Fokus berpindah tanpa menggeser penggaris.',s=>{
   s.base('cream','Model alun-alun','Tinggi menara jam',line(25,555,409,555,ink,4)+line(26,226,26,555,ink,2)+Array.from({length:9},(_,i)=>line(22,555-i*39,39,555-i*39,ink,2)).join(''))
   ;[[51,178,'12 m'],[174,242,'16 m'],[291,311,'21 m']].forEach(([x,h,n],i)=>s.plate(n,x,555-h,92,h,box(12,38,68,h-38,['#b68e72','#93aa9f','#c6a76e'][i],3)+path('M3 45L45 1l42 44Z',ink)+oval(46,63,20,20,paper,ink,2)+path('M46 49v14l10 5','none',ink,2)+text(46,h-14,n,18,ink,700,'middle'),enter(0,37,i*14,36+i*14)))
   s.rect('Fokus',52,571,88,5,'#ca6d49',drift(241,0))
 }),
 clip('rich-vs-broke-cashflow','Dua keranjang apel yang sama melewati lini kemas berbeda. Penghitung berubah saat kotak mencapai ujung.',s=>{
   s.base('mint','Rumah kemas','Dua lini apel',[279,451].map((y,i)=>card(20,y,393,134)+text(38,y+35,'Lini '+(i?'B':'A'),22)+arrow(76,y+86,331,y+86)+icon('package',327,y+43,60)).join(''))
   ;[0,1].forEach(i=>s.prop('red-apple',47,329+i*172,64,[key(0),key(i?78:48,255,0),key(100,255,0)]))
   countLabels(s,[[0,74,'A  0     B  0'],[74,119,'A  1     B  0'],[119,150,'A  1     B  1']],59,631,337,30)
 }),
 clip('token-senate-diagram','Surat suara berwarna masuk ke tiga kotak festival. Angka tiap pilihan berubah ketika tiket jatuh.',s=>{
   const colors=[teal,orange,'#9c7caa']
   s.base('cream','Festival warga','Hitung pilihan',colors.map((c,i)=>box(26+i*131,430,121,117,c,9)+box(45+i*131,443,80,6,ink,3)+text(86+i*131,521,['Musik','Teater','Tari'][i],19,paper,700,'middle')).join(''))
   colors.forEach((c,i)=>{s.plate('Surat suara '+i,52+i*131,263,66,58,box(1,4,61,46,c,5)+text(31,37,'✓',25,paper,700,'middle'),[key(0),key(7+i*15),key(39+i*15,0,167,.85,-12),key(48+i*15,0,181,.5,0,0),key(100,0,181,.5,0,0)]);countLabels(s,[[0,66+i*22,'0'],[66+i*22,150,'1']],75+i*131,575,50,32)})
 }),
 clip('wealth-compounding','Pita donasi Januari, Februari, dan Maret bergabung. Tebal pita sesuai jumlah buku yang masuk.',s=>{
   s.base('print','Donasi perpustakaan','Buku bertambah',icon('books',280,370,106)+text(38,317,'Jan  10',21)+text(38,406,'Feb  20',21)+text(38,513,'Mar  30',21))
   ;[[312,10,teal],[400,20,orange],[501,30,'#9a83a6']].forEach(([y,w,c],i)=>s.plate('Pita '+i,128,286,179,245,path(`M3 ${y-286}C85 ${y-286} 89 ${95+i*19} 175 ${95+i*19}`,'none',c,w),wipe(4+i*16,45+i*17)))
   countLabels(s,[[0,67,'10 buku'],[67,94,'30 buku'],[94,150,'60 buku']],42,608,335,37)
 })
]
