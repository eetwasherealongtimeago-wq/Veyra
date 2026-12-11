# Photo mode: what people dislike in image editors, and what Veyra does instead

Gathered December 2026 from review aggregators (G2, Capterra, Trustpilot), Adobe's community forums,
and press coverage of GIMP 3 and of Affinity's relaunch under Canva. Forum and review complaints
skew toward unhappy users, so these are directions, not measurements.

## Complaints

| Editor | What people complain about |
|---|---|
| Photoshop | Subscription-only and expensive. Generative AI gated by monthly credits that run out, including when results are wrong. Slow and crash-prone with large files; reviewers say speed has barely improved in a decade. Steep learning curve. |
| Photoshop smart objects | The way to work non-destructively, but most tools don't work on them, editing opens a separate nested document, updates and saves can take minutes on 16-bit files, and some users report changes not saving back to the parent. |
| GIMP 3 | Awkward interface and poor use of screen space, many features still missing, no GPU acceleration. Non-destructive filters arrived only in 3.0. |
| Affinity (Canva) | Free since October 2025 but needs a Canva account; background removal and generative fill moved to a paid Canva subscription; worry that terms and features will change. |
| Photopea | Runs in a browser, with ads in the free version; occasional slowness. |

Sources:
[Adobe community: generative credits](https://community.adobe.com/questions-712/adobe-photoshop-frustration-with-ai-generative-credit-system-1656112),
[Adobe community: remove credit limits](https://community.adobe.com/feature-requests-713/remove-generative-ai-credit-limits-for-paying-photoshop-subscribers-1653882),
[Adobe known issues](https://helpx.adobe.com/lv/photoshop/desktop/troubleshoot/performance-stability-issues/known-and-fixed-issues.html),
[G2 Photoshop reviews](https://g2.com/products/adobe-photoshop/reviews?page=2),
[Capterra Photoshop reviews](https://www.capterra.com/p/229092/Adobe-Photoshop/reviews/),
[Smart object performance](https://community.adobe.com/t5/photoshop-ecosystem-discussions/super-slow-smart-object-updating/m-p/9234776/highlight/true),
[Smart object not saving](https://community.adobe.com/questions-712/photoshop-smart-object-pretends-to-save-but-actually-doesn-t-save-or-apply-changes-1148950),
[Smart objects and tools](https://community.adobe.com/t5/photoshop-ecosystem-discussions/smart-objects-and-non-destructive-editing/m-p/9547755),
[Photography Life on smart objects](https://photographylife.com/photoshop-smart-objects-explained),
[GIMP 3.0 review, Creative Bloq](https://www.creativebloq.com/photography/photo-editing-software/gimp-3-0-review-20-years-on-from-2-0-has-gimp-kept-up-with-the-times),
[G2: GIMP vs Photopea vs Affinity](https://www.g2.com/compare/gimp-vs-photopea-vs-affinity-photo),
[TechRadar on Affinity free](https://www.techradar.com/computing/affinity-says-its-new-adobe-rivaling-creative-app-is-free-forever-heres-how-that-really-works),
[Creative Bloq on the Affinity debate](https://www.creativebloq.com/design/design-software/free-affinity-app-sparks-huge-debate-among-artists-and-designers),
[MacRumors on Affinity relaunch](https://www.macrumors.com/2025/10/31/canva-relaunches-affinity-free-app/).

## Decisions

1. **No account, subscription, credits or cloud.** Same as the video side: offline, files you own.
2. **Every layer is non-destructive by default, so there is no smart object.** A layer keeps its source
   image; position, scale, rotation, crop, opacity, blend mode, effects and color grades are
   parameters on the layer, editable at any time with any tool, in the same window.
3. **GPU, 16-bit float.** Layers composite and grade on the GPU through the same engine as video,
   so adjustments update live on large images.
4. **One engine, one set of controls.** A photo is a Veyra project in photo mode: one canvas, each
   layer a track holding one still. Color nodes (wheels, curves, qualifier, windows, LUTs),
   titles, fills, adjustment layers, blend modes, undo, version history, crash recovery, packages
   and sync all work the same as for video, and a grade or effect learned in one mode works in
   the other.
5. **Saving can't silently fail.** Atomic saves with version history and a crash journal (already
   in place) instead of nested documents that may not write back.
6. **One export dialog** for PNG, JPEG and WebP with size and quality, instead of Photoshop's
   split between Export As, Save for Web (Legacy) and Save a Copy.
7. **AI runs on the computer, with models downloaded once and shared with video.** Photoshop's
   Generative Fill and Remove tool, Lightroom's Select Subject and Lens Blur, and Affinity's
   machine-learning selections either need Adobe's servers and credits or ship inside a large
   install. Veyra's photo tools use the same pinned Hugging Face models as the video side
   (SlimSAM for object select, MODNet and BiRefNet for subjects, MI-GAN and LaMa for removal,
   Real-ESRGAN for upscaling and clean-up, Depth Anything V2 for lens blur), loaded only while
   used. BiRefNet needs a GPU (its fixed 1024 input runs out of the 4 GB wasm memory on the CPU),
   so Select subject picks MODNet there.
8. **Results land on new pixel layers or masks**, never over the original: Remove fills on a
   "Remove" layer (or the selected pixel layer), Remove background sets a layer mask, lens blur
   and clean-up add a layer. Each is one undo step.
9. **Camera raw through LibRaw** (WebAssembly, LGPL/CDDL, in its own worker): real demosaicing,
   camera, automatic or Kelvin white balance from the camera matrix, exposure, highlight
   recovery and noise reduction, developed in 16 bits and converted to sRGB exactly. The wasm
   build ignores LibRaw's gamma setting, so its BT.709 curve is undone with a lookup table, and
   highlight recovery's extra headroom is compensated with `bright` so switching Clip and Blend
   keeps the exposure. A synthetic DNG with known colours checks this end to end.
10. **Video and photo hand work over through the `.veyraphoto` file, not an export.** Photoshop's
   frame round trip from Premiere goes through Dynamic Link or an exported still; Resolve has
   no way back at all. Here the photo document is itself the still a video project plays (its
   tar starts with the composite PNG), so a frame or image opens in photo mode with a link back
   (`Project.origin`), and Back saves the photo beside the project, reopens it and places or
   swaps it in one undo step. Saving a photo the project already uses refreshes the still
   in the engine and the thumbnail caches; a still changed while its project was closed is
   picked up when the project opens.

## Order of work

1. Photo projects from the start screen (canvas presets or open an image), a layers panel (add
   image, text, color fill and adjustment layers; reorder, hide, lock, duplicate, delete,
   opacity and blend mode), the canvas with on-canvas transform handles, the inspector and color
   panel, and image export.
2. Pixel layers: brush, eraser, and masks painted on any layer.
3. Selections (rectangle, ellipse, lasso, by color) feeding masks and the qualifier.
4. Healing and clone, crop to selection, canvas size with anchor.
5. RAW import (done), layered TIFF and PSD import, 16-bit PNG and TIFF export.
6. AI tools (done): select subject, object select with a hover preview, remove (brush and
   selection), remove background, upscale 2× and 4×, clean up, lens blur from depth, and a
   contextual task bar under the canvas that offers them.
7. Video and photo round trip (done): edit a frame or an image clip in photo mode and come
   back with it placed.
