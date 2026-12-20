# Real examples for the Klipmatic Styles picker

## Source-film revision

The user chose the published art direction of Doorless Explainer Video and Lemo-Opuscar after reviewing the illustrated examples. This revision supersedes the original storyboards and portrait render below. All 132 Doorless IDs use their matching gallery card. Diagram Animasi uses Assembly-Line Diagram and Editorial Cutout uses Red Paper-cut. Each detail view shows the original framing, a representative still, a playable silent clip and a link to its credited source. Apply carries the style's materials, motion, palette and type into the editable brief. The user's brief supplies the subject.

Design for review · 20 December 2026

Someone choosing a style should be able to watch five seconds and say what the style does. Today the 132 catalog entries share a preview made from a translucent rectangle, a moving shape and, in most cases, a connector. For Pembanding Geser, the catalog calls for a divider that reveals two states of the same object. The sample never performs that reveal.

The design gives each catalog style a finished example made with Klipmatic. Diagram Animasi and Editorial Cutout use the same preview component, bringing the proposed total to 134. The change belongs in the selected style’s detail pane, where the editor already offers **Putar contoh**.

## Approaches

| Approach | What the editor user gets | Tradeoff |
| --- | --- | --- |
| Prepare a clip for each style ahead of time | A representative scene that can play as soon as someone browses, including on an empty project | Each entry needs artwork, an authored sequence and a checked render. Clips can be reused across browsing sessions. |
| Generate a clip from the current brief on selection | A preview starring the user’s own subject | Browsing depends on a usable brief and a generation step. Comparing several styles requires several results. |

I recommend prepared clips and read the request to continue as agreement with that direction. The five-second duration, the inclusion of the two featured styles and the example briefs below are design choices for review.

## What the editor user sees

Selecting a style shows its name, its existing direction and a vertical poster taken from the moment that best demonstrates the action. A split image makes a useful poster for a reveal. A completed grid makes a useful poster for a bento layout. Use the available detail-column width, with a portrait player that fits on a phone. Judge legibility at the existing 168-pixel preview width as well.

**Putar contoh** plays that clip once, inline and muted. The user can pause, resume or replay it. Each selection starts at its own poster, including when the user switches during playback or closes and reopens Styles. The poster has a short Indonesian description of the subject and action. Playback starts on a deliberate press for keyboard, pointer and touch users.

The searchable list uses the existing catalog text. Selecting a style loads its poster. Pressing play loads that single video. On a playback failure, keep the selected style, show its poster and offer **Coba lagi**. If the poster itself fails, show the written description. **Apply** passes the selected style ID to the project. The user’s brief supplies the subject when they generate their own video.

## Two examples from the same channel intro

Use an original orange fox mascot for a fictional cartoon channel called **Rubah Kecil**. The two clips reuse the character model sheet so the difference comes from the style.

| Time | Pembanding Geser | Kisi Bento |
| --- | --- | --- |
| 0–1 s | A pencil drawing of the fox lifting one paw fills the portrait. Its dark ear tips and curled tail read even at thumbnail size. | The colored fox waves from the large tile. The neighboring tiles reveal the edges of two illustrated episode stills. |
| 1–4 s | A vertical divider sweeps across the drawing. It reveals the painted fox at exactly the same scale and pose. Halfway through, one eye is pencil and the other is inked. | The large tile comes forward. The two smaller stills settle into place, one of a rainy bus stop, one of a kite in a tree. A short tile carries the channel name. |
| 4–5 s | Hold on the finished character. Choose the halfway reveal for the poster. | Pull back just enough to see the complete arrangement and hold. Use this grid for the poster. |

## Producing the clips

