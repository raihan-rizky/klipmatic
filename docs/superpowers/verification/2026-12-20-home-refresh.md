# Klipmatic home refresh

The refresh covers the home page, shared navigation, sign-in handoff from URL intake, and the initial style of a new editor draft.

## Design read

Klipmatic is a clip-making workspace for Indonesian creators. The reference supplies the charcoal desk, warm white type, and lime action color. The chosen dials are energy 2, rhythm 3, and motion 2.

| Decision | Purpose |
| --- | --- |
| Charcoal, cream, and lime | Keep the reference palette. Lime connects the brand with the submit action, the current edit, and its playhead. |
| Folded-film K | The upper arm loops back like the strip in the film transport. A diagonal gap separates the lower arm to suggest a cut. The header, tab, and turning feed hub share one SVG. |
| Heavy Barlow headline, Archivo body, IBM Plex Mono timecode | The headline carries the weight of the original, long instructions stay readable, and the clock holds its width. All three families ship with the editor. |
| URL intake beside the film transport | The visitor can start a project or inspect the process from the same screen. On a phone, the input comes first. |
| Dark stationary grid and restrained panel borders | The grid connects the home page with the existing editing workspace. Borders separate playback controls from footage. |
| Spacing | Tight spacing joins the label, field, and submit action. A wider break separates clipping a source from starting a video with a visual style. |
| Two rollers and a perforated film loop | Geometry, film travel, roller rotation, crop, and camera follow one clock. The physical movement makes source selection and reframing visible. |
| Editor artwork | The WebGL texture and fallback use the existing mountain image. The style samples use the editor's own typefaces, compositions, and palettes. |
| Carousel cards | Equal-size samples make type and color comparable. Each sample takes its catalogue ID into a new editor draft. Existing project drafts take precedence. |
| Transport and carousel controls | Play, pause, scrub, and direction controls use familiar media symbols. Both animations suspend offscreen and start paused when reduced motion is enabled. |
| Portrait framing | The draggable window shows which part of the wide shot the portrait will keep. Its clipped grip and the split corners of the 3D aperture repeat the diagonal cut in the K. |
| Micro-loops | The logo opens at its cut. The three stage pictograms feed film, select a moment, and lift a portrait from its slot. A marked wheel beside the style count turns during the interval before the next automatic advance. |

## Delivery gate

### Hard gates

| Rule | Result | Evidence |
| --- | --- | --- |
| R-02 Copy | PASS | A source scan of the changed interface and the catalogue found zero em dashes. |
| R-03 Mobile | PASS | Chrome measured the page at 320, 360, 390, 480, 700, 768, 880, 980, 1024, 1280, 1440, and 1920 pixels. Page width matched viewport width, section bounds fit, and the visible form and navigation controls measured at least 44 pixels in each dimension. |
| R-17 Numbers | PASS | The style count comes from the catalogue and timecodes from the simulation clock. The portrait window uses the ratio between the source and output formats. |
| R-18 Testimonials | PASS | The content consists of product actions, a labelled simulation, and shipped style samples. |
| R-23 Assets | PASS | The folded-film K was drawn for Klipmatic. The page uses local fonts, the built-in mountain image, and a custom film transport. |
| R-24 Destinations | PASS | Chrome followed each header link, all three in-page anchors, the account entry, the prompt entry, and all 13 preset links. |
| R-25 Contrast | PASS | The submit text measures 16.42 to 1, the input placeholder 7.44 to 1, and the subdued copy on the selected control 7.14 to 1. The lowest sample title/background pair is Coral at 5.10 to 1. |
| R-26 Controls | PASS | URL submission and recovery, playback, scrubbing, three stage keys, carousel controls, touch swiping, and mobile navigation each produced the result recorded below. |
| R-27 States | PASS | Browser checks covered empty and malformed input, disabled controls during submission, sign-in required, retryable failure, success navigation, and the image-based preview fallback. |
| R-28 FAQ | PASS | The workflow controls and their instructions answer the clipping question directly. |
| R-32 Keyboard | PASS | Tab reached the skip link. Enter followed it. Escape closed the menu and restored focus. Home, End, and arrow keys sought through the simulation. The arrow keys and Enter selected and opened every starter. |
| R-33 Source changes | PASS | The controls, scene, and responsive styles live in React, WebGL modules, and CSS modules. |
| R-34 Theme | PASS | The requested dark theme covers intake, playback, navigation, and style browsing. |
| R-35 Run and click-through | PASS | The packaged Next.js server returned HTTP 200. All 16 focused tests passed, as did the Chrome click-through below. Browser instrumentation recorded zero uncaught exceptions or unexpected console errors. |
| R-36 Claims | PASS | Product copy describes URL intake, transcript selection, cropping, captions, and MP4 export. |
| R-37 Direction | PASS | The supplied Klipmatic screenshot established the visual direction before implementation. |
| R-38 Content | PASS | Samples use the same catalogue and renderer as the editor. The film sequence is labelled “Simulasi.” |
| R-39 Semantics | PASS | Native links, buttons, and a labelled range expose the controls. Keyboard focus has a visible outline. The URL field has a visible label, busy state, and associated feedback. Both loops have pause controls and respect the system motion setting. |
| R-40 Media and loading | PASS | The 1080 × 1920 image has intrinsic dimensions and high fetch priority. The viewport reserves its aspect ratio. The WebGL module loads on visibility, and the photo remains available if WebGL is unavailable. |

