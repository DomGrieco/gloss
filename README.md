<p align="center"><img src="docs/images/icon.png" width="86" alt=""></p>
<h1 align="center">Gloss</h1>
<p align="center">Turn spoken ideas into clear prompts, messages and notes. Run it locally or bring your own models.</p>
<p align="center">
  <a href="https://github.com/DomGrieco/gloss/actions/workflows/ci.yml"><img src="https://github.com/DomGrieco/gloss/actions/workflows/ci.yml/badge.svg" alt="Desktop checks"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-4356d8" alt="MIT license"></a>
</p>

You know how a feature should behave, but the technical term won't come to mind. Say “If the order times out and we retry, make sure the customer is never charged twice.” Gloss can suggest **idempotency** and show which words led to it. If no term fits, it can leave the vocabulary alone.

![Gloss showing an original transcript and a refined prompt with idempotency highlighted](docs/images/studio.png)

## Run from source

This is an early desktop release. You can run it without an API key. Install Git, Node.js 24 and npm. Use a native shell on the platform you want to run.

| Platform | Setup and scope |
| --- | --- |
| macOS 15+ | Apple silicon. Install Xcode Command Line Tools with Swift 6. Supports app matching, return to app, and optional insertion. |
| Windows | Tested on Windows Server 2025 x64. ARM64 dependencies are pinned but untested. Use the clipboard to transfer drafts. |
| Linux | Tested on Ubuntu 24.04 x64 with Xvfb. ARM64 dependencies are pinned but untested. Use the clipboard. Shortcut and window behavior can vary by desktop, especially on Wayland. |

On Ubuntu, install the native runtime libraries first.

```sh
sudo apt-get install libopenblas0 libxkbcommon-x11-0 libasound2t64 libvulkan1 xz-utils
```

```sh
git clone https://github.com/DomGrieco/gloss.git
cd gloss
npm ci
npm run setup
npm start
```

