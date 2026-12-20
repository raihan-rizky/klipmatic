import {box,oval,line,path,text,group,icon,card,tag,stand,ticks,mountains,ink,paper,teal,orange,yellow} from './art.mjs'
import {clip,key,drift,enter,flash,wipe,zoom} from './scene.mjs'
import {arrow,meter,rotate} from './layouts.mjs'
import {travel,dot} from './data-art.mjs'
import {lens} from './cartography.mjs'
import {arch} from './documentary.mjs'
import {lamp,springScale} from './mechanisms.mjs'

function cells(w,h) {
  return box(0,0,w,h,'#d5b3ad')+Array.from({length:20},(_,i)=>{
    const x=(i%4-1)*91+(Math.floor(i/4)%2)*35,y=Math.floor(i/4)*51-10
    return path(`M${x+2} ${y+9}l75-6 13 10-1 28-74 9-13-9Z`,'#ead2ba','#947c82',2)+oval(x+49,y+24,8,5,'#a78188')
  }).join('')
}
const earCut=path('M3 43q9-47 42-34t17 62q-9 38-35 42-16-2-8-22L32 61Q5 80 3 43Z','#e0a987','#9b6761',4)+
  path('M16 45q-2-25 22-22t7 42q-15 18-17 26','none','#ba776c',5)+path('M41 62Q87 47 138 66','none','#a66d67',25)+path('M40 62Q88 49 137 67','none','#edccac',14)+
  path('M136 51l10 32','none','#568f87',7)+path('M147 59l13-9 17 12','none','#a67e58',6)+path('M173 61q14-29 31-8t-7 19q-12-3-3-13','none','#a88086',7)
const shoulder=back=>path('M33 37Q51 22 62 11l13 13q13 12 34 12 17 4 24 23l15 80H15l7-74q2-17 11-28Z','#dbb395','#9a7766',3)+
  (back?path('M39 54q18-13 39-10l-13 49-22-10Z','#eee1ba','#a98660',3):path('M35 50q25 6 45-11m0 0q20 14 42 11','none','#eee1ba',7))+
  path('M81 52v72','none','#b28f78',2)

