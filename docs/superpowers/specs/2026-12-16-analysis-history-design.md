# Riwayat Klipmatic

## Purpose

After submitting a video link, creators need to see what is happening and find the clips later. Today, a submission opens its project page, which shows progress and lists saved candidates under **Hasil teratas**. Returning to that page depends on finding its link. The editor autosaves drafts, and the candidate action still reads **Edit klip** on return.

Put **Riwayat** in the main navigation. It is the account's place to check an analysis, reopen editable work, and play a completed HyperFrames export. The user approved including saved editor work and finished videos and asked to build and verify it locally.

## Approaches

1. **Riwayat Analisis. Selected.** List each link submission with its status and candidate count. Open the existing project page to see its clips and continue editing. The list helps creators return to a known video or check work in progress.
2. **Klip Saya.** Give candidates a manual save action and show a collection across source videos. This helps creators curate clips from multiple videos and adds a decision for every clip they want to keep.

The creator selected analysis history and expanded it to an account-wide history. The combined **Semua** view can show recent work in one list. The category views give each type of work a direct destination in the same page.

## History page

- Use `/projects` with **Semua**, **Riwayat Analisis**, **Editor Tersimpan**, and **Video Tersimpan** views. Keep the **Riwayat** navigation label visible on mobile. Use the existing dark surfaces, cream text and lime accent. The item title and next action lead each row. Compact row spacing, a distinct filter line and motion limited to focus and hover follow Klipmatic's existing editor direction. Design dials are energy 2, rhythm 2, motion 1.
- Analyses show the source title, platform and submission date. Use a platform-based label when the source title is missing. The link reads **Lihat progres** while waiting for initial results, **Lihat hasil** as soon as candidates exist, and **Lihat detail** for a settled attempt with an error or zero results. After sign-in, return users to their history.
- Editor entries include clip timelines with saved work and saved HyperFrames projects, including projects with a draft but no export. A clip entry opens its specific timeline. A HyperFrames entry opens an active revision while generation is in progress. Otherwise, it opens the last edited scene when its save is newer than the project draft, or follows the saved project selection. Show the project name or the first line of the saved prompt for unnamed projects. **Simpan draf** lets someone save a prompt and its attachments before generating a video.
- Video entries include published HyperFrames MP4s, including ready legacy renders. Offer **Putar** and **Unduh MP4**. Use the existing owner-checked video and download routes. Candidate-clip MP4s downloaded to the device remain distinct from a saved draft. The video view and export confirmation tell users where the file was saved.
- Order entries newest first using submission time for analyses, save or update time for editor work, and publish time for videos. Break timestamp ties by type and ID and show 20 entries per page. Provide an empty state that explains how work appears in each view.
- Refresh active entries together while the page is visible, and refresh on return to the tab. Hold the last successful status on a connection loss and show **Menyambung kembali…** until a fresh response arrives. Keep row order and keyboard focus stable as data changes.

On a phone, the history shows the status and next action for each video.

```text
Riwayat                                    [Analisis baru]
Semua   Riwayat Analisis   Editor Tersimpan   Video Tersimpan

Video YouTube
Menunggu giliran · Cari highlight       [Lihat progres]

Cara memilih mikrofon
8 kandidat tersimpan · Siapkan pratinjau [Lihat hasil]
```

## Progress and saved results

- Use the same stage labels on the history and project pages. The detailed progress panel follows **Ambil video**, **Transkripsi**, **Cari highlight**, and **Siapkan pratinjau**. It shows whether a stage is queued, running, waiting to retry, finished, or stopped. Keep available worker slots on the detailed view, show the retry time when one is scheduled, and show **Coba lagi** only when the server allows it. The existing queue and execution deadlines drive timeout messages. Use measured stage percentages and preview counts where available. Represent work without measurable progress by its current stage.
- When analysis commits its candidates, show the results and saved count immediately. While preview jobs run, show how many previews are ready. If preview preparation stops, keep the candidates visible and show its status and any eligible retry alongside them. When processing finishes successfully, show a compact saved result summary. A finished job with zero candidates gets an explicit **Belum ada kandidat** state.
- Treat **Kandidat tersimpan** as confirmation that the analysis suggestion was saved. A pre-rendered preview can play immediately. If its cached file fails to open, offer **Siapkan pratinjau** using the candidate's regular source segment. Reuse the same draft and track the clip's segment job on this path so an expired preview cannot keep sending the player back to the same file. The result set matches the ranked candidates shown on the project page.
- Show **Edit klip** until there is saved editor work and **Lanjutkan edit** once there is. Derive this from the persisted edit spec, treating the initial seed and an empty legacy spec as untouched. Workers also update the clip timestamp when preparing media. Both actions resolve the same owner-authorized draft and prepare source media again when a cached segment has expired. Returning from the clip editor to its analysis uses an explicit **Kembali ke hasil** action that flushes pending edits first. On save failure, keep the editor open and allow the user to retry.

## Data and implementation constraints

- Use the existing project, source, job, candidate, and clip records. Query one page of owned `clipper` projects and their job summaries in a bounded number of reads. Use the same latest-stage ordering and status semantics as the project detail. Use read-only queries for history and keep the detail and clip routes' authorization and retry checks.
- Scope every history read to the signed-in account and projects whose sources the account may access. Scope draft lookups to both the project and candidate. Return display metadata, progress, counts, and same-origin action links. Allow the history path and its fixed views as sign-in return destinations.
- Candidate and draft lookups use existing rows, including projects created before the feature. Preview preparation can create a seed clip; the resume label represents saved editor work. The existing create-or-reopen operation handles repeat and concurrent actions.
- Use the app’s existing navigation, type, focus styles, and controls. Keep status understandable through text and announce meaningful changes without moving focus. The builder can choose the exact query shape, polling cadence, and responsive layout details.

## Verification

- Submit a link, leave the project during analysis, and find it again in history. Exercise queue wait, running stages, retry, a stopped job, and the transition to saved candidates while previews still run. Verify that a temporary request failure preserves the last status and a fresh response resumes updates.
- Open saved candidates after signing in again. Prepare a preview and confirm that its seed draft still says **Edit klip**. Change a clip, return through **Kembali ke hasil**, and reopen it through **Lanjutkan edit**. Confirm the same clip ID and saved edit survive refresh and expired source media. Simulate a save failure while returning and verify that retry can preserve the edit.
- Verify that two accounts each see only their own analyses, drafts, editor projects, and saved videos. Check older projects, pagination, an empty account, a narrow phone layout, and keyboard navigation. Play and download a finished video, and check that a failed upload never appears as a saved MP4.
