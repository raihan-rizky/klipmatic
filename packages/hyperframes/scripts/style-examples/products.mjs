import {box,oval,path,line,text,group,icon,tag,card,stand,ticks,mountains,ink,paper,orange,teal,yellow} from './art.mjs'
import {clip,key,drift,enter,wipe,flash,zoom} from './scene.mjs'
import {fox,foxPaw,episode} from './fox.mjs'

export default [
  clip('before-after-ux-slider','Pembatas menyapu sketsa rubah dan membuka lukisan berwarna pada pose yang sama.',s=>{
    const mount=group(fox(true),'translate(67 242) scale(1.04)')
    s.base('cream','Rubah Kecil • lembar karakter','Dari sketsa ke warna',card(19,173,394,474,'#fffaed',9)+
      box(31,185,370,449,'url(#graph)')+mount+tag(34,662,'Pensil')+tag(299,662,'Gouache',teal))
    s.plate('Lukisan rubah',67,242,282,317,group(fox(),'scale(1.04)'),wipe(14,82),{easing:'linear'})
    const bar=[key(0,0,0,1,0,0),key(14),key(82,282),key(88,282,0,1,0,0),key(100,282,0,1,0,0)]
    s.plate('Pembatas',55,190,24,425,line(12,4,12,415,teal,3)+oval(12,205,11,15,teal)+text(12,210,'↔',14,paper,700,'middle'),bar,{easing:'linear'})
  },70),
  clip('bento-keynote','Rubah melambaikan kaki. Dua cuplikan episode dan nama kanal mengisi kisi di sekelilingnya.',s=>{
    s.base('forest','Studio animasi','Rubah Kecil',tag(27,664,'Dua cerita baru',yellow,ink))
    s.plate('Maskot',24,178,246,456,card(0,0,241,450,'#f3bf81',20)+oval(123,244,108,120,'#f6ddac')+
      group(fox(false,false),'translate(6 91) scale(.85)'),[key(0,20,12,1.13),key(35,9,4,1.06),key(76),key(100)])
    s.plate('Lambaian',39,410,85,72,group(foxPaw(),'translate(-21 -144) scale(.83)'),[key(0,18,13,1.13,-8),key(22,12,8,1.1,9),key(38,8,4,1.06,-8),key(58,2,0,1,8),key(76),key(100)])
    s.plate('Halte hujan',280,177,131,213,card(0,0,127,204,'#eee4cb',11)+group(episode(117,115),'translate(5 9)')+text(10,158,'Halte',24)+text(10,183,'hujan',22),enter(99,0,12,67))
    s.plate('Layang-layang',280,399,131,235,card(0,0,127,227,'#e4eac3',11)+group(episode(117,129,true),'translate(5 8)')+text(9,173,'Layang-',22)+text(9,197,'layang',22),enter(99,0,27,82))
    s.label('Nama kanal','RUBAH KECIL',47,551,197,23,ink,enter(0,16,38,83))
  },138),
  clip('founder-mrr-milestone','Pemilik toko buku menaiki tiga tonggak pesanan. Papan terima kasih terbuka pada pesanan ke-100.',s=>{
    s.base('cream','Catatan toko buku','Seratus pesanan',box(27,523,128,102,teal)+box(155,444,116,181,'#2d7468')+box(271,353,136,272,'#275d54')+text(40,564,'10',36,paper)+text(170,490,'50',36,paper)+text(284,408,'100',40,paper))
    const owner=path('M34 93l-3 21-14 1v5h27l6-26m6-1 2 21 13 1v5H49l-5-26',ink)+
      path('M25 57q13-13 31-9l17 18-9 37H27Z','#f2ba74',ink,2)+
      path('M34 53l9 12 11-14 6 41H28Z','#3b7971')+box(35,72,17,11,'#a3c7ab',2)+
      oval(45,32,17,22,'#b87553',ink,2)+path('M27 33q-9-24 10-28 25-10 31 11-8 4-16-3-8 13-25 20Z',ink)+
      oval(51,29,2,2,ink)+path('M52 41q-5 4-9 0','none',ink,1.6)+
      path('M29 61L16 72 6 53','none',ink,10)+path('M29 61L16 72 6 53','none','#b87553',7)+
      box(53,56,27,34,'#c85840',2,ink,2)+line(58,59,58,86,paper,2)+path('M66 73q11 8 11-4','none','#b87553',7)
    s.plate('Pemilik toko buku',51,402,87,121,owner,[key(0),key(15),key(26,62,-69),key(37,117,-79),key(49,117,-79),
      key(59,178,-157),key(69,239,-170),key(100,239,-170)])
    const sign=path('M14 33L105 4l93 29','none',ink,3)+oval(105,5,4,4,orange)+card(3,31,204,49,'#efb46e',5)+text(105,65,'Terima kasih!',25,ink,700,'middle')
    s.plate('Papan terima kasih',85,216,215,89,sign,[key(0,24,-8,.83,-65,0),key(66,24,-8,.83,-65,0),
      key(75,16,-4,.93,-39),key(88,0,0,1,6),key(96),key(100)])
  }),
  clip('github-3d-skyline','Kolom kalender tumbuh sesuai jumlah sketsa. Gambar daun terbuka pada hari paling sibuk.',s=>{
    const counts=[2,4,3,7,5],days=['Sen','Sel','Rab','Kam','Jum']
    const baseline=579,step=73,unit=35
    s.base('navy','Jurnal ilustrator','Sepekan sketsa',line(26,baseline,400,baseline,'#aed2c8',2)+
      days.map((v,i)=>text(61+i*step,612,v,18,paper,700,'middle')).join(''))
    for(let pose=0;pose<30;pose++){
      const frame=pose*4
      const pages=counts.map((n,i)=>{
        const progress=Math.min(1,Math.max(0,(frame-i*8)/66))
        const height=4+n*unit*progress*progress*(3-2*progress)
        const left=36+i*step,top=baseline-height,notch=Math.min(6,height/2)
        return {closed:true,color:i===3?'#efac65':'#80bba7',points:[[left,baseline],[left,top],[left+10,top],
          [left+10,top+notch],[left+14,top+notch],[left+14,top],[left+35,top],[left+35,top+notch],
          [left+39,top+notch],[left+39,top],[left+50,top],[left+50,baseline]]}
      })
      s.drawing('Halaman kalender '+(pose+1),0,0,432,768,pages,{start:frame,end:pose===29?150:frame+4})
    }
    counts.forEach((n,i)=>s.label(days[i]+' selesai',String(n),36+i*step,baseline-n*unit-42,50,24,paper,undefined,{align:'center',start:66+i*8}))
    s.plate('Sketsa Kamis',203,165,179,122,card(0,0,171,113,'#f7edcd',5)+icon('herb',7,10,77)+text(84,64,'7 sketsa',18),flash(53,85))
  }),
  clip('iphone-spatial-reel','Tiket kereta dibuka di ponsel. Kamera mendekat ke nomor peron setelah sentuhan.',s=>{
    s.base('mint','Kereta pagi','Tiket ke Bandung')
    const device=box(5,3,242,423,ink,32)+box(16,15,220,397,'#f5eed6',23)+box(83,22,83,13,ink,8)+text(36,89,'Tiket saya',28)+
      card(28,117,194,178,'#f8c781',10)+icon('locomotive',47,122,74)+text(42,228,'Bandung',25)+text(42,259,'07.45 • KA 12',17)+box(33,320,183,46,teal,18)+text(123,350,'Tampilkan tiket',17,paper,700,'middle')
    s.plate('Telepon',88,177,253,436,device,zoom(1.09,0,-12))
    s.prop('backhand-index-pointing-up',235,487,72,[key(0,48,47),key(36,-13,0),key(46,-13,0,.88),key(63,30,45,1,0,0),key(100,30,45,1,0,0)])
    s.plate('Peron',75,315,282,108,card(0,0,274,98,'#ffe2aa',13)+text(20,40,'PERON',18,teal)+text(192,76,'03',62),flash(46,76))
  }),
  clip('macbook-3d-showcase','Layar laptop terbuka dari engsel, lalu ilustrasi pegunungan menyala di panelnya.',s=>{
    s.base('sky','Meja ilustrator','Buka kanvas',stand(21,553,389)+path('M38 520h356l17 23H20Z','#718388')+box(154,532,119,5,'#a8b9b9',2))
    for(let i=0;i<20;i++){
      const angle=i/19*Math.PI*.49
      const top=238-228*Math.sin(angle),inset=20*Math.cos(angle)
      const panel=(margin,fill)=>({color:fill,closed:true,points:[[inset+margin,top+margin],[346-inset-margin,top+margin],[346-margin,244-margin],[margin,244-margin]]})
      s.drawing('Engsel '+i,43,279,347,245,[panel(0,'#455863'),panel(3,'#263846')],{start:i*4,end:i===19?150:(i+1)*4})
    }
    s.plate('Karya pegunungan',55,297,323,208,mountains(0,0,323,208),[key(0,0,0,1,0,0),key(55,0,0,1,0,0),key(77),key(100)])
  }),
  clip('pricing-tier-magnet','Tiga ukuran cetak foto bergerak masuk ke paket mini, album, dan bingkai.',s=>{
    const names=['Mini','Album','Bingkai']
    s.base('peach','Studio cetak foto','Pilih ukuran cetak',names.map((n,i)=>card(22+i*131,390,124,197,'#fff4df',8)+text(84+i*131,554,n,21,ink,700,'middle')).join(''))
    const prints=[
      [57,67,card(1,1,52,60,'#fffaf0',2)+mountains(5,5,44,44)],
      [88,101,card(1,1,81,94,'#386456',5)+box(8,6,70,81,'#fff4da',2)+mountains(14,13,58,61)+line(11,8,11,85,'#a89777',2)],
      [115,132,card(1,1,108,124,'#805638',4)+box(7,7,96,112,'#d8af80',2)+box(10,10,90,106,'#fff4d8')+mountains(17,17,76,92)]
    ]
    names.forEach((n,i)=>{
      const [w,h,art]=prints[i]
      s.plate(n,84+i*131-w/2,520-h,w,h,art,enter(120-i*90,-161,5+i*13,50+i*14))
    })
  }),
  clip('product-hunt-teaser','Amplop pesanan zine bertumpuk di meja. Penghitung berhenti pada 30 eksemplar.',s=>{
    s.base('pink','Zine edisi perdana','Cetakan pertama',stand(20,558,391)+card(36,317,142,218,'#c0524f',6)+text(51,364,'PASANG',25,paper)+icon('water-wave',48,386,112))
    for(let i=0;i<3;i++)s.plate('Pesanan '+(i+1),197,450-i*19,160,100,icon('envelope',0,-31,157),enter(71,-146,5+i*17,41+i*17))
    ;[10,20,30].forEach((n,i)=>s.label('Jumlah '+n,n+' eksemplar',36,177,365,38,ink,undefined,{start:i*45,end:i===2?150:(i+1)*45}))
  }),
  clip('saas-spatial-tour','Panel trek, pangkas, lalu ekspor maju bergantian di atas gelombang suara rekaman.',s=>{
    const wave=Array.from({length:34},(_,i)=>{const h=8+Math.abs(Math.sin(i*1.23)*Math.cos(i*.28))*84;return box(23+i*11,441-h/2,6,h,'#8bd4bf',3)}).join('')
    s.base('navy','Rekaman lapangan','Suara hujan',wave)
    ;['Pilih trek','Pangkas','Ekspor'].forEach((name,i)=>s.plate(name,35+i*36,235+i*76,282,117,card(0,0,278,110,['#c7e3dc','#afd3dc','#f0cea1'][i],11)+text(20,41,name,24)+text(20,79,['Rintik.wav','00.02 — 00.07','Klip siap'][i],18),[key(0,0,0,.91),key(12+i*21,-10,-13,1.06),key(34+i*21,-10,-13,1.06),key(58+i*16,0,0,.93),key(100,0,0,.93)]))
  }),
  clip('spatial-command-k','Seniman menekan Gandakan. Salinan daun muncul di sisi lain cetakan botani.',s=>{
    s.base('cream','Studio grafis','Cetakan botani',card(35,185,360,384,'#e4ebce',10)+icon('herb',50,280,160)+box(93,603,246,59,teal,12)+text(216,641,'Gandakan',25,paper,700,'middle'))
    s.prop('herb',226,280,160,[key(0,-176,0,1,0,0),key(41,-176,0,1,0,0),key(45,-176,0),key(76,0,0,1,16),key(100,0,0,1,16)])
    s.prop('backhand-index-pointing-up',270,620,62,[key(0,44,42),key(39,-7,-11,.9),key(52,14,15),key(74,48,40,1,0,0),key(100,48,40,1,0,0)])
  })
]