Linux setup includes a [standalone Node.js runtime](https://nodejs.org/en/blog/release/v24.24.0) for native model workers. The package includes its license under `vendor/node/LICENSE`.

Setup downloads the [Hex speech service](https://github.com/anomalyco/hex/releases/tag/v3.8.1) and about 5.2 GiB of [local model weights](licenses/Models.md). Every download has a [pinned checksum](scripts/assets.mjs). Allow extra space for dependencies. To build an app for the current machine, run `npm run package`. It creates a second copy under `release/v0.5.1/`. The Mac build is signed locally and has no Apple notarization.

The [v0.2 three-platform speech test](https://github.com/DomGrieco/gloss/actions/runs/48914593275) fed synthetic speech into the desktop recorder and checked local Parakeet text before and after Stop. Physical microphones, global key availability and window behavior depend on the machine. See [desktop checks](https://github.com/DomGrieco/gloss/actions/workflows/ci.yml) for current results. There are no Intel Mac or mobile builds.

## Dictate from another app

<p align="center"><img src="docs/images/recorder.png" width="450" alt="Floating recorder with provisional words, profile, timer, pause, stop and cancel controls"></p>

1. Open Gloss once to choose a microphone and voice profile. Give it microphone access on the first recording. Close Studio to keep Gloss in the Mac menu bar or the system tray. On Linux, tray support depends on your desktop.
2. Put the cursor in your editor. Press **Ctrl + Alt + Space** (**Control + Option + Space** on Mac) to start and press it again to stop. The floating pill shows provisional words as you talk. Pause and resume there, or use Escape to cancel when the desktop makes that shortcut available.
3. The result stays in the pill. Hover over a highlighted term for its definition or click to pin it. Copy the draft, open Dictations, or press the shortcut for a fresh recording. Gloss keeps your unfinished Studio draft separate. A new recording never needs a replacement confirmation.
4. The pill fades after **10 seconds** away from the pointer. Choose a different delay or **Manually** under **Voice profiles → Hide the finished pill**. On Wayland, keep the pointer over the pill itself. The Gloss menu lets you dictate with another profile for one take, copy your latest saved result, or reopen Studio.

<p align="center"><img src="docs/images/definition.png" width="450" alt="Gloss shows the definition of idempotency above a draft inserted in the original text field"></p>

**Automatic handoff is optional per profile.** On Mac, turn on **Automatic insertion** and allow Gloss in **System Settings → Privacy & Security → Accessibility**. Leave the cursor in the same editable field with no selection. For Chromium and Electron editors, Gloss puts the draft on the clipboard and uses the app’s enabled **Edit → Paste** command. Other supported Mac fields receive the text directly.

- **Inserted** means Gloss saw the cursor advance by the length of the draft. Gloss never presses Send.
- **Copied** means you can paste manually with **⌘V**. This happens when the target changes, Accessibility is unavailable or the app lacks a supported field or Paste command. Check Accessibility for the current build if you recently updated Gloss.
- **Check the field · Copy if needed** means the editor didn’t confirm the change. If the text is missing, click **Copy** in the pill before pasting. Gloss never retries an uncertain edit.

On Windows and Linux, enable **Copy automatically**, then paste when ready. Interruptions, failed rewrites and flagged results require review.

### Point at the screen while speaking

<p align="center"><img src="docs/images/selection.png" width="450" alt="Gloss previews the text of a selected calendar event while recording a request to move it"></p>

Say “Move this event to Friday and keep the attendees unchanged.” Select the **Launch review** event and Gloss can put its name in your draft. You still decide what to send. Gloss doesn’t change your calendar.

1. While recording, choose **Select** on the floating pill. A still of the desktop appears while the microphone keeps its current state. Check the destination shown in the picker.
2. Move over the item and click the highlight, or drag a box around exactly what you want. **Cancel** or a right-click closes just the picker. Escape does the same when available.
3. Hover over a thumbnail to inspect it, click to pin the preview, or use **×** to remove it. You can attach up to three selections. Stop recording to refine. For a long dictation, select near the moment you mention each item.

A single verified label substitution such as “this event” → “the Launch review event” can insert automatically on Mac. For broader changes, multiple selections or an unverified label, the pill asks you to **Review before pasting**. Read the draft and use **Copy** when ready.

On Mac, allow Gloss under [System Settings → Privacy & Security → Screen & System Audio Recording](https://support.apple.com/en-am/guide/mac-help/mchld6aa7d23/mac). Accessibility is a separate permission for automatic insertion. If macOS asks you to reopen Gloss, finish the current recording first.

Writers that accept images get just the selected crops. With a text-only writer on Mac, Gloss reads up to 2,000 characters per crop using Apple Vision on the device and passes the recognized text to that writer. On Windows and Linux, **Select** requires an image-capable writer. On Wayland, the desktop may ask you to choose a display first. Raw dictation skips screen selection.

### Recover a dictation

If the writing model stops early, Gloss keeps the original transcript and skips automatic insertion. The pill shows what happened, for example **Output limit reached**. Open **Dictations** and select the entry to copy the original or choose **Open in Studio**. You can also reopen older entries that have no error label.

Opening a transcript makes no model request. Studio starts with **No project** and keeps the original app name, when available, to help Automatic recognize messages and social posts. Review the text and current profile, select a project if you want its context, then choose **Refine prompt**. This uses the selected writing model and may incur API charges. Gloss never retries a paid request automatically.

If Gloss skips a history entry for privacy or can’t save it, look in Studio for the original. If another draft was already there, open **Dictations → Recovered transcript** before quitting. These temporary copies stay in memory only.

When a rewrite could change your meaning, the pill and Dictations identify the check that stopped it, such as a changed number or a missing question. The original stays available. These checks are conservative and can still reject a good paraphrase.

### Find project notes

In **Projects & memory**, keep **Auto-detect project** selected. Choose **Projects folder** for a directory containing repositories or **Wiki folder** for a wiki with a `projects/` directory. The picker checks common locations under your home and Documents folders. Connect only folders you trust.

Say “Check the calendar layout in Juniper.” Gloss looks for a single matching project. It can combine `Juniper/README.md` and `Juniper/docs/*.md` with `projects/Juniper.md` or notes inside `projects/Juniper/` in your wiki. It refreshes up to three short excerpts on each match. **Project excerpts considered** shows the sources in Studio. A manual project takes priority. **No project** skips lookup.

Gloss can also reuse up to two related original dictation excerpts from the same project and recipient. Forget a dictation to remove it from future recall. Rewrites that change the wording after using discovered notes require manual review. This feature never writes to your wiki.

The bundled writer can use connected folders on-device. To send discovered context to an API, enable **Share project context** in the voice profile, then approve the specific writer under **Find project notes**. Ollama also requires the latter approval. Changing folders resets sharing. The controls for manual projects are separate.

### Improve agent prompts

Turn on **Projects & memory → Improve agent prompts** to try small changes to the instructions used by API writers. Gloss starts with new agent dictations only. It uses the bundled model as a local stand-in, so results can differ from your provider. Experiments never call a provider. The bundled and Ollama editors keep their own instructions.

After three eligible dictations or one flagged rewrite, Gloss waits for 45 seconds of inactivity. Automatic experiments run at most once every six hours. **Run check** tests immediately. Foreground recording or editing interrupts the experiment. **Experiment history** shows the instructions and scores. A change must improve an edit, pass each separate validation example and avoid regressions. Turn learning off to use the shipped instructions, or choose **Undo & pause** to discard the latest update.

### Record in Studio

After setup, Mac and Windows start in the background by default. Change **Start in the menu bar** or **Start in the system tray** in **Voice profiles**. Opening Gloss again brings Studio back. Choose **Quit Gloss** in the menu to stop the background app.

In Studio, **New prompt** clears the current draft with an **Undo** option. Tap the microphone or **Cmd/Ctrl + R** to toggle recording. Hold either to talk and release to finish. If Studio loses focus during a hold, it cancels the take. The global shortcut is a toggle. Press **Cmd/Ctrl + Enter** to refine, or paste text, import audio or try a built-in example.

## Make it yours

- **Voice profiles** pair a spoken language and speech model with a writing model, output style and vocabulary packs. Duplicate a profile, give it a shortcut, or bind it to Mac app names or bundle IDs. A profile shortcut takes priority over app matching and leaves your default unchanged.
- **Automatic** uses your words and, on Mac, the originating app to distinguish a prompt from a message or post. **Raw dictation** skips writing entirely. Turn off **Live text** to hide the incoming words until Stop.
- **Vocabulary** starts with 120 terms in eight packs covering architecture, reliability, verification, interaction design, visual design, game feel, performance and motion. Add your own definitions, examples and alternate forms. Click a highlighted term in a draft to see why it was suggested.
- **Long prompts** can be grouped into goals, context, constraints and open questions. API writers edit a complete brief in one request for up to 8,000 characters, then use separate requests for longer passages. Raw dictation and literal inputs bypass editing. Check the original when a passage is retained. Recording and import support up to 90 minutes, with a 256 MiB import limit and 180,000 characters per rewrite.

<details>
<summary>View voice profile settings</summary>

![Automatic voice profile with separate local transcription and writing models, language and activation controls](docs/images/profiles.png)

</details>

### Share a vocabulary pack

Choose a pack in **Vocabulary** and select **Export**. Share the resulting `.gloss.json` file. The recipient can review the terms before installing and select the pack in individual profiles. The [interaction design pack](src/packs/interaction.json) is a complete example of `gloss.domain-pack/1`.

An export includes the pack ID, name, description, version and vocabulary. Check your own examples for private details. Each pack supports up to 150 terms and 256 KiB. The library supports up to 2,000 terms.

### Choose models

| Connection | Speech | Writing |
| --- | --- | --- |
| Built in | Cohere Transcribe 2 or Parakeet v3 | Qwen3 4B |
| Ollama | — | Installed local chat models |
| Google Gemini | — | Gemini Developer API |
| Anthropic | — | Claude Messages |
| OpenRouter or Nous Research | — | Chat Completions |
| OpenAI | Audio Transcriptions | Responses |
| Deepgram | Prerecorded audio | — |
| OpenAI-compatible | Multipart Audio Transcriptions | Chat Completions |

A fresh installation starts with local speech and Qwen3 4B writing. Existing selections are preserved. Choose installed Ollama models in **Voice profiles**. Gloss never pulls an Ollama model. The writing and vocabulary checks are designed primarily for English. Spoken-language choices depend on the speech engine.

### Keep speech local and use Gemini for writing

1. Choose **Automatic** in Studio and click **Use an API** or open **Providers**. Select **Google Gemini**.
2. Enter your Gemini API key in Gloss. **Remember key** is optional. Click **Connect** to fetch the model list.
3. Review the model and data sharing details, then choose **Use for Automatic** if a suggested Flash model is available. You can also choose any available writing model in **Voice profiles → Post-processing model**. Keep **Transcription model** on Cohere or Parakeet to keep audio local.
4. Try a short example first. A writing provider receives the transcript, candidate vocabulary and any selections you attach. Project sharing stays off on the quick setup path. API usage may incur charges. A missing key or failed request leaves the original available for review.

Gemini counts reasoning and text toward the same [output limit](https://aistudio.google.com/docs/thinking#token-limits). Gloss uses low reasoning on Gemini 4 Neon, Hydrogen, Carbon, Argon and Gemini 3.8 Flash, and reserves extra space for the draft within the model’s advertised limit.

Use **Providers** to add other services. Gloss refreshes connected catalogs when due, roughly daily. [models.dev](https://models.dev/) supplements matching entries with limits, capabilities and estimated prices. Use **Add model by ID** if a model is missing. Compatible endpoints require HTTPS except on loopback. Access, charges and parameter support depend on your provider.

## Privacy and storage

- **Local by default.** Gloss uses microphone input. It doesn’t record system audio, read your clipboard or monitor your display in the background. App matching on Mac uses the foreground app's name and bundle ID. The insertion helper checks the app, window, field and selection range. Clipboard managers may retain copied drafts, including those pasted into web editors.
- **Screen selections are optional.** Only **Select** takes a still. The full display stays local while you pick. Check each crop for private information before stopping. Gloss doesn’t save the images or attach them again on retry. Words used in the resulting draft can remain in Dictations, project memory or exported notes.
- **External models are optional.** A selected speech service receives finalized audio segments, which may be sent during a long recording. A selected writing service receives transcript text, candidate terms and any selected images or recognized text used for the rewrite. Each selection goes with one passage after Stop. Cancel cannot retract completed requests. Project context requires separate opt-in for remote writing. Catalog metadata requests carry no dictation or provider credentials to models.dev.
- **Dictations** keeps transcripts and drafts in memory until you quit unless you turn on **Keep history on this device**. There’s no count or total size cutoff. Encrypted history grows with available disk space until you forget individual entries or clear it. Use **Older** and **Newer** to browse 20 at a time. Gloss upgrades older saved history on the next change. Earlier builds cannot read the upgraded file. The app does not save microphone recordings. Text that looks sensitive may be skipped. An interrupted take can appear as a temporary recovered transcript until you dismiss it or quit.
- **Provider keys** last for the session by default. **Remember key** uses OS-backed encryption where available. Other users of your OS login may still be able to access saved content.
- **Projects & memory** can use a brief and up to two relevant excerpts from the selected or uniquely matched project. Project settings and up to 32 saved excerpts per project are plain text in the app data directory. Project context stays out of message, social and raw modes.
- **Automatic discovery and learning** are optional. Folder approvals, experiment scores and prompt choices use OS-backed encryption. Learning and project recall only consider the latest 25 entries. Experiments use up to three eligible dictations, sampling at most 1,200 characters from each. They keep no separate copy of transcripts or documents. Messages, social posts, screen-assisted takes and detected secrets are excluded. Classification and filtering can miss private information.
- **Wiki filing** is optional. An accepted agent prompt can create a Markdown note under `projects/gloss/inbox/` in a folder you select. Synced folders can share these files. Clearing dictations or removing a project leaves existing notes in place.

Avoid dictating credentials or private account details. Review the result before acting on it. Read the [security guide](SECURITY.md) for reporting guidance.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for local tests, a synthetic microphone check and a reproducible 50-minute regression. [AGENTS.md](AGENTS.md) maps the codebase and the privacy boundaries.

Gloss is an independent desktop app built with Electron, React, TypeScript, [Hex](https://github.com/anomalyco/hex) and [node-llama-cpp](https://github.com/withcatai/node-llama-cpp). The original Gloss code is [MIT licensed](LICENSE). Third-party components and downloaded model weights retain their own [licenses and notices](licenses/Models.md).
