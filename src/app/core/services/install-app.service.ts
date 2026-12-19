import { Injectable, computed, signal } from '@angular/core';

/** El evento que Chrome manda cuando la app se puede instalar; src/main.ts lo guarda por si llega antes de entrar al panel. */
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const DISMISS_KEY = 'nexia.install.dismissed';
const DISMISS_DAYS = 30;

/** Aviso "Instala Nexia en tu celular": botón directo donde el navegador lo permite, y pasos cortos donde no (iPhone). */
@Injectable({ providedIn: 'root' })
export class InstallAppService {
  private prompt: InstallPromptEvent | null = null;

  private readonly native = signal(false);
  private readonly installed = signal(isInstalled());
  private readonly dismissed = signal(wasDismissed());

  private readonly ios = isIos();
  private readonly mobile = isMobile();

  /** native: botón "Instalar"; ios: Compartir → Agregar a inicio; manual: menú del navegador. */
  readonly mode = computed<'native' | 'ios' | 'manual'>(() => (this.native() ? 'native' : this.ios ? 'ios' : 'manual'));
  /** En escritorio solo se ofrece si el navegador deja instalar con un clic; en celular, siempre que no esté instalada. */
  readonly show = computed(() => !this.installed() && !this.dismissed() && (this.native() || this.mobile));

  constructor() {
    if (typeof window === 'undefined') {
      return;
    }
    const early = (window as unknown as { __nexiaInstallPrompt?: InstallPromptEvent }).__nexiaInstallPrompt;
    if (early) {
      this.prompt = early;
      this.native.set(true);
    }
    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      this.prompt = event as InstallPromptEvent;
      this.native.set(true);
    });
    window.addEventListener('appinstalled', () => {
      this.prompt = null;
      this.native.set(false);
      this.installed.set(true);
    });
  }

  async install(): Promise<void> {
    const event = this.prompt;
    if (!event) {
      return;
    }
    await event.prompt();
    const { outcome } = await event.userChoice;
    this.prompt = null;
    this.native.set(false);
    if (outcome === 'accepted') {
      this.installed.set(true);
    } else {
      this.dismiss();
    }
  }

  /** "Ahora no": no se vuelve a mostrar en 30 días. */
  dismiss(): void {
    this.dismissed.set(true);
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now()));
    } catch {
      /* sin almacenamiento: solo se oculta mientras la página siga abierta */
    }
  }
}

function isInstalled(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  const standalone = typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches;
  return standalone || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

function isIos(): boolean {
  if (typeof navigator === 'undefined') {
    return false;
  }
  return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function isMobile(): boolean {
  return typeof navigator !== 'undefined' && (isIos() || /android|mobile/i.test(navigator.userAgent));
}

function wasDismissed(): boolean {
  try {
    const saved = Number(localStorage.getItem(DISMISS_KEY));
    return saved > 0 && Date.now() - saved < DISMISS_DAYS * 86_400_000;
  } catch {
    return false;
  }
}
