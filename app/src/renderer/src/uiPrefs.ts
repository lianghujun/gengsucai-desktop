import { computed, reactive, watch } from 'vue'

export type NavIconSize = 'sm' | 'md' | 'lg'

const TEXT_KEY = 'gengshipin.nav.text'
const ICON_KEY = 'gengshipin.nav.iconSize'

function readIconSize(): NavIconSize {
  const value = localStorage.getItem(ICON_KEY)
  return value === 'sm' || value === 'lg' ? value : 'md'
}

export const uiPrefs = reactive({
  navText: localStorage.getItem(TEXT_KEY) !== '0',
  navIconSize: readIconSize()
})

watch(() => uiPrefs.navText, value => localStorage.setItem(TEXT_KEY, value ? '1' : '0'))
watch(() => uiPrefs.navIconSize, value => localStorage.setItem(ICON_KEY, value))

export const NAV_ICON_PX: Record<NavIconSize, number> = { sm: 16, md: 18, lg: 20 }
export const navIconPx = computed(() => NAV_ICON_PX[uiPrefs.navIconSize])
export const navRailWidth = computed(() => uiPrefs.navText ? 74 : 54)

export function setNavText(value: boolean): void {
  uiPrefs.navText = value
}
export function setNavIconSize(value: NavIconSize): void {
  uiPrefs.navIconSize = value
}