### Purpose gates

| Rule | Result | Evidence |
| --- | --- | --- |
| R-01 Color | PASS | Lime identifies the brand, actions, and the active edit. The tonal gradient belongs to the film viewport and lights the machine. |
| R-04 Icons | PASS | The folded K and cream wordmark form the home link. The account, play, pause, and direction icons identify their controls. |
| R-06 Type | PASS | Barlow carries the headline, Archivo carries instructions, and monospaced digits mark position. |
| R-07 Grid | PASS | The stationary grid recalls the supplied workspace and gives the moving film a fixed reference. |
| R-08 Arrows | PASS | Direction buttons move the reel. The intake and prompt arrows lead into the next step. |
| R-09 Status | PASS | The simulation label identifies example footage. The phase underline shows the current stage. |
| R-10 Glass | PASS | Opaque navigation and panel surfaces keep text legible over the scene. |
| R-12 Shadows | PASS | A contact shadow locates the film mechanism. Sample shadows reproduce their respective editor presets. |
| R-13 Glow | PASS | Focus outlines and solid lime marks identify actions. |
| R-14 Cards | PASS | Cards are comparable style specimens. Workflow controls share a single playable scene. |
| R-19 Motion | PASS | Film travel, crop, camera, and playhead illustrate the editing sequence. Each stage animates its own pictogram during playback. The carousel wheel shares the auto-advance timer, and the introductory logo motion ends after two passes. |
| R-22 Illustration | PASS | The mesh shows a film transport using an image already available in Klipmatic. |

### Liveliness

| Check | Result | Evidence |
| --- | --- | --- |
| Dials | PASS | Energy 2, rhythm 3, motion 2. |
| Consistency | PASS | Bold intake typography leads into a mechanical preview, followed by a horizontal strip of actual editor samples. |
| Focal point | PASS | The submit action anchors intake. The selected film frame anchors playback. |
| Whitespace | PASS | Separate spacing scales group entry controls, playback controls, and the style library. |
| Accent | PASS | The workspace uses lime. Additional colors occur inside the preset artwork. |
| Motif | PASS | Film perforations, crop corners, the graduated ruler, and the moving strip all refer to editing. |
| Design read | PASS | The screenshot, creator audience, and dials were established before the first edit. |

### Craftsmanship and quality locks

| Check | Result | Evidence |
| --- | --- | --- |
| C-1 Intent | PASS | The design decision table records the purpose of each major choice. |
| C-2 Function | PASS | Every home control has a recorded activation or navigation below. |
| C-3 Composition | PASS | Intake, the simulator, and the style library each support a distinct user action. |
| C-4 Resilience | PASS | The packaged page passed mobile touch, keyboard, wide-screen, reduced-motion, WebGL fallback, input validation, and retry checks. |
| C-5 Evidence | PASS | The catalogue supplies names, colors, and samples. The timer supplies playback data. |
| R-05 Layout | PASS | A real interactive film sequence explains the steps. A separate strip handles style comparison. |
| R-11 Radius | PASS | The input, transport, and samples have small, consistent corners. Preset geometry stays specific to its design. |
| R-15 Actions | PASS | “Cari klip terbaik,” “Masuk untuk lanjut,” and “Buat video dari prompt” name their destinations or outcomes. |
| R-16 Language | PASS | Indonesian interface copy describes concrete editing actions. |
| R-20 Identity | PASS | The film loop, crop gate, and engraved time ruler connect the interface to the product. |
| R-21 Dark theme | PASS | The reference establishes a dark editing environment for evaluating footage and type. |
| R-29 Palette | PASS | The chrome uses neutral surfaces, cream text, and one lime accent. Catalogue colors belong to the samples. |
| R-30 Originality | PASS | The model and controls were composed around Klipmatic's own workflow and reference. |
| R-31 Rationale | PASS | Color, layout, type, spacing, artwork, cards, and motion each have a stated purpose above. |

## Browser click-through

