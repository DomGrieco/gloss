// macOS, local speech only. Run from the Gloss root, then use
// GLOSS_TEST_LONG=.cache/long-sample.wav with the smoke test.
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, open, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'

const lines = [
  'The goal is to redesign the order screen for the first release. The opening requirement is to support exactly seventeen stores.',
  'We need to make the checkout easier to understand for people making their first purchase. Right now the page looks very busy. Show the basic settings first. Let people reveal the advanced options when they need them. Please keep the shopping cart visible while they edit the address.',
  'If the order times out and we retry the request, make sure the customer is never charged twice. Keep the existing database structure. Customers should receive an email with the order number and a tracking link. Do not introduce a new payment service.',
  'For the dashboard, the numbers in the price column should stay lined up when prices change. The sidebar needs room for product names that wrap onto a second line. Think about the way this feels on a phone. Keep the total visible at the bottom.',
  'In the middle of this project I want you to check the offline behavior. Please test it on exactly forty two devices. Keep the receipt printer working.',
  'We currently use an older service for the catalog. Can we move one route at a time to the new version and keep every other route running on the old one? We should avoid a big switch overnight. Please propose a migration plan.',
  'We need to make sure that the search results never show items from an older search. Some of the requests come back in the wrong order. Test the slow network case as well. For the first version we should leave the search bar where it is.',
  'We could eventually let customers share a shopping list with their family. Maybe that would be useful when the store is busy. That is a future idea. For now the goal is to simplify the shopping experience. Could you help me compare the options?',
  'One last correction. Use the blue checkout button instead of the red checkout button. Do not change the public API. Give me a plan only. Do not write any code.',
]

// Exercise the full editor as well as repeated dictation. Each section of
// the store has a separate request, with a mix of constraints and questions.
const features = [
  'address book',
  'region selector',
  'store map',
  'delivery schedule',
  'contact form',
  'profile picture',
  'phone number',
  'account page',
  'discount field',
  'gift card',
  'search bar',
  'stock counter',
  'returns page',
  'offer banner',
  'product image',
  'order history',
  'tracking page',
  'warehouse list',
  'customer profile',
  'membership card',
  'privacy notice',
  'help panel',
  'confirmation screen',
  'export button',
  'weekly report',
  'customer list',
  'saved cart',
  'color picker',
  'size guide',
  'store hours',
  'receipt preview',
  'loading screen',
  'payment page',
  'category menu',
  'rating widget',
  'tax breakdown',
  'dispatch list',
  'sales chart',
  'invoice table',
  'email preview',
  'cart summary',
  'empty state',
  'navigation bar',
  'product comparison',
  'billing address',
  'tax report',
  'help center',
  'receipt filter',
  'pickup counter',
  'welcome screen',
  'checkout form',
  'purchase history',
  'store selector',
  'offer page',
  'language menu',
  'receipt number',
  'notification panel',
  'product description',
  'date selector',
  'download area',
  'order details',
  'customer notes',
  'inventory panel',
  'price list',
  'order summary',
  'contact list',
  'support button',
  'registration screen',
  'purchase receipt',
  'frequent items',
  'support form',
  'tracking number',
  'shopping list',
  'privacy settings',
  'report builder',
  'refund screen',
  'gift message',
  'search filters',
  'order status',
  'customer dashboard',
  'return policy',
  'pickup schedule',
  'order number',
  'feedback form',
  'country list',
  'sales summary',
  'shipping address',
  'notification list',
  'shopping basket',
  'discount summary',
  'delivery map',
]
const requests = [
  'make sure it still works when the network is slow and the first request comes back after the second one',
  'try moving the most common options to the front and let people open the advanced options when they need them',
  'test how it looks on a small phone when the user has increased the text size in their system settings',
  'make it possible to navigate using a keyboard so that no one has to reach for the mouse to finish',
  'look into why the page jumps when we load the details and find a way to keep the layout stable',
  'explain how we can keep the interface responsive while a long request is still running on the server',
  'allow people to go back without losing anything they entered even if they switched to another page during the process',
]
const checks = [
  'I would like to see what changed in the first round of user testing.',
  'If there is more than one solution, can you compare the tradeoffs before choosing one?',
  'Maybe we can revisit the colors later when the rest of the work has been reviewed.',
  'Do not introduce a new library or change any other part of the store for this.',
  'Keep the existing wording and leave the current color scheme in place for the first release.',
]
const slotsToRead = new Map([
  [0, 0],
  [1, 1],
  [2, 2],
  [3, 3],
  [50, 4],
  [51, 5],
  [52, 6],
  [53, 7],
  [99, 8],
])
let index = 0
const sequence = Array.from({ length: 100 }, (_, slot) => {
  const marker = slotsToRead.get(slot)
  if (marker !== undefined) return lines[marker]
  const item = features[index++]
  if (!item) throw new Error('Add more feature names for the long test')
  return (
    'For the ' +
    item +
    ', could you ' +
    requests[slot % requests.length] +
    '? ' +
    checks[slot % checks.length]
  )
})
if (new Set(sequence).size !== 100 || index !== features.length)
  throw new Error('Each segment should be distinct')
const output = '.cache/long-sample.wav'
const bytesPerSecond = 16000 * 2
await mkdir('.cache', { recursive: true })
const dir = await mkdtemp('.cache/long-sample-')
try {
  const slots = sequence.map((line, i) => {
    let file = join(dir, i + '.aiff')
    // A speech synthesizer may fail to finalize one clip. Give that
    // segment a bounded retry with a separate file and stock voice.
    try {
      execFileSync('say', ['-r', '157', '-o', file, line], { timeout: 14000, killSignal: 'SIGKILL' })
    } catch {
      file = join(dir, i + '-alternate.aiff')
      execFileSync('say', ['-v', 'Samantha', '-r', '157', '-o', file, line], {
        timeout: 14000,
        killSignal: 'SIGKILL',
      })
    }
    const pcm = execFileSync('ffmpeg', [
      '-v',
      'error',
      '-i',
      file,
      '-ac',
      '1',
      '-ar',
      '16000',
      '-f',
      's16le',
      '-',
    ])
    if (!pcm.length || pcm.length >= 29 * bytesPerSecond)
      throw new Error('Unexpected speech duration for line ' + i)
    const slot = Buffer.alloc(30 * bytesPerSecond)
    pcm.copy(slot, bytesPerSecond / 2)
    return slot
  })

  const raw = join(dir, 'speech.pcm')
  const handle = await open(raw, 'w')
  try {
    for (let i = 0; i < 100; i++) {
      await handle.writeFile(slots[i])
    }
  } finally {
    await handle.close()
  }
  const wav = join(dir, 'speech.wav')
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    's16le',
    '-ac',
    '1',
    '-ar',
    '16000',
    '-i',
    raw,
    '-bitexact',
    wav,
  ])
  await rename(wav, output)
  console.log('Created ' + output + ' (50 minutes). Markers at 0:00, 25:00 and 49:30.')
} finally {
  await rm(dir, { recursive: true, force: true })
}
