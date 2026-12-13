# HyperFrames clip styles

Klipmatic's clip editor adapts these HyperFrames registry recipes from [HeyGen's revision 01415e2](https://github.com/heygen-com/hyperframes/tree/01415e27c87b93f167ad17b7b84b7a2fca2f04cd/registry). Copyright 2026 HeyGen, Inc. The adaptations carry the accompanying [Apache 2.0 license](LICENSE).

| Registry file | Adaptation |
| --- | --- |
| components/caption-highlight/caption-highlight.html | Draw the active-word sweep from the clip's timed words. |
| components/bottom-up-letters/bottom-up-letters.html | Stagger graphemes on the opening hook in the canvas. |
| components/caption-clip-wipe/caption-clip-wipe.html | Drive the clipping region for each spoken word. |
| components/caption-editorial-emphasis/caption-editorial-emphasis.html | Animate word entry and speech emphasis inside the editor's caption layout. |
| components/browser-device-stage/browser-device-stage.html | Draw generic browser and phone apertures around decoded clip footage. |
| blocks/hw-frame/hw-frame.html | Draw the animated outline and corner marks around a live video inset. |
| blocks/camcorder-hud/camcorder-hud.html | Draw the viewfinder and read the counter from edited output time. |
| components/grain-overlay/grain-overlay.html | Draw a deterministic film texture with steps driven by the seekable composition. |
| components/vignette/vignette.html | Apply a radial edge vignette within the primary footage. |
| blocks/lt-clean-bar/lt-clean-bar.html | Reveal an editable speaker label using its saved time range. |

These changes bind the motion and framing to Klipmatic's media, caption controls, fonts, and timebase. The packaged browser runtime and GSAP come from the pinned HyperFrames 0.10.35 distribution. The GSAP 3.14.2 copy keeps its copyright header and uses the [GSAP Standard License](https://gsap.com/standard-license/).
