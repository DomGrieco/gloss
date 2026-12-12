import architecture from '../packs/architecture.json'
import reliability from '../packs/reliability.json'
import verification from '../packs/verification.json'
import interaction from '../packs/interaction.json'
import visual from '../packs/visual.json'
import game from '../packs/game.json'
import performance from '../packs/performance.json'
import product from '../packs/product.json'
import { packSchema } from './schema'

export const starter = [
  architecture,
  reliability,
  verification,
  interaction,
  visual,
  game,
  performance,
  product,
].map((p) => packSchema.parse(p))
export const isStarter = (id: string) => starter.some((p) => p.id === id)