| Control or input | Observed result |
| --- | --- |
| Langsung ke konten | Tab exposed the link with dark text on lime. Enter navigated to `#main-content`. |
| Klipmatic | Returned from the account page to the home page. |
| Cara kerja, Pustaka gaya, Buat klip | Reached `#cara-kerja`, `#gaya`, and `#url-video`, respectively. |
| Riwayat, Buka editor, API Key, Akun | Reached `/projects`, `/editor`, `/settings/keys`, and `/login`, respectively. |
| Mobile Menu | Opened on tap. Escape restored focus to the opener. Clicking outside dismissed it. Selecting a link closed it and followed the anchor. |
| Cari klip terbaik | Empty and malformed inputs showed native validation. A valid URL reached the real project endpoint, which returned the signed-out response. |
| Masuk untuk lanjut | Opened the account page. Returning to intake restored the submitted URL from the same tab. |
| Busy state | The source input and submit button disabled while a test response was pending. |
| Coba lagi | Reused the original request key after the simulated server failure. |
| Mulai analisis baru | Generated a fresh request key for the same URL. A successful fixture response navigated to the project and job returned by the endpoint. |
| Sumber, Sorotan, Ekspor | Each selected its own frame and instructions, marked its button as current, and paused playback for inspection. |
| Posisi simulasi | Clicking the ruler moved the playhead. Home and End reached 0 and 18 seconds. Left moved back by one tenth of a second. |
| Putar simulasi, Jeda simulasi | Time advanced on play and held on pause. The normal motion preference started the visible transport automatically. |
| Geser bingkai | Dragging the window held the export preview and changed the part of the source visible in the portrait. Home, End, the arrow keys, mouse dragging, and a mobile touch drag all changed the framing. Returning from Sumber to Ekspor retained the selection. |
| Gaya sebelumnya, Gaya berikutnya | Previous at the first sample wrapped to 13. Next returned to 1. |
| Putar deretan gaya, Jeda pergeseran gaya | Automatic advance changed the visible sample. Pause held it past the next advance interval. |
| Touch swipe and mouse drag | Both advanced the strip. Releasing a drag kept the visitor on the home page. |
| Preset links | Chrome navigated through the catalogue by keyboard and opened each link. The editor's style control displayed the matching name for every row below. |
| Buat video dari prompt | Opened the editor from the footer. |
| WebGL unavailable | With WebGL disabled in a second browser page, the mountain image, crop, stage keys, and time controls remained usable. |

| Editor style | Query value opened in the editor |
| --- | --- |
| Editorial Forest | `editorial-forest` |
| BlockFrame | `blockframe` |
| Blue Professional | `blue-professional` |
| Bold Poster | `bold-poster` |
| Cobalt Grid | `cobalt-grid` |
| Code Editorial | `code-editorial` |
| Daisy Days | `daisy-days` |
| Capsule | `capsule` |
| Broadside | `broadside` |
| Biennale Yellow | `biennale-yellow` |
| Cartesian | `cartesian` |
| Coral | `coral` |
| Creative Mode | `creative-mode` |

## Logo verification

The production build and both branding-related tests passed. Chrome fetched the header image and tab icon from their versioned URLs and both responses matched `apps/web/app/icon.svg`.

The loop stayed open and the cut between the two strokes remained visible in raster proofs at 16, 32, 40, 64, and 176 pixels. Header captures showed the lime mark beside the cream wordmark on charcoal. Across viewport widths of 320, 390, 768, 1024, and 1440 pixels, the mark measured 40 × 40 pixels inside a 44-pixel-high home link. At 320 pixels, 64 pixels separated the link from Menu. Opening Akun on mobile and activating the logo with Enter returned to the home page.

## Framing and micro-loop verification

The updated web app passed TypeScript checking and all 11 focused tests in the homepage motion, navigation, browser icon, and URL intake suites.

Chrome checked the updated local page at 320, 390, 700, 768, 980, 1024, 1440, and 1920 pixels. The three stages kept the same panel height. Pixel reads from WebGL confirmed that the source and export views kept the complete mechanism inside the viewport. Moving the portrait window between its endpoints produced different rendered images at the same timecode.

The crop also worked on the image fallback. Losing and restoring the WebGL context and resizing the viewport preserved the selected framing. Blocking the sample photo in a fresh browser context displayed the unavailable message and disabled the framing control.

Chrome sampled the five CSS gestures separately. The lower stroke of the logo used the same SVG as the header image. Hover repeated the splice. Each active stage produced changing transforms during playback and held its pose on pause. The carousel wheel followed the 3.6-second auto-advance interval and stopped for reading and manual pause. All five became static with reduced motion, including when playback was started manually. The three stage buttons retained their names and 44-pixel targets at 320 pixels.

## Style previews and How To Use