- Key the examples by the existing profile ID. The expected set is the union of the 132 catalog IDs and the two featured motion-style IDs. A display name can change independently of its clip.
- Keep a reproducible Klipmatic composition and its original or cleared visual assets for each example. The brief below supplies its subject and decisive action. Shared character sheets, maps, fonts and motion helpers are appropriate where the resulting scenes tell distinct stories. Use actual interface captures, photos, illustrations, labeled diagrams, or meaningful typography according to the style.
- Author the scene at a supported project size of 1080 × 1920 and 30 fps in a valid ten-second composition. Stage the whole example in the first 150 frames. Validate sources with the existing composition parser, including the limits of five image assets and 48 visual layers. Render those frames with the same layer renderer and font/image preparation used for MP4 export. Its image layers, keyed reveals, transforms and text tracks support both fox storyboards.
- Downscale the rendered frames to 432 × 768 and encode a five-second H.264 MP4. Export a WebP poster from an identified frame of that render. Ship both files under `apps/web/public/style-examples/`, addressed by profile ID and media revision. Render them during catalog authoring so the application build can serve the prepared files directly.
- `StyleGallery` owns selection and Apply. `MotionStyleSample` receives the profile, looks up the poster, clip and accessible description by `profile.id`, and releases its player on selection change or close. Load only this small lookup at runtime. Store composition sources, artwork and the reproducible render command with the catalog authoring tools.
- Write in-frame labels in Indonesian. Use readable type, distinct silhouettes and enough time to see the outcome at picker size. Use original fictional counts and locations where a data example needs values. Make charts and annotations follow the events they describe.

## Checking the result

Check the expected ID set against the actual catalog and open every clip and poster. Verify duration, dimensions, decoding, a matching poster frame and a distinct sequence for every ID. View frames from setup, action and outcome for all 134 examples. Play each example at picker size to judge its signature motion and pacing. For the fox reveal, check that the muzzle and raised paw register across the divider. For the bento clip, check that the stills depict two different scenes and that the grid returns to a readable overview.

Use the normal Styles entry point on desktop and a narrow phone viewport. Exercise search, category, select, play, pause, replay, rapid switching, close, reopen, retry and Apply. Verify which media the browser requests and that a late media event belongs to the active selection. Exercise the player by keyboard and with reduced motion enabled. A missing example is a catalog error to fix before delivery.

The builder can choose specific asset files, paint treatments, incidental copy, illustrative data and compression settings. Keep each example’s counts and charts internally consistent. Art can be shared across compositions. The profile’s direction, the visible event for each row and the playback behavior define acceptance.

## Catalog briefs

Each row describes what should actually happen on screen. These are proposed scenes for authoring. The two fox scenes also have timed storyboards above.

### Featured motion styles

| Style | Five-second example |
| --- | --- |
| Diagram Animasi | A desk-lamp arm straightens over a notebook. A ruler measures the lamp head’s travel while its base stays in view. |
| Editorial Cutout | A paper cyclist coasts past torn-paper houses. A spinning wheel fills the frame and becomes a station clock as the cyclist looks up. |

### Produk dan aplikasi

| Style | Five-second example |
| --- | --- |
| Pembanding Geser | A divider sweeps across one fox mascot, exposing the painted finish over its registered pencil drawing. |
| Kisi Bento | The fox hero tile advances, episode stills and the Rubah Kecil name settle around it, and the whole grid comes into view. |
| Tangga Pencapaian | A tiny bookshop climbs three illustrated order milestones. At its first hundred orders, the owner turns the sign to “Terima kasih”. |
| Cakrawala Aktivitas | Pages from an illustrator’s calendar rise into a skyline. Each day’s column counts completed sketches, with a sketch visible on the busiest day. |
| Sorotan Perangkat | A phone displays a train ticket. The view moves in as a fingertip taps “Tampilkan tiket” and the platform number fills the screen. |
| Bukaan Layar | A closed laptop opens around its hinge. Once upright, its display wakes to a finished mountain illustration. |
| Perbandingan Paket Bertingkat | A photo-print shop offers small, medium and framed prints. Each sample print slides into the package that includes it. |
| Rekap Peluncuran | Numbered envelopes stack up on a zine maker’s desk as preorders arrive. The counter stops on the size of the first print run. |
| Tur Panel Transparan | A music editor advances from track selection to trim to export. The active translucent panel lifts forward over a visible waveform. |
| Sorotan Perintah | In an illustration app, the artist presses “Gandakan”. A second leaf appears on the empty side of a botanical print. |

### Shorts dan hitung mundur

