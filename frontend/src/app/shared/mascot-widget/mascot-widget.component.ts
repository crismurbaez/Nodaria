import { CommonModule } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { MascotService } from '../../core/services/mascot.service';

@Component({
  selector: 'app-mascot-widget',
  standalone: true,
  imports: [CommonModule],
  template: `
    @if (mascot.mode() !== 'hidden') {
      <aside class="mascot-dock no-print" aria-label="Mascota motivadora Nodaria">
        @if (mascot.mode() === 'active' && mascot.message()) {
          <div class="mascot-bubble" role="status" aria-live="polite">
            <p>{{ mascot.message() }}</p>
            <button
              type="button"
              class="bubble-close"
              (click)="mascot.clearMessage()"
              aria-label="Cerrar mensaje"
            >
              ×
            </button>
          </div>
        }

        <div
          class="mascot-card"
          [class.is-muted]="mascot.mode() === 'muted'"
          [class.is-celebrating]="mascot.mode() === 'active' && mascot.mood() !== 'idle'"
          (mouseenter)="hovered.set(true)"
          (mouseleave)="hovered.set(false)"
        >
          <img
            class="mascot-avatar"
            [class.is-mood-happy]="mascot.mode() === 'active' && mascot.mood() === 'happy'"
            [class.is-mood-curious]="mascot.mode() === 'active' && mascot.mood() === 'curious'"
            [class.is-mood-encourage]="mascot.mode() === 'active' && mascot.mood() === 'encourage'"
            [class.is-hover-flutter]="mascot.mode() === 'active' && mascot.mood() === 'idle' && hovered()"
            [class.is-pulse-alt]="mascot.reactionTick() % 2 === 1"
            [src]="avatarSrc()"
            alt="Mascota polilla Nodaria"
            width="108"
            height="108"
          />

          <div class="mascot-actions">
            <button
              type="button"
              class="mascot-icon-btn"
              [class.is-muted-btn]="mascot.mode() === 'muted'"
              (click)="mascot.setMode(mascot.mode() === 'active' ? 'muted' : 'active')"
              [title]="mascot.mode() === 'active' ? 'Silenciar mascota' : 'Activar mascota'"
              [attr.aria-label]="mascot.mode() === 'active' ? 'Silenciar mascota' : 'Activar mascota'"
            >
              @if (mascot.mode() === 'active') {
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                  <polygon stroke-linecap="round" stroke-linejoin="round" points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
                  <path stroke-linecap="round" d="M15.54 8.46a5 5 0 0 1 0 7.07"/>
                  <path stroke-linecap="round" d="M19.07 4.93a10 10 0 0 1 0 14.14"/>
                </svg>
              } @else {
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                  <polygon stroke-linecap="round" stroke-linejoin="round" points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
                  <line stroke-linecap="round" x1="23" y1="9" x2="17" y2="15"/>
                  <line stroke-linecap="round" x1="17" y1="9" x2="23" y2="15"/>
                </svg>
              }
            </button>
            <button
              type="button"
              class="mascot-icon-btn"
              (click)="mascot.setMode('hidden')"
              title="Ocultar mascota"
              aria-label="Ocultar mascota"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                <path stroke-linecap="round" stroke-linejoin="round" d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/>
                <path stroke-linecap="round" stroke-linejoin="round" d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/>
                <line stroke-linecap="round" x1="1" y1="1" x2="23" y2="23"/>
              </svg>
            </button>
          </div>
        </div>
      </aside>
    }
  `,
  styleUrl: './mascot-widget.component.css',
})
export class MascotWidgetComponent {
  readonly mascot = inject(MascotService);
  readonly hovered = signal(false);

  readonly avatarSrc = computed(() => {
    if (this.mascot.mode() !== 'active') {
      return 'assets/mascot-nodaria.png';
    }
    if (this.mascot.mood() !== 'idle' || this.hovered()) {
      return 'assets/Nodaria.gif';
    }
    return 'assets/mascot-nodaria.png';
  });
}
