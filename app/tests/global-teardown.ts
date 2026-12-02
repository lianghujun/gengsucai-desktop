import { restoreBaseline } from './support/demo'

export default async function globalTeardown(): Promise<void> {
  restoreBaseline()
}