| Style | Five-second example |
| --- | --- |
| Coretan Deadpan | A line-drawn cat nudges a pencil off a desk, then keeps a completely straight face as the pencil rolls past below. |
| Kalender Pencapaian | A runner’s log flips through training days. Muddy shoe prints stop on the day labeled “5 km pertama”. |
| Infografik Bidang Tebal | Lunch trays from a school canteen sort into fruit, bread and drinks. Each bold pictogram count ticks as its tray arrives. |
| Tipografi Perkusif | A drummer counts in. “Satu”, “dua”, then “mulai” strike different positions in time with the sticks and settle on the final downbeat. |
| Hitung Mundur Kuis | A striped tail pokes out of a box. Three beats count down before a ring-tailed lemur looks out. |
| Sorot Kutipan | An illustrated notebook opens on the original line “Mulai dari satu garis”. A yellow pencil follows the reading order and circles “garis”. |
| Rincian Bergulung | A café receipt unrolls past two coffees at Rp10.000 each and bread at Rp8.000. Pause on a Rp2.000 discount, then reveal Rp26.000. |
| Komedi Sebab-Akibat | A corgi tugs a ribbon, the gift box lid lifts, and confetti lands on its nose. Cut to the sneeze. |
| Percakapan Bercabang | A group chat asks “Piknik di mana?” Replies branch to the lake and the park, each with a little location photo. |
| Pembuka Kejutan Fisik | A plain-looking envelope drops into a mailbox. A folded paper bird springs out of the other side and spreads its wings. |
| Rekap Bertahap | A reading diary rearranges book covers into books finished, pages read and a final close-up of the reader’s favorite. |

### Teknologi dan alur kerja

| Style | Five-second example |
| --- | --- |
| Jaringan Kerja Terkoordinasi | A bakery order reaches the baker, decorator and packer. Their completed pieces meet in one ribboned cake box. |
| Alur Otomasi | A new photo enters a print queue. The portrait-size decision sends it to a postcard printer and a finished card slides out. |
| Fabel Pilihan | A mouse at a rainy fork considers a puddle and a dry stepping stone. Two brief consequences appear before it picks the stone. |
| Jejak Algoritme | Trace a search for “Melati” in an alphabetized shelf of seed packets. The checked interval narrows until the matching packet lifts out. |
| Neraca Biaya | A balance weighs two fictional print quotes for the same zine. Adding a binding charge tips the beam toward the higher total. |
| Penampang Chip | A labeled diagram of a toy keyboard’s sound chip opens above one key. A pulse travels to the speaker and a note appears. |
| Sorot Perubahan Kode | Two versions of a title animation highlight the change from `fadeMs = 500` to `fadeMs = 1000`. Aligned playheads demonstrate the longer fade. |
| Terminal Bertahap | A terminal shows a local photo-export command followed by three named thumbnails. The final file count holds next to the prints. |
| Medan dan Gaya | A bar magnet rotates beside a compass. The needle and nearby field arrows turn while the tabletop stays fixed. |
| Poster Data Bergerak | A fictional bike-share poster counts rides by neighborhood. Illustrated bike racks reorder as the evening totals arrive. |
| Matriks dan Hubungan | Bus routes run down a timetable and stops across it. Two highlighted intersections identify a connection at “Pasar”. |
| Rute Lokal dan Cloud | One travel photo follows two labeled routes to a device album and a cloud album. A shared clock marks their illustrated arrivals. |
| Dua Alur Kerja | Two identical postcards start on the same line. A person hand-stamps one while a roller stamps the other. The results meet face up. |
| Siklus Produksi | A potter shapes, glazes and shelves a cup. The camera follows the order slip back to the wheel for the next cup. |
| Papan Peringkat Hasil | A festival tasting board counts fictional votes for three ice creams. Mango moves into first and its scoop rises above the board. |
| Balapan Grafik Batang | Three named library genres race across a checkout chart from Monday to Friday. Each book-cover label travels with its bar. |
| Diagram Sistem Isometrik | An order travels from a café register to the kitchen on an isometric floor. A ready signal returns when the cup reaches the counter. |
| Cetak Biru Berlapis | A pocket camera’s shell, lens plate and rear screen separate along parallel guides, then line up around the same lens opening. |

### Dokumenter dan investigasi

