import { memo } from 'react'

// Two fans of fine sine curves meet at the microphone. Only the live meter
// responds to volume. The idle illustration never simulates incoming audio.
const paths = Array.from({ length: 32 }, (_, i) => {
  const u = i / 31
  let d = ''
  for (let x = 0; x <= 840; x += 3) {
    const t = x / 840
    const left = Math.exp(-Math.pow((t - 0.28) / 0.157, 2))
    const right = Math.exp(-Math.pow((t - 0.716) / 0.17, 2))
    const a = left * (Math.sin(t * 24 - 1.7 + u * 3.1) * 43 + Math.sin(t * 11 + u * 4) * 13)
    const b = right * (Math.sin(t * 26 + u * 3.65 + 1.7) * 48 + Math.sin(t * 12 + u * 3.2) * 14)
    const y = 68 + (a + b) + Math.sin(t * 16 + u * 4) * 4
    d += (x ? 'L' : 'M') + x + ' ' + y.toFixed(1)
  }
  return d
})
export const SoundArt = memo(function SoundArt() {
  return (
    <svg className="sound-art" preserveAspectRatio="none" viewBox="0 0 840 136" aria-hidden>
      <defs>
        <linearGradient id="sound" x1="0" x2="1">
          <stop stopColor="#4b87ff" stopOpacity="0" />
          <stop offset=".14" stopColor="#448bff" />
          <stop offset=".36" stopColor="#315be7" />
          <stop offset=".55" stopColor="#4357e8" />
          <stop offset=".8" stopColor="#7460f1" />
          <stop offset="1" stopColor="#a773f8" stopOpacity="0" />
        </linearGradient>
      </defs>
      <g stroke="url(#sound)" strokeWidth=".85" fill="none">
        {paths.map((d, i) => (
          <path key={i} d={d} opacity={0.26 + Math.abs(i - 16) / 60} />
        ))}
      </g>
    </svg>
  )
})

export function PackArt({ pack }: { pack: string }) {
  const origin = pack === 'reliability'
  return (
    <svg
      viewBox="0 0 68 54"
      width="66"
      height="54"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden
    >
      {origin ? (
        <>
          {[14, 7, 0].map((off, i) => (
            <g key={i} transform={'translate(0,' + off + ')'}>
              <path d="M9 18 33 6l25 12v6L34 36 9 24Z" fill="var(--art)" />
              <path d="m9 18 25 12 24-12M34 30v6M14 23l5 2.5" />
              {i === 2 && <path d="m22 17 11-5.5 12 6-11 5.6z" fill="currentColor" fillOpacity=".25" />}
            </g>
          ))}
        </>
      ) : pack === 'interaction' ? (
        <>
          <rect x="9" y="7" width="46" height="33" rx="4" fill="var(--art)" />
          <path d="M9 15h46M14 11h.5m3 0h.5m3 0h.5M15 22h13m-13 5h8m-8 5h11" />
          <rect x="32" y="20" width="30" height="25" rx="4" fill="var(--art)" />
          <path d="M38 27h18m-18 5h18m-18 5h11" />
          <path d="M43 24v6m9-1v6m-11-1v6" strokeWidth="2.5" />
        </>
      ) : (
        <>
          <path
            d="m5 37 16-8 13 6-17 8zM5 37v6l12 6 17-8v-6m-17 8v6M41 28l13-6 10 5-13 6zM41 28v6l10 5 13-6v-6m-13 6v6"
            fill="var(--art)"
          />
          <path d="M20 26Q34-6 52 18" strokeDasharray="2 3" />
          <path d="m31 13 6-3 6 3v7l-6 3-6-3z" fill="var(--art)" />
          <path d="m31 13 6 3 6-3m-6 3v7M48 17l5 3 1-6" />
        </>
      )}
    </svg>
  )
}
