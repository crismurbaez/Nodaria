import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { MascotMode, UserPreference } from '../models/user-preference.model';
import { HybridStorageRepository } from '../storage/hybrid-storage.repository';

@Injectable({ providedIn: 'root' })
export class PreferenceApiService {
  private readonly storage = inject(HybridStorageRepository);

  getPreferences(): Observable<UserPreference> {
    return this.storage.getPreferences();
  }

  updateMascotMode(mascotMode: MascotMode): Observable<UserPreference> {
    return this.storage.updateMascotMode(mascotMode);
  }
}