| Style | Five-second example |
| --- | --- |
| Jejak dan Linimasa | A postal bicycle crosses a town map. Freeze its trail at the library while a matching timestamp highlights the delivery on an illustrated log. |
| Siluet dan Penampang | A guitar silhouette opens into a labeled cutaway. The bridge stays on the same baseline as the camera reveals the wood beneath it. |
| Esai Arsip Teknologi | The round spool of a cassette match-cuts to the jog wheel on an audio editor. A hand turns each to find a note. |
| Esai Tinta Monokrom | An ink-painted station platform narrows to the moving minute hand of its clock as the final train pulls away. |
| Panorama Kronik | Travel across a fictional harbor mural from warehouses to a market, cut to its bell, and find the bell again in the wide view. |
| Ruang Isometrik dan Denah | A reading room’s isometric shelves flatten into its floor plan. The blue returns desk anchors both views. |
| Sketsa dan Detail Ruang | An architect points from a theater plan to a sketched arch. The camera follows the pencil to the arch’s carved keystone. |
| Arsip Bukti Bertahap | A theater ticket dated Friday sits in a spotlight. Its seat number leads to the same handwritten number on a rehearsal photo. |
| Sapuan Cahaya Malam | A harbor light sweeps across water, then catches a small fishing boat. Hold on its painted name and reflection. |
| Papan Bukti Terhubung | A fictional museum curator traces a ceramic maker’s mark from a vase photo to the matching stamp on a catalog card. |
| Runtuhnya Susunan | A toy-block tower on a play mat settles when a loose block shifts. The striped top block lands beside a wooden giraffe. |
| Dua Linimasa Sinkron | Follow a bread delivery and a café’s opening preparations on two strips. Both meet at the door when its clock reads seven. |
| Kronik Naik Turun | A fictional cinema’s ticket curve climbs on opening night and dips on a rainy weekday. The marquee changes at each turn. |
| Halftone dan Peta | A printed street map fills the frame. A halftone magnifier travels to a square and reveals the Saturday market stalls. |

### Data, ekonomi, dan peta

| Style | Five-second example |
| --- | --- |
| Jaringan Lintas Skala | Follow a call from one island on a fictional map, through an undersea cable cutaway and back to a ringing phone on the other island. |
| Atlas Peradaban | Zoom from an illustrated valley to its old pottery market. The same stone bridge anchors the wider trade route and the inset. |
| Arus pada Peta | Visitors leave a ferry for a fictional festival. Dots bunch at a fork and spread onto two paths before the gates open. |
| Atlas Relief Kertas | Ink contours build a paper hill. A drawn footpath curls from a hut to the lookout at its crest. |
| Esai Benda Tunggal | A worn brass key turns slowly in sidelight. The view holds long enough to see the polished tooth and the initials on its bow. |
| Lensa Garis Batas | A magnifying lens traces the edge of a community garden map. Two adjoining plots come into focus at the same gate. |
| Peta Perubahan Wilayah | Two dated plans show a fictional park extending onto a former parking area. Its fountain anchors both outlines. |
| Peringkat dalam Waktu | Three fictional districts change rank for library visits across two months. Each district lights on the map as its rank moves. |
| Wilayah Layanan Bertumbuh | Delivery coverage expands from a florist to a second shop. A previously distant house receives its first bouquet. |
| Diorama Ekonomi | Pan past layered fruit stalls at different speeds. Cut from a shopper lifting three oranges to the seller adding three to the sales tally. |
| Jejak Belokan Terukur | A delivery bicycle rounds a painted corner on a practice court. Timed marks follow the front tire. A comparison circle picks out its turning path. |
| Teka-teki Bentuk Wilayah | Two park-map pieces separate at a winding stream. A bridge inset shows where their paths connect before the pieces rejoin. |
| Atlas Datar Berpenanda | On a fixed map of a fictional island, three village markets open in morning order. Each flag pops at its actual map point. |
| Lensa Simpul Jalur | Pull in from a whole cycle route to a single footbridge. The two path ends and the bridge’s span mark stay attached while zooming. |
| Isi Keranjang dan Nilai | The same market basket holds three mangoes, then five. At Rp4.000 each, the total rises from Rp12.000 to Rp20.000. |
| Irama Siklus | A tide dial turns from low to high beside a painted jetty. The tied skiff rises and pauses as the dial reaches its crest. |
| Pertumbuhan Jalur Transit | A fictional tram map grows from the depot to the market and museum. Station dots stay put while the construction year changes. |
| Pohon Organisasi Berlapis | A community theater poster unfolds into director, costume and lighting branches. A sewing-machine badge settles beside the costume lead. |
| Atlas Lipat | A folded walking map opens a second panel. The river continues across the crease and leads to the next illustrated neighborhood. |
| Peta Perjalanan dan Jejak | A ferry advances between islands with a fading wake. A cloud shadow crosses one island independently of the route. |
| Radar Sapuan | A weather-radar sweep crosses a fictional coast. Rain patches become visible at the town and headland as the sweep reaches them. |
| Komik dengan Peta | A cartoon hiker unfolds a map. Cut to the missed fork on the trail, then back to the hiker turning the sign the right way up. |
| Batas Tahun ke Tahun | Two dated drawings of a fictional orchard morph on the same plot. An inset enlarges the row of trees added along its edge. |
| Ekonomi Vektor Beralur | An illustrated cacao pod opens into beans that slide into a wrapped chocolate bar. The flow ends at the shop counter. |
| Monumen Perbandingan | Three illustrated town clocks stand on one baseline. The camera moves between them while the same height scale stays visible. |
| Diagram Arus Paralel | Equal baskets of apples enter two fictional packing lines. Separate counters tick only when a packed box reaches each finish. |
| Kronik Peta dan Tokoh | An illustrated bookseller cycles to a new stop. The next dated map adds that neighborhood to her traveling library route. |
| Denah Struktur Bertingkat | A library floor plan unfolds into a cutaway of two stories. The same yellow staircase connects the reading room to the stacks. |
| Sorotan Topografi | Follow a trail over a relief map. Light catches a ridge and the path’s broad turn around it becomes visible. |
| Penghitungan Token | Color-coded tickets drop into three festival ballot boxes. Each candidate’s counter increments when its ticket lands. |
| Alur Pertumbuhan Akumulatif | Monthly ribbons of donated books join a school library total. Their widths correspond to the labeled counts in each delivery. |

