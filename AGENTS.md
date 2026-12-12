# Working on Gloss

Gloss is a local-first desktop dictation and prompt editor. Keep each change small enough to verify from a clean checkout.

## Where to work

- `src/core` owns profile and pack validation, language choices, prompt editing, retrieval, intent routing, and audio segmentation. Keep this layer independent of Electron and Node APIs.
- `src/ui` owns Studio, profiles, providers, history, projects and the vocabulary library. `public/speech-worklet.js` captures microphone samples.
- `src/desktop` owns file access, native models, network clients, permissions, the recorder window and IPC. `native/Foreground.swift` handles macOS app identity and safe handoff.
- `src/packs` contains the starter packs. Use original examples and include a case where no added vocabulary is appropriate.
- `scripts/assets.mjs` pins external assets. Verify the upstream release, digest and license before changing a pin.

## Invariants

- Keep audio previews on the device. Only finalized, nonoverlapping audio may go to a selected speech service. Never promote preview text to a final transcript.
- Keep provider keys in the main process. Validate every IPC sender, frame, input and settings revision. Keep the recorder preload separate from the Studio bridge. Only the main process chooses what a pill or tray action can copy.
- Require an explicit provider choice. Never silently reroute audio, project notes or draft text to another service.
- Preserve raw dictation and the original text on errors. Keep personal messages and social posts separate from project memory.
- A recording shortcut may temporarily select one profile. Preserve the default and any unfinished Studio draft. Keep Studio hidden throughout a background take. Never activate another app for automatic insertion, simulate Send, or insert into an unverified target.
- Keep private fixtures, recordings, credentials, user settings, model files, local paths and build outputs out of Git. Use synthetic text and an isolated profile for tests and screenshots.

## Verify changes

Run `npm ci`, `npm run typecheck`, `npm test` and `npm run build`. Follow [the contribution guide](CONTRIBUTING.md) for desktop checks. For capture changes exercise preview, pause, stop, cancellation after a segment boundary, and device loss. For provider changes use loopback fixtures and verify that requests stay within the configured scope.

Update the affected tests and user-facing guidance together. Report the OS, architecture and checks actually exercised. Keep publication, signing and external provider use separate from routine development.
