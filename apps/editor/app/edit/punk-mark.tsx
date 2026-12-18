import { Bungee } from 'next/font/google'

// Bungee is fetched once when the editor is built and served by the editor itself: no request to Google from a browser.
const bungee = Bungee({ weight: '400', subsets: ['latin'], display: 'swap' })

/** The draftpunk mark: a punk page printed twice, a little out of register. Its colours follow the editor's theme. */
export function PunkMark({ size = 26 }: { size?: number }) {
  const page = 'M5 12.5 L9 3 L13 12.5 L16 1 L19 12.5 L23 3 L27 12.5 V27.5 a3 3 0 0 1 -3 3 H8 a3 3 0 0 1 -3 -3 Z'
  return (
    <svg className="punk-mark" width={size} height={size} viewBox="0 0 32 32" role="img" aria-label="draftpunk">
      <title>draftpunk</title>
      <path className="punk-mark-copy" transform="translate(1.8 1.4)" d={page} />
      <g transform="translate(-0.8 -0.6)">
        <path className="punk-mark-page" d={page} />
        <rect className="punk-mark-line" x="9.5" y="17" width="13" height="3" rx="1.5" />
        <rect className="punk-mark-line" x="9.5" y="23" width="8.5" height="3" rx="1.5" />
      </g>
    </svg>
  )
}

/** The mark and the name, as the editor's brand at the left of the top bar. */
export function PunkBrand() {
  return (
    <span className="brand">
      <PunkMark />
      <span className={`brand-word ${bungee.className}`} aria-hidden="true">
        draftpunk
      </span>
    </span>
  )
}