### Sains, skala, dan penampang

| Style | Five-second example |
| --- | --- |
| Irisan Klinis Bertingkat | A side portrait opens into an illustrated ear cutaway. A pointer stays on the eardrum as the view moves closer. |
| Anatomi dari Beberapa Sudut | A labeled shoulder illustration turns from front to back. The paired views identify the same shoulder blade with matching pointers. |
| Rekonstruksi Denah Klasik | A drawing of a courtyard lights one column position at a time. An elevation rises above the plan and completes its arcade. |
| Lintasan Planet | A small moon moves around an illustrated planet. A lit marker follows it before the view widens to reveal the planet’s own path. |
| Dari Jaringan ke Sel | An onion skin seen through a classroom magnifier becomes a close-up of its tiled cells. One boundary matches through the cut. |
| Lensa Gravitasi | A labeled galaxy lies between a distant star and an observer. The illustrated light path bends and the midpoint detail enlarges. |
| Putaran Siluet Benda | A travel mug turns from handle-on to side-on through matching silhouettes. A width marker spans its handle on the side view. |
| Membran Mikro Bercahaya | A plant-cell illustration highlights a short piece of membrane. Colored particles drift on each side as the camera pauses on their different densities. |
| Infrastruktur Terurai | A stop on a city tram map opens into its ticket reader. A tap lights the reader and the wide map shows the passenger entering. |
| Vektor Bersih Berpegas | A compact folding lamp springs open over an empty page. The head settles softly and a circle of light reveals a penciled bird. |
| Urutan Anatomi | A drawn eye changes pupil size as a blind opens. A magnified iris and pointer follow the change in the same eye. |
| Ruang Hening Berlapis | A lone kayak drifts across a still mountain lake. Near reeds slide past while the distant ridge barely shifts. |
| Jejak Kontak dan Gaya | A blue marble taps a red one. Freeze at contact and retain both short direction trails as the red marble rolls away. |
| Jalur Sinyal dan Respons | A musician presses an electronic piano key. A pulse reaches a speaker and a waveform rises at the same instant. |
| Diagram Panah Gaya | A hand stretches a spring scale holding a small bag. The arrow and marked spring length increase together in the close-up. |
| Agen Populasi | Illustrated seabirds arrive at and leave a nesting ledge. An adjacent count chart steps when each bird lands or departs. |
| Uraian Rakitan dan Irisan | The cap, lens and battery of a pocket torch separate on one axis. A cutaway pinpoints the contact before they reassemble. |
| Arena Skala Bergerak | A miniature train rolls past a toy figure and onto a table beside a real-size ticket. The final frame holds both scales together. |
| Jelajah Arsitektur | A museum floor plan opens room by room. Follow a blue doorway from the plan into a gallery hung with one large painting. |
| Struktur Monolit | A cutaway opens in an illustrated stone arch. A labeled support and adjacent stones stay visible when the whole arch returns. |
| Penampang Aliran | A watering can tilts in cutaway. A ribbon moves from the reservoir into the spout with the can walls visible throughout. |
| Sains Vektor Datar | Warm breath touches a cold illustrated window. Droplets gather where it fogs and merge into one descending bead. |
| Diagram Elektromekanik | A bicycle wheel turns a dynamo. A phase marker follows its rotation while the headlamp lights in the same diagram. |
| Penampang Mekanis | A sewist turns a handwheel. In cutaway, the crank and needle bar move together and one stitch appears in the fabric. |
| Ulang Gerak dengan Telemetri | Replay a skater rounding a marked bend from above. A time cursor meets the low point on the speed plot at the turn. |
| Orbit dan Panel Pengukuran | A small satellite travels along an illustrated oval. A distance marker and plot move together as it passes its closest point. |
| Penampang dan Daya Apung | Wooden blocks are loaded into a toy boat. Its painted waterline sinks relative to the fixed water surface in the cutaway. |
| Aliran Cairan dalam Penampang | A garden irrigation pipe splits into two watering lines. The highlighted branch and its destination flowerbed appear together in an inset. |
| Papan Jalur dan Ikatan | Two halves of a backpack buckle slide together on a tabletop. The indicator moves from “Terbuka” to “Terkunci” when the catch seats. |
| Lompatan Skala Sains | Follow a leaf from the branch to its veins and back to the crown. A nick on the same leaf anchors each change of scale. |
| Sistem Kendaraan Berlapis | A city bicycle separates into frame, drivetrain and wheels. A colored path follows the chain to the rear hub before the bike reforms. |
| Sketsa Beban Struktur | Place a toy truck on a model bridge drawing. A highlighted path follows its load across the deck to the supports. |
| Skala Benda dan Kota | An illustrated city bus aligns with a marked curb. A pullback shows the same measured bus length repeated along the block. |

