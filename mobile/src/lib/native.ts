/**
 * 原生能力封装。所有调用都在浏览器预览里安全降级，方便用无头浏览器验收 UI。
 */
import { Capacitor } from '@capacitor/core'

export function inNativeShell(): boolean {
  try {
    return Capacitor.isNativePlatform()
  } catch {
    return false
  }
}

/**
 * 状态栏颜色和应用主题保持一致。
 * Android 15+ 强制 edge-to-edge，背景色由系统忽略；文字样式仍然生效。
 */
let overlayConfigured = false

async function applyStatusBar(): Promise<void> {
  const { StatusBar, Style } = await import('@capacitor/status-bar')
  const theme = document.documentElement.dataset.theme || 'system'
  const dark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  if (!overlayConfigured) {
    overlayConfigured = true
    await StatusBar.setOverlaysWebView({ overlay: false }).catch(() => undefined)
  }
  if (Capacitor.getPlatform() === 'android') {
    // Older EMUI paints the system bar in the OS theme even after a successful
    // setBackgroundColor. Keep MainActivity's background and matching icons.
    const ua = navigator.userAgent
    if (/HUAWEI/i.test(ua) && /Android (?:[89]|1[0-4])\b/.test(ua)) {
      await StatusBar.setStyle({ style: Style.Default }).catch(() => undefined)
      return
    }
    const color = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()
    await StatusBar.setBackgroundColor({ color }).catch(() => undefined)
  }
  await StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light }).catch(() => undefined)
}

let statusBarWatch: MediaQueryList | null = null

export function syncStatusBar(): void {
  if (statusBarWatch) void applyStatusBar().catch(() => undefined)
}

/** 状态栏、启动图等壳层初始化。失败不阻塞业务。 */
export async function setupChrome(): Promise<void> {
  if (!inNativeShell()) return
  try {
    await applyStatusBar()
    if (!statusBarWatch) {
      statusBarWatch = window.matchMedia('(prefers-color-scheme: dark)')
      statusBarWatch.addEventListener('change', syncStatusBar)
      document.addEventListener('visibilitychange', () => { if (!document.hidden) syncStatusBar() })
    }
  } catch {
    /* 插件缺失不致命 */
  }
  try {
    const { SplashScreen } = await import('@capacitor/splash-screen')
    await SplashScreen.hide()
  } catch {
    /* 同上 */
  }
  try {
    const { Keyboard } = await import('@capacitor/keyboard')
    await Keyboard.setResizeMode({ mode: 'body' as never })
  } catch {
    /* 同上 */
  }
}

/** 网络状态监听；返回取消函数。 */
export async function watchNetwork(onChange: (online: boolean) => void): Promise<() => void> {
  if (!inNativeShell()) {
    const handler = () => onChange(navigator.onLine)
    window.addEventListener('online', handler)
    window.addEventListener('offline', handler)
    return () => {
      window.removeEventListener('online', handler)
      window.removeEventListener('offline', handler)
    }
  }
  try {
    const { Network } = await import('@capacitor/network')
    const status = await Network.getStatus()
    onChange(status.connected)
    const handle = await Network.addListener('networkStatusChange', (next) => onChange(next.connected))
    return () => {
      void handle.remove()
    }
  } catch {
    return () => undefined
  }
}

/**
 * 深链 marshal://open?hub=...&ticket=...；返回取消函数。
 * 冷启动时 appUrlOpen 可能早于监听器注册，补一次 getLaunchUrl，并按 URL 去重。
 */
export async function watchDeepLinks(onUrl: (url: string) => void): Promise<() => void> {
  if (!inNativeShell()) return () => undefined
  try {
    const { App } = await import('@capacitor/app')
    let lastUrl = ''
    const emit = (url: string): void => {
      if (!url || url === lastUrl) return
      lastUrl = url
      onUrl(url)
    }
    const handle = await App.addListener('appUrlOpen', (event) => {
      if (typeof event.url === 'string') emit(event.url)
    })
    void App.getLaunchUrl().then((launch) => {
      if (launch && typeof launch.url === 'string') emit(launch.url)
    }).catch(() => { /* 没有启动 URL 就算了 */ })
    return () => {
      void handle.remove()
    }
  } catch {
    return () => undefined
  }
}

/** 硬件返回键；只有外壳自己消费时才调用 onConsume 返回 true。 */
export async function watchBackButton(onConsume: () => boolean): Promise<() => void> {
  if (!inNativeShell()) return () => undefined
  try {
    const { App } = await import('@capacitor/app')
    const handle = await App.addListener('backButton', () => {
      onConsume()
    })
    return () => {
      void handle.remove()
    }
  } catch {
    return () => undefined
  }
}

/**
 * 进入调度官控制台。
 *
 * 与浏览器版加载同一个 Hub 页面：会话续跑、提问、审批、讨论群聊、控制项、
 * 历史与上传全部由 Hub 页面提供，手机端不做任何服务端逻辑。
 */
export function enterConsole(url: string): void {
  window.location.assign(url)
}

// Android WebView can expose navigator.clipboard but deny user-initiated writes.
// Only read in response to an explicit Paste action.
export async function copyText(text: string): Promise<void> {
  if (!inNativeShell()) return navigator.clipboard.writeText(text)
  const { Clipboard } = await import('@capacitor/clipboard')
  await Clipboard.write({ string: text })
}

export async function pasteText(): Promise<string> {
  if (!inNativeShell()) return navigator.clipboard.readText()
  const { Clipboard } = await import('@capacitor/clipboard')
  return (await Clipboard.read()).value
}

/** 退出应用（Android 返回键在首页时使用）。 */
export async function exitApp(): Promise<void> {
  if (!inNativeShell()) return
  try {
    const { App } = await import('@capacitor/app')
    await App.exitApp()
  } catch {
    /* 浏览器预览里什么都不做 */
  }
}

/** 打开系统浏览器（用于「在浏览器中打开」，例如排障）。 */
export async function openExternal(url: string): Promise<void> {
  // 原生壳里直接交给系统浏览器；Capacitor 的 App 插件没有 openUrl。
  window.open(url, '_blank', 'noopener')
}

/** 震动反馈（可选，浏览器里静默跳过）。 */
export function vibrate(): void {
  try {
    if (typeof navigator.vibrate === 'function') navigator.vibrate(8)
  } catch {
    /* 设备不支持就算了 */
  }
}
