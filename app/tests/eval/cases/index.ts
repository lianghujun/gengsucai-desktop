import type { EvalCase } from '../types'
import { auditReadonly } from './readonly'
import { planWriteback } from './plan'
import { missingCapability } from './capability'
import { assetLanding } from './assets'
import { shotProduction } from './shot'
import { packDelivery } from './pack'

export const CASES: EvalCase[] = [
  auditReadonly,
  planWriteback,
  missingCapability,
  assetLanding,
  shotProduction,
  packDelivery
]