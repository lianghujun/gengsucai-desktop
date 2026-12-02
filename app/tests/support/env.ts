export const MODEL_ENABLED = !!process.env.E2E_MODEL
export const PACKAGED_ENABLED = !!process.env.E2E_PACKAGED
export const PACKAGED_EXE = process.env.E2E_PACKAGED_EXE || ''