// Rebuilds public/models/hyrule/*.glb from the untouched downloads (credits: the CREDITS.txt beside them).
//   npm i --no-save @gltf-transform/core @gltf-transform/extensions @gltf-transform/functions meshoptimizer
//   node design-src/hyrule/build.mjs <folder with the raw .glb files> [name ...]
// Two things a plain `gltf-transform optimize` gets wrong here:
// - it quantizes each mesh on its own grid, so neighbouring pieces of ground stop meeting and the sky shows
//   through as white cracks. One grid for the whole scene keeps shared edges shared.
// - the Kokiri rip lost its alpha (cut-outs come on black), so it is keyed back from the black.
import { NodeIO } from '@gltf-transform/core'
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions'
import { dedup, metalRough, prune, quantize, reorder, textureCompress, unpartition } from '@gltf-transform/functions'
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer'
import { statSync } from 'node:fs'
import sharp from 'sharp'

const [raw, ...only] = process.argv.slice(2)
await MeshoptEncoder.ready
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder })

// black becomes a hole, and the colour next to it bleeds in, so mipmaps don't draw a dark rim
async function keyBlack(tex) {
  const { data, info } = await sharp(tex.getImage()).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const { width: W, height: H } = info
  for (let i = 0; i < data.length; i += 4) data[i + 3] = Math.max(data[i], data[i + 1], data[i + 2]) < 12 ? 0 : 255
  const filled = new Uint8Array(W * H).map((_, i) => (data[i * 4 + 3] ? 1 : 0))
  for (let pass = 0; pass < 12; pass++) {
    const was = filled.slice()
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (was[y * W + x]) continue
      let r = 0, g = 0, b = 0, n = 0
      for (const [u, v] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const k = ((y + v + H) % H) * W + ((x + u + W) % W)
        if (was[k]) { r += data[k * 4]; g += data[k * 4 + 1]; b += data[k * 4 + 2]; n++ }
      }
      if (n) { data.set([r / n, g / n, b / n], (y * W + x) * 4); filled[y * W + x] = 1 }
    }
  }
  tex.setImage(await sharp(data, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer()).setMimeType('image/png')
}

const material = (doc, name) => doc.getRoot().listMaterials().find((m) => m.getName() === name)
const FIX = {
  kokiri: async (doc) => {
    for (const id of ['01EEC2C7', '00760072', '002DF101', '01460B3C', '01FE15A4', '03766524']) {
      const m = material(doc, `material-${id}-symbol`); await keyBlack(m.getBaseColorTexture()); m.setAlphaMode('MASK').setAlphaCutoff(0.5)
    }
  },
  // the author hung posters of other games in the windows: they get the temple's own stained glass
  temple: async (doc) => {
    const glass = material(doc, 'm24_2').getBaseColorTexture()
    for (const n of ['Material', 'Material.001', 'Material.002', 'Material.003', 'Material.004', 'material']) material(doc, n).setBaseColorTexture(glass).setName('glass')
  },
  // hair and tack are cut-outs, not glass: blended, the clouds were drawn through the horse
  epona: async (doc) => { for (const m of doc.getRoot().listMaterials()) if (m.getAlphaMode() === 'BLEND') m.setAlphaMode('MASK').setAlphaCutoff(0.4) },
  field: async () => {},
  kakariko: async () => {},
}
const SRC = { epona: 'epona2' }

for (const name of only.length ? only : Object.keys(FIX)) {
  const doc = await io.read(`${raw}/${SRC[name] ?? name}.glb`), out = `public/models/hyrule/${name}.glb`
  if (name === 'temple') await doc.transform(metalRough())
  await FIX[name](doc)
  await doc.transform(
    dedup(), prune(),
    textureCompress({ encoder: sharp, targetFormat: 'webp', quality: 88, resize: [1024, 1024] }),
    reorder({ encoder: MeshoptEncoder }),
    quantize({ quantizationVolume: 'scene', quantizePosition: 16, quantizeNormal: 10, quantizeTexcoord: 14 }),
    unpartition(),
  )
  doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE })
  await io.write(out, doc)
  console.log(out, Math.round(statSync(out).size / 1000), 'KB')
}
