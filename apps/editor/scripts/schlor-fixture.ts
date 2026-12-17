import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import YAML from 'yaml'

// Builds the schlor fixture of the Stage H evals (evals/fixtures/schlor) from a checkout of the schlor site's repository.
// It copies design/ and content/, the fonts, and every picture the site refers to, made small: the pictures of the
// design and the home page at most 640 px wide, the others at most 160 px. Nothing in the snapshot is run.
// pnpm --filter @schlor/editor exec tsx scripts/schlor-fixture.ts /path/to/schlor-site

const LARGE = 640
const SMALL = 160

async function main() {
  const source = process.argv[2] ?? process.env.SCHLOR_SNAPSHOT
  if (!source || !fs.existsSync(path.join(source, 'design', 'site.yml'))) {
    console.error('Give the path of a checkout of the schlor site (with design/site.yml), or set SCHLOR_SNAPSHOT.')
    process.exit(2)
  }
  const target = path.join(import.meta.dirname, '..', 'evals', 'fixtures', 'schlor')
  fs.rmSync(target, { recursive: true, force: true })
  fs.mkdirSync(path.join(target, 'media'), { recursive: true })
  for (const dir of ['design', 'content']) fs.cpSync(path.join(source, dir), path.join(target, dir), { recursive: true })

  const large = new Set(referencedMedia([path.join(source, 'design'), path.join(source, 'content', 'home.yml'), path.join(source, 'content', 'pages', 'home.yml')]))
  const all = new Set(referencedMedia([path.join(source, 'design'), path.join(source, 'content')]))
  const catalog = YAML.parse(fs.readFileSync(path.join(source, 'media', 'pictures.yml'), 'utf8')) as { file: string; source?: string }[]
  // A picture made for a width keeps its original beside it, as the site has it.
  for (const entry of catalog) if (all.has(entry.file) && entry.source) all.add(entry.source)

  let bytes = 0
  const kept: string[] = []
  for (const file of [...all].sort()) {
    const from = path.join(source, 'media', file)
    if (!fs.existsSync(from) || !fs.statSync(from).isFile()) continue
    const to = path.join(target, 'media', file)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    const data = await shrink(from, large.has(file) ? LARGE : SMALL)
    fs.writeFileSync(to, data)
    bytes += data.length
    kept.push(file)
  }
  const keptSet = new Set(kept)
  fs.writeFileSync(path.join(target, 'media', 'pictures.yml'), YAML.stringify(catalog.filter((entry) => keptSet.has(entry.file))))
  console.log(`${kept.length} media files, ${(bytes / 1024).toFixed(0)} KB, in ${path.relative(process.cwd(), target)}`)
}

/** The /media/ files a set of files and folders refer to, without the /media/ prefix. */
function referencedMedia(places: string[]): string[] {
  const found = new Set<string>()
  const visit = (file: string) => {
    if (!fs.existsSync(file)) return
    if (fs.statSync(file).isDirectory()) {
      for (const name of fs.readdirSync(file)) visit(path.join(file, name))
      return
    }
    for (const match of fs.readFileSync(file, 'utf8').matchAll(/\/media\/([A-Za-z0-9._\-/]+\.(?:jpe?g|png|webp|gif|svg|woff2?|ttf))/gi)) found.add(match[1])
  }
  for (const place of places) visit(place)
  return [...found]
}

async function shrink(file: string, width: number): Promise<Buffer> {
  const extension = path.extname(file).toLowerCase()
  const original = fs.readFileSync(file)
  if (!['.jpg', '.jpeg', '.png', '.webp'].includes(extension)) return original
  const image = sharp(original, { failOn: 'none' }).rotate().resize({ width, withoutEnlargement: true })
  const made =
    extension === '.png'
      ? await image.png({ palette: true, quality: 60, compressionLevel: 9 }).toBuffer()
      : extension === '.webp'
        ? await image.webp({ quality: 50 }).toBuffer()
        : await image.jpeg({ quality: 55, mozjpeg: true }).toBuffer()
  return made.length < original.length ? made : original
}

void main()
