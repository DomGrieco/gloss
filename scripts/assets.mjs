const hexVersion = '3.8.1'
const releases = {
  'darwin-arm64': ['macos-arm64.zip', 'dc6046879d69053b1766a3e4dd67eaa85726104b294eae6ef82be9555740a648'],
  'linux-x64': ['linux-x64', '95f8b500691be908c9e501f2ba20cc875debd729abd9f74bab2aa457cb2cc7e5'],
  'linux-arm64': ['linux-arm64', '60733e20d879cfe44ada96ee476768c6061d27dc683183b7efb361104a32c792'],
  'win32-x64': ['windows-x64.exe', 'dcfac5e5398d33fd76aa79f3a5a11a1bd777ff235cd90aa2d28587403234b3a0'],
  'win32-arm64': ['windows-arm64.exe', '79f060885fbb157d33f486ac922d203a5cca5e88876697adc7b07eaf8f9e33d0'],
}
export function hexRelease(platform = process.platform, arch = process.arch) {
  const target = platform + '-' + arch
  const entry = releases[target]
  if (!entry) throw new Error('No pinned Hex release for ' + target)
  return {
    url:
      'https://github.com/anomalyco/hex/releases/download/v' +
      hexVersion +
      '/hex-' +
      hexVersion +
      '-' +
      entry[0],
    sha: entry[1],
    executable:
      platform === 'darwin' ? 'Hex.app/Contents/MacOS/hex' : platform === 'win32' ? 'hex.exe' : 'hex',
    binarySha:
      platform === 'darwin' ? '8ba4f8682552d7d6261ccf4f9dd08b995e76e771e7ac122522ce02be7204e796' : entry[1],
  }
}
// Official Node.js Linux distributions and extracted executables.
// https://nodejs.org/dist/v24.24.0/SHASUMS256.txt
export function linuxNode(arch = process.arch) {
  const release = 'node-v24.24.0-linux-' + arch
  const pins = {
    x64: [
      'e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17',
      '33a44002e9325102d5c6b62ded489d780fa5de598991538bc3c83187718ce48f',
    ],
    arm64: [
      '1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31',
      'b8f5804352b9aa4f85b08680b5f0f9d98b3fa1f8962ba6666b81bc9d4e1bc04d',
    ],
  }
  if (!Object.hasOwn(pins, arch)) throw new Error('No pinned Node release for ' + arch)
  const [sha, binarySha] = pins[arch]
  return { release, sha, binarySha, url: 'https://nodejs.org/dist/v24.24.0/' + release + '.tar.xz' }
}
export const models = [
  [
    'cohere-transcribe-2.0-Q8_0.gguf',
    'handy-computer/cohere-transcribe-2.0-gguf',
    'c5ee570b152bafdede71a08da15a10526d889209',
    '5541edf296d1c2eac72aa299d653ad750dc1161c8986e1a3df560c3f1507d9ca',
  ],
  [
    'parakeet-tdt-0.6b-v3-Q8_0.gguf',
    'handy-computer/parakeet-tdt-0.6b-v3-gguf',
    '85ac09ea12fc4b1112fa76810059364bc6adc9de',
    '5859f77944efcd8eafa23a6350731960b2b55b2203df51f319665c807d802cc7',
  ],
  [
    'silero-vad-v6.2-F32.gguf',
    'handy-computer/silero-vad-v6.2-gguf',
    'a9b2d61c20ae4ddf3644edb34969e8185a485448',
    '0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6',
  ],
  [
    'bge-small-en-v1.5-q8_0.gguf',
    'ggml-org/bge-small-en-v1.5-Q8_0-GGUF',
    'f2068edd9b54f2a369549ccc71f70ed273a2a801',
    'f046db1dc724cf4f6f0a0c5917e922823b73eb1d27b8f9a9c2797f7866974804',
  ],
  [
    'Qwen3-4B-Instruct-2507-Q4_K_M.gguf',
    'unsloth/Qwen3-4B-Instruct-2507-GGUF',
    'a06e946bb6b655725eafa393f4a9745d460374c9',
    '3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597',
  ],
].map(([name, repo, revision, sha]) => ({
  name,
  url: 'https://huggingface.co/' + repo + '/resolve/' + revision + '/' + name,
  sha,
}))

export const desktopFiles = [
  'desktop/main.mjs',
  'desktop/preload.cjs',
  'desktop/recorder-preload.cjs',
  'desktop/picker-preload.cjs',
  'desktop/worker.mjs',
  'desktop/research-worker.mjs',
  'ui/index.html',
  'ui/recorder.html',
  'ui/recorder.css',
  'ui/picker.html',
  'ui/picker.css',
  'ui/speech-worklet.js',
]
