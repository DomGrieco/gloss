# Security and privacy

Please keep sensitive details out of public issues, discussions and pull requests. Use **Report a vulnerability** in the repository's Security tab when available. If the private form is unavailable, open an issue asking the maintainer for a private contact channel without disclosing the problem.

Include the affected release or commit, OS, what you expected, and a minimal reproduction with synthetic data. Never send real credentials, personal recordings, clipboard contents, project notes or files from your application data directory. Revoke any credential that was accidentally made public.

## Trust boundaries

- Studio and the floating recorder use separate sandboxed preloads. Only Studio can request microphone access. The recorder receives a short live transcript and status during capture. At completion, the main process sends the draft and definitions for the matched terms. Copy and dismissal use the current take ID. The pill cannot supply arbitrary clipboard text or change providers.
- The main process validates configuration and routes requests. Temporary shortcut access is scoped to a single profile and settings revision. A failed preview must never trigger an external fallback.
- Automatic insertion requires an explicit profile setting. On macOS the helper checks the originating app and focused field at both ends of the recording. It does not activate another app for automatic insertion. The clipboard fallback can expose text to clipboard managers and synced devices.
- Treat imported vocabulary, dictated words and model output as untrusted text. Review drafts before sending or executing anything. Gloss never presses Send.
- Optional encrypted storage depends on the operating system's key store. Project settings and saved project excerpts are plain text in the application data directory. Exported packs and Markdown notes are readable files. Avoid dictating secrets.
- A remote provider receives the content needed for the task you select. Review the provider's privacy, retention and billing terms before enabling it. Custom endpoints are controlled by whoever operates that server.

The current development branch receives fixes. See the [README](README.md#privacy-and-storage) for default behavior and how to control retention.
