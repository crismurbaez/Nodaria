import { Routes } from '@angular/router';
import { LessonWorkspaceComponent } from './features/lesson-workspace/lesson-workspace.component';

export const routes: Routes = [
  {
    path: '',
    component: LessonWorkspaceComponent,
  },
  {
    path: '**',
    redirectTo: '',
  },
];