Each preview is a 3.6-second motion example built from the selected starter's actual sample text, typeface, composition and palette. BlockFrame stamps the type onto its plate, Code Editorial types each line, and Daisy Days opens a flower above the sticker. The separate editor link passes the same starter ID into a new draft.

The guide borrows the edge perforations of the film transport. Its dark selector stays in place while the cream sheet changes between video clipping and prompt creation. The final link takes the reader directly to the source field or the style library. The instructions use the labels from the corresponding editors.

| Delivery check | Result | Observation |
| --- | --- | --- |
| R-03, C-4 responsive layout | PASS | Chrome checked 12 widths from 320 through 1920 pixels. The page fit each viewport. The guide copy fit its sheet, and visible navigation, guide and card controls measured at least 44 pixels in both dimensions. |
| R-04, R-08, R-15 controls | PASS | The play symbol operates the artwork. The link labelled “Pakai gaya” opens the editor. The guide's return arrow goes to the corresponding starting control. |
| R-07, R-20, R-29, R-31 composition | PASS | The perforated edge connects the guide to the transport above it. Ink and cream give the ordered steps a readable surface. Lime marks the selected route. |
| R-17, R-23, R-38 sample content | PASS | All 13 names, IDs, text samples, fonts and palettes come from the editor catalogue. The library labels the choreography “contoh gerak.” |
| R-19, R-40 playback | PASS | Chrome sampled changing visual properties during playback for every style. Two rendered frames differed in each of the 13 artworks with the controls held still. Each style used its own named choreography. |
| R-24, C-2 editor handoff | PASS | Browser clicks and keyboard activations reached all 13 editor URLs. Each editor displayed the corresponding name in its style selector. The editor check used a local allowance fixture. |
| R-25 contrast | PASS | The player label measures 15.75 to 1. Instruction text measures 8.18 to 1 on the cream sheet and the step numerals measure 5.90 to 1. |
| R-26, R-27 player states | PASS | Only one card played at a time. Pause held its animation times, and resume continued from the held frame. The sample suspended offscreen and in a background tab. Selecting a partially visible card or resizing kept the artwork in view. Dragging the artwork advanced the strip. |
| R-32, R-39 input and motion preferences | PASS | Arrow keys wrapped in both directions. Selecting a visible loop copy focused its original. A phone tap played the sample, and a swipe advanced the strip. Reduced motion started the strip and samples still. Explicit Play worked, and the five decorative gestures stayed still. |
| R-05, C-3 guide | PASS | The video route covers source, transcript, editing and MP4. The prompt route covers style, prompt, settings, generation and export. Both native radio options worked by click and arrow key. Activating each guide link focused its destination. |
| R-35 verification | PASS | All 18 focused tests across five suites and the web TypeScript check passed. Chrome recorded zero page exceptions or console errors during the gallery and guide checks. |

Desktop and phone captures and the measured style and link results are in `output/home-refresh`. The preview checks ran on the local Next.js development server. They exercise the catalogue examples and editor selection without submitting a generation job.

### Six guide illustrations

The link route shows a URL entering its field, a marker selecting a transcript excerpt and a landscape crop closing to portrait. The idea route fans type swatches, inserts a prompt line and moves a playhead across a cut. Each step gets a 2.4-second turn. Pressing its illustration repeats that step, and pressing it again restores the sequence. A lime background on the repeat symbol identifies the selection.

| Check | Result | Evidence |
| --- | --- | --- |
| Motion and identity | PASS | Chrome followed both three-step sequences in order. Each of the six step buttons played its drawing for two individual cycles while its neighbors stayed paused. Peak and initial poses painted different pixels. The animated parts returned to their original widths and transforms at the loop boundary. |
| Playback and access | PASS | The guide control held all animation times. Switching routes retained a manual pause. Backgrounding the tab or scrolling away suspended playback. With reduced motion enabled, the guide started still and responded to explicit keyboard or touch playback. |
| Layout | PASS | Both paths fit at ten widths from 320 to 1920 pixels. The drawings and text occupied separate grid cells. Each guide action measured at least 44 pixels in both dimensions. |
| Verification | PASS | The web TypeScript check and 21 focused tests across five suites passed. Chrome recorded zero page exceptions or console errors. Measurements and screenshots are in `output/home-refresh/guide-loop-checks.json`, `guide-loops-desktop.png` and `guide-loops-mobile.png`. |

## Verification environment

The production build used the repository's Windows junction helper for standalone dependency packaging. The standalone server served its own static assets and public media on loopback. Chrome used a separate browser profile and software WebGL.

The editor allowance and successful and retryable project submissions used local fixture responses. The anonymous submission exercised the real sign-in requirement. A production authentication session, a worker-generated clip, and a live MP4 export were outside this UI check.
