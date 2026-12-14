# Contributing to Gloss

A useful bug report includes the OS, CPU architecture, Gloss version, profile, whether each model was local or external, and the shortest reproducible sequence. Please substitute made-up text and omit keys, account identifiers, project names and recording files. See [SECURITY.md](SECURITY.md) for sensitive reports.

## Development

Use Node.js 24 and npm. The [README](README.md#run-from-source) lists platform prerequisites. No API key is needed.

```sh
npm ci
npm run typecheck
npm test
npm run build
```

The unit suite runs without model downloads. To try the whole application, run `npm run setup` and `npm start`. Setup verifies pinned native binaries and model hashes. A checksum failure stops setup. Check the upstream source before changing a digest.

## Test the desktop

For a quick check after building, download just the native runtime and use a disposable Gloss profile.

```sh
node scripts/setup.mjs --runtime-only
node scripts/check-platform.mjs
node scripts/check-desktop.mjs
node scripts/check-selections.mjs
```

The recorder check exercises the registered shortcut callback with a test key binding, an isolated recorder window, tray navigation, cancellation during startup and profile restoration. Both desktop commands require a graphical session. On a headless Linux machine prefix each with `xvfb-run -a`.

The selection check uses a synthetic calendar, a fake microphone and a loopback writer. It replaces screen capture before picking anything. It checks the exact crop, cancellation, removal, one-time delivery and, on Mac, the native text reader. To review the picker and pill, set `GLOSS_TEST_SHOTS` to a temporary directory. Use only synthetic screens in test artifacts.

For an end-to-end speech check, use the following commands. This downloads Parakeet and its voice activity model. Speech comes from macOS `say`, Windows System.Speech or Linux `espeak-ng`. Manually running [Desktop checks](https://github.com/DomGrieco/gloss/actions/workflows/ci.yml) exercises this path on all three platforms. Hosted Macs use `espeak-ng` so the test works without installed system voices. The test checks live text before Stop, release during microphone startup and hold-to-talk on both mic buttons. It also checks a hidden Studio, tray copy, pointer proximity, timed dismissal, and cancellation after a full segment with live text disabled. Never exercise automatic insertion against a personal workspace.

```sh
node scripts/setup.mjs --speech-check
node scripts/check-desktop.mjs --speech
```

On Mac, rebuild the native helpers with `node scripts/setup.mjs --runtime-only` after changing Swift. With Accessibility access for the runner, use `node scripts/check-insertion.mjs` to check field recognition in a disposable Electron editor. To test a real paste, save anything you need from the clipboard first. **The following check replaces the system clipboard with synthetic text.** It checks the text in the editor, a blocked paste and changes of app, field, selection or caret. It also checks that the editor never submits the text. Use `GLOSS_APP` to run against a packaged helper.

```sh
node scripts/check-insertion.mjs --replace-clipboard
```

For a release check, select **Build and test the packaged app** when running the workflow. Each runner downloads all five model files, builds a platform bundle and launches its executable for the recorder test. The workflow keeps the bundles on the temporary runners and publishes no binaries. The Mac packaging step signs the Electron helpers, frameworks and app locally, then recursively verifies Gloss and the separately signed Hex app.

After the full setup, run `npm run eval` for curated term selection and abstention cases. On macOS, `npm run smoke` exercises the microphone worklet with synthesized speech, both local ASR models, a loopback provider, isolated project memory, a temporary wiki and domain pack exchange. It may request public catalog metadata. Use `GLOSS_APP` to point to a packaged executable, or `GLOSS_TEST_WAV` to supply a synthetic sample with the same order-retry scenario.

For the long recording regression on macOS, install FFmpeg and run the following from the repository root.

```sh
node scripts/make-long-sample.mjs
GLOSS_TEST_LONG=.cache/long-sample.wav npm run smoke
```

## Evaluate prompt changes

With the model weights installed, run `npm run research`. It uses synthetic text only. Four local rounds compare a candidate with the current instructions. Each example scores zero for failed checks, one for a faithful result or two for a faithful cleanup of filler. A win needs an improved edit and zero per-example losses. Every validation example must pass. The next round builds on the winner.

Review the scores in `.cache/research/<run>/rounds.json`. When a candidate wins, inspect `proposal.patch` and use `git apply --check` before considering a change to the shipped defaults. Check separate examples and the actual target writer before claiming an improvement on that provider. Never commit personal examples. The app only chooses from fixed instructions and cannot edit source code.

Run `node scripts/check-learning.mjs` for an isolated desktop test with synthetic microphone input, temporary folders, a mock key store and a loopback writer. It browses more than 25 saved dictations, exercises a real local evaluation and checks the provider request count. Set `GLOSS_APP` for a packaged build.

## Before a pull request

- Explain the user-visible change and its test coverage. Include a clean screenshot for UI changes. Use a temporary profile and synthetic speech.
- Write narrow regression tests. Check both a positive example and a case where the feature should stay inactive.
- Run `git diff --check` and review the staged paths. Use `gitleaks git --redact` to scan local history and `gitleaks git --pre-commit --staged --redact` for staged changes.
- Keep generated files and local configuration out of the patch. Format source files with the repository's Prettier settings.
- Contributions to the original Gloss code are covered by the [MIT license](LICENSE). Keep third-party attribution and model licenses intact.
