import { Injectable, NgZone, signal } from '@angular/core';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

@Injectable({ providedIn: 'root' })
export class PwaInstallService {
  readonly canInstall = signal(false);
  readonly isStandalone = signal(false);
  readonly swRegistered = signal(false);

  private deferredPrompt: BeforeInstallPromptEvent | null = null;

  constructor(private readonly ngZone: NgZone) {
    if (typeof window === 'undefined') return;

    this.detectStandalone();
    this.listenInstallEvents();
    this.registerServiceWorker();
  }

  async promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
    if (!this.deferredPrompt) {
      return 'unavailable';
    }
    const promptEvent = this.deferredPrompt;
    this.deferredPrompt = null;
    this.canInstall.set(false);
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    if (choice.outcome === 'accepted') {
      this.isStandalone.set(true);
    }
    return choice.outcome;
  }

  private detectStandalone(): void {
    const mqStandalone =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(display-mode: standalone)').matches;
    const iosStandalone =
      Boolean((navigator as unknown as { standalone?: boolean }).standalone);
    this.isStandalone.set(mqStandalone || iosStandalone);
  }

  private listenInstallEvents(): void {
    window.addEventListener('beforeinstallprompt', (event: Event) => {
      event.preventDefault();
      this.ngZone.run(() => {
        this.deferredPrompt = event as BeforeInstallPromptEvent;
        this.canInstall.set(true);
      });
    });

    window.addEventListener('appinstalled', () => {
      this.ngZone.run(() => {
        this.deferredPrompt = null;
        this.canInstall.set(false);
        this.isStandalone.set(true);
      });
    });
  }

  private registerServiceWorker(): void {
    if (!('serviceWorker' in navigator)) return;

    const isLocalDev =
      window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';

    // In local development, unregister any previously installed SW & clear stale caches
    // so live code edits always appear immediately without needing a hard refresh.
    if (isLocalDev) {
      navigator.serviceWorker
        .getRegistrations()
        .then((regs) => Promise.all(regs.map((r) => r.unregister())))
        .catch(() => undefined);
      if ('caches' in window) {
        caches
          .keys()
          .then((keys) =>
            Promise.all(
              keys.filter((k) => k.startsWith('nodaria-')).map((k) => caches.delete(k)),
            ),
          )
          .catch(() => undefined);
      }
      return;
    }

    if (window.location.protocol !== 'https:') return;

    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register('/sw.js')
        .then(() => {
          this.ngZone.run(() => this.swRegistered.set(true));
        })
        .catch(() => {
          // Non-blocking if SW registration fails
        });
    });
  }
}