export default [
 clip('amerra-medical-3d','Dari telinga luar, irisan membuka saluran telinga. Penunjuk tetap pada selaput gendang saat gambar diperbesar.',s=>{
   s.base('peach','Atlas indra','Di dalam telinga',card(21,221,389,326,'#f4d4b9',13)+icon('ear',39,281,187))
   s.plate('Irisan telinga',84,307,289,165,group(earCut,'scale(1.32)'),wipe(10,73))
   s.plate('Label gendang',174,436,194,93,path('M99 0v42H9','none',teal,4)+text(9,71,'Gendang telinga',21),flash(47,85))
 }),
 clip('anatomy-orbit-tutorial','Dua tampak bahu memperlihatkan posisi tulang belikat. Penunjuk tetap menempel pada bagian yang sama.',s=>{
   s.base('cream','Atlas gerak','Tulang belikat',card(13,232,201,300,'#ddcdb2',9)+card(222,232,197,300,'#c9d8ca',9)+
     group(shoulder(false),'translate(27 275) scale(1.15)')+text(113,496,'Depan',23,ink,700,'middle')+text(322,496,'Belakang',23,ink,700,'middle'))
   s.plate('Tampak belakang',229,267,178,174,group(shoulder(true),'scale(1.16)'),enter(-82,0,10,67))
   s.plate('Penunjuk sepasang',24,318,372,116,arrow(14,93,69,31,teal)+arrow(350,96,278,27,teal),wipe(28,80))
 }),
 clip('ancient-athens-3d','Titik kolom pada denah halaman menyala dan deretan lengkung naik tepat di atasnya.',s=>{
   s.base('cream','Sketsa bangunan','Halaman berkolom',path('M25 532l170-104 207 76-172 120Z','#d5bd96',ink,3)+[70,185,300].map(x=>oval(x,512,8,5,orange)).join(''))
   for(let i=0;i<3;i++)s.plate('Lengkung '+i,29+i*117,321,126,191,arch(0,0,125,191),enter(0,104,4+i*15,42+i*15))
 }),
 clip('astrum-space-odyssey','Bulan kecil mengitari planet. Penanda cahaya mengikuti bulan sebelum lintasan planet masuk bingkai.',s=>{
   s.base('navy','Buku langit','Bulan dan planet',Array.from({length:37},(_,i)=>oval(i*41%432,173+i*37%440,1.7,1.7,paper)).join('')+oval(214,402,138,72,'none','#859ba1',2)+path('M2 563q209-92 421-57','none','#a38761',3))
   s.prop('ringed-planet',115,302,199,zoom(.79))
   s.plate('Bulan bercahaya',63,378,48,48,oval(24,24,22,22,'#f4dab1')+oval(18,20,5,5,'#d8bc9b'),travel([[63,378],[114,323],[228,312],[325,362],[303,423],[195,451],[84,411]]))
 }),
 clip('bio-cellular-micro','Kulit bawang dibesarkan hingga satu batas sel berimpit dengan bidang mikroskop.',s=>{
   s.base('print','Mikroskop kelas','Kulit bawang',icon('onion',78,232,267)+tag(35,606,'Lapisan epidermis'))
   s.plate('Bidang epidermis',40,239,352,291,cells(352,291),[key(0,0,0,.19,0,0),key(22,0,0,.23,0,.1),key(69),key(90,0,0,1.08),key(100,0,0,1.08)])
   s.plate('Dinding sel',188,445,188,88,path('M14 5l43 44h91','none',teal,3)+text(47,75,'Dinding sel',17),flash(56,87))
 }),
 clip('blackhole-glsl','Lintasan cahaya sebuah bintang membelok di dekat galaksi menuju pengamat. Inset memperbesar lengkungnya.',s=>{
   s.base('night','Garis cahaya','Lensa gravitasi',icon('star',28,386,65)+icon('milky-way',169,310,121)+icon('telescope',323,440,78)+text(26,480,'Bintang',18,paper)+text(287,554,'Pengamat',18,paper))
   s.plate('Lintasan cahaya',57,366,297,109,path('M4 48q119-69 185-7t104 57','none','#f8ce79',5),wipe(5,71))
   s.plate('Belokan',201,202,125,117,oval(55,55,50,50,'#49475c','#abbcce',3)+path('M14 64q39-48 79-2','none','#f8ce79',5),flash(42,78))
 }),
 clip('canon-ship-turntable','Cangkir perjalanan berputar ke tampak samping. Penggaris mengukur lebar sampai ujung gagang.',s=>{
   s.base('mint','Meja ukur','Profil cangkir',oval(215,526,144,28,'#a7c2ad')+ticks(105,575,234)+text(158,626,'Lebar total',21))
   s.plate('Gagang',234,333,98,118,path('M6 15h38q43 0 40 41t-42 43H9','none','#467f7c',18),[key(0,-49,0,.35),key(74),key(100)])
   s.plate('Badan cangkir',117,264,156,255,path('M12 35h134l-19 201H32Z','#619c98',ink,3)+oval(79,34,67,18,'#394e4a')+oval(79,30,52,10,'#9bb9ab')+path('M31 59l10 125','none','#a7c7b4',6),[key(0),key(77,3,0,.97),key(100,3,0,.97)])
 }),
 clip('cellular-bio-3d','Partikel pada dua sisi membran sel tumbuhan bergerak dengan kepadatan berbeda di bawah pembesaran.',s=>{
   s.base('navy','Bidang mikroskop','Dua sisi membran',box(18,230,396,352,'#243e4b',21)+text(37,624,'Sisi luar',20,paper)+text(281,624,'Sisi dalam',20,paper))
   s.plate('Membran',183,244,64,317,Array.from({length:14},(_,i)=>oval(14,10+i*22,8,8,'#d1b977')+oval(49,10+i*22,8,8,'#d1b977')+line(20,10+i*22,29,17+i*22,'#7aa895',3)+line(43,10+i*22,34,4+i*22,'#7aa895',3)).join(''))
   for(const [i,n]of [10,30].entries())s.plate('Partikel '+i,36+i*216,279,146,244,Array.from({length:n},(_,j)=>oval(10+j*53%123,12+j*29%215,5+j%3,5+j%3,i?'#85d6bf':'#d9b181')).join(''),drift(i?-10:9,i?15:-11))
 }),
 clip('civic-infra-exploded','Satu halte di peta trem terbuka menjadi pembaca tiket. Tap kartu menyalakan tanda masuk.',s=>{
   s.base('sky','Jaringan trem','Masuk di halte',card(20,222,390,350)+path('M28 453l101-41 82 21 87-78 96 1','none',teal,7)+icon('tram',68,325,90)+oval(215,430,11,11,paper,teal,4))
   s.plate('Pembaca tiket',152,248,174,218,box(6,4,157,196,'#4d7474',17)+box(22,22,124,81,'#cdd6a7',10)+text(84,68,'TAP',25,ink,700,'middle')+oval(85,145,26,26,'none',paper,4),flash(10,54))
   s.prop('credit-card',213,395,84,[key(0,59,30,1,0,0),key(38,59,30,1,0,0),key(61,-3,-31),key(87,19,11),key(100,19,11)])
   s.label('Masuk','✓  Masuk',127,608,237,32,teal,flash(56,83))
 }),
 clip('clean-vector-explainer','Lampu lipat terbuka dan berhenti dengan lembut. Cahaya jatuh pada burung yang digambar di halaman.',s=>lamp(s,false)),
 clip('clinical-procedure-3d','Tirai terbuka dan pupil mata mengecil. Pembesaran iris mengikuti perubahan pada mata yang sama.',s=>{
   s.base('cream','Atlas mata','Cahaya masuk',card(22,204,389,359,'#e5ceac',16)+path('M60 395q147-156 311 0Q215 531 60 395Z','#fff8e9','#8a6557',5)+oval(217,397,58,58,'#789e8e',ink,3)+oval(217,397,46,46,'none','#a4bc8d',6))
   s.plate('Pupil',181,361,72,72,oval(36,36,35,35,ink)+oval(25,22,6,6,paper),[key(0),key(19),key(72,0,0,.43),key(100,0,0,.43)])
   s.plate('Kisi tirai',34,231,369,82,[0,1,2].map(i=>box(0,i*24,365,17,'#ae9979',3)).join(''),[key(0),key(65,0,-72,1,0,0),key(100,0,-72,1,0,0)])
 }),
 clip('cosmos-ambient-odyssey','Sebuah kayak meluncur di danau. Alang-alang dekat bergerak lebih cepat daripada pegunungan jauh.',s=>{
   s.base('sky','Danau pada pagi hari','Di air tenang',mountains(0,207,432,331)+box(0,475,432,117,'#99c4bf'))
   s.prop('canoe',89,411,149,drift(77,-4))
   s.plate('Alang-alang',9,454,174,150,Array.from({length:13},(_,i)=>path(`M${i*13} 148q-14-56 ${i%3*9-14}-${61+i*17%64}`,'none','#486e59',5)).join(''),drift(-51,0))
 }),
 clip('crash-physics-3d','Kelereng biru menyentuh kelereng merah. Gerak berhenti pada kontak sebelum kelereng merah melaju.',s=>{
   s.base('cream','Meja kelereng','Saat bersentuhan',stand(20,486,393)+arrow(43,547,167,547,teal)+text(41,589,'Sebelum',19)+text(302,589,'Sesudah',19))
   const marble=c=>oval(40,40,37,37,c,ink,2)+path('M12 36q38 26 57-13','none','#fff0ba',6)+oval(27,21,9,6,'#ffffffbb')
   s.plate('Kelereng biru',24,407,80,80,marble('#5798b1'),[key(0),key(38,121,0,1,120),key(100,121,0,1,120)],{easing:'linear'})
   s.plate('Kelereng merah',220,407,80,80,marble('#c77358'),[key(0),key(53),key(88,100,0,1,110),key(100,100,0,1,110)],{easing:'linear'})
   s.plate('Arah sesudah',236,529,137,40,arrow(3,18,121,18,orange,4),wipe(51,81))
 },67),
 clip('dopamine-brain-spike','Tuts piano ditekan. Pulsa mencapai pengeras suara tepat saat gelombang nada muncul.',s=>{
   s.base('navy','Piano elektrik','Dari tuts ke suara',icon('musical-keyboard',33,309,153)+route(161,405,298,405)+icon('speaker-high-volume',293,341,95)+meter(42,525,349,83,[[0,.5],[.2,.5],[.35,.5],[.49,.5],[.65,.5],[1,.5]]))
   dot(s,'Pulsa tuts',[[133,420],[182,405],[272,405],[320,397]],yellow,21)
   s.plate('Gelombang nada',48,536,333,65,path('M1 32h27q12-47 24 0t24 0 24 0 24 0 24 0 24 0 24 0 24 0 24 0 24 0t24 0h34','none',teal,4),wipe(54,86))
 }),
 clip('engineering-force-diagram','Pegas pada timbangan memanjang saat tas ditarik. Ujung panah dan penanda skala bergerak bersama.',s=>springScale(s)),
 clip('evolution-agent-blobs','Burung laut mendarat dan terbang dari tebing. Jumlah pada grafik berubah bersamaan.',s=>{
   s.base('sky','Pengamatan pantai','Di tebing sarang',mountains(0,207,432,302)+path('M0 480l255-48 46 56-52 98H0Z','#b3a180',ink,3)+icon('bird',45,392,63)+icon('bird',124,388,61))
   s.prop('bird',179,381,63,enter(103,-101,5,42))
   s.prop('bird',102,396,60,[key(0),key(56),key(82,116,-124,.8),key(99,144,-152,.61,0,0),key(100,144,-152,.61,0,0)])
   s.plate('Grafik jumlah',228,519,179,87,meter(0,0,178,84,[[0,.33],[.36,.33],[.36,.8],[.7,.8],[.7,.33],[1,.33]]),wipe(7,88))
   count(s)
 })
]
function route(x,y,X,Y){return line(x,y,X,Y,'#a0c7b6',5)}
function count(s){s.label('Dua awal','3 burung',36,611,194,26,ink,undefined,{end:61});s.label('Tiga','4 burung',36,611,194,26,ink,undefined,{start:61,end:112});s.label('Dua akhir','3 burung',36,611,194,26,ink,undefined,{start:112})}
