# Progressive style generation

**Goal** Keep approved shots available in the editor while Luna repairs unfinished shots up to three times.

- [x] Reproduce a mixed valid and invalid take using the two recurring artwork errors, and verify repair prompt scope and attempt limits.
- [x] Lock shot IDs and frame ranges from a valid outline. Compile and render each candidate, apply the selected film verdict per shot, and save approved shots and repair state atomically.
- [x] Surface shot readiness and the current repair in polling. Resume unfinished shots on manual retry and verify existing caption resumes and personal-key grants.
- [x] Run the worker and editor regressions, catalog checks, and browser preview and export verification locally.

The worker tests exercised both reported instance errors, recovery on the third repair, exhaustion, and manual resume with an edited shot. The catalog checks covered all 134 reference films. Controlled takes for Kisi Bento and Editorial Cutout used the same demand-and-supply brief. Each returned 300 encoded frames after Chromium exited. The rebuilt Kisi Tipografi wordmark passed review in all five shots.