### Pembelajaran dan buku

| Style | Five-second example |
| --- | --- |
| Logika Figur Garis | A line-drawn librarian picks the blue return bin. Follow the book to the correct shelf, then trace the choice back to the bin. |
| Figur Garis di Ruang Kerja | A stick-figure illustrator touches the broad brush on a drawing tablet. The next stroke turns into a wide swath of blue paint. |
| Peta Konsep Berkelanjutan | Move across one illustrated coffee-flavor map from the central cup to “buah” to a cherry. Keep the visited branch in view. |
| Rantai Gerak | A row of painted wooden dominoes falls across a child’s table. Slow one contact before the last domino rings a little bell. |
| Kronik Coretan Kapur | Chalk draws a tiny waterfront village. A second chapter adds a ferry and a waiting figure steps onto the pier. |
| Esai Tinta Minimal | A single ink bud gradually opens into a flower. Hold on the bent stem, the emerging petals and the finished blossom. |
| Tuas Prioritas | A bookbinder’s task tokens sit on a balancing lever. Moving the two time-heavy jobs reveals their share of the illustrated workday. |
| Kolase Kertas Vintage | A torn round sun match-cuts to a record label. A paper listener looks up as the stylus lands. |
| Tanya Jawab Figur Garis | A figure asks “Mana utara?” beside a folded map. A compass needle settles and the figure rotates the map to match. |

### Esai visual dan tipografi

| Style | Five-second example |
| --- | --- |
| Panel Sinyal Industrial | A studio’s “Siaran” light switches on. Metal-framed panels shift to reveal the live microphone meter, then hold on the steady signal. |
| Lapisan Prisma dan Serif | A translucent colored plate passes over a botanical specimen. Its pinned serif name stays legible as a second leaf detail appears. |
| Medan Gelombang Radial | Two raindrops hit a pond seen from above. Rings spread from both impact points and pause where their crests meet. |
| Anotasi Putar Ulang | Freeze a badminton player choosing a drop shot. Draw the shuttle’s short arc and replay the landing just over the net. |
| Kisi Tipografi Silang | “Pasar” slides across a market poster as “Minggu” rises into its column. The type locks to the grid above the opening time. |
| Dongeng Potongan Kertas | A paper fox runs through layered forest cutouts. Its orange tail match-cuts to a leaf that lands beside the fox in the next shot. |
