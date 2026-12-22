import { CommonModule } from '@angular/common';
import { Component, computed, inject } from '@angular/core';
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

        <div class="mascot-card" [class.is-muted]="mascot.mode() === 'muted'">
          <img
            class="mascot-avatar"
            [src]="avatarSrc()"
            alt="Mascota búho de Nodaria"
            width="54"
            height="54"
          />

          <div class="mascot-controls">
            <span class="mascot-status">
              {{ mascot.mode() === 'active' ? 'Activa' : 'Silenciada' }}
            </span>
            <div class="mascot-actions">
              <button
                type="button"
                class="mascot-btn"
                [class.active]="mascot.mode() === 'active'"
                (click)="mascot.setMode(mascot.mode() === 'active' ? 'muted' : 'active')"
                [title]="mascot.mode() === 'active' ? 'Silenciar mascota' : 'Activar mascota'"
              >
                {{ mascot.mode() === 'active' ? 'Silenciar' : 'Activar' }}
              </button>
              <button
                type="button"
                class="mascot-btn"
                (click)="mascot.setMode('hidden')"
                title="Ocultar mascota"
              >
                Ocultar
              </button>
            </div>
          </div>
        </div>
      </aside>
    }
  `,
  styleUrl: './mascot-widget.component.css',
})
export class MascotWidgetComponent {
  readonly mascot = inject(MascotService);

  readonly avatarSrc = computed(() => {
    if (this.mascot.mode() !== 'active') {
      return 'assets/mascot-owl.png';
    }
    switch (this.mascot.mood()) {
      case 'happy':
        return 'assets/mascot-owl-flyer.gif';
      case 'curious':
        return 'assets/mascot-owl-eyes.gif';
      case 'encourage':
        return 'assets/mascot-owl-no.gif';
      default:
        return 'assets/mascot-owl.png';
    }
  });
}
