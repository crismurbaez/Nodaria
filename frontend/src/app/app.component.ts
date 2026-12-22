import { CommonModule } from '@angular/common';
import { Component, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { MascotService } from './core/services/mascot.service';
import { ThemeService } from './core/services/theme.service';
import { MascotWidgetComponent } from './shared/mascot-widget/mascot-widget.component';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, RouterOutlet, MascotWidgetComponent],
  templateUrl: './app.component.html',
  styleUrl: './app.component.css',
})
export class AppComponent {
  readonly title = 'Nodaria';
  readonly themeService = inject(ThemeService);
  readonly mascotService = inject(MascotService);
}
