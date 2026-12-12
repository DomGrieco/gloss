# Security and privacy

Please keep sensitive details out of public issues, discussions and pull requests. Use **Report a vulnerability** in the repository's Security tab when available. If the private form is unavailable, open an issue asking the maintainer for a private contact channel without disclosing the problem.

Include the affected release or commit, OS, what you expected, and a minimal reproduction with synthetic data. Never send real credentials, personal recordings, clipboard contents, project notes or files from your application data directory. Revoke any credential that was accidentally made public.

## Trust boundaries

- Studio and the floating recorder use separate sandboxed preloads. Only Studio can request microphone access. The recorder receives a short live transcript and status during capture. At completion, the main process sends the draft and definitions for the matched terms. Copy and dismissal use the current take ID. The pill cannot supply arbitrary clipboard text or change providers.
- The recorder can start selection only during a recording. The picker has its own sandboxed preload and no Studio bridge. It displays an in-memory still and returns coordinates. The main process checks the originating window, frame and rectangle, then crops before resizing. Only the selected region or locally recognized text can accompany the writing request. The selected model and settings revision are bound to that take.
- Check the highlighted area before clicking. A selection may contain private text or misleading instructions. Cancel or remove it before Stop to withhold it. Gloss excludes the raw image and recognition payload from history, project recall and retries. The draft itself can contain details from the selection.
- The main process validates configuration and routes requests. Temporary shortcut access is scoped to a single profile and settings revision. A failed preview must never trigger an external fallback.
- Automatic insertion requires an explicit profile setting. On macOS the helper verifies the originating app, window, editable field and collapsed selection before insertion. It never activates another app for automatic insertion. Chromium editors use the local clipboard and the app’s standard Edit → Paste command. Gloss checks the clipboard change count before dispatch and never reads back text. Clipboard managers may retain pasted drafts. Manual copies and clipboard fallbacks may also sync to other devices.
- Treat imported vocabulary, dictated words, selected content and model output as untrusted text. Screen-assisted rewrites that go beyond a locally verified label substitution require manual review. Changing a provider account invalidates further requests to it for that take. Review drafts before sending or executing anything. Gloss never presses Send.
- Optional encrypted storage depends on the operating system's key store. Project settings and saved project excerpts are plain text in the application data directory. Exported packs and Markdown notes are readable files. Avoid dictating secrets.
- A remote provider receives the content needed for the task you select. Review the provider's privacy, retention and billing terms before enabling it. Custom endpoints are controlled by whoever operates that server.

The current development branch receives fixes. See the [README](README.md#privacy-and-storage) for default behavior and how to control retention.
